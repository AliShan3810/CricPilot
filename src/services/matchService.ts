import { replay, squadOf, teamOfPlayer } from '../core/engine/engine';
import { eventPlayerIds, isNewPlayerRef, isPromptedSelection, mapEventPlayers, undoGroupSize } from '../core/engine/players';
import { validateRules } from '../core/engine/rules';
import { playerMatchStats } from '../core/engine/stats';
import { EngineError, type MatchEvent, type MatchRules, type MatchSetup, type MatchState } from '../core/engine/types';
import { ValidationError, cleanName } from '../core/utils/validation';
import { getDb } from '../data/db/database';
import type { SqlExecutor } from '../data/db/driver';
import type { MatchPlayer, MatchRecord, Player, PlayerRole, RosterPlayer, StoredEvent, Team } from '../data/models';
import { matchRepository } from '../data/repositories/matchRepository';
import { playerRepository } from '../data/repositories/playerRepository';
import { teamRepository } from '../data/repositories/teamRepository';
import { buildSummary, statusFor } from './matchSummary';
import { tournamentService } from './tournamentService';

export interface LoadedMatch {
  record: MatchRecord;
  setup: MatchSetup;
  teams: { a: Team; b: Team };
  /** every player who may appear in this match: the match squads plus both teams' rosters */
  players: Record<string, Player>;
  matchPlayers: MatchPlayer[];
  /** each team's saved players, most recently used first (for the player pickers) */
  rosters: Record<string, RosterPlayer[]>;
  events: StoredEvent[];
  redo: StoredEvent[];
  state: MatchState;
}

/**
 * A player created in the same write as the event that names them. The event uses `ref`
 * (for example "new:0") in place of the id; the service creates the player, saves them to
 * `teamId` and substitutes the real id before validating, all in one transaction.
 */
export interface NewPlayerRef {
  ref: string;
  teamId: string;
  name: string;
  role?: PlayerRole;
}

export interface CreateMatchInput {
  title?: string;
  rules: MatchRules;
  teamAId: string;
  teamBId: string;
  venue?: string | null;
  scheduledAt?: number | null;
  /**
   * Optional squads in batting order. Leave empty to add players as the match goes on: new
   * matches have open squads, so anyone named at the toss, a wicket or an over joins their team.
   */
  squadA?: string[];
  squadB?: string[];
  captainA?: string | null;
  captainB?: string | null;
  keeperA?: string | null;
  keeperB?: string | null;
  tournamentId?: string | null;
  fixtureId?: string | null;
}

export class ScoringError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'ScoringError';
  }
}

function validateSquads(input: CreateMatchInput): void {
  const { rules } = input;
  const squadA = input.squadA ?? [];
  const squadB = input.squadB ?? [];
  if (input.teamAId === input.teamBId) {
    throw new ValidationError('teams', 'Choose two different teams.');
  }
  for (const [label, sq] of [['first', squadA], ['second', squadB]] as const) {
    if (sq.length > rules.playersPerSide) {
      throw new ValidationError('squad', `The ${label} team has more than ${rules.playersPerSide} players.`);
    }
    if (new Set(sq).size !== sq.length) {
      throw new ValidationError('squad', 'A player appears twice in the same team.');
    }
  }
  if (squadA.some(p => squadB.includes(p))) {
    throw new ValidationError('squad', 'A player cannot play for both teams.');
  }
  const issues = validateRules(rules);
  if (issues.length) {
    throw new ValidationError(issues[0].field, issues[0].message);
  }
}

async function buildSetup(db: SqlExecutor, record: MatchRecord): Promise<{ setup: MatchSetup; teams: { a: Team; b: Team } }> {
  const [a, b, matchPlayers] = await Promise.all([
    teamRepository.get(db, record.teamAId),
    teamRepository.get(db, record.teamBId),
    matchRepository.getPlayers(db, record.id),
  ]);
  if (!a || !b) {
    throw new ScoringError('One of the teams in this match is missing.', 'MISSING_TEAM');
  }
  // Only players picked before play are part of the setup. Players who joined during play are
  // re-added by replaying the events that named them, so undo removes them again.
  const squadFor = (teamId: string) =>
    matchPlayers
      .filter(p => p.teamId === teamId && (p.inSetup || record.squadMode !== 'open'))
      .sort((x, y) => x.battingOrder - y.battingOrder)
      .map(p => p.playerId);
  const setup: MatchSetup = {
    rules: record.rules,
    teamA: { id: a.id, name: a.name, shortName: a.shortName, playerIds: squadFor(a.id) },
    teamB: { id: b.id, name: b.name, shortName: b.shortName, playerIds: squadFor(b.id) },
    tossWinnerId: record.tossWinnerId,
    tossDecision: record.tossDecision,
    squadMode: record.squadMode,
  };
  return { setup, teams: { a, b } };
}

/** Everyone the match screens may need a name for: match squads plus both teams' rosters. */
async function loadPeople(db: SqlExecutor, matchId: string, teams: { a: Team; b: Team }): Promise<{ players: Record<string, Player>; matchPlayers: MatchPlayer[]; rosters: Record<string, RosterPlayer[]> }> {
  const [matchPlayers, rosterA, rosterB] = await Promise.all([
    matchRepository.getPlayers(db, matchId),
    playerRepository.roster(db, teams.a.id),
    playerRepository.roster(db, teams.b.id),
  ]);
  const players: Record<string, Player> = {};
  for (const p of [...rosterA, ...rosterB]) {
    players[p.id] = p;
  }
  const missing = matchPlayers.map(p => p.playerId).filter(id => !players[id]);
  for (const p of await playerRepository.getMany(db, missing)) {
    players[p.id] = p;
  }
  return { players, matchPlayers, rosters: { [teams.a.id]: rosterA, [teams.b.id]: rosterB } };
}

/**
 * Keeps match_players in step with the replayed squads of an open match: players who joined
 * during play get a row (so they count as having played, and their names load), and rows for
 * players whose joining event was undone are removed, unless the redo stack still names them.
 */
async function syncSquadRows(tx: SqlExecutor, matchId: string, state: MatchState, redo: StoredEvent[]): Promise<void> {
  const rows = await matchRepository.getPlayers(tx, matchId);
  const byId = new Map(rows.map(r => [r.playerId, r]));
  const keep = new Set<string>();
  for (const teamId of [state.setup.teamA.id, state.setup.teamB.id]) {
    const ids = squadOf(state, teamId).playerIds;
    for (let i = 0; i < ids.length; i++) {
      const pid = ids[i];
      keep.add(pid);
      const row = byId.get(pid);
      if (!row) {
        await matchRepository.addPlayer(tx, matchId, { teamId, playerId: pid, battingOrder: i + 1, isCaptain: false, isKeeper: false, inSetup: false });
      } else if (!row.inSetup && row.battingOrder !== i + 1) {
        await matchRepository.updatePlayerOrder(tx, matchId, pid, i + 1);
      }
    }
  }
  const stillNamed = new Set(redo.flatMap(e => eventPlayerIds(e.event)));
  for (const r of rows) {
    if (!r.inSetup && !keep.has(r.playerId) && !stillNamed.has(r.playerId)) {
      await matchRepository.removePlayer(tx, matchId, r.playerId);
    }
  }
}

function names(players: Record<string, Player>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of Object.keys(players)) {
    out[id] = players[id].name;
  }
  return out;
}

function replayOrThrow(setup: MatchSetup, events: MatchEvent[]): MatchState {
  try {
    return replay(setup, events);
  } catch (e) {
    if (e instanceof EngineError) {
      throw new ScoringError(e.message.replace(/^Event \d+ \([A-Z_]+\): /, ''), e.code);
    }
    throw e;
  }
}

/** Replays the match and stores the derived summary, status and player stats. Runs inside the caller's transaction. */
async function persistDerived(tx: SqlExecutor, matchId: string): Promise<LoadedMatch> {
  const record = await matchRepository.get(tx, matchId);
  if (!record) {
    throw new ScoringError('Match not found.', 'NOT_FOUND');
  }
  const { setup, teams } = await buildSetup(tx, record);
  const events = await matchRepository.activeEvents(tx, matchId);
  const redo = await matchRepository.redoStack(tx, matchId);
  const state = replayOrThrow(setup, events.map(e => e.event));
  if (record.squadMode === 'open') {
    await syncSquadRows(tx, matchId, state, redo);
  }
  const { players, matchPlayers, rosters } = await loadPeople(tx, matchId, teams);
  const status = statusFor(state, events.length);
  const summary = buildSummary(state, names(players));
  await matchRepository.updateDerived(tx, matchId, {
    status,
    summary,
    resultText: state.result?.summary ?? null,
    winnerTeamId: state.result?.winnerTeamId ?? null,
  });
  await matchRepository.replaceStats(tx, matchId, playerMatchStats(state));
  const updated = (await matchRepository.get(tx, matchId))!;
  if (updated.fixtureId) {
    await tournamentService.syncFixture(tx, updated);
  }
  return { record: updated, setup, teams, players, matchPlayers, rosters, events, redo, state };
}

/** Rejects player ids that do not exist (for example a player deleted on another screen). */
async function assertPlayersExist(tx: SqlExecutor, ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  const found = await playerRepository.getMany(tx, unique);
  if (found.length !== unique.length) {
    throw new ScoringError('One of the chosen players no longer exists. Choose again.', 'MISSING_PLAYER');
  }
}

/** Creates the new players an event refers to and returns the event with their real ids. */
async function resolveNewPlayers(tx: SqlExecutor, record: MatchRecord, event: MatchEvent, newPlayers: NewPlayerRef[]): Promise<{ event: MatchEvent; created: Array<{ id: string; teamId: string }> }> {
  const created: Array<{ id: string; teamId: string }> = [];
  const ids: Record<string, string> = {};
  const used = new Set(eventPlayerIds(event));
  for (const np of newPlayers) {
    if (!isNewPlayerRef(np.ref) || ids[np.ref]) {
      throw new ScoringError('Each new player needs its own placeholder.', 'INVALID_NEW_PLAYER');
    }
    if (!used.has(np.ref)) {
      continue; // not named by the event: nothing to create
    }
    if (np.teamId !== record.teamAId && np.teamId !== record.teamBId) {
      throw new ValidationError('teamId', 'New players must join one of the two teams.');
    }
    const p = await playerRepository.create(tx, { name: np.name, teamId: np.teamId, role: np.role ?? 'allRounder', battingStyle: 'right' });
    ids[np.ref] = p.id;
    created.push({ id: p.id, teamId: np.teamId });
  }
  const resolved = mapEventPlayers(event, id => ids[id] ?? id);
  if (eventPlayerIds(resolved).some(isNewPlayerRef)) {
    throw new ScoringError('Enter a name for the new player.', 'INVALID_NEW_PLAYER');
  }
  return { event: resolved, created };
}

export const matchService = {
  async create(input: CreateMatchInput): Promise<string> {
    validateSquads(input);
    const db = await getDb();
    return db.transaction(async tx => {
      const [a, b] = await Promise.all([teamRepository.get(tx, input.teamAId), teamRepository.get(tx, input.teamBId)]);
      if (!a || !b) {
        throw new ValidationError('teams', 'Choose two teams.');
      }
      const title = cleanName(input.title ?? '') || `${a.shortName} vs ${b.shortName}`;
      const id = await matchRepository.insert(tx, {
        squadMode: 'open',
        title: title.slice(0, 60),
        rules: input.rules,
        teamAId: a.id,
        teamBId: b.id,
        venue: input.venue?.trim() ? input.venue.trim().slice(0, 60) : null,
        scheduledAt: input.scheduledAt ?? Date.now(),
        tournamentId: input.tournamentId ?? null,
        fixtureId: input.fixtureId ?? null,
      });
      const rows: Array<Omit<MatchPlayer, 'matchId' | 'inSetup'>> = [
        ...(input.squadA ?? []).map((playerId, i) => ({ teamId: a.id, playerId, battingOrder: i + 1, isCaptain: playerId === input.captainA, isKeeper: playerId === input.keeperA })),
        ...(input.squadB ?? []).map((playerId, i) => ({ teamId: b.id, playerId, battingOrder: i + 1, isCaptain: playerId === input.captainB, isKeeper: playerId === input.keeperB })),
      ];
      await assertPlayersExist(tx, rows.map(r => r.playerId));
      await matchRepository.setPlayers(tx, id, rows);
      if (input.fixtureId) {
        await tournamentService.linkFixture(tx, input.fixtureId, id);
      }
      await persistDerived(tx, id);
      return id;
    });
  },

  async setToss(matchId: string, winnerId: string, decision: 'bat' | 'bowl'): Promise<LoadedMatch> {
    const db = await getDb();
    return db.transaction(async tx => {
      const record = await matchRepository.get(tx, matchId);
      if (!record) {
        throw new ScoringError('Match not found.', 'NOT_FOUND');
      }
      if (winnerId !== record.teamAId && winnerId !== record.teamBId) {
        throw new ValidationError('toss', 'The toss winner must be one of the two teams.');
      }
      const events = await matchRepository.activeEvents(tx, matchId);
      if (events.length > 0) {
        throw new ValidationError('toss', 'The toss cannot be changed after play has started.');
      }
      await matchRepository.setToss(tx, matchId, winnerId, decision);
      return persistDerived(tx, matchId);
    });
  },

  async load(matchId: string): Promise<LoadedMatch> {
    const db = await getDb();
    const record = await matchRepository.get(db, matchId);
    if (!record) {
      throw new ScoringError('Match not found.', 'NOT_FOUND');
    }
    const { setup, teams } = await buildSetup(db, record);
    const events = await matchRepository.activeEvents(db, matchId);
    const redo = await matchRepository.redoStack(db, matchId);
    const state = replayOrThrow(setup, events.map(e => e.event));
    const { players, matchPlayers, rosters } = await loadPeople(db, matchId, teams);
    return { record, setup, teams, players, matchPlayers, rosters, events, redo, state };
  },

  /**
   * Records a new event atomically. A new event clears the redo stack. `newPlayers` creates
   * players named in the event by placeholder (quick add from a picker) in the same transaction,
   * so a rejected event never leaves a stray player behind.
   */
  async record(matchId: string, event: MatchEvent, newPlayers: NewPlayerRef[] = []): Promise<LoadedMatch> {
    const db = await getDb();
    return db.transaction(async tx => {
      const record = await matchRepository.get(tx, matchId);
      if (!record) {
        throw new ScoringError('Match not found.', 'NOT_FOUND');
      }
      const { setup } = await buildSetup(tx, record);
      const events = await matchRepository.activeEvents(tx, matchId);
      const { event: resolved, created } = await resolveNewPlayers(tx, record, event, newPlayers);
      // validate before writing the event
      const next = replayOrThrow(setup, [...events.map(e => e.event), resolved]);
      for (const c of created) {
        if (teamOfPlayer(next, c.id) !== c.teamId) {
          throw new ScoringError('The new player was added to the wrong team.', 'INVALID_NEW_PLAYER');
        }
      }
      await assertPlayersExist(tx, eventPlayerIds(resolved));
      await matchRepository.clearRedo(tx, matchId);
      await matchRepository.appendEvent(tx, matchId, resolved);
      return persistDerived(tx, matchId);
    });
  },

  /**
   * Undo. 'ball' (the default) removes the last ball together with the player selections it
   * prompted (next batter, next over's bowler), so the scorer is back to before that ball.
   * 'event' removes only the last event, which is how a wrong selection is changed.
   */
  async undo(matchId: string, scope: 'ball' | 'event' = 'ball'): Promise<LoadedMatch> {
    const db = await getDb();
    return db.transaction(async tx => {
      const events = await matchRepository.activeEvents(tx, matchId);
      if (events.length === 0) {
        throw new ScoringError('There is nothing to undo.', 'NOTHING_TO_UNDO');
      }
      const n = scope === 'event' ? 1 : undoGroupSize(events.map(e => e.event));
      for (const e of events.slice(events.length - n)) {
        await matchRepository.setEventStatus(tx, e.id, 'undone');
      }
      return persistDerived(tx, matchId);
    });
  },

  /** Redoes the next undone event and the player selections that followed it. */
  async redo(matchId: string): Promise<LoadedMatch> {
    const db = await getDb();
    return db.transaction(async tx => {
      const redo = await matchRepository.redoStack(tx, matchId);
      const next = redo[0];
      if (!next) {
        throw new ScoringError('There is nothing to redo.', 'NOTHING_TO_REDO');
      }
      const record = (await matchRepository.get(tx, matchId))!;
      const { setup } = await buildSetup(tx, record);
      const log = (await matchRepository.activeEvents(tx, matchId)).map(e => e.event);
      replayOrThrow(setup, [...log, next.event]);
      await matchRepository.setEventStatus(tx, next.id, 'active');
      log.push(next.event);
      for (const follow of redo.slice(1)) {
        if (!isPromptedSelection(follow.event)) {
          break;
        }
        try {
          replay(setup, [...log, follow.event]);
        } catch {
          break;
        }
        await matchRepository.setEventStatus(tx, follow.id, 'active');
        log.push(follow.event);
      }
      return persistDerived(tx, matchId);
    });
  },

  /** Corrects a player's name during or after a match. Statistics follow the player id, so nothing else changes. */
  async renamePlayer(matchId: string, playerId: string, name: string): Promise<LoadedMatch> {
    const db = await getDb();
    return db.transaction(async tx => {
      await playerRepository.rename(tx, playerId, name);
      return persistDerived(tx, matchId);
    });
  },

  /**
   * Corrects a past delivery. The whole log is replayed with the change; if any later
   * event becomes invalid, the correction is rejected and nothing is written.
   */
  async correct(matchId: string, eventId: string, replacement: MatchEvent): Promise<LoadedMatch> {
    const db = await getDb();
    return db.transaction(async tx => {
      const record = await matchRepository.get(tx, matchId);
      if (!record) {
        throw new ScoringError('Match not found.', 'NOT_FOUND');
      }
      const events = await matchRepository.activeEvents(tx, matchId);
      const idx = events.findIndex(e => e.id === eventId);
      if (idx < 0) {
        throw new ScoringError('That ball is no longer in the match.', 'NOT_FOUND');
      }
      if (events[idx].event.type !== 'DELIVERY' || replacement.type !== 'DELIVERY') {
        throw new ScoringError('Only deliveries can be corrected.', 'NOT_A_DELIVERY');
      }
      const { setup } = await buildSetup(tx, record);
      const candidate = events.map((e, i) => (i === idx ? replacement : e.event));
      try {
        replay(setup, candidate);
      } catch (e) {
        if (e instanceof EngineError) {
          const m = /^Event (\d+)/.exec(e.message);
          const at = m ? Number(m[1]) : null;
          const reason = e.message.replace(/^Event \d+ \([A-Z_]+\): /, '');
          throw new ScoringError(
            at !== null && at - 1 !== idx
              ? `This correction would make a later event invalid (event ${at}): ${reason}`
              : reason,
            'CORRECTION_CONFLICT',
          );
        }
        throw e;
      }
      await matchRepository.updateEventPayload(tx, eventId, replacement);
      await matchRepository.clearRedo(tx, matchId);
      return persistDerived(tx, matchId);
    });
  },

  async remove(matchId: string): Promise<void> {
    const db = await getDb();
    await db.transaction(async tx => {
      const record = await matchRepository.get(tx, matchId);
      if (record?.fixtureId) {
        await tournamentService.unlinkMatch(tx, record);
      }
      await matchRepository.remove(tx, matchId);
    });
  },

  async list(opts: Parameters<typeof matchRepository.list>[1] = {}): Promise<MatchRecord[]> {
    const db = await getDb();
    return matchRepository.list(db, opts);
  },

  /** Used after a restore or migration to rebuild every stored summary and stats row. */
  async rebuildAll(): Promise<number> {
    const db = await getDb();
    const all = await matchRepository.list(db);
    for (const m of all) {
      await db.transaction(tx => persistDerived(tx, m.id));
    }
    return all.length;
  },
};
