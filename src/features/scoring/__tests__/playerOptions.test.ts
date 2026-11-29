import { replay } from '../../../core/engine/engine';
import { presetRules } from '../../../core/engine/rules';
import type { MatchEvent, MatchSetup } from '../../../core/engine/types';
import type { RosterPlayer } from '../../../data/models';
import { batterPicker, bowlerPicker, choiceToRef, exactMatches, fielderPicker, filterOptions, openerPicker, roomLeft } from '../playerOptions';

const setup = (playersPerSide = 4): MatchSetup => ({
  rules: { ...presetRules('CUSTOM'), oversPerInnings: 2, maxOversPerBowler: null, playersPerSide },
  teamA: { id: 'A', name: 'Alpha', shortName: 'ALP', playerIds: [] },
  teamB: { id: 'B', name: 'Bravo', shortName: 'BRV', playerIds: [] },
  squadMode: 'open',
});

const rp = (id: string, name: string, matches = 0, teamId = 'A'): RosterPlayer => ({
  id,
  name,
  teamId,
  role: 'allRounder',
  battingStyle: 'right',
  bowlingStyle: null,
  jerseyNumber: null,
  createdAt: 0,
  matches,
  lastPlayedAt: matches ? 1 : null,
});

const names = { a1: 'Ali', a2: 'Bilal', a3: 'Chand', b1: 'Danish', b2: 'Ehsan', r1: 'Rizwan', r2: 'Saad' };
const start: MatchEvent = { type: 'START_INNINGS', battingTeamId: 'A', strikerId: 'a1', nonStrikerId: 'a2', bowlerId: 'b1' };
const bowled = (id: string): MatchEvent => ({ type: 'DELIVERY', kind: 'legal', batRuns: 0, byes: 0, legByes: 0, wideRuns: 0, boundary: null, wicket: { type: 'bowled', batterOutId: id } });

describe('player pickers', () => {
  it('next batter: waiting batters first, then recent and other team players, plus quick add', () => {
    const state = replay(setup(), [start, bowled('a1')]);
    const inn = state.innings[0];
    const roster = [rp('a1', 'Ali', 3), rp('r1', 'Rizwan', 2), rp('r2', 'Saad', 0)];
    const m = batterPicker(state, inn, roster, names);
    // a1 is out and a2 is batting: neither is offered
    expect(m.options.map(o => [o.id, o.section])).toEqual([
      ['r1', 'recent'],
      ['r2', 'team'],
    ]);
    expect(m.canCreate).toBe(true);
    expect(m.squadText).toBe('2 of 4 players');
  });

  it('offers a retired-hurt batter to return', () => {
    const state = replay(setup(), [start, { type: 'NON_DELIVERY_DISMISSAL', batterId: 'a1', how: 'retiredHurt' }]);
    const m = batterPicker(state, state.innings[0], [], names);
    expect(m.options[0]).toMatchObject({ id: 'a1', section: 'match', disabled: false });
    expect(m.options[0].subtitle).toMatch(/Retired hurt/);
  });

  it('a full squad blocks new names and team players who have not played', () => {
    const state = replay(setup(3), [start, bowled('a1'), { type: 'NEW_BATTER', batterId: 'a3' }, { type: 'NON_DELIVERY_DISMISSAL', batterId: 'a3', how: 'retiredHurt' }]);
    const m = batterPicker(state, state.innings[0], [rp('r1', 'Rizwan', 1)], names);
    expect(m.canCreate).toBe(false);
    expect(m.createBlocked).toMatch(/already has 3 players/);
    expect(m.options.find(o => o.id === 'r1')).toMatchObject({ disabled: true });
    expect(m.options.find(o => o.id === 'a3')).toMatchObject({ disabled: false });
  });

  it('next bowler: the previous over’s bowler is shown but disabled, eligible bowlers first', () => {
    const dots: MatchEvent[] = Array.from({ length: 6 }, () => ({ type: 'DELIVERY', kind: 'legal', batRuns: 0, byes: 0, legByes: 0, wideRuns: 0, boundary: null, wicket: null }));
    const state = replay(setup(), [start, ...dots]);
    const m = bowlerPicker(state, state.innings[0], [rp('b2', 'Ehsan', 1, 'B')], names);
    expect(m.options[0]).toMatchObject({ id: 'b1', disabled: true, subtitle: 'Bowled the previous over' });
    expect(m.options.find(o => o.id === 'b2')).toMatchObject({ disabled: false, section: 'recent' });
  });

  it('fielders and openers', () => {
    const state = replay(setup(), [start]);
    expect(fielderPicker(state, state.innings[0], [], names).options.map(o => o.subtitle)).toEqual(['Bowler']);
    const fresh = replay(setup(), []);
    const o = openerPicker(fresh, 'A', [rp('a1', 'Ali', 1)], names, ['a1']);
    expect(o.options[0]).toMatchObject({ id: 'a1', section: 'recent', disabled: true, subtitle: 'Already chosen' });
    expect(roomLeft(fresh, 'A', 1)).toBe(3);
  });

  it('search, exact matches and new-player references', () => {
    const opts = [
      { id: '1', name: 'Ali Raza', subtitle: '', disabled: false, section: 'match' as const },
      { id: '2', name: 'ali', subtitle: '', disabled: false, section: 'team' as const },
    ];
    expect(filterOptions(opts, '  ALI ').map(o => o.id)).toEqual(['1', '2']);
    expect(exactMatches(opts, 'Ali').map(o => o.id)).toEqual(['2']);
    expect(choiceToRef({ kind: 'existing', id: 'p1' }, 'A', 'new:x')).toEqual({ id: 'p1', newPlayer: null });
    expect(choiceToRef({ kind: 'new', name: '  Zain   Ali ' }, 'A', 'new:x', 'batter')).toEqual({
      id: 'new:x',
      newPlayer: { ref: 'new:x', teamId: 'A', name: 'Zain Ali', role: 'batter' },
    });
  });
});
