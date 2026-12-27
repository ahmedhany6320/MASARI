import { Stack, router } from 'expo-router';
import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chips, DayPicker, RangeSlider, TextField } from '../src/components/fields';
import { RhythmGrid, RhythmPresets } from '../src/components/masroof/Rhythm';
import { KIND_GLYPH, KIND_LABEL, WEEKDAYS, WEEK_ORDER, fill } from '../src/components/masroof/format';
import { Body, Button, Caption, Card, Screen, Title } from '../src/components/ui';
import {
  DAY_KINDS,
  cardCapCycle,
  parseAmount,
  recommendFloor,
  type DayKind,
  type MasroofSettings,
  type OverspendPolicy,
} from '../src/domain';
import type { StringKey } from '../src/i18n';
import {
  useCardPlan,
  useLocalization,
  useMasroof,
  useMasroofSettings,
  usePalette,
} from '../src/store/selectors';
import { useLedger } from '../src/store/useLedger';
import { FONT, RADIUS, SPACE, TABULAR } from '../src/theme/tokens';

const POLICIES: { id: OverspendPolicy; title: StringKey; note: StringKey }[] = [
  { id: 'month', title: 'mzPolicyMonth', note: 'mzPolicyMonthNote' },
  { id: 'week', title: 'mzPolicyWeek', note: 'mzPolicyWeekNote' },
  { id: 'ask', title: 'mzPolicyAsk', note: 'mzPolicyAskNote' },
];

/** Weights are edited in steps of 5%, from 10% to 300% of a work day. */
const WEIGHT_STEP = 5;

const text = (n: number | null | undefined): string => (n != null && Number.isFinite(n) ? String(n) : '');

/**
 * Setting the مصروف up.
 *
 * The owner said he does not know what a day costs him and wants the app to
 * own the number. So the one figure this screen asks for is offered three
 * ways, in order of how much it asks of him: take the figure measured from
 * his own spending when there is enough of it; type a rough one; or leave it
 * blank and let the app learn it. No amount is ever pre-filled that he did
 * not type or tap — the fields open on what is already saved, and nothing
 * else.
 *
 * Everything below the figure is shape rather than money: which days are
 * which, what an overspend does, how hard the days may be squeezed, and how
 * the card is wound down. Those have defaults, and every one is editable.
 *
 * Edits are held in a draft and written together on save, so a half-finished
 * change never re-plans the month underneath him.
 */
export default function MasroofSetupScreen() {
  const p = usePalette();
  const { t, money, rtl, lang } = useLocalization();
  const insets = useSafeAreaInsets();

  const saved = useMasroofSettings();
  const ledger = useLedger((s) => s.ledger);
  const setMasroof = useLedger((s) => s.setMasroof);
  const state = useMasroof();
  const plan = useCardPlan();

  const [base, setBase] = useState(() => text(saved.baseDaily));
  const [pattern, setPattern] = useState<DayKind[]>(() => [...saved.weekPattern]);
  const [policy, setPolicy] = useState<OverspendPolicy>(saved.overspendPolicy);
  const [floorPct, setFloorPct] = useState(() => Math.round(saved.floorRatio * 100));
  const [weights, setWeights] = useState<Record<DayKind, number>>(() => ({ ...saved.weights }));
  const [startCap, setStartCap] = useState(() => text(saved.cardCap.startCap));
  const [stepPct, setStepPct] = useState(() => Math.round(saved.cardCap.stepDown * 100));
  const [capFloor, setCapFloor] = useState(() => text(saved.cardCap.floor));
  const [pinned, setPinned] = useState(() => text(saved.cardCap.pinned));
  const [cashDay, setCashDay] = useState(() => ((Math.round(saved.cashDay) % 7) + 7) % 7);
  const [payday, setPayday] = useState(() => saved.payday);
  const [advanced, setAdvanced] = useState(false);

  /*
   * The figure measured from his own history, when there is enough of it.
   * Read from the engine when that is what it is already running on, and
   * straight from the same measurement otherwise — so the offer is still
   * there for someone who typed a guess last month and wants to check it.
   */
  const learned = useMemo(() => {
    if (state != null && state.baseSource === 'learned' && state.baseDaily > 0) return state.baseDaily;
    try {
      const advice = recommendFloor(ledger, new Date());
      return advice.basis === 'measured' && advice.floor > 0 ? advice.floor : null;
    } catch {
      return null;
    }
  }, [state, ledger]);

  const baseVal = parseAmount(base);
  const baseOk = base.trim() === '' || (baseVal != null && baseVal > 0);
  // What the preview is drawn from: the typed figure, else the learned one.
  const previewBase = baseVal != null && baseVal > 0 ? baseVal : (learned ?? 0);

  const startCapVal = parseAmount(startCap);
  const capFloorVal = parseAmount(capFloor);
  const pinnedVal = parseAmount(pinned);
  const capOk =
    (startCap.trim() === '' || (startCapVal != null && startCapVal >= 0)) &&
    (capFloor.trim() === '' || (capFloorVal != null && capFloorVal >= 0)) &&
    (pinned.trim() === '' || (pinnedVal != null && pinnedVal >= 0));

  const canSave = baseOk && capOk;

  function save() {
    if (!canSave) return;
    const nextStart = startCap.trim() === '' ? null : (startCapVal ?? null);
    const startChanged = nextStart !== saved.cardCap.startCap;
    /*
     * The cap steps down from the cycle it began in, so that cycle has to be
     * written down. It is stamped the first time setup is saved, and again
     * whenever the starting figure itself is changed — a new start is a new
     * descent, not a continuation of the old one from somewhere in the middle.
     */
    const startCycle =
      saved.cardCap.startCycle == null || startChanged
        ? cardCapCycle(payday, new Date())
        : saved.cardCap.startCycle;

    const patch: Partial<MasroofSettings> = {
      baseDaily: baseVal != null && baseVal > 0 ? baseVal : null,
      weekPattern: pattern,
      overspendPolicy: policy,
      floorRatio: Math.min(1, Math.max(0, floorPct / 100)),
      weights: { ...weights, work: 1 },
      cashDay,
      payday,
      cardCap: {
        startCap: nextStart,
        startCycle,
        stepDown: Math.min(1, Math.max(0, stepPct / 100)),
        floor: capFloorVal != null && capFloorVal > 0 ? capFloorVal : 0,
        pinned: pinned.trim() === '' ? null : (pinnedVal ?? null),
      },
    };
    setMasroof(patch);
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)');
  }

  const row = { flexDirection: rtl ? ('row-reverse' as const) : ('row' as const) };
  const align = { textAlign: rtl ? ('right' as const) : ('left' as const) };

  const capNow =
    plan == null
      ? null
      : plan.capSource === 'none'
        ? t('mzSetCapNowUnknown')
        : fill(
            t(
              plan.capSource === 'pinned'
                ? 'mzSetCapNowPinned'
                : plan.capSource === 'derived'
                  ? 'mzSetCapNowDerived'
                  : 'mzSetCapNowSet',
            ),
            { x: money(plan.cap) },
          );

  const stepAmount = startCapVal != null && startCapVal > 0 ? (startCapVal * stepPct) / 100 : null;

  return (
    <Screen>
      <Stack.Screen options={{ headerShown: false }} />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            padding: SPACE.lg,
            paddingTop: insets.top + SPACE.lg,
            paddingBottom: SPACE.xxl + insets.bottom,
          }}
        >
          <Button label={t('back')} variant="secondary" onPress={() => router.back()} />
          <View style={{ height: SPACE.lg }} />
          <Title style={{ fontSize: FONT.large }}>{t('mzSetT')}</Title>
          <Caption style={{ marginTop: SPACE.xs, marginBottom: SPACE.lg }}>{t('mzSetSub')}</Caption>

          {/* 1 — the figure */}
          <Card>
            <Title>{t('mzSetBaseT')}</Title>
            <Caption style={{ marginBottom: SPACE.md }}>{t('mzSetBaseB')}</Caption>

            {learned != null ? (
              <View style={[styles.learned, { backgroundColor: p.positiveWash }]}>
                <Text style={[{ color: p.ink, fontSize: FONT.small, lineHeight: FONT.small * 1.5 }, align]}>
                  {fill(t('mzSetLearned'), { x: money(learned) })}
                </Text>
                <View style={{ marginTop: SPACE.sm }}>
                  <Button
                    label={fill(t('mzSetLearnedUse'), { x: money(learned) })}
                    variant="secondary"
                    onPress={() => setBase(String(Math.round(learned)))}
                  />
                </View>
              </View>
            ) : null}

            <TextField
              label={t('mzSetBaseField')}
              hint={learned != null ? t('mzSetBaseHintLearned') : t('mzSetBaseHint')}
              value={base}
              onChange={setBase}
              numeric
              big
            />
            {!baseOk ? <Caption style={{ color: p.over }}>{t('mzSetBaseBad')}</Caption> : null}

            {previewBase > 0 ? (
              <>
                <Caption>{t('mzSetPreview')}</Caption>
                <View style={[styles.preview, row]}>
                  {DAY_KINDS.map((k) => (
                    <View key={k} style={[styles.previewItem, { backgroundColor: p.kinds[k].wash }]}>
                      <Text style={{ fontSize: FONT.small }}>{KIND_GLYPH[k]}</Text>
                      <Text style={{ color: p.kinds[k].ink, fontSize: FONT.micro, fontWeight: '700' }}>
                        {t(KIND_LABEL[k])}
                      </Text>
                      <Text style={[{ color: p.ink, fontSize: FONT.body, fontWeight: '800' }, TABULAR]}>
                        {Math.round(previewBase * Math.max(0, weights[k] ?? 1))}
                      </Text>
                    </View>
                  ))}
                </View>
              </>
            ) : (
              <Caption>{t('mzSetBaseBlank')}</Caption>
            )}
          </Card>

          {/* 2 — the week */}
          <Card>
            <Title>{t('mzSetRhythmT')}</Title>
            <Caption style={{ marginBottom: SPACE.md }}>{t('mzSetRhythmB')}</Caption>
            <RhythmPresets value={pattern} onPick={setPattern} />
            <View style={{ height: SPACE.lg }} />
            <RhythmGrid value={pattern} onChange={setPattern} />
          </Card>

          {/* 3 — going over */}
          <Card>
            <Title>{t('mzSetPolicyT')}</Title>
            <Caption style={{ marginBottom: SPACE.md }}>{t('mzSetPolicyB')}</Caption>
            <View style={{ gap: SPACE.sm }} accessibilityRole="radiogroup">
              {POLICIES.map((o) => {
                const on = policy === o.id;
                return (
                  <Pressable
                    key={o.id}
                    onPress={() => setPolicy(o.id)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: on }}
                    style={[
                      styles.option,
                      { borderColor: on ? p.accent : p.faint, backgroundColor: on ? p.accentWash : 'transparent' },
                    ]}
                  >
                    <Text style={[{ color: on ? p.accentDeep : p.ink, fontSize: FONT.body, fontWeight: '700' }, align]}>
                      {t(o.title)}
                    </Text>
                    <Text style={[{ color: p.sub, fontSize: FONT.small, lineHeight: FONT.small * 1.5 }, align]}>
                      {t(o.note)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </Card>

          {/* 4 — the floor */}
          <Card>
            <Title>{t('mzSetFloorT')}</Title>
            <Caption style={{ marginBottom: SPACE.md }}>{t('mzSetFloorB')}</Caption>
            <RangeSlider
              label={t('mzSetFloorField')}
              hint={
                previewBase > 0
                  ? fill(t('mzSetFloorHint'), { x: money((previewBase * floorPct) / 100) })
                  : undefined
              }
              value={floorPct}
              min={30}
              max={100}
              onChange={setFloorPct}
              formatValue={(v) => `${v}%`}
            />
          </Card>

          {/* 5 — the card */}
          <Card>
            <Title>{t('mzSetCapT')}</Title>
            <Caption style={{ marginBottom: SPACE.md }}>{t('mzSetCapB')}</Caption>
            {capNow ? (
              <View style={[styles.learned, { backgroundColor: p.surfaceMuted }]}>
                <Text style={[{ color: p.ink, fontSize: FONT.small, lineHeight: FONT.small * 1.5 }, align]}>
                  {capNow}
                </Text>
              </View>
            ) : null}
            <TextField
              label={t('mzSetCapStart')}
              hint={t('mzSetCapStartHint')}
              value={startCap}
              onChange={setStartCap}
              numeric
            />
            <RangeSlider
              label={t('mzSetCapStep')}
              hint={
                stepAmount != null && stepAmount > 0
                  ? fill(t('mzSetCapStepHintAmt'), { x: money(stepAmount) })
                  : t('mzSetCapStepHint')
              }
              value={stepPct}
              min={0}
              max={50}
              onChange={setStepPct}
              formatValue={(v) => `${v}%`}
            />
            <TextField
              label={t('mzSetCapFloor')}
              hint={t('mzSetCapFloorHint')}
              value={capFloor}
              onChange={setCapFloor}
              numeric
            />
            <TextField
              label={t('mzSetCapPin')}
              hint={t('mzSetCapPinHint')}
              value={pinned}
              onChange={setPinned}
              numeric
            />
            {!capOk ? <Caption style={{ color: p.over }}>{t('mzSetCapBad')}</Caption> : null}
          </Card>

          {/* 6 — payday: where every cycle starts */}
          <Card>
            <Title>{t('mzSetPaydayT')}</Title>
            <Caption>{t('mzSetPaydayB')}</Caption>
            <DayPicker label={t('mzSetPaydayField')} value={payday} onChange={setPayday} />
          </Card>

          {/* 7 — cash */}
          <Card>
            <Title>{t('mzSetCashT')}</Title>
            <Caption style={{ marginBottom: SPACE.sm }}>{t('mzSetCashB')}</Caption>
            <Chips
              options={WEEK_ORDER.map((wd) => ({ id: wd, label: WEEKDAYS[lang][wd] ?? '' }))}
              value={cashDay}
              onChange={setCashDay}
            />
          </Card>

          {/* 8 — how much each kind costs, for the few who want to tune it */}
          <Card>
            <Pressable
              onPress={() => setAdvanced((a) => !a)}
              accessibilityRole="button"
              accessibilityState={{ expanded: advanced }}
              style={[row, { alignItems: 'center', justifyContent: 'space-between', minHeight: 44 }]}
            >
              <Title>{t('mzSetWeightsT')}</Title>
              <Text style={{ color: p.sub, fontSize: FONT.body }}>{advanced ? '▴' : '▾'}</Text>
            </Pressable>
            <Caption>{t('mzSetWeightsB')}</Caption>
            {advanced ? (
              <View style={{ marginTop: SPACE.lg }}>
                {DAY_KINDS.filter((k) => k !== 'work').map((k) => {
                  const pct = Math.round((weights[k] ?? 1) * 100);
                  return (
                    <RangeSlider
                      key={k}
                      label={`${KIND_GLYPH[k]} ${t(KIND_LABEL[k])}`}
                      hint={previewBase > 0 ? money((previewBase * pct) / 100) : undefined}
                      value={Math.round(pct / WEIGHT_STEP)}
                      min={10 / WEIGHT_STEP}
                      max={300 / WEIGHT_STEP}
                      onChange={(v) => setWeights((w) => ({ ...w, [k]: (v * WEIGHT_STEP) / 100 }))}
                      formatValue={(v) => `${v * WEIGHT_STEP}%`}
                    />
                  );
                })}
              </View>
            ) : null}
          </Card>

          <Button label={t('mzSetSave')} onPress={save} disabled={!canSave} />
          <View style={{ height: SPACE.sm }} />
          <Body muted style={{ textAlign: 'center', fontSize: FONT.small }}>
            {t('mzSetSaveNote')}
          </Body>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  learned: { borderRadius: RADIUS.md, padding: SPACE.md, marginBottom: SPACE.lg },
  preview: { flexWrap: 'wrap', gap: SPACE.sm, marginTop: SPACE.sm },
  previewItem: {
    flexGrow: 1,
    minWidth: 56,
    alignItems: 'center',
    borderRadius: RADIUS.md,
    paddingVertical: SPACE.sm,
    paddingHorizontal: SPACE.xs,
    gap: 1,
  },
  option: {
    borderWidth: 1.5,
    borderRadius: RADIUS.md,
    paddingVertical: SPACE.md,
    paddingHorizontal: SPACE.md,
    minHeight: 64,
    justifyContent: 'center',
    gap: 2,
  },
});
