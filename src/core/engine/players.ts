import type { MatchEvent } from './types';

/**
 * Helpers for the players an event names. Used by the match service to register players who
 * join during play and to resolve "new player" placeholders, and by undo/redo to group a ball
 * with the player selections it prompted.
 */

/** Every player id an event refers to. */
export function eventPlayerIds(e: MatchEvent): string[] {
  switch (e.type) {
    case 'START_INNINGS':
      return [e.strikerId, e.nonStrikerId, e.bowlerId].filter((x): x is string => !!x);
    case 'DELIVERY':
      return e.wicket ? [e.wicket.batterOutId, e.wicket.fielderId].filter((x): x is string => !!x) : [];
    case 'SET_BOWLER':
      return [e.bowlerId];
    case 'NEW_BATTER':
      return [e.batterId];
    case 'NON_DELIVERY_DISMISSAL':
      return [e.batterId];
    default:
      return [];
  }
}

/** Returns a copy of the event with every player id passed through `f`. */
export function mapEventPlayers(e: MatchEvent, f: (id: string) => string): MatchEvent {
  switch (e.type) {
    case 'START_INNINGS':
      return { ...e, strikerId: f(e.strikerId), nonStrikerId: e.nonStrikerId === null ? null : f(e.nonStrikerId), bowlerId: f(e.bowlerId) };
    case 'DELIVERY':
      return e.wicket
        ? { ...e, wicket: { ...e.wicket, batterOutId: f(e.wicket.batterOutId), fielderId: e.wicket.fielderId ? f(e.wicket.fielderId) : e.wicket.fielderId } }
        : e;
    case 'SET_BOWLER':
      return { ...e, bowlerId: f(e.bowlerId) };
    case 'NEW_BATTER':
      return { ...e, batterId: f(e.batterId) };
    case 'NON_DELIVERY_DISMISSAL':
      return { ...e, batterId: f(e.batterId) };
    default:
      return e;
  }
}

/**
 * A selection the engine asked for after a ball (next batter, or the bowler of a new over).
 * Undo removes these together with the ball that prompted them, so one tap of Undo always
 * takes the scorer back to before the last ball. A mid-over bowler change is a deliberate
 * action of its own and is not grouped.
 */
export type SelectionEvent = Extract<MatchEvent, { type: 'NEW_BATTER' }> | Extract<MatchEvent, { type: 'SET_BOWLER' }>;

export function isPromptedSelection(e: MatchEvent): e is SelectionEvent {
  return e.type === 'NEW_BATTER' || (e.type === 'SET_BOWLER' && !e.midOver);
}

/** How many trailing events one "undo last ball" removes from the active log. */
export function undoGroupSize(events: readonly MatchEvent[]): number {
  let n = 0;
  let i = events.length - 1;
  while (i >= 0 && isPromptedSelection(events[i])) {
    n++;
    i--;
  }
  // the ball (or dismissal) that prompted the selections; never an innings start
  if (i >= 0 && (n === 0 || events[i].type !== 'START_INNINGS')) {
    n++;
  }
  return Math.max(1, Math.min(n, events.length));
}

/** Placeholder ids used for players created in the same write as the event that names them. */
export const NEW_PLAYER_PREFIX = 'new:';

export function isNewPlayerRef(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith(NEW_PLAYER_PREFIX);
}
