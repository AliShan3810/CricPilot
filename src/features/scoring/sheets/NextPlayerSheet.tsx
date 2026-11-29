import React, { forwardRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppBottomSheet, type SheetRef } from '../../../components/AppBottomSheet';
import { AppText } from '../../../components/AppText';
import { Button } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import { radius, spacing, useTheme, withAlpha } from '../../../theme';
import { PlayerPicker } from '../PlayerPicker';
import type { PickerModel, PlayerChoice } from '../playerOptions';

interface Props {
  title: string;
  subtitle?: string;
  /** e.g. "Babar Khan b Danish 0 (2)": what just happened, so the scorer has context */
  context?: string;
  model: PickerModel | null;
  color: string;
  busy: boolean;
  onPick: (choice: PlayerChoice) => void;
  /** undo the ball that prompted this choice (the sheet covers the keypad) */
  onUndo?: () => void;
  /** optional extra action, e.g. "No more batters: end the innings" */
  secondary?: { label: string; onPress: () => void; testID?: string };
  testID: string;
}

/**
 * Required choice after a wicket or at the end of an over. The scorer picks a player already
 * in the match, a saved team player, or types a new name; the match then continues on the same
 * screen. Scoring keys are locked until the choice is made.
 */
export const NextPlayerSheet = forwardRef<SheetRef, Props>(function NextPlayerSheetImpl({ title, subtitle, context, model, color, busy, onPick, onUndo, secondary, testID }, ref) {
  const { colors } = useTheme();
  return (
    <AppBottomSheet ref={ref} title={title} subtitle={subtitle} required snapPoints={['82%']} testID={testID}>
      {context ? (
        <View style={[styles.context, { backgroundColor: withAlpha(colors.danger, 0.12), borderColor: withAlpha(colors.danger, 0.4) }]}>
          <AppText variant="label" numberOfLines={2}>
            {context}
          </AppText>
        </View>
      ) : null}
      {model ? (
        <>
          <View style={styles.meta}>
            <Icon name="users" size={14} color={colors.textMuted} />
            <AppText variant="caption" tone="muted">
              {model.squadText}
            </AppText>
          </View>
          <PlayerPicker model={model} color={color} onPick={onPick} disabled={busy} testID={`${testID}-picker`} />
        </>
      ) : null}
      <View style={styles.actions}>
        {onUndo ? <Button label="Undo last ball" variant="ghost" onPress={onUndo} disabled={busy} testID={`${testID}-undo`} icon={<Icon name="undo" size={16} color={colors.primary} />} /> : null}
        {secondary ? <Button label={secondary.label} variant="ghost" onPress={secondary.onPress} disabled={busy} testID={secondary.testID} /> : null}
      </View>
    </AppBottomSheet>
  );
});

const styles = StyleSheet.create({
  context: { padding: spacing.sm, borderRadius: radius.md, borderWidth: 1 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.xs, marginTop: spacing.xs },
});
