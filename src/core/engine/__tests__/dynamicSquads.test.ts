import { availableBatters, bowlerEligibility, canAddPlayer, replay, squadOf } from '../engine';
import { eventPlayerIds, isPromptedSelection, mapEventPlayers, undoGroupSize } from '../players';
import { presetRules } from '../rules';
import { playerMatchStats } from '../stats';
import type { MatchEvent, MatchRules, MatchSetup } from '../types';
import { Scorer, bowled, del, dot, repeat, runs, six } from './helpers';

/** An open-squad match where nobody is registered before play. */
function openSetup(overrides: Partial<MatchRules> = {}, preA: string[] = [], preB: string[] = []): MatchSetup {
  return {
    rules: { ...presetRules('CUSTOM'), oversPerInnings: 2, maxOversPerBowler: null, playersPerSide: 4, ...overrides },
    teamA: { id: 'A', name: 'Alpha', shortName: 'ALP', playerIds: preA },
    teamB: { id: 'B', name: 'Bravo', shortName: 'BRV', playerIds: preB },
    squadMode: 'open',
  };
}

const startA = (s: Scorer, striker = 'a1', non: string | null = 'a2', bowler = 'b1') => s.start('A', striker, non, bowler);

describe('open squads: starting without a squad', () => {
  it('starts with just the openers and the opening bowler, who join their teams', () => {
    const s = startA(new Scorer(openSetup()));
    expect(squadOf(s.state, 'A').playerIds).toEqual(['a1', 'a2']);
    expect(squadOf(s.state, 'B').playerIds).toEqual(['b1']);
    expect(s.state.awaiting.kind).toBe('delivery');
    // the wickets that end the innings follow the team size, not the two players seen so far
    expect(s.inn.maxWickets).toBe(3);
    // setup is not mutated by replay
    expect(s.setup.teamA.playerIds).toEqual([]);
  });

  it('keeps players picked before the match and adds the rest as they appear', () => {
    const s = startA(new Scorer(openSetup({}, ['a1'], [])), 'a1', 'zed', 'b9');
    expect(squadOf(s.state, 'A').playerIds).toEqual(['a1', 'zed']);
  });

  it('rejects the same player on both sides and the same opener twice', () => {
    const s = new Scorer(openSetup());
    expect(() => s.start('A', 'x', 'x', 'b1')).toThrow(/different players/);
    expect(() => s.start('A', 'x', 'y', 'x')).toThrow(/batting side/);
  });

  it('fixed squads (older matches) still reject unknown players', () => {
    const setup = { ...openSetup({}, ['a1', 'a2'], ['b1']), squadMode: 'fixed' as const };
    expect(() => new Scorer(setup).start('A', 'a1', 'new', 'b1')).toThrow(/not in the batting side/);
  });
});

describe('open squads: who bats next after a wicket', () => {
  it('asks for a new batter at the striker end after bowled, and a new player joins', () => {
    const s = startA(new Scorer(openSetup()));
    s.push(bowled('a1'));
    expect(s.state.awaiting).toEqual({ kind: 'newBatter', end: 'striker' });
    expect(availableBatters(s.state, s.inn)).toEqual([]); // nobody else known yet…
    expect(canAddPlayer(s.state, 'A')).toBe(true); // …but a new player can come in
    s.batter('a3');
    expect(s.inn.strikerId).toBe('a3');
    expect(squadOf(s.state, 'A').playerIds).toEqual(['a1', 'a2', 'a3']);
    expect(s.inn.batters.map(b => b.playerId)).toEqual(['a1', 'a2', 'a3']);
    expect(s.inn.batters[2].order).toBe(3);
  });

  it('records a duck', () => {
    const s = startA(new Scorer(openSetup()));
    s.push(dot(), bowled('a1'));
    const out = s.inn.batters.find(b => b.playerId === 'a1')!;
    expect(out.runs).toBe(0);
    expect(out.dismissal?.type).toBe('bowled');
    expect(playerMatchStats(s.state).find(p => p.playerId === 'a1')?.ducks).toBe(1);
  });

  it('caught: the new batter takes the striker end even if the batters crossed', () => {
    const s = startA(new Scorer(openSetup()));
    s.push(del({ wicket: { type: 'caught', batterOutId: 'a1', fielderId: 'b2' } }));
    expect(s.state.awaiting).toEqual({ kind: 'newBatter', end: 'striker' });
    // the catcher joined the fielding side
    expect(squadOf(s.state, 'B').playerIds).toEqual(['b1', 'b2']);
  });

  it('run out of the non-striker after a completed run: the new batter goes to the broken end', () => {
    const s = startA(new Scorer(openSetup()));
    // one run completed (a2 now on strike, a1 at the bowler's end), then a1 is run out at that end
    s.push(del({ batRuns: 1, wicket: { type: 'runOut', batterOutId: 'a1', end: 'nonStriker' } }));
    expect(s.inn.strikerId).toBe('a2');
    expect(s.state.awaiting).toEqual({ kind: 'newBatter', end: 'nonStriker' });
    s.batter('a3');
    expect(s.inn.nonStrikerId).toBe('a3');
  });

  it('run out of the striker going for a second run', () => {
    const s = startA(new Scorer(openSetup()));
    s.push(del({ batRuns: 1, wicket: { type: 'runOut', batterOutId: 'a2', end: 'striker' } }));
    expect(s.inn.nonStrikerId).toBe('a1');
    expect(s.state.awaiting).toEqual({ kind: 'newBatter', end: 'striker' });
  });

  it('wicket on the last ball of an over: new batter at the non-striker end, then the bowler', () => {
    const s = startA(new Scorer(openSetup()));
    s.push(...repeat(5, dot), bowled('a1'));
    expect(s.state.awaiting).toEqual({ kind: 'newBatter', end: 'nonStriker' });
    expect(s.inn.strikerId).toBe('a2'); // the survivor faces the next over
    s.batter('a3');
    expect(s.state.awaiting.kind).toBe('newBowler');
    s.bowler('b2');
    expect(s.state.awaiting.kind).toBe('delivery');
  });

  it('wicket off a no-ball (run out) and off a wide (stumped) are allowed', () => {
    const s = startA(new Scorer(openSetup()));
    s.push(del({ kind: 'noBall', wicket: { type: 'runOut', batterOutId: 'a1', end: 'striker' } }));
    expect(s.inn.wickets).toBe(1);
    expect(s.inn.legalBalls).toBe(0);
    s.batter('a3');
    s.push(dot()); // clears the free hit that followed the no-ball
    s.push(del({ kind: 'wide', wicket: { type: 'stumped', batterOutId: 'a3', fielderId: 'keeper' } }));
    expect(s.inn.wickets).toBe(2);
    expect(squadOf(s.state, 'B').playerIds).toContain('keeper');
    expect(() => s.push(del({ kind: 'noBall', wicket: { type: 'bowled', batterOutId: 'a2' } }))).toThrow();
  });

  it('rejects a batter who is out, at the crease, or playing for the other side', () => {
    const s = startA(new Scorer(openSetup()));
    s.push(bowled('a1'));
    expect(() => s.batter('a1')).toThrow(/already out/);
    expect(() => s.batter('a2')).toThrow(/already at the crease/);
    expect(() => s.batter('b1')).toThrow(/fielding for the other side/);
  });

  it('stops at the team size: the last wicket ends the innings and no batter is asked for', () => {
    const s = startA(new Scorer(openSetup({ playersPerSide: 3 })));
    s.push(bowled('a1'));
    s.batter('a3');
    expect(canAddPlayer(s.state, 'A')).toBe(false);
    s.push(bowled('a3'));
    expect(s.inn.completed).toBe(true);
    expect(s.inn.endReason).toBe('allOut');
    expect(s.state.awaiting.kind).toBe('startInnings');
  });

  it('rejects a new player once the squad is full', () => {
    const s = startA(new Scorer(openSetup({ playersPerSide: 4 })));
    s.push(bowled('a1'));
    s.batter('a3');
    s.push(del({ kind: 'legal', wicket: { type: 'runOut', batterOutId: 'a3', end: 'striker' } }));
    s.batter('a4');
    // a5 would be the 5th player of a 4-a-side team
    expect(squadOf(s.state, 'A').playerIds).toHaveLength(4);
    expect(s.inn.completed).toBe(false);
    s.push(bowled('a4'));
    expect(s.inn.completed).toBe(true); // 3 wickets = all out with 4 players
  });

  it('does not ask for a batter when the wicket ball reaches the target', () => {
    const s = new Scorer(openSetup({ oversPerInnings: 1 }));
    startA(s).push(six(), ...repeat(5, dot));
    s.start('B', 'b1', 'b2', 'a1');
    s.push(six(), del({ batRuns: 1, wicket: { type: 'runOut', batterOutId: 'b1', end: 'striker' } }));
    expect(s.state.completed).toBe(true);
    expect(s.state.result?.winnerTeamId).toBe('B');
    expect(s.state.awaiting.kind).toBe('none');
  });

  it('does not ask for a batter when the wicket falls on the final ball of the innings', () => {
    const s = new Scorer(openSetup({ oversPerInnings: 1 }));
    startA(s).push(...repeat(5, dot), bowled('a1'));
    expect(s.inn.completed).toBe(true);
    expect(s.state.awaiting.kind).toBe('startInnings');
  });
});

describe('open squads: retirements', () => {
  it('retired hurt can return later; retired out is a wicket', () => {
    const s = startA(new Scorer(openSetup({ playersPerSide: 5 })));
    s.push(runs(2), { type: 'NON_DELIVERY_DISMISSAL', batterId: 'a1', how: 'retiredHurt' });
    expect(s.state.awaiting).toEqual({ kind: 'newBatter', end: 'striker' });
    expect(s.inn.wickets).toBe(0);
    expect(availableBatters(s.state, s.inn)).toEqual(['a1']);
    s.batter('a3');
    s.push({ type: 'NON_DELIVERY_DISMISSAL', batterId: 'a3', how: 'retiredOut' });
    expect(s.inn.wickets).toBe(1);
    s.batter('a1'); // returns
    expect(s.inn.batters.find(b => b.playerId === 'a1')).toMatchObject({ runs: 2, retiredHurt: false });
  });
});

describe('open squads: bowlers', () => {
  it('asks for the next bowler; a new bowler can join; no consecutive overs by default', () => {
    const s = startA(new Scorer(openSetup()));
    s.push(...repeat(6, dot));
    expect(s.state.awaiting.kind).toBe('newBowler');
    expect(bowlerEligibility(s.state, s.inn).find(b => b.playerId === 'b1')).toMatchObject({ eligible: false });
    expect(() => s.bowler('b1')).toThrow(/previous over/);
    expect(() => s.bowler('a1')).toThrow(/batting for the other side/);
    s.bowler('b2');
    expect(squadOf(s.state, 'B').playerIds).toEqual(['b1', 'b2']);
  });

  it('consecutive overs can be allowed by a custom rule', () => {
    const s = startA(new Scorer(openSetup({ consecutiveOvers: true })));
    s.push(...repeat(6, dot)).bowler('b1');
    expect(s.inn.currentBowlerId).toBe('b1');
  });

  it('enforces the per-bowler over limit', () => {
    const s = startA(new Scorer(openSetup({ oversPerInnings: 3, maxOversPerBowler: 1, consecutiveOvers: true })));
    s.push(...repeat(6, dot));
    expect(() => s.bowler('b1')).toThrow(/Quota/);
  });

  it('a bowler injured mid-over is replaced, by a new player if needed', () => {
    const s = startA(new Scorer(openSetup()));
    s.push(dot(), dot(), { type: 'SET_BOWLER', bowlerId: 'b7', midOver: true }, dot(), dot(), dot(), dot());
    expect(s.inn.overs[0].bowlerIds).toEqual(['b1', 'b7']);
    expect(s.inn.bowlers.find(b => b.playerId === 'b7')?.legalBalls).toBe(4);
    // the bowler who finished the over cannot start the next one
    expect(() => s.bowler('b7')).toThrow(/previous over/);
    s.bowler('b1');
  });
});

describe('open squads: second innings and undo', () => {
  it('fielders from the first innings can bat in the second, and new players can join', () => {
    const s = new Scorer(openSetup({ oversPerInnings: 1 }));
    startA(s).push(...repeat(6, dot));
    s.start('B', 'b1', 'b9', 'a1');
    expect(squadOf(s.state, 'B').playerIds).toEqual(['b1', 'b9']);
    expect(s.inn.target).toBe(1);
  });

  it('replaying without a selection removes the player who joined through it', () => {
    const s = startA(new Scorer(openSetup()));
    s.push(bowled('a1')).batter('a3');
    const withoutSelection = replay(s.setup, s.events.slice(0, -1));
    expect(squadOf(withoutSelection, 'A').playerIds).toEqual(['a1', 'a2']);
    expect(withoutSelection.awaiting).toEqual({ kind: 'newBatter', end: 'striker' });
  });

  it('groups a ball with the selections it prompted', () => {
    const ev: MatchEvent[] = [
      { type: 'START_INNINGS', battingTeamId: 'A', strikerId: 'a1', nonStrikerId: 'a2', bowlerId: 'b1' },
      dot(),
      bowled('a1'),
      { type: 'NEW_BATTER', batterId: 'a3' },
      { type: 'SET_BOWLER', bowlerId: 'b2' },
    ];
    expect(undoGroupSize(ev)).toBe(3);
    expect(undoGroupSize(ev.slice(0, 3))).toBe(1);
    expect(undoGroupSize(ev.slice(0, 2))).toBe(1);
    expect(undoGroupSize(ev.slice(0, 1))).toBe(1);
    expect(undoGroupSize([...ev.slice(0, 2), { type: 'SET_BOWLER', bowlerId: 'b3', midOver: true }])).toBe(1);
    expect(isPromptedSelection({ type: 'SET_BOWLER', bowlerId: 'x', midOver: true })).toBe(false);
  });

  it('maps and lists the players an event names', () => {
    const e: MatchEvent = del({ wicket: { type: 'caught', batterOutId: 'a1', fielderId: 'new:f' } });
    expect(eventPlayerIds(e)).toEqual(['a1', 'new:f']);
    const mapped = mapEventPlayers(e, id => (id === 'new:f' ? 'p_9' : id));
    expect(eventPlayerIds(mapped)).toEqual(['a1', 'p_9']);
  });
});

describe('single-batter street rules', () => {
  const single = () => openSetup({ singleBatter: true, playersPerSide: 3 });

  it('one batter bats alone, always on strike, and every player bats before all out', () => {
    const s = new Scorer(single());
    expect(() => s.start('A', 'a1', 'a2', 'b1')).toThrow(/one batter/);
    s.start('A', 'a1', null, 'b1');
    expect(s.inn.maxWickets).toBe(3);
    s.push(runs(1));
    expect(s.inn.strikerId).toBe('a1'); // odd runs do not change the strike
    s.push(...repeat(5, dot)).bowler('b2');
    expect(s.inn.strikerId).toBe('a1'); // nor does the end of an over
    s.push(bowled('a1'));
    expect(s.state.awaiting).toEqual({ kind: 'newBatter', end: 'striker' });
    s.batter('a2');
    expect(s.inn.nonStrikerId).toBeNull();
    expect(s.inn.partnerships[s.inn.partnerships.length - 1]).toMatchObject({ batter1Id: 'a2', batter2Id: null });
    s.push(bowled('a2')).batter('a3').push(bowled('a3'));
    expect(s.inn.completed).toBe(true);
    expect(s.inn.endReason).toBe('allOut');
  });
});

describe('statistics with open squads', () => {
  it('only players who appeared get a match record, including a new catcher', () => {
    const s = startA(new Scorer(openSetup()));
    s.push(del({ wicket: { type: 'caught', batterOutId: 'a1', fielderId: 'b5' } }));
    const stats = playerMatchStats(s.state);
    expect(stats.map(p => p.playerId).sort()).toEqual(['a1', 'a2', 'b1', 'b5']);
    expect(stats.find(p => p.playerId === 'b5')).toMatchObject({ teamId: 'B', catches: 1 });
  });
});
