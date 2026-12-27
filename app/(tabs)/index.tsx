import { router } from 'expo-router';
import * as Updates from 'expo-updates';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QuickAdd } from '../../src/components/QuickAdd';
import { QuickAction } from '../../src/components/Tiles';
import { AllowanceHero } from '../../src/components/masroof/AllowanceHero';
import { DayKindChip, DayKindSheet } from '../../src/components/masroof/DayKind';
import { DreamStrip } from '../../src/components/masroof/DreamStrip';
import { MealChips } from '../../src/components/masroof/MealChips';
import { CardCapBar, CashWithdrawCard, NextObligationCard } from '../../src/components/masroof/MoneyCards';
import { OverspendChooser } from '../../src/components/masroof/OverspendChooser';
import { SLOT_LABEL, fill, formatDay } from '../../src/components/masroof/format';
import { greetingKey } from '../../src/components/masroof/words';
import { Body, Button, Caption, Card, Row, Screen, Title } from '../../src/components/ui';
import type { Account, DayKind, MealSlot } from '../../src/domain';
import {
  useCardPlan,
  useDayKey,
  useFinancialState,
  useGoalIndicators,
  useLocalization,
  useMasroof,
  useMasroofSettings,
  usePalette,
} from '../../src/store/selectors';
import { useLedger } from '../../src/store/useLedger';
import { FONT, RADIUS, SPACE, TABULAR } from '../../src/theme/tokens';
import { version as APP_VERSION } from '../../package.json';

/*
 * When the JS currently running was published.
 *
 * The version number alone could not answer "did my update arrive?" — it is
 * baked into the bundle, so the only way to read it was to already have the
 * new bundle. A date the user can compare against when they pressed publish
 * closes that loop. Null in development and on the build originally installed
 * from the store, where there is no published update to date.
 */
const UPDATED_AT = (() => {
  try {
    const at = Updates.createdAt;
    if (!at) return null;
    return `${at.getDate()}/${at.getMonth() + 1}`;
  } catch {
    // expo-updates throws rather than returning null when updates are
    // disabled, which is every development run. Not worth surfacing.
    return null;
  }
})();

interface QuickPreset {
  memo?: string;
  acct?: Account;
  title?: string;
}

/**
 * Home — today's مصروف.
 *
 * One thing, in the order a person asks about it: what kind of day is it, how
 * much is mine today, what is that for, why that much, and what is it all in
 * aid of. Then three small cards that guard the figure — the card cap, the
 * week's cash, the next bill. Everything else in the app is a tap away, and
 * deliberately not here.
 *
 * Every derived figure on this screen comes from the allowance engine, the
 * card plan and the goal indicators, each read through a selector that turns
 * a failure into `null`. So each section below renders three ways — ready,
 * not set up, not derivable — and none of them can take the screen down.
 */
export default function HomeScreen() {
  const p = usePalette();
  const { t, money, rtl, lang } = useLocalization();
  const insets = useSafeAreaInsets();

  const state = useMasroof();
  const settings = useMasroofSettings();
  const plan = useCardPlan();
  const goal = useGoalIndicators();
  const fin = useFinancialState();
  const c = fin.detail;
  const dayKey = useDayKey();

  const commits = useLedger((s) => s.ledger.commits);
  const setDayKind = useLedger((s) => s.setDayKind);
  const setOverspendChoice = useLedger((s) => s.setOverspendChoice);

  const [picking, setPicking] = useState(false);
  const [quick, setQuick] = useState<{ open: boolean; preset: QuickPreset | null }>({
    open: false,
    preset: null,
  });

  const today = state?.today.date ?? dayKey;
  const greeting = t(greetingKey(new Date()));

  /*
   * The week's cash IS the week's allowance, so with notes in the wallet the
   * sheet opens on "cash". With none it opens on the card, as before. Either
   * way the account chips are right there — this picks the likelier answer,
   * it does not decide for him.
   */
  const defaultAcct: Account = plan != null && plan.cashInHand > 0 ? 'cash' : 'card';

  function logSpend(slot: MealSlot | null) {
    if (slot == null) {
      setQuick({ open: true, preset: { acct: defaultAcct } });
      return;
    }
    const label = t(SLOT_LABEL[slot]);
    setQuick({
      open: true,
      preset: { memo: label, acct: defaultAcct, title: fill(t('mzQuickTitle'), { slot: label }) },
    });
  }

  const priceOf = (k: DayKind): string | null =>
    state != null && state.baseDaily > 0 ? money(state.baseDaily * Math.max(0, settings.weights[k] ?? 1)) : null;

  const ready = state != null && state.health !== 'unset';
  const row = { flexDirection: rtl ? ('row-reverse' as const) : ('row' as const) };

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          // Clears the floating add button, which sits over the last card.
          { paddingTop: insets.top + SPACE.lg, paddingBottom: SPACE.xxl + 72 },
        ]}
      >
        {/* The day: what it is called, and what kind it is. */}
        <View style={[styles.header, row]}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.greeting, { color: p.sub, textAlign: rtl ? 'right' : 'left' }]}>{greeting}</Text>
            <Text style={[styles.date, { color: p.ink, textAlign: rtl ? 'right' : 'left' }]}>
              {formatDay(today, lang)}
            </Text>
          </View>
          {state != null ? (
            <DayKindChip
              kind={state.today.kind}
              overridden={state.today.overridden}
              onPress={() => setPicking(true)}
            />
          ) : null}
        </View>

        {/* Today's مصروف — or the way to get one. */}
        {state == null ? (
          <Card>
            <Title>{t('mzNotReadyT')}</Title>
            <Caption style={{ marginTop: SPACE.xs }}>{t('mzNotReadyB')}</Caption>
            <View style={{ marginTop: SPACE.md }}>
              <Button label={t('mzSetupOpen')} variant="secondary" onPress={() => router.push('/masroof-setup')} />
            </View>
          </Card>
        ) : !ready ? (
          <View style={[styles.setup, { backgroundColor: p.kinds[state.today.kind].wash, borderColor: p.kinds[state.today.kind].solid }]}>
            <Text style={[styles.setupTitle, { color: p.kinds[state.today.kind].ink, textAlign: rtl ? 'right' : 'left' }]}>
              {t('mzUnsetT')}
            </Text>
            <Body style={{ marginTop: SPACE.sm, lineHeight: FONT.body * 1.5 }}>{t('mzUnsetB')}</Body>
            <View style={{ marginTop: SPACE.lg }}>
              <Button label={t('mzUnsetBtn')} onPress={() => router.push('/masroof-setup')} />
            </View>
          </View>
        ) : (
          <>
            <AllowanceHero state={state} settings={settings} goal={goal} />

            {state.pending != null ? (
              <OverspendChooser
                pending={state.pending}
                today={state.today.date}
                onChoose={(choice) => setOverspendChoice(state.pending!.date, choice)}
              />
            ) : null}

            <View style={{ marginBottom: SPACE.md }}>
              <MealChips meals={state.meals} hue={p.kinds[state.today.kind]} onPick={logSpend} />
            </View>

            {state.baseSource === 'learned' ? (
              <Pressable
                onPress={() => router.push('/masroof-setup')}
                accessibilityRole="button"
                style={[styles.learned, { borderColor: p.faint, backgroundColor: p.surface }]}
              >
                <Caption>{fill(t('mzLearnedNote'), { x: money(state.baseDaily) })}</Caption>
              </Pressable>
            ) : null}
          </>
        )}

        {/* What it is all for. */}
        <DreamStrip goal={goal} sweep={ready ? state?.sweep : null} onPress={() => router.push('/dream')} />

        {/* The three guards. */}
        {plan != null ? <CashWithdrawCard plan={plan} /> : null}
        {plan != null ? <CardCapBar plan={plan} onPress={() => router.push('/card')} /> : null}
        <NextObligationCard commits={commits} onPress={() => router.push('/(tabs)/plan')} />

        {/*
          An empty commitment list is not "nothing is owed" — it is the salary
          reporting itself as entirely free while the goal quietly absorbs the
          rent. Said here because the allowance above is only affordable if
          the bills behind it are known.
        */}
        {commits.length === 0 && (
          <Card>
            <Title style={{ color: p.warn }}>{t('obMissingT')}</Title>
            <Caption>{t('obMissingB')}</Caption>
            <View style={{ marginTop: SPACE.md }}>
              <Button label={t('obMissingBtn')} onPress={() => router.push('/(tabs)/plan')} />
            </View>
          </Card>
        )}

        {/*
          An installment balance with no monthly charge is the one case where
          the figures are knowably too generous and the app cannot fix it
          alone, so it is stated rather than left to be discovered.
        */}
        {c.cardClaim.installmentUnknown && (
          <Card>
            <Title style={{ color: p.warn }}>{t('instUnknownT')}</Title>
            <Caption>{t('instUnknownB')}</Caption>
            <View style={{ marginTop: SPACE.sm }}>
              <Row
                label={t('cardDeferredRow')}
                value={money(c.cardClaim.installmentBalance)}
                valueColor={p.warn}
              />
            </View>
            <View style={{ marginTop: SPACE.md }}>
              <Button label={t('setInstMoBtn')} onPress={() => router.push('/card')} />
            </View>
          </Card>
        )}

        {/* Where the money is right now — three figures, no arithmetic. */}
        <View style={[styles.balances, row, { backgroundColor: p.surface, borderColor: p.faint }]}>
          <Balance label={t('mzBalBank')} value={money(c.bank)} color={p.ink} />
          <View style={[styles.divider, { backgroundColor: p.faint }]} />
          <Balance
            label={t('mzBalCash')}
            value={c.cash != null ? money(c.cash) : plan != null ? money(plan.cashInHand) : '—'}
            color={p.ink}
          />
          <View style={[styles.divider, { backgroundColor: p.faint }]} />
          <Balance
            label={t('mzBalCard')}
            value={money(c.cc.out)}
            color={c.cc.out > 0 ? p.negative : p.ink}
            onPress={() => router.push('/card')}
          />
        </View>

        <QuickAction icon="🧳" label={t('mzEventsOpen')} onPress={() => router.push('/events')} />

        {/*
          The build stamp, at the very bottom of the first screen. When an
          update "did not arrive", this is the single fact that separates a
          code problem from a stale bundle on the device.
        */}
        <Caption style={{ textAlign: rtl ? 'left' : 'right', opacity: 0.6, marginTop: SPACE.lg }}>
          v{APP_VERSION}
          {UPDATED_AT ? ` · ${t('updatedOn')} ${UPDATED_AT}` : ''}
        </Caption>
      </ScrollView>

      {state != null ? (
        <DayKindSheet
          visible={picking}
          date={state.today.date}
          kind={state.today.kind}
          overridden={state.today.overridden}
          priceOf={priceOf}
          onPick={(k) => {
            setDayKind(state.today.date, k);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      ) : null}

      <QuickAdd
        visible={quick.open}
        preset={quick.preset}
        onClose={() => setQuick((q) => ({ ...q, open: false }))}
      />
    </Screen>
  );
}

function Balance({
  label,
  value,
  color,
  onPress,
}: {
  label: string;
  value: string;
  color: string;
  onPress?: () => void;
}) {
  const p = usePalette();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={`${label}: ${value}`}
      style={styles.balance}
    >
      <Text style={{ color: p.sub, fontSize: FONT.micro }} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[{ color, fontSize: FONT.body, fontWeight: '700' }, TABULAR]} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { padding: SPACE.lg },
  header: { alignItems: 'center', justifyContent: 'space-between', gap: SPACE.md, marginBottom: SPACE.lg },
  greeting: { fontSize: FONT.small },
  date: { fontSize: FONT.title, fontWeight: '800' },
  setup: { borderRadius: RADIUS.lg + 6, borderWidth: 1, padding: SPACE.xl, marginBottom: SPACE.md },
  setupTitle: { fontSize: FONT.large, fontWeight: '800' },
  learned: {
    borderRadius: RADIUS.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: SPACE.sm,
    paddingHorizontal: SPACE.md,
    marginBottom: SPACE.md,
    minHeight: 44,
    justifyContent: 'center',
  },
  balances: {
    borderRadius: RADIUS.lg,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: SPACE.md,
    marginBottom: SPACE.md,
    alignItems: 'stretch',
  },
  balance: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 44, paddingHorizontal: SPACE.xs, gap: 2 },
  divider: { width: StyleSheet.hairlineWidth },
});
