/**
 * Pure logic behind the "Who's batting next?" / "Who's bowling next?" pickers: which players
 * can be chosen, in what order, why others are unavailable, and whether a brand-new player may
 * still join the team. No React here, so it is unit-tested directly.
 */
import { availableBatters, bowlerEligibility, canAddPlayer, isOpenSquad, squadLimit, squadOf } from '../../core/engine/engine';
import { cleanName } from '../../core/utils/validation';
import type { InningsState, MatchState } from '../../core/engine/types';
import type { RosterPlayer } from '../../data/models';

export type PickerSection = 'match' | 'recent' | 'team';

export interface PickerOption {
  id: string;
  name: string;
  subtitle: string;
  disabled: boolean;
  section: PickerSection;
}

export interface PickerModel {
  teamId: string;
  options: PickerOption[];
  /** a new player may be typed in */
  canCreate: boolean;
  /** shown instead of the name field when no new player can join */
  createBlocked: string | null;
  /** e.g. "7 of 11 players" */
  squadText: string;
}

/** What the scorer chose: a known player, or a new one typed by name. */
export type PlayerChoice = { kind: 'existing'; id: string } | { kind: 'new'; name: string };

export const SECTION_TITLES: Record<PickerSection, string> = {
  match: 'In this match',
  recent: 'Recently played',
  team: 'Team players',
};

export function normaliseName(name: string): string {
  return cleanName(name).toLowerCase();
}

/** Options whose names contain the query (case and spacing ignored). */
export function filterOptions(options: PickerOption[], query: string): PickerOption[] {
  const q = normaliseName(query);
  return q ? options.filter(o => normaliseName(o.name).includes(q)) : options;
}

/** Existing options with exactly this name: the scorer probably means one of them. */
export function exactMatches(options: PickerOption[], query: string): PickerOption[] {
  const q = normaliseName(query);
  return q ? options.filter(o => normaliseName(o.name) === q) : [];
}

function squadText(state: MatchState, teamId: string): string {
  const n = squadOf(state, teamId).playerIds.length;
  return isOpenSquad(state) ? `${n} of ${squadLimit(state)} players` : `${n} players`;
}

function blockedText(state: MatchState, teamId: string): string | null {
  if (canAddPlayer(state, teamId)) {
    return null;
  }
  if (!isOpenSquad(state)) {
    return 'This match uses a fixed squad chosen before play.';
  }
  return `${squadOf(state, teamId).name} already has ${squadLimit(state)} players, the most this match allows.`;
}

function historyText(p: RosterPlayer): string {
  return p.matches > 0 ? `${p.matches} match${p.matches === 1 ? '' : 'es'} played` : 'Saved player · not played yet';
}

/**
 * Team players who have not appeared in this match yet. They can join while the squad has room.
 * Recently used players come first (the roster is already ordered by last match).
 */
function rosterOptions(state: MatchState, teamId: string, roster: RosterPlayer[]): PickerOption[] {
  const inMatch = new Set([...squadOf(state, state.setup.teamA.id).playerIds, ...squadOf(state, state.setup.teamB.id).playerIds]);
  const room = canAddPlayer(state, teamId);
  return roster
    .filter(p => !inMatch.has(p.id))
    .map(p => ({
      id: p.id,
      name: p.name,
      subtitle: room ? historyText(p) : 'Team is full',
      disabled: !room,
      section: p.matches > 0 ? ('recent' as const) : ('team' as const),
    }));
}

function figures(inn: InningsState, playerId: string, bpo: number): string | null {
  const bw = inn.bowlers.find(x => x.playerId === playerId);
  if (!bw) {
    return null;
  }
  return `${Math.floor(bw.legalBalls / bpo)}.${bw.legalBalls % bpo}-${bw.maidens}-${bw.runs}-${bw.wickets}`;
}

/** The next batter: those waiting in this match (including retired-hurt batters), then the team. */
export function batterPicker(state: MatchState, inn: InningsState, roster: RosterPlayer[], names: Record<string, string>): PickerModel {
  const teamId = inn.battingTeamId;
  const waiting = availableBatters(state, inn).map(id => {
    const b = inn.batters.find(x => x.playerId === id);
    return {
      id,
      name: names[id] ?? 'Player',
      subtitle: b?.retiredHurt ? `Retired hurt on ${b.runs} (${b.balls}) · can return` : 'Yet to bat',
      disabled: false,
      section: 'match' as const,
    };
  });
  return {
    teamId,
    options: [...waiting, ...rosterOptions(state, teamId, roster)],
    canCreate: canAddPlayer(state, teamId),
    createBlocked: blockedText(state, teamId),
    squadText: squadText(state, teamId),
  };
}

/** The bowler for the next over (or to finish an over mid-way). Restrictions come from the engine. */
export function bowlerPicker(state: MatchState, inn: InningsState, roster: RosterPlayer[], names: Record<string, string>, midOver = false): PickerModel {
  const teamId = inn.bowlingTeamId;
  const bpo = state.setup.rules.ballsPerOver;
  const known = bowlerEligibility(state, inn, midOver)
    .map(b => ({
      id: b.playerId,
      name: names[b.playerId] ?? 'Player',
      subtitle: b.reason ?? figures(inn, b.playerId, bpo) ?? 'Yet to bowl',
      disabled: !b.eligible,
      section: 'match' as const,
    }))
    // eligible bowlers first, keeping squad order within each group
    .sort((x, y) => Number(x.disabled) - Number(y.disabled));
  return {
    teamId,
    options: [...known, ...rosterOptions(state, teamId, roster)],
    canCreate: canAddPlayer(state, teamId),
    createBlocked: blockedText(state, teamId),
    squadText: squadText(state, teamId),
  };
}

/** A fielder (catch, run out, stumping) from the fielding side. */
export function fielderPicker(state: MatchState, inn: InningsState, roster: RosterPlayer[], names: Record<string, string>): PickerModel {
  const teamId = inn.bowlingTeamId;
  const known = squadOf(state, teamId).playerIds.map(id => ({
    id,
    name: names[id] ?? 'Player',
    subtitle: id === inn.currentBowlerId ? 'Bowler' : 'Fielding',
    disabled: false,
    section: 'match' as const,
  }));
  return {
    teamId,
    options: [...known, ...rosterOptions(state, teamId, roster)],
    canCreate: canAddPlayer(state, teamId),
    createBlocked: blockedText(state, teamId),
    squadText: squadText(state, teamId),
  };
}

/** Openers or the opening bowler at the start of an innings. `taken` are already chosen for another slot. */
export function openerPicker(state: MatchState, teamId: string, roster: RosterPlayer[], names: Record<string, string>, taken: string[]): PickerModel {
  const known = squadOf(state, teamId).playerIds.map(id => ({
    id,
    name: names[id] ?? 'Player',
    subtitle: taken.includes(id) ? 'Already chosen' : 'In this match',
    disabled: taken.includes(id),
    section: 'match' as const,
  }));
  // a saved player chosen for another slot is not in the squad yet, but is just as taken
  const fromRoster = rosterOptions(state, teamId, roster).map(o => (taken.includes(o.id) ? { ...o, disabled: true, subtitle: 'Already chosen' } : o));
  return {
    teamId,
    options: [...known, ...fromRoster],
    canCreate: canAddPlayer(state, teamId),
    createBlocked: blockedText(state, teamId),
    squadText: squadText(state, teamId),
  };
}

/**
 * How many new players the pending choices add to a team, so the opener sheet can stop the scorer
 * picking more than the squad has room for before anything is written.
 */
export function roomLeft(state: MatchState, teamId: string, pendingNew: number): number {
  if (!isOpenSquad(state)) {
    return 0;
  }
  return Math.max(0, squadLimit(state) - squadOf(state, teamId).playerIds.length - pendingNew);
}

/** A choice as an event player id, plus the new player to create in the same write (if any). */
export function choiceToRef(
  choice: PlayerChoice,
  teamId: string,
  ref: string,
  role: 'batter' | 'bowler' | 'allRounder' = 'allRounder',
): { id: string; newPlayer: { ref: string; teamId: string; name: string; role: 'batter' | 'bowler' | 'allRounder' } | null } {
  if (choice.kind === 'existing') {
    return { id: choice.id, newPlayer: null };
  }
  return { id: ref, newPlayer: { ref, teamId, name: cleanName(choice.name), role } };
}
