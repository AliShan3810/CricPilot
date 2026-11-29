import React, { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { BottomSheetTextInput } from '@gorhom/bottom-sheet';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { AppText } from '../../components/AppText';
import { Icon } from '../../components/Icon';
import { Avatar } from '../../components/PlayerCard';
import { PressableScale } from '../../components/PressableScale';
import { cleanName } from '../../core/utils/validation';
import { useMotion } from '../../stores/settingsStore';
import { MAX_FONT_SCALE, fonts, radius, spacing, useTheme, withAlpha } from '../../theme';
import { SECTION_TITLES, exactMatches, filterOptions, type PickerModel, type PickerOption, type PickerSection, type PlayerChoice } from './playerOptions';

interface Props {
  model: PickerModel;
  color: string;
  onPick: (choice: PlayerChoice) => void;
  /** highlighted option (for slot pickers such as the openers) */
  selectedId?: string | null;
  /** focus the name field straight away (used when nobody can be chosen from a list) */
  autoFocus?: boolean;
  placeholder?: string;
  /** shown above the list, e.g. "Choose the striker" */
  hint?: string;
  testID?: string;
  disabled?: boolean;
}

const SECTIONS: PickerSection[] = ['match', 'recent', 'team'];
const MIN_NAME = 2;

/**
 * Search existing players or add a new one by name, in one field. Typing filters the list; if
 * the name is new, "Add" creates the player (saved to the team when the choice is recorded).
 * Same-named players are allowed: the scorer can pick the existing one or add another.
 */
export function PlayerPicker({ model, color, onPick, selectedId, autoFocus, placeholder, hint, testID = 'picker', disabled }: Props) {
  const { colors } = useTheme();
  const m = useMotion();
  // uncontrolled input: no per-keystroke round trip, so fast typing never drops characters in a sheet
  const [query, setQuery] = useState('');
  const [inputKey, setInputKey] = useState(0);
  const name = cleanName(query);
  const shown = useMemo(() => filterOptions(model.options, query), [model.options, query]);
  const exact = exactMatches(model.options, query);
  const canAdd = model.canCreate && name.length >= MIN_NAME;
  const focus = autoFocus ?? model.options.filter(o => !o.disabled).length === 0;

  const reset = () => {
    setQuery('');
    setInputKey(k => k + 1);
  };
  const pick = (choice: PlayerChoice) => {
    if (disabled) {
      return;
    }
    onPick(choice);
    reset();
  };
  const submitTyped = () => {
    // Enter: a single exact match is the player they mean (avoids duplicates); otherwise add the new name
    const enabledExact = exact.filter(o => !o.disabled);
    if (enabledExact.length === 1) {
      pick({ kind: 'existing', id: enabledExact[0].id });
    } else if (canAdd && exact.length === 0) {
      pick({ kind: 'new', name });
    }
  };

  const entering = m === 'off' ? undefined : FadeInDown.duration(m === 'reduced' ? 120 : 220);

  return (
    <View style={styles.gap} testID={testID}>
      {hint ? (
        <AppText variant="overline" tone="secondary">
          {hint}
        </AppText>
      ) : null}
      <View style={[styles.inputWrap, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Icon name="search" size={18} color={colors.textMuted} />
        <BottomSheetTextInput
          key={inputKey}
          defaultValue=""
          onChangeText={setQuery}
          onSubmitEditing={submitTyped}
          autoFocus={focus}
          autoCorrect={false}
          spellCheck={false}
          autoCapitalize="words"
          returnKeyType={canAdd ? 'done' : 'search'}
          placeholder={placeholder ?? (model.canCreate ? 'Search or type a new name' : 'Search players')}
          placeholderTextColor={colors.textMuted}
          maxFontSizeMultiplier={MAX_FONT_SCALE}
          maxLength={40}
          accessibilityLabel={model.canCreate ? 'Search players or type a new player name' : 'Search players'}
          testID={`${testID}-input`}
          style={[styles.input, { color: colors.text }]}
        />
        {query ? (
          <PressableScale onPress={reset} accessibilityLabel="Clear" hapticKind="select" hitSlop={10} style={styles.clear}>
            <Icon name="close" size={16} color={colors.textMuted} />
          </PressableScale>
        ) : null}
      </View>

      {canAdd ? (
        <Animated.View entering={m === 'off' ? undefined : FadeIn.duration(150)}>
          <PressableScale
            testID={`${testID}-add`}
            onPress={() => pick({ kind: 'new', name })}
            disabled={disabled}
            hapticKind="success"
            accessibilityLabel={exact.length ? `Add another player named ${name}` : `Add ${name} as a new player`}
            style={[styles.addRow, { backgroundColor: withAlpha(colors.primary, 0.14), borderColor: colors.primary }]}>
            <View style={[styles.addIcon, { backgroundColor: colors.primary }]}>
              <Icon name="plus" size={18} color={colors.onPrimary} />
            </View>
            <View style={styles.flex}>
              <AppText variant="bodyStrong" numberOfLines={1}>
                {exact.length ? `Add another “${name}”` : `Add “${name}”`}
              </AppText>
              <AppText variant="caption" tone="secondary" numberOfLines={1}>
                {exact.length ? 'A different player with the same name' : 'New player · saved to the team'}
              </AppText>
            </View>
            <Icon name="check" size={20} color={colors.primary} />
          </PressableScale>
        </Animated.View>
      ) : null}

      {!model.canCreate && model.createBlocked ? (
        <View style={[styles.note, { backgroundColor: withAlpha(colors.gold, 0.12) }]}>
          <Icon name="info" size={16} color={colors.gold} />
          <AppText variant="caption" tone="secondary" style={styles.flex}>
            {model.createBlocked}
          </AppText>
        </View>
      ) : null}

      {SECTIONS.map(section => {
        const rows = shown.filter(o => o.section === section);
        if (rows.length === 0) {
          return null;
        }
        return (
          <View key={section} style={styles.gapSm}>
            <AppText variant="overline" tone="muted">
              {SECTION_TITLES[section]}
            </AppText>
            {rows.map((o, i) => (
              <Animated.View key={o.id} entering={i < 8 ? entering?.delay(i * 20) : undefined}>
                <PlayerRow option={o} color={color} selected={selectedId === o.id} disabled={disabled || o.disabled} onPress={() => pick({ kind: 'existing', id: o.id })} />
              </Animated.View>
            ))}
          </View>
        );
      })}

      {shown.length === 0 && model.options.length > 0 && !canAdd ? (
        <AppText variant="body" tone="secondary">
          No player matches “{name}”.
        </AppText>
      ) : null}
      {model.options.length === 0 && model.canCreate && !name ? (
        <AppText variant="body" tone="secondary">
          No players yet. Type a name to add one.
        </AppText>
      ) : null}
    </View>
  );
}

function PlayerRow({ option, color, selected, disabled, onPress }: { option: PickerOption; color: string; selected: boolean; disabled?: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      testID={`pick-${option.name}`}
      onPress={onPress}
      disabled={disabled}
      scaleTo={0.98}
      hapticKind="select"
      accessibilityLabel={`${option.name}, ${option.subtitle}`}
      accessibilityState={{ selected, disabled: !!disabled }}
      style={[
        styles.row,
        disabled ? styles.dim : null,
        { backgroundColor: selected ? colors.surfaceHigh : colors.surface, borderColor: selected ? colors.primary : colors.border },
      ]}>
      <Avatar name={option.name} color={color} size={38} />
      <View style={styles.flex}>
        <AppText variant="bodyStrong" numberOfLines={1}>
          {option.name}
        </AppText>
        <AppText variant="caption" tone="secondary" numberOfLines={1}>
          {option.subtitle}
        </AppText>
      </View>
      {selected ? <Icon name="check" size={20} color={colors.primary} /> : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  dim: { opacity: 0.5 },
  gap: { gap: spacing.sm },
  gapSm: { gap: 6 },
  inputWrap: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, height: 52, borderRadius: radius.md, borderWidth: 1, paddingHorizontal: spacing.sm },
  input: { flex: 1, height: 50, fontFamily: fonts.semibold, fontSize: 16 },
  clear: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 56, paddingHorizontal: spacing.sm, borderRadius: radius.md, borderWidth: 1.5 },
  addIcon: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  note: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, padding: spacing.sm, borderRadius: radius.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 56, paddingHorizontal: spacing.sm, paddingVertical: 6, borderRadius: radius.md, borderWidth: 1 },
});
