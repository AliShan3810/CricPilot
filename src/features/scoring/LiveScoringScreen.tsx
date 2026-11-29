import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppHeader } from '../../components/AppHeader';
import { AppText } from '../../components/AppText';
import type { SheetRef } from '../../components/AppBottomSheet';
import { Button } from '../../components/Button';
import { OptionRow } from '../../components/Controls';
import { AppBottomSheet } from '../../components/AppBottomSheet';
import { ScreenBackground } from '../../components/ScreenBackground';
import { confirmAlert } from '../../components/ConfirmDialog';
import { describeAwaiting } from '../../core/engine/engine';
import { isPromptedSelection } from '../../core/engine/players';
import { DISMISSAL_LABELS } from '../../core/engine/rules';
import type { DeliveryKind, DeliveryPayload, MatchEvent, ShotInfo } from '../../core/engine/types';
import type { Team } from '../../data/models';
import type { NewPlayerRef } from '../../services/matchService';
import { haptic } from '../../services/haptics';
import { toast } from '../../stores/appStore';
import { useScoring } from '../../stores/scoringStore';
import { useMotion, useSettings } from '../../stores/settingsStore';
import type { ScoringEffect } from './effects';
import { images, radius, spacing, useTheme, withAlpha } from '../../theme';
import type { RootScreenProps } from '../../app/navigation/types';
import { CelebrationLayer } from './celebrations/CelebrationLayer';
import { CreasePanel, OverTimeline, Scoreboard } from './Scoreboard';
import { ScoringPad, type PadAction } from './ScoringPad';
import { CorrectionSheet } from './sheets/CorrectionSheet';
import { ExtrasSheet, type ExtraKind } from './sheets/ExtrasSheet';
import { MoreSheet } from './sheets/MoreSheet';
import { NextPlayerSheet } from './sheets/NextPlayerSheet';
import { ShotSheet } from './sheets/ShotSheet';
import { SquadSheet } from './sheets/SquadSheet';
import { batterPicker, bowlerPicker, choiceToRef, type PlayerChoice } from './playerOptions';
import { StartInningsSheet } from './sheets/StartInningsSheet';
import { WicketSheet } from './sheets/WicketSheet';

/**
 * How long to wait before a required sheet (next batter, bowler, innings) appears, so it does not
 * cover the celebration that is playing. The gold prompt button opens it straight away if tapped.
 */
export function promptDelay(effects: ScoringEffect[], motion: 'full' | 'reduced' | 'off'): number {
  if (motion === 'off') {
    return 250;
  }
  const kinds = new Set(effects.map(e => e.kind));
  if (motion === 'reduced') {
    return kinds.has('wicket') || kinds.has('milestone') ? 1200 : 600;
  }
  if (kinds.has('duck')) {
    return 3900;
  }
  if (kinds.has('hatTrick')) {
    return 3400;
  }
  if (kinds.has('milestone')) {
    return 2700;
  }
  if (kinds.has('wicket')) {
    return 1900;
  }
  return 900;
}

const BLANK: DeliveryPayload = { kind: 'legal', batRuns: 0, byes: 0, legByes: 0, wideRuns: 0, boundary: null, wicket: null };

export function LiveScoringScreen({ navigation, route }: RootScreenProps<'LiveScoring'>) {
  const { matchId } = route.params;
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { match, open, record, undo, redo, correct, renamePlayer, busy, error, clearError, effects, loading } = useScoring();
  const recordShots = useSettings(s => s.recordShots);
  const motion = useMotion();

  const startRef = useRef<SheetRef>(null);
  const batterRef = useRef<SheetRef>(null);
  const bowlerRef = useRef<SheetRef>(null);
  const wicketRef = useRef<SheetRef>(null);
  const extrasRef = useRef<SheetRef>(null);
  const moreRef = useRef<SheetRef>(null);
  const correctRef = useRef<SheetRef>(null);
  const shotRef = useRef<SheetRef>(null);
  const superRef = useRef<SheetRef>(null);
  const squadRef = useRef<SheetRef>(null);
  const [extraKind, setExtraKind] = useState<ExtraKind>('wide');
  const [wicketKind, setWicketKind] = useState<DeliveryKind>('legal');
  const [pendingRuns, setPendingRuns] = useState<number | null>(null);

  useEffect(() => {
    open(matchId);
  }, [matchId, open]);

  useEffect(() => {
    if (error) {
      haptic('error');
      toast(error, 'error');
      clearError();
    }
  }, [error, clearError]);

  const ready = match && match.record.id === matchId;
  const state = ready ? match.state : null;
  const inn = state ? state.innings[state.currentInningsIndex] ?? null : null;
  const names = useMemo(() => {
    const out: Record<string, string> = {};
    if (ready) {
      for (const p of Object.values(match.players)) {
        out[p.id] = p.name;
      }
    }
    return out;
  }, [ready, match]);
  const teams = useMemo<Record<string, Team>>(() => (ready ? { [match.teams.a.id]: match.teams.a, [match.teams.b.id]: match.teams.b } : {}), [ready, match]);

  // Present the sheet the engine is waiting for (openers, next batter, next bowler, super over).
  const awaitingKey = state ? `${state.awaiting.kind}-${state.innings.length}-${inn?.wickets ?? 0}-${inn?.legalBalls ?? 0}-${state.eventCount}` : '';
  useEffect(() => {
    if (!state || busy) {
      return;
    }
    const t = setTimeout(() => {
      switch (state.awaiting.kind) {
        case 'startInnings':
          startRef.current?.present();
          break;
        case 'newBatter':
          batterRef.current?.present();
          break;
        case 'newBowler':
          bowlerRef.current?.present();
          break;
        case 'superOverDecision':
          superRef.current?.present();
          break;
      }
    }, state.eventCount === 0 ? 300 : promptDelay(effects.list, motion)); // let the celebration finish before a sheet covers it
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingKey, busy]);

  // A required sheet closes by itself once its choice is no longer needed (after an undo, for example).
  const awaitingKind = state?.awaiting.kind;
  useEffect(() => {
    if (!awaitingKind) {
      return;
    }
    if (awaitingKind !== 'newBatter') {
      batterRef.current?.dismiss();
    }
    if (awaitingKind !== 'newBowler') {
      bowlerRef.current?.dismiss();
    }
    if (awaitingKind !== 'startInnings') {
      startRef.current?.dismiss();
    }
    if (awaitingKind !== 'superOverDecision') {
      superRef.current?.dismiss();
    }
  }, [awaitingKind]);

  // Finished: go to the result screen after the final celebration.
  // Finished: go to the result. It only celebrates (sound, confetti) when the winning ball was
  // just recorded here, not when a completed match is reopened.
  const justFinished = effects.list.some(e => e.kind === 'victory');
  useEffect(() => {
    if (state?.completed) {
      const t = setTimeout(() => navigation.replace('Victory', { matchId, celebrate: justFinished }), justFinished ? 1600 : 300);
      return () => clearTimeout(t);
    }
  }, [state?.completed, matchId, navigation, justFinished]);

  const submit = useCallback(
    async (e: MatchEvent, newPlayers?: NewPlayerRef[]) => {
      return record(e, newPlayers);
    },
    [record],
  );
  const deliver = useCallback((d: DeliveryPayload, newPlayers?: NewPlayerRef[]) => submit({ type: 'DELIVERY', ...d }, newPlayers), [submit]);

  const onPad = (a: PadAction) => {
    if (!state) {
      return;
    }
    if (a.type === 'undo') {
      undo('ball').then(ok => ok && toast('Last ball undone', 'info'));
      return;
    }
    if (a.type === 'redo') {
      redo().then(ok => ok && toast('Redone', 'info'));
      return;
    }
    if (a.type === 'more') {
      moreRef.current?.present();
      return;
    }
    if (state.awaiting.kind !== 'delivery') {
      toast(describeAwaiting(state.awaiting));
      return;
    }
    switch (a.type) {
      case 'runs': {
        if (recordShots && a.runs > 0) {
          setPendingRuns(a.runs);
          shotRef.current?.present();
          return;
        }
        deliver({ ...BLANK, batRuns: a.runs, boundary: a.runs === 4 ? 4 : a.runs === 6 ? 6 : null });
        return;
      }
      case 'wicket':
        setWicketKind('legal');
        wicketRef.current?.present();
        return;
      case 'wide':
      case 'noBall':
      case 'bye':
      case 'legBye':
        setExtraKind(a.type);
        extrasRef.current?.present();
        return;
    }
  };

  const onShot = (shot: ShotInfo | null) => {
    shotRef.current?.dismiss();
    if (pendingRuns === null) {
      return;
    }
    const r = pendingRuns;
    setPendingRuns(null);
    deliver({ ...BLANK, batRuns: r, boundary: r === 4 ? 4 : r === 6 ? 6 : null, shot });
  };

  if (!ready || !state) {
    return (
      <ScreenBackground source={images.scoring}>
        <AppHeader title="Loading match…" />
        <View style={styles.loading}>{loading ? <ActivityIndicator color={colors.primary} /> : null}</View>
      </ScreenBackground>
    );
  }

  const awaiting = state.awaiting;
  const canUndo = match.events.length > 0;
  const canRedo = match.redo.length > 0;
  const prompt =
    awaiting.kind === 'newBatter'
      ? { label: "Who's batting next?", open: () => batterRef.current?.present() }
      : awaiting.kind === 'newBowler'
        ? { label: "Who's bowling next?", open: () => bowlerRef.current?.present() }
        : awaiting.kind === 'startInnings'
          ? { label: state.innings.length === 0 ? 'Choose openers to start' : 'Start next innings', open: () => startRef.current?.present() }
          : awaiting.kind === 'superOverDecision'
            ? { label: 'Scores level: super over?', open: () => superRef.current?.present() }
            : null;

  const rosters = match.rosters;
  const batterModel = inn && awaiting.kind === 'newBatter' ? batterPicker(state, inn, rosters[inn.battingTeamId] ?? [], names) : null;
  const bowlerModel = inn && awaiting.kind === 'newBowler' ? bowlerPicker(state, inn, rosters[inn.bowlingTeamId] ?? [], names) : null;
  const bpo = state.setup.rules.ballsPerOver;

  // what just happened, shown at the top of the "who's next" sheets
  const lastOut = inn?.fallOfWickets[inn.fallOfWickets.length - 1];
  const outBatter = lastOut ? inn?.batters.find(b => b.playerId === lastOut.batterId) : undefined;
  const retired = inn?.batters.find(b => b.retiredHurt && b.playerId !== inn.strikerId && b.playerId !== inn.nonStrikerId);
  const batterContext = outBatter?.dismissal
    ? `${names[outBatter.playerId] ?? 'Batter'} ${DISMISSAL_LABELS[outBatter.dismissal.type]?.toLowerCase() ?? 'out'} for ${outBatter.runs}${outBatter.runs === 0 ? ' (duck)' : ''} · ${inn!.runs}/${inn!.wickets}`
    : retired
      ? `${names[retired.playerId] ?? 'Batter'} retired hurt on ${retired.runs}`
      : undefined;
  const lastOver = inn ? inn.overs[inn.overs.length - 1] : undefined;
  const overNumber = inn ? Math.floor(inn.legalBalls / bpo) + 1 : 1;
  const bowlerContext = lastOver && lastOver.legalBalls === bpo ? `End of over ${lastOver.number + 1}: ${lastOver.runs} run${lastOver.runs === 1 ? '' : 's'}${lastOver.wickets ? `, ${lastOver.wickets} wicket${lastOver.wickets === 1 ? '' : 's'}` : ''}${lastOver.isMaiden ? ' · maiden' : ''}` : undefined;
  const ruleText = [
    state.setup.rules.maxOversPerBowler !== null && !inn?.isSuperOver ? `max ${state.setup.rules.maxOversPerBowler} overs each` : null,
    state.setup.rules.consecutiveOvers ? 'consecutive overs allowed' : 'no consecutive overs',
  ]
    .filter(Boolean)
    .join(' · ');

  const pickBatter = async (c: PlayerChoice) => {
    if (!inn) {
      return;
    }
    const r = choiceToRef(c, inn.battingTeamId, 'new:batter', 'batter');
    if (await submit({ type: 'NEW_BATTER', batterId: r.id }, r.newPlayer ? [r.newPlayer] : [])) {
      haptic('success');
      batterRef.current?.dismiss();
    }
  };
  const pickBowler = async (c: PlayerChoice) => {
    if (!inn) {
      return;
    }
    const r = choiceToRef(c, inn.bowlingTeamId, 'new:bowler', 'bowler');
    if (await submit({ type: 'SET_BOWLER', bowlerId: r.id }, r.newPlayer ? [r.newPlayer] : [])) {
      haptic('success');
      bowlerRef.current?.dismiss();
    }
  };
  const undoFromSheet = () => {
    undo('ball').then(ok => ok && toast('Last ball undone', 'info'));
  };
  const nobodyWaiting = !!batterModel && !batterModel.options.some(o => o.section === 'match' && !o.disabled);
  const endInningsAction = nobodyWaiting
    ? {
        label: 'No one else to bat? End the innings',
        testID: 'sheet-batter-end',
        onPress: () =>
          confirmAlert('End the innings?', 'Use this when no more batters are available. You can undo it.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'End innings', style: 'destructive', onPress: () => submit({ type: 'END_INNINGS', reason: 'noBatters' }) },
          ]),
      }
    : undefined;

  // a batter or bowler choice can be changed until the next ball is bowled
  const lastEvent = match.events[match.events.length - 1]?.event;
  const changeSelection =
    lastEvent && isPromptedSelection(lastEvent) && awaiting.kind === 'delivery'
      ? {
          label: lastEvent.type === 'NEW_BATTER' ? `Change incoming batter (${names[lastEvent.batterId] ?? 'player'})` : `Change this over's bowler (${names[lastEvent.bowlerId] ?? 'player'})`,
          onPress: () => {
            moreRef.current?.dismiss();
            undo('event');
          },
        }
      : null;

  return (
    <ScreenBackground source={images.scoring} dim={0.55} imageOpacity={1}>
      <AppHeader
        title={match.record.title}
        subtitle={state.completed ? 'Result' : '● Live scoring'}
        onBack={() => navigation.navigate('Main', { screen: 'Home' })}
        actions={[
          { icon: 'users', label: 'Squads', onPress: () => squadRef.current?.present(), testID: 'live-squads' },
          { icon: 'list', label: 'Scorecard', onPress: () => navigation.navigate('Scorecard', { matchId }), testID: 'live-scorecard' },
        ]}
      />
      <ScrollView style={styles.flex} contentContainerStyle={styles.top} showsVerticalScrollIndicator={false}>
        {inn ? (
          <>
            <Scoreboard state={state} teams={teams} />
            <CreasePanel state={state} inn={inn} names={names} />
            <OverTimeline state={state} inn={inn} />
          </>
        ) : (
          <Animated.View entering={FadeIn} style={[styles.preMatch, { backgroundColor: colors.glass, borderColor: colors.border }]}>
            <AppText variant="h2" align="center">
              {match.teams.a.name} vs {match.teams.b.name}
            </AppText>
            <AppText variant="body" tone="secondary" align="center">
              {match.record.tossWinnerId ? `${teams[match.record.tossWinnerId]?.name} won the toss and chose to ${match.record.tossDecision}.` : 'Choose who bats first and the openers.'}
            </AppText>
          </Animated.View>
        )}
      </ScrollView>

      <View style={[styles.padWrap, { paddingBottom: insets.bottom + spacing.xs, backgroundColor: withAlpha(colors.background, 0.92), borderColor: colors.border }]}>
        {prompt ? (
          <Button label={prompt.label} onPress={prompt.open} testID="live-prompt" style={styles.prompt} />
        ) : inn?.freeHitNext ? (
          <View style={[styles.freeHitBar, { backgroundColor: withAlpha(colors.gold, 0.18) }]}>
            <AppText variant="overline" tone="gold" align="center">
              Free hit: only run out, obstructing or hit-the-ball-twice dismissals count
            </AppText>
          </View>
        ) : null}
        <ScoringPad onAction={onPad} disabled={busy || state.completed} locked={awaiting.kind !== 'delivery'} canUndo={canUndo} canRedo={canRedo} legByesAllowed={state.setup.rules.legByesAllowed} />
      </View>

      <CelebrationLayer effects={effects} names={names} />

      <StartInningsSheet
        ref={startRef}
        state={state}
        teams={teams}
        names={names}
        rosters={rosters}
        busy={busy}
        onSubmit={async (e, newPlayers) => {
          if (await submit(e, newPlayers)) {
            haptic('success');
            startRef.current?.dismiss();
          }
        }}
      />
      <NextPlayerSheet
        ref={batterRef}
        title="Who's batting next?"
        subtitle={awaiting.kind === 'newBatter' ? `Coming in at the ${awaiting.end === 'striker' ? "striker's" : "non-striker's"} end${awaiting.end === 'striker' ? ' (on strike)' : ''}` : undefined}
        context={batterContext}
        model={batterModel}
        color={inn ? teams[inn.battingTeamId]?.color ?? colors.primary : colors.primary}
        busy={busy}
        onPick={pickBatter}
        onUndo={canUndo ? undoFromSheet : undefined}
        secondary={endInningsAction}
        testID="sheet-batter"
      />
      <NextPlayerSheet
        ref={bowlerRef}
        title="Who's bowling next?"
        subtitle={`Over ${overNumber}${ruleText ? ` · ${ruleText}` : ''}`}
        context={bowlerContext}
        model={bowlerModel}
        color={inn ? teams[inn.bowlingTeamId]?.color ?? colors.primary : colors.primary}
        busy={busy}
        onPick={pickBowler}
        onUndo={canUndo ? undoFromSheet : undefined}
        testID="sheet-bowler"
      />
      <SquadSheet ref={squadRef} state={state} teams={teams} names={names} busy={busy} onRename={async (id, name) => {
        const ok = await renamePlayer(id, name);
        if (ok) {
          haptic('success');
          toast('Name corrected', 'success');
        }
        return ok;
      }} />
      {inn ? (
        <WicketSheet
          ref={wicketRef}
          state={state}
          inn={inn}
          names={names}
          rosters={rosters}
          teams={teams}
          kind={wicketKind}
          onSubmit={async (d, newPlayers) => {
            wicketRef.current?.dismiss();
            await deliver(d, newPlayers);
          }}
        />
      ) : null}
      <ExtrasSheet
        ref={extrasRef}
        kind={extraKind}
        rules={state.setup.rules}
        onSubmit={async d => {
          extrasRef.current?.dismiss();
          await deliver(d);
        }}
        onWicket={k => {
          extrasRef.current?.dismiss();
          setWicketKind(k);
          setTimeout(() => wicketRef.current?.present(), 250);
        }}
      />
      <ShotSheet ref={shotRef} runs={pendingRuns ?? 0} onSubmit={onShot} />
      <MoreSheet
        ref={moreRef}
        state={state}
        inn={inn}
        teams={teams}
        names={names}
        rosters={rosters}
        changeSelection={changeSelection}
        onSquads={() => {
          moreRef.current?.dismiss();
          setTimeout(() => squadRef.current?.present(), 250);
        }}
        onEvent={async (e, newPlayers) => {
          moreRef.current?.dismiss();
          await submit(e, newPlayers);
        }}
        onDelivery={async d => {
          moreRef.current?.dismiss();
          await deliver(d);
        }}
        onCorrect={() => {
          moreRef.current?.dismiss();
          setTimeout(() => correctRef.current?.present(), 250);
        }}
        onScorecard={() => {
          moreRef.current?.dismiss();
          navigation.navigate('Scorecard', { matchId });
        }}
      />
      <CorrectionSheet
        ref={correctRef}
        state={state}
        events={match.events}
        names={names}
        onSubmit={async (eventId, d) => {
          const ok = await correct(eventId, { type: 'DELIVERY', ...d });
          if (ok) {
            haptic('success');
            toast('Ball corrected. The match was recalculated.', 'success');
            correctRef.current?.dismiss();
          }
          return ok;
        }}
      />
      <AppBottomSheet ref={superRef} title="Scores are level!" subtitle="Play a super over to decide the match, or end it as a tie." required testID="sheet-super">
        <OptionRow title="Play a super over" subtitle="1 over per side, 2 wickets" onPress={async () => { if (await submit({ type: 'START_SUPER_OVER' })) { superRef.current?.dismiss(); } }} testID="super-start" />
        <OptionRow title="End as a tie" onPress={async () => { if (await submit({ type: 'END_MATCH', result: 'draw' })) { superRef.current?.dismiss(); } }} testID="super-tie" />
      </AppBottomSheet>
    </ScreenBackground>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  top: { paddingHorizontal: spacing.md, gap: spacing.sm, paddingBottom: spacing.md },
  preMatch: { padding: spacing.lg, borderRadius: radius.lg, borderWidth: 1, gap: spacing.xs, marginTop: spacing.xl },
  padWrap: { paddingHorizontal: spacing.sm, paddingTop: spacing.sm, borderTopWidth: 1, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, gap: spacing.xs },
  prompt: { marginBottom: 2 },
  freeHitBar: { paddingVertical: 6, borderRadius: radius.sm },
});
