import React, { forwardRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppBottomSheet, type SheetRef } from '../../../components/AppBottomSheet';
import { AppText } from '../../../components/AppText';
import { Button } from '../../../components/Button';
import { FormField, SegmentedControl } from '../../../components/Controls';
import { Icon } from '../../../components/Icon';
import { Avatar } from '../../../components/PlayerCard';
import { PressableScale } from '../../../components/PressableScale';
import { isOpenSquad, squadLimit, squadOf } from '../../../core/engine/engine';
import type { MatchState } from '../../../core/engine/types';
import type { Team } from '../../../data/models';
import { radius, spacing, useTheme } from '../../../theme';

interface Props {
  state: MatchState;
  teams: Record<string, Team>;
  names: Record<string, string>;
  busy: boolean;
  onRename: (playerId: string, name: string) => Promise<boolean>;
}

/** What a player has done so far in the match, for the squad list. */
export function playerRole(state: MatchState, playerId: string): string {
  const parts: string[] = [];
  for (const inn of state.innings) {
    const b = inn.batters.find(x => x.playerId === playerId);
    if (b) {
      const atCrease = !inn.completed && (inn.strikerId === playerId || inn.nonStrikerId === playerId);
      parts.push(atCrease ? `batting ${b.runs}*` : b.dismissal ? `${b.runs} (out)` : b.retiredHurt ? `${b.runs} retired hurt` : `${b.runs}*`);
    }
    const bw = inn.bowlers.find(x => x.playerId === playerId);
    if (bw) {
      const bpo = state.setup.rules.ballsPerOver;
      parts.push(`${Math.floor(bw.legalBalls / bpo)}.${bw.legalBalls % bpo} ov ${bw.wickets}/${bw.runs}`);
    }
  }
  return parts.length ? parts.join(' · ') : 'Fielding';
}

/**
 * The squads as they stand: everyone who has batted, bowled or fielded so far (plus any players
 * chosen before the match). Names can be corrected here; statistics follow the player, not the name.
 */
export const SquadSheet = forwardRef<SheetRef, Props>(function SquadSheetImpl({ state, teams, names, busy, onRename }, ref) {
  const { colors } = useTheme();
  const [tab, setTab] = useState<string>(state.setup.teamA.id);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const squad = squadOf(state, tab);
  const team = teams[tab];

  const save = async () => {
    if (editing && (await onRename(editing, draft))) {
      setEditing(null);
    }
  };

  return (
    <AppBottomSheet ref={ref} title="Squads" subtitle="Players are added as they bat, bowl or field." snapPoints={['85%']} onDismiss={() => setEditing(null)} testID="sheet-squads">
      <SegmentedControl
        value={tab}
        onChange={v => {
          setTab(v);
          setEditing(null);
        }}
        testIDPrefix="squad-team"
        options={[state.setup.teamA.id, state.setup.teamB.id].map(id => ({ value: id, label: teams[id]?.name ?? id }))}
      />
      <AppText variant="caption" tone="muted">
        {isOpenSquad(state) ? `${squad.playerIds.length} of ${squadLimit(state)} players so far` : `${squad.playerIds.length} players`}
      </AppText>
      {squad.playerIds.length === 0 ? (
        <AppText variant="body" tone="secondary">
          No players yet. They join when they come in to bat, bowl or take a catch.
        </AppText>
      ) : null}
      {squad.playerIds.map((id, i) =>
        editing === id ? (
          <View key={id} style={[styles.edit, { borderColor: colors.primary }]}>
            <FormField inSheet label="Correct the name" defaultValue={names[id]} onChangeText={setDraft} autoFocus maxLength={40} autoCapitalize="words" testID="squad-rename-input" onSubmitEditing={save} />
            <View style={styles.editRow}>
              <Button label="Cancel" variant="ghost" onPress={() => setEditing(null)} />
              <Button label="Save name" onPress={save} loading={busy} testID="squad-rename-save" />
            </View>
            <AppText variant="caption" tone="muted">
              Only the name changes. Runs, wickets and catches stay with this player.
            </AppText>
          </View>
        ) : (
          <PressableScale
            key={id}
            testID={`squad-${names[id]}`}
            onPress={() => {
              setDraft(names[id] ?? '');
              setEditing(id);
            }}
            hapticKind="select"
            accessibilityLabel={`${names[id]}, ${playerRole(state, id)}. Edit name`}
            style={[styles.row, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <AppText variant="caption" tone="muted" style={styles.order}>
              {String(i + 1).padStart(2, '0')}
            </AppText>
            <Avatar name={names[id] ?? '?'} color={team?.color ?? colors.primary} size={36} />
            <View style={styles.flex}>
              <AppText variant="bodyStrong" numberOfLines={1}>
                {names[id] ?? 'Player'}
              </AppText>
              <AppText variant="caption" tone="secondary" numberOfLines={1}>
                {playerRole(state, id)}
              </AppText>
            </View>
            <Icon name="edit" size={16} color={colors.textMuted} />
          </PressableScale>
        ),
      )}
    </AppBottomSheet>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 56, paddingHorizontal: spacing.sm, borderRadius: radius.md, borderWidth: 1 },
  order: { width: 20 },
  edit: { gap: spacing.xs, padding: spacing.sm, borderRadius: radius.md, borderWidth: 1.5 },
  editRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.xs },
});
