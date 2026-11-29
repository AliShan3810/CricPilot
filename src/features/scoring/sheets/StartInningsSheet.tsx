import React, { forwardRef, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppBottomSheet, type SheetRef } from '../../../components/AppBottomSheet';
import { AppText } from '../../../components/AppText';
import { Button } from '../../../components/Button';
import { SegmentedControl } from '../../../components/Controls';
import { Icon } from '../../../components/Icon';
import { Avatar } from '../../../components/PlayerCard';
import { PressableScale } from '../../../components/PressableScale';
import { squadOf } from '../../../core/engine/engine';
import type { MatchEvent, MatchState } from '../../../core/engine/types';
import type { RosterPlayer, Team } from '../../../data/models';
import type { NewPlayerRef } from '../../../services/matchService';
import { radius, spacing, useTheme, withAlpha } from '../../../theme';
import { PlayerPicker } from '../PlayerPicker';
import { choiceToRef, openerPicker, roomLeft, type PickerModel, type PlayerChoice } from '../playerOptions';

type Slot = 'striker' | 'nonStriker' | 'bowler';

interface Props {
  state: MatchState;
  teams: Record<string, Team>;
  names: Record<string, string>;
  rosters: Record<string, RosterPlayer[]>;
  busy?: boolean;
  onSubmit: (e: MatchEvent, newPlayers: NewPlayerRef[]) => void;
}

const SLOT_LABELS: Record<Slot, string> = { striker: 'Striker', nonStriker: 'Non-striker', bowler: 'Opening bowler' };

/**
 * Start an innings with just the openers and the opening bowler. Each can be a player already in
 * the match, a saved team player, or a new name; nobody else needs to be registered first.
 */
export const StartInningsSheet = forwardRef<SheetRef, Props>(function StartInningsSheetImpl({ state, teams, names, rosters, busy, onSubmit }, ref) {
  const { colors } = useTheme();
  const aw = state.awaiting.kind === 'startInnings' ? state.awaiting : null;
  const options = aw?.battingTeamOptions ?? [];
  const single = !!state.setup.rules.singleBatter;
  const slots: Slot[] = single ? ['striker', 'bowler'] : ['striker', 'nonStriker', 'bowler'];
  const [batting, setBatting] = useState<string | null>(options[0] ?? null);
  const [picks, setPicks] = useState<Partial<Record<Slot, PlayerChoice>>>({});
  const [active, setActive] = useState<Slot>('striker');

  const resetPicks = () => {
    setPicks({});
    setActive('striker');
  };
  useEffect(() => {
    setBatting(options[0] ?? null);
    resetPicks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.join(','), state.innings.length]);

  const bowlingId = batting ? (batting === state.setup.teamA.id ? state.setup.teamB.id : state.setup.teamA.id) : null;
  const teamFor = (slot: Slot) => (slot === 'bowler' ? bowlingId : batting);

  const model = useMemo<PickerModel | null>(() => {
    const teamId = teamFor(active);
    if (!teamId) {
      return null;
    }
    const others = slots.filter(s => s !== active && teamFor(s) === teamId);
    const taken = others.map(s => picks[s]).filter((c): c is PlayerChoice => c?.kind === 'existing').map(c => (c as { id: string }).id);
    const base = openerPicker(state, teamId, rosters[teamId] ?? [], names, taken);
    // players who would join the team through the other slots use up room in the squad
    const squad = squadOf(state, teamId).playerIds;
    const joining = others.filter(s => {
      const c = picks[s];
      return c && (c.kind === 'new' || !squad.includes(c.id));
    }).length;
    if (state.setup.squadMode === 'open' && roomLeft(state, teamId, joining) === 0) {
      return {
        ...base,
        canCreate: false,
        createBlocked: `${teams[teamId]?.name ?? 'This team'} has no room for more players.`,
        options: base.options.map(o => (o.section === 'match' ? o : { ...o, disabled: true, subtitle: 'Team is full' })),
      };
    }
    return base;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, batting, picks, state, rosters, names]);

  if (!aw || !batting || !bowlingId) {
    return (
      <AppBottomSheet ref={ref} title="Start innings" required>
        <View />
      </AppBottomSheet>
    );
  }

  const last = state.innings[state.innings.length - 1];
  const title = aw.reason === 'superOver' ? 'Super over' : aw.reason === 'first' ? 'Start the match' : 'Innings break';
  let subtitle = single ? 'Choose the batter and the opening bowler.' : 'Choose the opening batters and bowler.';
  if (aw.reason !== 'first' && last) {
    const target = state.setup.rules.inningsPerSide === 1 || aw.reason === 'superOver' ? last.runs + 1 : null;
    subtitle = `${teams[last.battingTeamId]?.name} ${last.runs}/${last.wickets}.${target ? ` ${teams[batting]?.name} need ${target} to win.` : ''}`;
  }

  const label = (c: PlayerChoice | undefined) => (c ? (c.kind === 'new' ? c.name : names[c.id] ?? 'Player') : null);
  const choose = (choice: PlayerChoice) => {
    const next = { ...picks, [active]: choice };
    setPicks(next);
    const empty = slots.find(s => !next[s]);
    if (empty) {
      setActive(empty);
    }
  };
  const ready = slots.every(s => picks[s]);
  const submit = () => {
    const newPlayers: NewPlayerRef[] = [];
    const resolve = (slot: Slot, i: number) => {
      const r = choiceToRef(picks[slot]!, teamFor(slot)!, `new:${i}`, slot === 'bowler' ? 'bowler' : 'batter');
      if (r.newPlayer) {
        newPlayers.push(r.newPlayer);
      }
      return r.id;
    };
    const strikerId = resolve('striker', 0);
    const nonStrikerId = single ? null : resolve('nonStriker', 1);
    const bowlerId = resolve('bowler', 2);
    onSubmit({ type: 'START_INNINGS', battingTeamId: batting, strikerId, nonStrikerId, bowlerId }, newPlayers);
  };

  return (
    <AppBottomSheet ref={ref} title={title} subtitle={subtitle} required snapPoints={['90%']} testID="sheet-start-innings">
      {options.length > 1 ? (
        <>
          <AppText variant="overline" tone="secondary">
            {aw.reason === 'next' ? 'Follow-on decision: who bats?' : 'Batting side'}
          </AppText>
          <SegmentedControl
            value={batting}
            onChange={v => {
              setBatting(v);
              resetPicks();
            }}
            options={options.map(o => ({ value: o, label: teams[o]?.name ?? o }))}
          />
        </>
      ) : null}

      <View style={styles.slots}>
        {slots.map(s => {
          const team = teams[teamFor(s) ?? ''];
          const name = label(picks[s]);
          const on = active === s;
          return (
            <PressableScale
              key={s}
              testID={`slot-${s}`}
              onPress={() => setActive(s)}
              hapticKind="select"
              accessibilityLabel={`${SLOT_LABELS[s]}: ${name ?? 'not chosen'}`}
              accessibilityState={{ selected: on }}
              style={[styles.slot, { backgroundColor: on ? withAlpha(colors.primary, 0.14) : colors.surface, borderColor: on ? colors.primary : colors.border }]}>
              {name ? <Avatar name={name} color={team?.color ?? colors.primary} size={36} /> : <View style={[styles.empty, { borderColor: colors.border }]}><Icon name="plus" size={16} color={colors.textMuted} /></View>}
              <AppText variant="caption" tone={on ? 'accent' : 'secondary'} numberOfLines={1}>
                {SLOT_LABELS[s]}
              </AppText>
              <AppText variant="label" numberOfLines={1}>
                {name ?? 'Choose'}
              </AppText>
              {picks[s]?.kind === 'new' ? (
                <AppText variant="caption" tone="muted">
                  New
                </AppText>
              ) : null}
            </PressableScale>
          );
        })}
      </View>

      {model ? (
        <PlayerPicker
          key={`${batting}-${active}`}
          model={model}
          color={teams[model.teamId]?.color ?? colors.primary}
          selectedId={picks[active]?.kind === 'existing' ? (picks[active] as { id: string }).id : null}
          onPick={choose}
          hint={`${teams[model.teamId]?.name} · choose the ${SLOT_LABELS[active].toLowerCase()}`}
          testID="opener-picker"
        />
      ) : null}

      <Button label="Start innings" size="lg" disabled={!ready || busy} loading={busy} testID="start-innings-confirm" onPress={submit} style={styles.btn} />
    </AppBottomSheet>
  );
});

const styles = StyleSheet.create({
  slots: { flexDirection: 'row', gap: spacing.xs },
  slot: { flex: 1, alignItems: 'center', gap: 2, paddingVertical: spacing.sm, paddingHorizontal: 4, borderRadius: radius.md, borderWidth: 1.5, minHeight: 96 },
  empty: { width: 36, height: 36, borderRadius: 18, borderWidth: 1.5, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center' },
  btn: { marginTop: spacing.sm },
});
