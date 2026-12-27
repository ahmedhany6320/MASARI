import { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Sheet } from '../../src/components/fields';
import { hintForTitle, type CalendarHint } from '../../src/domain/calendarHints';
import { getCalendarAccess, readDeviceEvents, requestCalendarAccess } from '../../src/lib/deviceCalendar';
import { KindOptions } from '../../src/components/masroof/DayKind';
import {
  EventFields,
  blankDraft,
  draftOf,
  groupNames,
  useEventDraft,
} from '../../src/components/masroof/EventEditor';
import {
  KIND_GLYPH,
  KIND_LABEL,
  WEEKDAYS_SHORT,
  WEEK_ORDER,
  fill,
  formatDay,
} from '../../src/components/masroof/format';
import { Body, Button, Caption, Card, Row, Screen, Title } from '../../src/components/ui';
import {
  DAY_KINDS,
  fromYmd,
  isDiscretionary,
  isPaidFor,
  kindOf,
  plannedFor,
  addDays,
  ymd,
  type DayKind,
  type MasroofDay,
  type PlanEvent,
} from '../../src/domain';
import { MONTHS } from '../../src/i18n';
import {
  useDayKey,
  useLocalization,
  useMasroof,
  useMasroofSettings,
  usePalette,
} from '../../src/store/selectors';
import { useLedger } from '../../src/store/useLedger';
import { FONT, RADIUS, SPACE, TABULAR, withAlpha } from '../../src/theme/tokens';

interface DayInfo {
  date: string;
  day: number;
  kind: DayKind;
  overridden: boolean;
  /** The engine's own record of the day, when it falls inside the cycle. */
  cycle: MasroofDay | null;
  /** What the day is planned at; null when there is no base figure. */
  allowance: number | null;
  /** What was spent; null for days that have not happened. */
  spent: number | null;
  over: boolean;
  events: PlanEvent[];
  due: { name: string; amt: number }[];
}

/**
 * Calendar — the month, a day at a time.
 *
 * Each cell is a day in its own colour: blue for work, violet for fasting,
 * cyan at home, magenta for an outing. Under the date sits what the day is
 * allowed and, once it has happened, what it cost — in the firm colour when
 * it went over. A dot marks a case (a trip, a ticket); a ring marks a bill.
 *
 * Tapping a day is how the plan is corrected to match life: he fasted on a
 * Tuesday, this Saturday he stayed in. The change re-runs the whole cycle, so
 * the sheet shows the price of each kind before it is chosen.
 *
 * Weeks start on Monday because the allowance engine's week does, and the
 * weekly cash withdrawal with it — a grid that started on Sunday would split
 * every one of his weeks across two rows.
 */
export default function CalendarScreen() {
  const p = usePalette();
  const { t, lang, money, num, rtl } = useLocalization();
  const insets = useSafeAreaInsets();

  const ledger = useLedger((s) => s.ledger);
  const setDayKind = useLedger((s) => s.setDayKind);
  const addEvent = useLedger((s) => s.addEvent);
  const updateEvent = useLedger((s) => s.updateEvent);
  const removeEvent = useLedger((s) => s.removeEvent);

  const state = useMasroof();
  const settings = useMasroofSettings();
  const todayKey = useDayKey();

  const [monthOffset, setMonthOffset] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  // The day sheet hosts the event form itself, rather than stacking a second
  // modal over the first: `editing` is an event id, 'new', or null for the
  // day's own summary.
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const form = useEventDraft();

  /*
   * Suggestions read from the phone's own calendar — a flight, a dinner out.
   * Read-only and only ever a SUGGESTION: a day changes kind when he taps it,
   * never because a calendar entry said so (spec §9). Loaded silently when
   * access was already granted; otherwise only when he asks.
   */
  const [hints, setHints] = useState<Record<string, { kind: CalendarHint; title: string }>>({});
  const [hintNote, setHintNote] = useState<string | null>(null);

  // Local midnight of today; changes only when the day does.
  const now = useMemo(() => fromYmd(todayKey), [todayKey]);
  const view = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
  const year = view.getFullYear();
  const month = view.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const lead = (new Date(year, month, 1).getDay() + 6) % 7;

  async function loadHints(ask: boolean) {
    try {
      const access = ask ? await requestCalendarAccess() : await getCalendarAccess();
      if (access !== 'granted') {
        if (ask) setHintNote(t('mzCalHintsDenied'));
        return;
      }
      const from = new Date(year, month, 1);
      const to = new Date(year, month + 1, 0, 23, 59, 59);
      const events = await readDeviceEvents(from, to);
      const next: Record<string, { kind: CalendarHint; title: string }> = {};
      for (const e of events) {
        const kind = hintForTitle(e.title);
        if (!kind) continue;
        // A trip spans days; every day it covers is suggested. The end is
        // exclusive, so an all-day event ending at midnight covers one day.
        const first = ymd(new Date(e.start));
        const last = ymd(new Date(Math.max(e.start, e.end - 1)));
        for (let d = first; d <= last; d = addDays(d, 1)) {
          // Travel outranks an outing on the same day.
          if (next[d] == null || kind === 'travel') next[d] = { kind, title: e.title };
        }
      }
      setHints(next);
      setHintNote(ask && Object.keys(next).length === 0 ? t('mzCalHintsNone') : null);
    } catch {
      // No calendar module on this build, or the OS refused: no suggestions.
    }
  }

  useEffect(() => {
    void loadHints(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year, month]);

  const base = state != null && state.baseDaily > 0 ? state.baseDaily : (settings.baseDaily ?? 0);

  // Discretionary spending per day for the month on show. The engine carries
  // this for the current cycle; other months are read straight off the ledger
  // by the same definition of "spending" the engine uses.
  const spendByDate = useMemo(() => {
    const acc = new Map<string, number>();
    for (const x of ledger.tx) {
      if (!isDiscretionary(x)) continue;
      const d = new Date(x.ts);
      if (d.getFullYear() !== year || d.getMonth() !== month) continue;
      const key = ymd(d);
      acc.set(key, (acc.get(key) ?? 0) + x.amt);
    }
    return acc;
  }, [ledger.tx, year, month]);

  // Commitments and planned transfers land on a day-of-month.
  const dueByDay = useMemo(() => {
    const acc = new Map<number, { name: string; amt: number }[]>();
    const push = (day: number | null, name: string, amt: number) => {
      if (!day) return;
      const clamped = Math.min(Math.max(1, day), daysInMonth);
      const list = acc.get(clamped) ?? [];
      list.push({ name, amt });
      acc.set(clamped, list);
    };
    for (const k of ledger.commits) {
      if (k.paused) continue;
      // A bill already ticked for THIS month is not marked on this month's
      // grid; every other month still shows it, because it will fall due.
      if (monthOffset === 0 && isPaidFor(k, now)) continue;
      push(k.day, k[lang], k.amt ?? 0);
    }
    for (const tf of ledger.planTf) push(tf.day, t('plannedTransfers'), tf.amt);
    return acc;
  }, [ledger.commits, ledger.planTf, lang, t, daysInMonth, monthOffset, now]);

  const days: DayInfo[] = useMemo(() => {
    const cycleDays = new Map((state?.days ?? []).map((d) => [d.date, d]));
    const events = ledger.events ?? [];
    return Array.from({ length: daysInMonth }, (_, i) => {
      const day = i + 1;
      const date = ymd(new Date(year, month, day));
      const cycle = cycleDays.get(date) ?? null;
      const { kind, overridden } = cycle ?? kindOf(settings, date);
      const allowance = cycle != null && base > 0 ? cycle.allowance : base > 0 ? plannedFor(settings, date, base) : null;
      const happened = date <= todayKey;
      const spent = !happened ? null : cycle != null ? cycle.spent : (spendByDate.get(date) ?? 0);
      const over = cycle != null ? cycle.over > 0.5 : allowance != null && spent != null && spent > allowance + 0.5;
      return {
        date,
        day,
        kind,
        overridden,
        cycle,
        allowance,
        spent,
        over,
        events: events.filter((e) => e.date === date),
        due: dueByDay.get(day) ?? [],
      };
    });
  }, [state, ledger.events, settings, base, daysInMonth, year, month, todayKey, spendByDate, dueByDay]);

  const cells: (DayInfo | null)[] = [...Array.from({ length: lead }, () => null), ...days];

  const monthPlanned = days.reduce((a, d) => a + (d.allowance ?? 0), 0);
  const monthSpent = days.reduce((a, d) => a + (d.spent ?? 0), 0);
  const monthEvents = days.flatMap((d) => d.events);

  const info = selected != null ? (days.find((d) => d.date === selected) ?? null) : null;
  const row = { flexDirection: rtl ? ('row-reverse' as const) : ('row' as const) };

  function openDay(date: string) {
    setEditing(null);
    setSelected(date);
  }

  function closeSheet() {
    setSelected(null);
    setEditing(null);
  }

  function startEvent(e: PlanEvent | null, date: string) {
    form.setDraft(e ? draftOf(e) : blankDraft(date));
    setEditing(e ? e.id : 'new');
  }

  function saveEvent() {
    if (!form.event) return;
    if (editing === 'new') addEvent(form.event);
    else if (editing != null) updateEvent(editing, form.event);
    setEditing(null);
  }

  function deleteEvent(id: string) {
    Alert.alert(t('mzEvDeleteT'), t('mzEvDeleteB'), [
      { text: t('cancel'), style: 'cancel' },
      {
        text: t('mzEvDelete'),
        style: 'destructive',
        onPress: () => {
          removeEvent(id);
          setEditing(null);
        },
      },
    ]);
  }

  const priceOf = (k: DayKind): string | null =>
    base > 0 ? money(base * Math.max(0, settings.weights[k] ?? 1)) : null;

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={{
          padding: SPACE.lg,
          paddingTop: insets.top + SPACE.lg,
          paddingBottom: SPACE.xxl + 72,
        }}
      >
        <Title>{t('navCal')}</Title>

        <View style={[styles.monthNav, row]}>
          <Pressable
            onPress={() => setMonthOffset((m) => m - 1)}
            accessibilityRole="button"
            accessibilityLabel={t('mzDatePrevMonth')}
            style={styles.navBtn}
          >
            <Text style={{ color: p.accent, fontSize: FONT.large }}>{rtl ? '›' : '‹'}</Text>
          </Pressable>
          <Pressable
            onPress={() => setMonthOffset(0)}
            accessibilityRole="button"
            accessibilityLabel={`${MONTHS[lang][month]} ${year}. ${t('mzCalBackToday')}`}
            style={{ alignItems: 'center', minHeight: 44, justifyContent: 'center' }}
          >
            <Text style={[{ color: p.ink, fontSize: FONT.title, fontWeight: '800' }, TABULAR]}>
              {`${MONTHS[lang][month]} ${year}`}
            </Text>
            {monthOffset !== 0 ? (
              <Text style={{ color: p.accent, fontSize: FONT.micro }}>{t('mzCalBackToday')}</Text>
            ) : null}
          </Pressable>
          <Pressable
            onPress={() => setMonthOffset((m) => m + 1)}
            accessibilityRole="button"
            accessibilityLabel={t('mzDateNextMonth')}
            style={styles.navBtn}
          >
            <Text style={{ color: p.accent, fontSize: FONT.large }}>{rtl ? '‹' : '›'}</Text>
          </Pressable>
        </View>

        <View style={[styles.grid, row]}>
          {WEEK_ORDER.map((wd) => (
            <View key={`h${wd}`} style={styles.headCell}>
              <Text style={{ color: p.sub, fontSize: FONT.micro, fontWeight: '600' }} numberOfLines={1}>
                {WEEKDAYS_SHORT[lang][wd]}
              </Text>
            </View>
          ))}

          {cells.map((d, i) => {
            if (d == null) return <View key={`pad${i}`} style={styles.cellWrap} />;
            const hue = p.kinds[d.kind];
            const isToday = d.date === todayKey;
            // Days outside the running cycle are a forecast or history, not
            // the plan in force: same hue, quieter.
            const quiet = d.cycle == null;
            const label = [
              formatDay(d.date, lang),
              t(KIND_LABEL[d.kind]),
              d.allowance != null ? fill(t('mzCalA11yAllow'), { x: money(d.allowance) }) : '',
              d.spent != null && d.spent > 0 ? fill(t('mzCalA11ySpent'), { x: money(d.spent) }) : '',
              d.events.length > 0 ? fill(t('mzCalA11yEvents'), { n: num(d.events.length) }) : '',
            ]
              .filter(Boolean)
              .join('. ');
            return (
              <View key={d.date} style={styles.cellWrap}>
                <Pressable
                  onPress={() => openDay(d.date)}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  style={({ pressed }) => [
                    styles.cell,
                    {
                      backgroundColor: quiet ? withAlpha(hue.wash, 0.5) : hue.wash,
                      borderColor: isToday ? hue.solid : 'transparent',
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <View style={[styles.cellTop, row]}>
                    <Text
                      style={[
                        { color: hue.ink, fontSize: FONT.small, fontWeight: isToday ? '900' : '700' },
                        TABULAR,
                      ]}
                    >
                      {d.day}
                    </Text>
                    <View style={[row, { gap: 2, alignItems: 'center' }]}>
                      {d.events.length > 0 ? <View style={[styles.dot, { backgroundColor: p.accent }]} /> : null}
                      {d.due.length > 0 ? <View style={[styles.ring, { borderColor: p.ink }]} /> : null}
                    </View>
                  </View>
                  {d.allowance != null ? (
                    <Text
                      style={[
                        { color: p.ink, fontSize: FONT.micro, fontWeight: '600', textAlign: rtl ? 'right' : 'left' },
                        TABULAR,
                      ]}
                      numberOfLines={1}
                      maxFontSizeMultiplier={1.2}
                    >
                      {num(d.allowance)}
                    </Text>
                  ) : null}
                  {d.spent != null && d.spent > 0 ? (
                    <Text
                      style={[
                        {
                          color: d.over ? p.over : p.sub,
                          fontSize: FONT.micro,
                          fontWeight: d.over ? '800' : '400',
                          textAlign: rtl ? 'right' : 'left',
                        },
                        TABULAR,
                      ]}
                      numberOfLines={1}
                      maxFontSizeMultiplier={1.2}
                    >
                      −{num(d.spent)}
                    </Text>
                  ) : null}
                </Pressable>
              </View>
            );
          })}
        </View>

        {/* Legend: the hues, and the two marks. */}
        <View style={[styles.legend, row]}>
          {DAY_KINDS.map((k) => (
            <View key={k} style={[styles.legendItem, row, { backgroundColor: p.kinds[k].wash }]}>
              <Text style={{ fontSize: FONT.micro }}>{KIND_GLYPH[k]}</Text>
              <Text style={{ color: p.kinds[k].ink, fontSize: FONT.micro, fontWeight: '700' }}>
                {t(KIND_LABEL[k])}
              </Text>
            </View>
          ))}
        </View>
        <View style={[styles.legend, row, { marginTop: SPACE.sm }]}>
          <View style={[row, styles.mark]}>
            <View style={[styles.dot, { backgroundColor: p.accent }]} />
            <Caption>{t('mzCalLegendEvent')}</Caption>
          </View>
          <View style={[row, styles.mark]}>
            <View style={[styles.ring, { borderColor: p.ink }]} />
            <Caption>{t('mzCalLegendDue')}</Caption>
          </View>
        </View>
        <Caption style={{ marginTop: SPACE.sm }}>
          {base > 0 ? t('mzCalHint') : t('mzCalHintNoBase')}
        </Caption>

        {Object.keys(hints).length === 0 ? (
          <View style={{ marginTop: SPACE.md }}>
            <Button label={t('mzCalHintsLoad')} variant="secondary" onPress={() => void loadHints(true)} />
            {hintNote ? <Caption style={{ marginTop: SPACE.xs }}>{hintNote}</Caption> : null}
          </View>
        ) : null}

        <View style={{ height: SPACE.lg }} />

        {base > 0 ? (
          <Card>
            <Title>{`${MONTHS[lang][month]} ${year}`}</Title>
            <Row label={t('mzCalMonthPlanned')} value={money(monthPlanned)} />
            <Row
              label={t('mzCalMonthSpent')}
              value={money(monthSpent)}
              valueColor={monthSpent > monthPlanned + 0.5 ? p.over : p.ink}
            />
          </Card>
        ) : null}

        {monthEvents.length > 0 ? (
          <Card>
            <Title>{t('mzCalMonthEvents')}</Title>
            {monthEvents.map((e) => (
              <Row
                key={e.id}
                label={`${e.title} · ${formatDay(e.date, lang)}`}
                value={`${e.direction === 'in' ? '+' : '−'} ${money(e.amount)}`}
                valueColor={e.direction === 'in' ? p.positive : p.negative}
                onPress={() => {
                  setSelected(e.date);
                  startEvent(e, e.date);
                }}
              />
            ))}
          </Card>
        ) : null}
      </ScrollView>

      <Sheet
        visible={info != null}
        title={
          info == null
            ? ''
            : editing == null
              ? formatDay(info.date, lang)
              : editing === 'new'
                ? t('mzEvAddT')
                : t('mzEvEditT')
        }
        onClose={editing != null ? () => setEditing(null) : closeSheet}
        onSubmit={editing != null ? saveEvent : undefined}
        submitLabel={editing === 'new' ? t('mzEvAddBtn') : t('mzSave')}
        canSubmit={form.valid}
        destructive={
          editing != null && editing !== 'new'
            ? { label: t('mzEvDelete'), onPress: () => deleteEvent(editing) }
            : undefined
        }
      >
        {info == null ? null : editing != null ? (
          <EventFields draft={form.draft} patch={form.patch} groups={groupNames(ledger.events)} />
        ) : (
          <>
            {info.allowance != null ? (
              <View style={{ marginBottom: SPACE.md }}>
                <Row label={t('mzCalDayAllowance')} value={money(info.allowance)} />
                {info.spent != null ? (
                  <Row
                    label={t('mzCalDaySpent')}
                    value={money(info.spent)}
                    valueColor={info.over ? p.over : p.ink}
                  />
                ) : null}
                {info.cycle != null && info.cycle.saved > 0.5 ? (
                  <Row label={t('mzCalDaySaved')} value={money(info.cycle.saved)} valueColor={p.positive} />
                ) : null}
                {info.cycle != null && info.cycle.over > 0.5 ? (
                  <Row label={t('mzCalDayOver')} value={money(info.cycle.over)} valueColor={p.over} />
                ) : null}
                {info.cycle != null && info.cycle.recovering > 0.5 ? (
                  <Caption style={{ marginTop: SPACE.sm }}>
                    {fill(t('mzCalDayRecovering'), {
                      x: money(info.cycle.recovering),
                      p: money(info.cycle.planned),
                    })}
                  </Caption>
                ) : null}
              </View>
            ) : null}

            {hints[info.date] && hints[info.date]!.kind !== info.kind ? (
              <View style={{ marginBottom: SPACE.md }}>
                <Caption>{t('mzCalHintFound').replace('{title}', hints[info.date]!.title)}</Caption>
                <View style={{ marginTop: SPACE.xs }}>
                  <Button
                    label={t('mzCalHintApply').replace(
                      '{kind}',
                      t(hints[info.date]!.kind === 'travel' ? 'mzKindTravel' : 'mzKindOuting'),
                    )}
                    variant="secondary"
                    onPress={() => setDayKind(info.date, hints[info.date]!.kind)}
                  />
                </View>
              </View>
            ) : null}

            <Body style={{ fontWeight: '700', marginBottom: SPACE.sm }}>{t('mzCalDayKind')}</Body>
            <KindOptions value={info.kind} onPick={(k) => setDayKind(info.date, k)} priceOf={priceOf} />
            {info.overridden ? (
              <View style={{ marginTop: SPACE.sm }}>
                <Button
                  label={t('mzKindBackToPattern')}
                  variant="secondary"
                  onPress={() => setDayKind(info.date, null)}
                />
              </View>
            ) : null}

            {info.due.length > 0 ? (
              <View style={{ marginTop: SPACE.lg }}>
                <Body style={{ fontWeight: '700' }}>{t('mzCalDayDue')}</Body>
                {info.due.map((d, i) => (
                  <Row key={i} label={d.name} value={money(d.amt)} />
                ))}
              </View>
            ) : null}

            <View style={{ marginTop: SPACE.lg }}>
              <Body style={{ fontWeight: '700' }}>{t('mzEvents')}</Body>
              {info.events.length === 0 ? (
                <Caption style={{ marginTop: SPACE.xs }}>{t('mzCalDayNoEvents')}</Caption>
              ) : (
                info.events.map((e) => (
                  <Row
                    key={e.id}
                    label={e.title}
                    value={`${e.direction === 'in' ? '+' : '−'} ${money(e.amount)}`}
                    valueColor={e.direction === 'in' ? p.positive : p.negative}
                    onPress={() => startEvent(e, info.date)}
                  />
                ))
              )}
              <View style={{ marginTop: SPACE.md, marginBottom: SPACE.sm }}>
                <Button label={t('mzCalAddEvent')} onPress={() => startEvent(null, info.date)} />
              </View>
            </View>
          </>
        )}
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  monthNav: { alignItems: 'center', justifyContent: 'space-between', paddingVertical: SPACE.md },
  navBtn: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  grid: { flexWrap: 'wrap' },
  headCell: { width: `${100 / 7}%`, alignItems: 'center', paddingBottom: SPACE.xs },
  cellWrap: { width: `${100 / 7}%`, padding: 2 },
  cell: {
    minHeight: 66,
    borderRadius: RADIUS.sm,
    borderWidth: 2,
    paddingVertical: 3,
    paddingHorizontal: 4,
  },
  cellTop: { alignItems: 'center', justifyContent: 'space-between' },
  dot: { width: 6, height: 6, borderRadius: 3 },
  ring: { width: 6, height: 6, borderRadius: 3, borderWidth: 1.5 },
  legend: { flexWrap: 'wrap', gap: SPACE.sm, marginTop: SPACE.md },
  legendItem: {
    alignItems: 'center',
    gap: 4,
    paddingVertical: 3,
    paddingHorizontal: SPACE.sm,
    borderRadius: RADIUS.pill,
  },
  mark: { alignItems: 'center', gap: SPACE.xs + 2 },
});
