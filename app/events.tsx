import { Stack, router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EventSheet } from '../src/components/masroof/EventEditor';
import { daysWord, fill, formatFullDate, goalMoney } from '../src/components/masroof/format';
import { Body, Button, Caption, Card, Row, Screen, Title } from '../src/components/ui';
import { fromYmd, overdueEvents, type EventImpact, type PlanEvent } from '../src/domain';
import {
  eventImpactSafely,
  groupEventsSafely,
  tripSummarySafely,
  useDayKey,
  useGoalIndicators,
  useLocalization,
  usePalette,
} from '../src/store/selectors';
import { useLedger } from '../src/store/useLedger';
import { FONT, RADIUS, SPACE, TABULAR } from '../src/theme/tokens';

/**
 * Cases — the dated one-offs that a monthly budget cannot see.
 *
 * "I'm travelling in April", "the ticket is 1,800", "something happened and I
 * sent 2,000". The owner asked for these to be easy to add and for the plan
 * to absorb them without the arithmetic changing character. So each is one
 * short form, and the screen's job is to show what each one COSTS THE DREAM —
 * in money on the target date and in days — because that is the only unit in
 * which a ticket and an emergency can be compared.
 *
 * Events that share a group read as one journey: what it totals, what he will
 * have the day before it starts and the day after it ends.
 */
export default function EventsScreen() {
  const p = usePalette();
  const { t, money, rtl, lang } = useLocalization();
  const insets = useSafeAreaInsets();

  const ledger = useLedger((s) => s.ledger);
  const fx = useLedger((s) => s.settings.fxRate);
  const updateEvent = useLedger((s) => s.updateEvent);
  const goal = useGoalIndicators();
  const todayKey = useDayKey();

  const [sheet, setSheet] = useState<{
    open: boolean;
    editing: PlanEvent | null;
    seed?: { date?: string; group?: string | null };
  }>({ open: false, editing: null });

  const events = ledger.events;
  const groups = useMemo(() => groupEventsSafely(events), [events]);

  // Local midnight of today: what makes "overdue" change when the day does.
  const now = useMemo(() => fromYmd(todayKey), [todayKey]);
  const overdue = useMemo(() => {
    try {
      return overdueEvents(events, now);
    } catch {
      return [];
    }
  }, [events, now]);

  // What each event does to the dream. Derived per event from the timeline;
  // any that cannot be derived is simply shown without an impact line.
  const impacts = useMemo(() => {
    const out = new Map<string, EventImpact>();
    for (const e of events ?? []) {
      const impact = eventImpactSafely(ledger, e, fx);
      if (impact) out.set(e.id, impact);
    }
    return out;
  }, [ledger, events, fx]);

  const trips = useMemo(() => {
    const out = new Map<string, NonNullable<ReturnType<typeof tripSummarySafely>>>();
    for (const g of groups) {
      if (g.group == null) continue;
      const trip = tripSummarySafely(ledger, g.group, fx);
      if (trip) out.set(g.group, trip);
    }
    return out;
  }, [ledger, groups, fx]);

  const currency = goal?.currency ?? 'AED';
  const hasGoal = goal != null && goal.status !== 'unset';
  const row = { flexDirection: rtl ? ('row-reverse' as const) : ('row' as const) };
  const align = { textAlign: rtl ? ('right' as const) : ('left' as const) };

  const impactLine = (e: PlanEvent): { text: string; color: string } | null => {
    if (!hasGoal) return null;
    const impact = impacts.get(e.id);
    if (!impact) return null;
    const delta = impact.goalDeltaAtTarget;
    if (Math.abs(delta) < 0.5) return { text: t('mzEvImpactNone'), color: p.sub };
    const amount = goalMoney(Math.abs(delta), currency, lang);
    const days = impact.daysMoved != null ? Math.abs(Math.round(impact.daysMoved)) : 0;
    if (delta < 0) {
      return {
        text:
          days >= 1
            ? fill(t('mzEvImpactCostDays'), { x: amount, days: daysWord(days, lang) })
            : fill(t('mzEvImpactCost'), { x: amount }),
        color: p.over,
      };
    }
    return {
      text:
        days >= 1
          ? fill(t('mzEvImpactGainDays'), { x: amount, days: daysWord(days, lang) })
          : fill(t('mzEvImpactGain'), { x: amount }),
      color: p.positive,
    };
  };

  const eventRow = (e: PlanEvent) => {
    const impact = impactLine(e);
    const sign = e.direction === 'in' ? '+' : '−';
    return (
      <Pressable
        key={e.id}
        onPress={() => setSheet({ open: true, editing: e })}
        accessibilityRole="button"
        accessibilityLabel={`${e.title}, ${formatFullDate(e.date, lang)}, ${sign} ${money(e.amount)}${impact ? `. ${impact.text}` : ''}`}
        style={({ pressed }) => [styles.event, { borderColor: p.faint, opacity: pressed ? 0.7 : 1 }]}
      >
        <View style={[row, { alignItems: 'center', justifyContent: 'space-between', gap: SPACE.md }]}>
          <View style={{ flex: 1 }}>
            <Text style={[{ color: p.ink, fontSize: FONT.body, fontWeight: '700' }, align]}>{e.title}</Text>
            <View style={[row, { alignItems: 'center', gap: SPACE.sm, marginTop: 2, flexWrap: 'wrap' }]}>
              <Text style={[{ color: p.sub, fontSize: FONT.small }, TABULAR]}>{formatFullDate(e.date, lang)}</Text>
              <View
                style={[
                  styles.pill,
                  { backgroundColor: e.status === 'actual' ? p.positiveWash : p.surfaceMuted },
                ]}
              >
                <Text
                  style={{
                    color: e.status === 'actual' ? p.positive : p.sub,
                    fontSize: FONT.micro,
                    fontWeight: '700',
                  }}
                >
                  {e.status === 'actual' ? t('mzEvActual') : t('mzEvPlanned')}
                </Text>
              </View>
            </View>
          </View>
          <Text
            style={[
              { color: e.direction === 'in' ? p.positive : p.ink, fontSize: FONT.body, fontWeight: '800' },
              TABULAR,
            ]}
          >
            {sign} {money(e.amount)}
          </Text>
        </View>
        {impact ? (
          <Text style={[{ color: impact.color, fontSize: FONT.small, marginTop: SPACE.xs }, align]}>
            {impact.text}
          </Text>
        ) : null}
        {e.note ? <Text style={[{ color: p.sub, fontSize: FONT.small, marginTop: 2 }, align]}>{e.note}</Text> : null}
      </Pressable>
    );
  };

  return (
    <Screen>
      <Stack.Screen options={{ headerShown: false }} />
      <ScrollView
        contentContainerStyle={{
          padding: SPACE.lg,
          paddingTop: insets.top + SPACE.lg,
          paddingBottom: SPACE.xxl + insets.bottom,
        }}
      >
        <Button label={t('back')} variant="secondary" onPress={() => router.back()} />
        <View style={{ height: SPACE.lg }} />
        <Title style={{ fontSize: FONT.large }}>{t('mzEvents')}</Title>
        <Caption style={{ marginTop: SPACE.xs, marginBottom: SPACE.lg }}>{t('mzEventsSub')}</Caption>

        <Button label={t('mzEvAddT')} onPress={() => setSheet({ open: true, editing: null })} />
        <View style={{ height: SPACE.lg }} />

        {overdue.length > 0 ? (
          <Card style={{ borderColor: p.warn, borderWidth: 1 }}>
            <Title style={{ color: p.warn }}>{t('mzEvOverdueT')}</Title>
            <Caption>{t('mzEvOverdueB')}</Caption>
            {overdue.map((e) => (
              <View key={e.id} style={[row, styles.overdue, { borderColor: p.faint }]}>
                <View style={{ flex: 1 }}>
                  <Text style={[{ color: p.ink, fontSize: FONT.body, fontWeight: '600' }, align]}>{e.title}</Text>
                  <Text style={[{ color: p.sub, fontSize: FONT.small }, align, TABULAR]}>
                    {formatFullDate(e.date, lang)} · {money(e.amount)}
                  </Text>
                </View>
                <Pressable
                  onPress={() => updateEvent(e.id, { status: 'actual' })}
                  accessibilityRole="button"
                  accessibilityLabel={`${e.title}: ${t('mzEvHappened')}`}
                  style={[styles.smallBtn, { borderColor: p.positive }]}
                >
                  <Text style={{ color: p.positive, fontSize: FONT.small, fontWeight: '700' }}>
                    {t('mzEvHappened')}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setSheet({ open: true, editing: e })}
                  accessibilityRole="button"
                  accessibilityLabel={`${e.title}: ${t('mzEvReschedule')}`}
                  style={[styles.smallBtn, { borderColor: p.faint }]}
                >
                  <Text style={{ color: p.ink, fontSize: FONT.small, fontWeight: '600' }}>
                    {t('mzEvReschedule')}
                  </Text>
                </Pressable>
              </View>
            ))}
          </Card>
        ) : null}

        {groups.length === 0 ? (
          <Card>
            <Title>{t('mzEvEmptyT')}</Title>
            <Body muted style={{ marginTop: SPACE.sm, lineHeight: FONT.body * 1.6 }}>
              {t('mzEvEmptyB')}
            </Body>
          </Card>
        ) : (
          groups.map((g) => {
            const trip = g.group != null ? trips.get(g.group) : undefined;
            return (
              <Card key={g.group ?? '__none__'}>
                <View style={[row, { alignItems: 'center', justifyContent: 'space-between', gap: SPACE.md }]}>
                  <Title style={{ flex: 1 }}>{g.group ?? t('mzEvUngrouped')}</Title>
                  <Text
                    style={[
                      { color: g.net < 0 ? p.ink : p.positive, fontSize: FONT.title, fontWeight: '800' },
                      TABULAR,
                    ]}
                  >
                    {g.net < 0 ? '−' : '+'} {money(Math.abs(g.net))}
                  </Text>
                </View>
                {g.totalIn > 0.5 && g.totalOut > 0.5 ? (
                  <Caption>
                    {fill(t('mzEvGroupTotals'), { o: money(g.totalOut), i: money(g.totalIn) })}
                  </Caption>
                ) : null}

                {trip ? (
                  <View style={[styles.trip, { backgroundColor: p.surfaceMuted }]}>
                    <Row
                      label={fill(t('mzTripBefore'), { date: formatFullDate(trip.before.date, lang) })}
                      value={money(trip.before.net)}
                    />
                    <Row
                      label={fill(t('mzTripAfter'), { date: formatFullDate(trip.after.date, lang) })}
                      value={money(trip.after.net)}
                      valueColor={trip.after.net < 0 ? p.over : p.ink}
                    />
                    <Caption style={{ marginTop: SPACE.xs }}>{t('mzTripNote')}</Caption>
                  </View>
                ) : null}

                <View style={{ marginTop: SPACE.sm }}>{g.events.map(eventRow)}</View>

                {g.group != null ? (
                  <View style={{ marginTop: SPACE.md }}>
                    <Button
                      label={t('mzEvAddToGroup')}
                      variant="secondary"
                      onPress={() =>
                        setSheet({ open: true, editing: null, seed: { group: g.group, date: g.lastDate } })
                      }
                    />
                  </View>
                ) : null}
              </Card>
            );
          })
        )}

        {groups.length > 0 && !hasGoal ? <Caption>{t('mzEvNoGoalNote')}</Caption> : null}
      </ScrollView>

      <EventSheet
        visible={sheet.open}
        editing={sheet.editing}
        seed={sheet.seed}
        onClose={() => setSheet((s) => ({ ...s, open: false }))}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  event: { paddingVertical: SPACE.md, borderBottomWidth: StyleSheet.hairlineWidth, minHeight: 56 },
  pill: { paddingVertical: 2, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.pill },
  trip: { borderRadius: RADIUS.md, paddingHorizontal: SPACE.md, paddingBottom: SPACE.sm, marginTop: SPACE.md },
  overdue: {
    alignItems: 'center',
    gap: SPACE.sm,
    paddingVertical: SPACE.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: SPACE.sm,
  },
  smallBtn: {
    minHeight: 44,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
