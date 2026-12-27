import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { OverspendChoice, OverspendOptions } from '../../domain';
import { useLocalization, usePalette } from '../../store/selectors';
import { FONT, RADIUS, SPACE, TABULAR } from '../../theme/tokens';
import { fill, formatDay } from './format';

/**
 * "You went over. How do we make it up?" — the 'ask' policy.
 *
 * Three choices, each with tomorrow's figure under it, because the honest way
 * to ask is to show the price of every answer: spread it thin over the month,
 * pay it back faster this week, or leave the days alone and let the dream
 * take it. Nothing is pre-selected; until he chooses, the engine spreads it
 * over the month (the gentlest reading) and this card stays up.
 */
export function OverspendChooser({
  pending,
  today,
  onChoose,
}: {
  pending: OverspendOptions;
  /** Today's date, to word "today" differently from an earlier day. */
  today: string;
  onChoose: (choice: OverspendChoice) => void;
}) {
  const p = usePalette();
  const { t, money, rtl, lang } = useLocalization();

  const options: { id: OverspendChoice; title: string; note: string; tomorrow: number }[] = [
    { id: 'month', title: t('mzAskMonth'), note: t('mzAskMonthNote'), tomorrow: pending.ifMonth },
    { id: 'week', title: t('mzAskWeek'), note: t('mzAskWeekNote'), tomorrow: pending.ifWeek },
    { id: 'goal', title: t('mzAskGoal'), note: t('mzAskGoalNote'), tomorrow: pending.ifGoal },
  ];

  const heading =
    pending.date === today
      ? fill(t('mzAskTitleToday'), { x: money(pending.amount) })
      : fill(t('mzAskTitleDay'), { x: money(pending.amount), day: formatDay(pending.date, lang) });

  return (
    <View style={[styles.card, { backgroundColor: p.surface, borderColor: p.over }]}>
      <Text style={[styles.title, { color: p.over, textAlign: rtl ? 'right' : 'left' }]}>{heading}</Text>
      <Text style={[styles.sub, { color: p.sub, textAlign: rtl ? 'right' : 'left' }]}>{t('mzAskSub')}</Text>

      <View style={{ gap: SPACE.sm, marginTop: SPACE.md }}>
        {options.map((o) => (
          <Pressable
            key={o.id}
            onPress={() => onChoose(o.id)}
            accessibilityRole="button"
            accessibilityLabel={`${o.title}. ${o.note}. ${fill(t('mzAskTomorrow'), { x: money(o.tomorrow) })}`}
            style={({ pressed }) => [
              styles.option,
              {
                flexDirection: rtl ? 'row-reverse' : 'row',
                borderColor: p.faint,
                backgroundColor: pressed ? p.surfaceMuted : 'transparent',
              },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.optTitle, { color: p.ink, textAlign: rtl ? 'right' : 'left' }]}>{o.title}</Text>
              <Text style={[styles.optNote, { color: p.sub, textAlign: rtl ? 'right' : 'left' }]}>{o.note}</Text>
            </View>
            <View style={{ alignItems: rtl ? 'flex-start' : 'flex-end' }}>
              <Text style={[styles.optNote, { color: p.sub }]}>{t('mzAskTomorrowLabel')}</Text>
              <Text style={[styles.optFigure, { color: p.ink }, TABULAR]}>{money(o.tomorrow)}</Text>
            </View>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: RADIUS.lg, borderWidth: 1.5, padding: SPACE.lg, marginBottom: SPACE.md },
  title: { fontSize: FONT.title, fontWeight: '800' },
  sub: { fontSize: FONT.small, lineHeight: FONT.small * 1.5, marginTop: SPACE.xs },
  option: {
    alignItems: 'center',
    gap: SPACE.md,
    minHeight: 64,
    paddingVertical: SPACE.sm + 2,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.md,
    borderWidth: 1,
  },
  optTitle: { fontSize: FONT.body, fontWeight: '700' },
  optNote: { fontSize: FONT.small, lineHeight: FONT.small * 1.45 },
  optFigure: { fontSize: FONT.title, fontWeight: '800' },
});
