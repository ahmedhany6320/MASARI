import { Stack, router } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chips } from '../src/components/fields';
import { DateField } from '../src/components/masroof/DateField';
import { DreamStrip } from '../src/components/masroof/DreamStrip';
import {
  daysWord,
  fill,
  formatFullDate,
  formatMonth,
  goalMoney,
} from '../src/components/masroof/format';
import { Body, Button, Caption, Card, Row, Screen, Title } from '../src/components/ui';
import { addDays, formatMoney, fromYmd, type GoalIndicators } from '../src/domain';
import {
  groupEventsSafely,
  projectSafely,
  tripSummarySafely,
  useDayKey,
  useGoalIndicators,
  useLocalization,
  useMasroof,
  usePalette,
  useTimeline,
} from '../src/store/selectors';
import { useLedger } from '../src/store/useLedger';
import { FONT, RADIUS, SPACE, TABULAR } from '../src/theme/tokens';

const HORIZONS = [6, 12, 18, 24];

/** True when a 'YYYY-MM-DD' is the last day of its month. */
function isMonthEnd(date: string): boolean {
  const d = fromYmd(date);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getDate() === 1;
}

/**
 * The dream, in full.
 *
 * Home shows one strip of this every day. Here is everything behind it: where
 * the goal lands at this pace and how far that is from what he wants, said
 * without softening — the owner asked for the reachable figure, not an
 * encouraging one. Then the question he actually asks out loud: "on the day I
 * fly, how much will I have? And when I am back?" — any date, answered from
 * the same day-by-day walk as the month list below it, so the two can never
 * disagree.
 *
 * Every figure comes from `src/domain/timeline`. When that cannot produce one
 * the section says so and the rest of the screen carries on.
 */
export default function DreamScreen() {
  const p = usePalette();
  const { t, money, rtl, lang, num } = useLocalization();
  const insets = useSafeAreaInsets();

  const ledger = useLedger((s) => s.ledger);
  const fx = useLedger((s) => s.settings.fxRate);
  const goal = useGoalIndicators();
  const state = useMasroof();
  const todayKey = useDayKey();

  const [months, setMonths] = useState(12);
  const points = useTimeline(months);

  // Opens on the goal's own date when it has one: the likeliest first question.
  const [askDate, setAskDate] = useState<string>(() =>
    goal?.targetDate != null && goal.targetDate > todayKey ? goal.targetDate : addDays(todayKey, 30),
  );
  const asked = useMemo(() => projectSafely(ledger, askDate, fx), [ledger, askDate, fx]);

  const trips = useMemo(() => {
    const out: NonNullable<ReturnType<typeof tripSummarySafely>>[] = [];
    for (const g of groupEventsSafely(ledger.events)) {
      if (g.group == null) continue;
      const trip = tripSummarySafely(ledger, g.group, fx);
      if (trip) out.push(trip);
    }
    return out;
  }, [ledger, fx]);

  const row = { flexDirection: rtl ? ('row-reverse' as const) : ('row' as const) };
  const align = { textAlign: rtl ? ('right' as const) : ('left' as const) };
  const usable = goal != null && goal.status !== 'unset' && goal.target > 0;
  const cur = goal?.currency ?? 'AED';

  // An EGP goal is also shown in dirhams: he earns in one and dreams in the other.
  const both = (n: number): string =>
    cur === 'EGP' && fx > 0 ? `${goalMoney(n, cur, lang)}\n≈ ${formatMoney(n / fx, lang)}` : goalMoney(n, cur, lang);

  return (
    <Screen>
      <Stack.Screen options={{ headerShown: false }} />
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
        <Title style={{ fontSize: FONT.large }}>{t('mzDream')}</Title>
        <Caption style={{ marginTop: SPACE.xs, marginBottom: SPACE.lg }}>{t('mzDreamSub')}</Caption>

        <DreamStrip goal={goal} sweep={state != null && state.health !== 'unset' ? state.sweep : null} />

        {goal == null ? null : !usable ? (
          <Card>
            <Body>{t('mzDreamUnsetLong')}</Body>
            <View style={{ marginTop: SPACE.md }}>
              <Button label={t('mzDreamSetGoal')} onPress={() => router.push('/goal-plan')} />
            </View>
          </Card>
        ) : (
          <IndicatorsCard goal={goal} both={both} />
        )}

        {/* Ask about a date */}
        <Card>
          <Title>{t('mzAskDateT')}</Title>
          <Caption style={{ marginBottom: SPACE.md }}>{t('mzAskDateB')}</Caption>
          <DateField label={t('mzAskDateField')} value={askDate} onChange={setAskDate} min={todayKey} />
          {asked == null ? (
            <Caption>{t('mzTimelineNotReady')}</Caption>
          ) : (
            <View style={[styles.answer, { backgroundColor: p.accentWash }]}>
              <Text style={[{ color: p.sub, fontSize: FONT.small }, align]}>
                {fill(t('mzAskDateAnswer'), { date: formatFullDate(asked.date, lang) })}
              </Text>
              <Text
                style={[
                  { color: asked.net < 0 ? p.over : p.ink, fontSize: FONT.hero - 8, fontWeight: '800' },
                  align,
                  TABULAR,
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {money(asked.net)}
              </Text>
              <Row label={t('mzBalBank')} value={money(asked.bank)} valueColor={asked.bank < 0 ? p.over : p.ink} />
              <Row label={t('mzBalCash')} value={money(asked.cash)} />
              <Row
                label={t('mzBalCard')}
                value={asked.cardOwed > 0.5 ? `− ${money(asked.cardOwed)}` : money(0)}
                valueColor={asked.cardOwed > 0.5 ? p.negative : p.ink}
              />
              {usable ? <Row label={t('mzAskDateGoal')} value={both(asked.goalAmount)} /> : null}
              {asked.events.length > 0 ? (
                <Caption style={{ marginTop: SPACE.sm }}>
                  {fill(t('mzAskDateEvents'), {
                    n: num(asked.events.length),
                    list: asked.events.map((e) => e.title).join(lang === 'ar' ? '، ' : ', '),
                  })}
                </Caption>
              ) : null}
              {asked.date !== askDate ? (
                <Caption style={{ marginTop: SPACE.sm }}>{t('mzAskDateClamped')}</Caption>
              ) : null}
            </View>
          )}
        </Card>

        {/* Trips */}
        {trips.map((trip) => (
          <Card key={trip.group}>
            <View style={[row, { alignItems: 'center', justifyContent: 'space-between', gap: SPACE.md }]}>
              <Title style={{ flex: 1 }}>🧳 {trip.group}</Title>
              <Text style={[{ color: p.ink, fontSize: FONT.title, fontWeight: '800' }, TABULAR]}>
                {trip.net < 0 ? '−' : '+'} {money(Math.abs(trip.net))}
              </Text>
            </View>
            <Row
              label={fill(t('mzTripBefore'), { date: formatFullDate(trip.before.date, lang) })}
              value={money(trip.before.net)}
            />
            <Row
              label={fill(t('mzTripAfter'), { date: formatFullDate(trip.after.date, lang) })}
              value={money(trip.after.net)}
              valueColor={trip.after.net < 0 ? p.over : p.ink}
            />
            {usable ? <Row label={t('mzTripGoalAfter')} value={both(trip.after.goalAmount)} /> : null}
            <Caption style={{ marginTop: SPACE.sm }}>{t('mzTripNote')}</Caption>
          </Card>
        ))}

        {/* Month by month */}
        <Card>
          <Title>{t('mzTimelineT')}</Title>
          <Caption>{t('mzTimelineB')}</Caption>
          <Chips
            options={HORIZONS.map((h) => ({ id: h, label: fill(t('mzTimelineMonths'), { n: num(h) }) }))}
            value={months}
            onChange={setMonths}
          />

          {points.length === 0 ? (
            <Caption style={{ marginTop: SPACE.md }}>{t('mzTimelineNotReady')}</Caption>
          ) : (
            <View style={{ marginTop: SPACE.md }}>
              <View style={[row, styles.tlHead, { borderColor: p.faint }]}>
                <Text style={[styles.tlDate, { color: p.sub, fontSize: FONT.micro }, align]}>
                  {t('mzTimelineColDate')}
                </Text>
                <Text style={[styles.tlNum, { color: p.sub, fontSize: FONT.micro }]}>{t('mzTimelineColNet')}</Text>
                {usable ? (
                  <Text style={[styles.tlNum, { color: p.sub, fontSize: FONT.micro }]}>
                    {t('mzTimelineColGoal')}
                  </Text>
                ) : null}
              </View>
              {points.map((pt) => {
                const isTarget = goal?.targetDate != null && pt.date === goal.targetDate;
                return (
                  <View
                    key={pt.date}
                    style={[
                      styles.tlRow,
                      { borderColor: p.faint, backgroundColor: isTarget ? p.accentWash : 'transparent' },
                    ]}
                  >
                    <View style={[row, { alignItems: 'center' }]}>
                      <Text
                        style={[
                          styles.tlDate,
                          { color: isTarget ? p.accentDeep : p.ink, fontSize: FONT.small, fontWeight: '700' },
                          align,
                          TABULAR,
                        ]}
                      >
                        {isMonthEnd(pt.date) ? formatMonth(pt.date, lang) : formatFullDate(pt.date, lang)}
                        {isTarget ? ` · ${t('mzTimelineTarget')}` : ''}
                      </Text>
                      <Text
                        style={[
                          styles.tlNum,
                          { color: pt.net < 0 ? p.over : p.ink, fontSize: FONT.small, fontWeight: '700' },
                          TABULAR,
                        ]}
                      >
                        {num(pt.net)}
                      </Text>
                      {usable ? (
                        <Text style={[styles.tlNum, { color: p.ink, fontSize: FONT.small }, TABULAR]}>
                          {num(pt.goalAmount)}
                        </Text>
                      ) : null}
                    </View>
                    {pt.events.map((e) => (
                      <Text key={e.id} style={[{ color: p.sub, fontSize: FONT.small, marginTop: 2 }, align, TABULAR]}>
                        {e.direction === 'in' ? '＋' : '−'} {e.title} · {money(e.amount)}
                      </Text>
                    ))}
                  </View>
                );
              })}
              <Caption style={{ marginTop: SPACE.sm }}>
                {usable
                  ? fill(t('mzTimelineUnits'), { goal: cur === 'EGP' ? t('mzUnitEgp') : t('mzUnitAed') })
                  : t('mzTimelineUnitsNet')}
              </Caption>
            </View>
          )}
        </Card>

        <Button label={t('mzEventsOpen')} onPress={() => router.push('/events')} />
        <View style={{ height: SPACE.sm }} />
        <Button label={t('goalPlanT')} variant="secondary" onPress={() => router.push('/goal-plan')} />
      </ScrollView>
    </Screen>
  );
}

/** The indicators, each as a plain row with its unit. */
function IndicatorsCard({ goal, both }: { goal: GoalIndicators; both: (n: number) => string }) {
  const p = usePalette();
  const { t, lang } = useLocalization();
  const fx = useLedger((s) => s.settings.fxRate);
  const cur = goal.currency;

  const days = Math.abs(Math.round(goal.daysAhead));
  const todayDays = Math.abs(goal.todayDays);
  // The engine keeps fractions of a day on purpose — an ordinary day moves
  // the dream by a fifth of one — so under a whole day it is shown as a
  // decimal rather than rounded away to "nothing happened".
  const todayDaysText =
    todayDays >= 1 ? daysWord(todayDays, lang) : fill(t('mzDreamDayFraction'), { n: todayDays.toFixed(1) });

  return (
    <Card>
      <Title>{t('mzDreamNumbers')}</Title>
      <Row label={t('mzDreamTarget')} value={both(goal.target)} />
      <Row
        label={
          goal.targetDate
            ? fill(t('mzDreamBy'), { date: formatFullDate(goal.targetDate, lang) })
            : t('mzDreamAtPace')
        }
        value={both(goal.projected)}
        valueColor={goal.gap > 0.5 ? p.ink : p.positive}
      />
      <Row
        label={t('mzDreamGapRow')}
        value={goal.gap > 0.5 ? both(goal.gap) : t('mzDreamGapNone')}
        valueColor={goal.gap > 0.5 ? p.warn : p.positive}
      />
      <Row
        label={t('mzDreamReachRow')}
        value={goal.reachDate ? formatFullDate(goal.reachDate, lang) : t('mzDreamReachNever')}
        valueColor={goal.reachDate ? p.ink : p.over}
      />
      {goal.reachDate != null && days >= 1 ? (
        <Row
          label={goal.daysAhead > 0 ? t('mzDreamAheadRow') : t('mzDreamBehindRow')}
          value={daysWord(days, lang)}
          valueColor={goal.daysAhead > 0 ? p.positive : p.warn}
        />
      ) : null}
      {Math.abs(goal.moneyAhead) > 0.5 ? (
        <Row
          label={goal.moneyAhead > 0 ? t('mzDreamMoneyAheadRow') : t('mzDreamMoneyBehindRow')}
          value={goalMoney(Math.abs(goal.moneyAhead), cur, lang)}
          valueColor={goal.moneyAhead > 0 ? p.positive : p.warn}
        />
      ) : null}
      {Math.abs(goal.todayDelta) > 0.5 ? (
        <Row
          label={goal.todayDelta > 0 ? t('mzDreamTodayRowUp') : t('mzDreamTodayRowDown')}
          value={`${goal.todayDelta > 0 ? '+' : '−'} ${goalMoney(Math.abs(goal.todayDelta), cur, lang)}${
            todayDays >= 0.05 ? ` · ${todayDaysText}` : ''
          }`}
          valueColor={goal.todayDelta > 0 ? p.positive : p.over}
        />
      ) : null}
      {cur === 'EGP' ? (
        <Caption style={{ marginTop: SPACE.sm }}>{fill(t('mzDreamRate'), { x: String(fx) })}</Caption>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  answer: { borderRadius: RADIUS.md, padding: SPACE.md, marginTop: SPACE.xs },
  tlHead: { paddingBottom: SPACE.xs, borderBottomWidth: StyleSheet.hairlineWidth },
  tlRow: { paddingVertical: SPACE.md, paddingHorizontal: SPACE.xs, borderBottomWidth: StyleSheet.hairlineWidth },
  tlDate: { flex: 1.3 },
  tlNum: { flex: 1, textAlign: 'center' },
});
