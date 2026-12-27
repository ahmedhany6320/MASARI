import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { GoalIndicators, SweepPlan } from '../../domain';
import { useLocalization, usePalette } from '../../store/selectors';
import { FONT, RADIUS, SPACE, TABULAR } from '../../theme/tokens';
import { daysWord, fill, formatMonth, goalMoney } from './format';

/**
 * The dream, every day.
 *
 * The allowance is only bearable because of what it buys, so the thing it
 * buys is on Home, directly under it: where the goal lands at this pace
 * against where he wants it, whether he is ahead or behind and by how many
 * days, and what today in particular did to it. The reachable figure is shown
 * as it is — the owner asked for the honest number, including when it falls
 * short of the dream.
 */

type Status = GoalIndicators['status'];

export function dreamStatusColor(
  status: Status,
  p: { positive: string; warn: string; over: string; sub: string; ink: string },
): string {
  switch (status) {
    case 'ahead':
    case 'on-track':
      return p.positive;
    case 'behind':
      return p.warn;
    case 'unreachable':
      return p.over;
    default:
      return p.sub;
  }
}

export function DreamStrip({
  goal,
  sweep,
  onPress,
}: {
  goal: GoalIndicators | null;
  /** This cycle's savings and where they went, when there are any. */
  sweep?: SweepPlan | null;
  onPress?: () => void;
}) {
  const p = usePalette();
  const { t, rtl, lang, money } = useLocalization();
  const align = { textAlign: rtl ? ('right' as const) : ('left' as const) };
  const row = { flexDirection: rtl ? ('row-reverse' as const) : ('row' as const) };

  const shell = (children: React.ReactNode, label: string) => (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: p.surface, borderColor: p.faint, opacity: pressed ? 0.85 : 1 },
      ]}
    >
      {children}
    </Pressable>
  );

  const header = (pill?: { text: string; color: string; wash: string }) => (
    <View style={[styles.header, row]}>
      <Text style={[styles.title, { color: p.ink }]}>🎯 {t('mzDream')}</Text>
      {pill ? (
        <View style={[styles.pill, { backgroundColor: pill.wash }]}>
          <Text style={{ color: pill.color, fontSize: FONT.small, fontWeight: '700' }}>{pill.text}</Text>
        </View>
      ) : null}
    </View>
  );

  if (goal == null) {
    return shell(
      <>
        {header()}
        <Text style={[styles.note, { color: p.sub }, align]}>{t('mzDreamNotReady')}</Text>
      </>,
      t('mzDream'),
    );
  }

  if (goal.status === 'unset' || !(goal.target > 0)) {
    return shell(
      <>
        {header()}
        <Text style={[styles.note, { color: p.sub }, align]}>{t('mzDreamUnset')}</Text>
      </>,
      t('mzDream'),
    );
  }

  const cur = goal.currency;
  const color = dreamStatusColor(goal.status, p);
  const wash =
    goal.status === 'behind' ? p.warnWash : goal.status === 'unreachable' ? p.overWash : p.positiveWash;
  const days = Math.abs(Math.round(goal.daysAhead));

  const pillText =
    goal.status === 'unreachable'
      ? t('mzDreamUnreachable')
      : goal.status === 'behind'
        ? days >= 1
          ? fill(t('mzDreamBehind'), { days: daysWord(days, lang) })
          : t('mzDreamBehindPlain')
        : goal.status === 'ahead'
          ? days >= 1
            ? fill(t('mzDreamAhead'), { days: daysWord(days, lang) })
            : t('mzDreamAheadPlain')
          : t('mzDreamOnTrack');

  const progress = Math.max(0, Math.min(1, Number.isFinite(goal.progress) ? goal.progress : 0));

  const todayDays = Math.abs(Math.round(goal.todayDays));
  const todayLine =
    goal.todayDelta > 0.5
      ? { text: fill(t('mzDreamTodayUp'), { x: goalMoney(goal.todayDelta, cur, lang) }), color: p.positive }
      : goal.todayDelta < -0.5
        ? {
            text:
              goal.todayDays <= -1
                ? fill(t('mzDreamTodayDownDays'), {
                    x: goalMoney(-goal.todayDelta, cur, lang),
                    days: daysWord(todayDays, lang),
                  })
                : fill(t('mzDreamTodayDown'), { x: goalMoney(-goal.todayDelta, cur, lang) }),
            color: p.over,
          }
        : null;

  const sweepLine =
    sweep != null && sweep.saved > 0.5
      ? sweep.toDebt > 0.5 && sweep.toGoal > 0.5
        ? fill(t('mzSweepBoth'), { s: money(sweep.saved), d: money(sweep.toDebt), g: money(sweep.toGoal) })
        : sweep.toDebt > 0.5
          ? fill(t('mzSweepDebt'), { s: money(sweep.saved) })
          : fill(t('mzSweepGoal'), { s: money(sweep.saved) })
      : null;

  return shell(
    <>
      {header({ text: pillText, color, wash })}

      <View style={[styles.figures, row]}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.label, { color: p.sub }, align]}>
            {goal.targetDate
              ? fill(t('mzDreamBy'), { date: formatMonth(goal.targetDate, lang) })
              : t('mzDreamAtPace')}
          </Text>
          <Text style={[styles.projected, { color: p.ink }, align, TABULAR]} numberOfLines={1} adjustsFontSizeToFit>
            {goalMoney(goal.projected, cur, lang)}
          </Text>
        </View>
        <View style={{ alignItems: rtl ? 'flex-start' : 'flex-end' }}>
          <Text style={[styles.label, { color: p.sub }]}>{t('mzDreamTarget')}</Text>
          <Text style={[styles.target, { color: p.sub }, TABULAR]}>{goalMoney(goal.target, cur, lang)}</Text>
        </View>
      </View>

      <View
        style={[styles.track, { backgroundColor: p.faint }]}
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }}
      >
        <View
          style={[
            styles.fill,
            { width: `${progress * 100}%`, backgroundColor: p.accent, [rtl ? 'right' : 'left']: 0 },
          ]}
        />
      </View>

      {goal.gap > 0.5 ? (
        <Text style={[styles.note, { color: p.sub }, align]}>
          {fill(t('mzDreamGap'), { x: goalMoney(goal.gap, cur, lang) })}
        </Text>
      ) : (
        <Text style={[styles.note, { color: p.positive }, align]}>{t('mzDreamReached')}</Text>
      )}

      {todayLine ? (
        <Text style={[styles.today, { color: todayLine.color }, align]}>{todayLine.text}</Text>
      ) : null}
      {sweepLine ? <Text style={[styles.note, { color: p.sub }, align]}>{sweepLine}</Text> : null}
    </>,
    `${t('mzDream')}. ${pillText}. ${goalMoney(goal.projected, cur, lang)}`,
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: RADIUS.lg, borderWidth: StyleSheet.hairlineWidth, padding: SPACE.lg, marginBottom: SPACE.md },
  header: { alignItems: 'center', justifyContent: 'space-between', gap: SPACE.sm },
  title: { fontSize: FONT.body, fontWeight: '800' },
  pill: { paddingVertical: 4, paddingHorizontal: SPACE.md, borderRadius: RADIUS.pill },
  figures: { alignItems: 'flex-end', justifyContent: 'space-between', gap: SPACE.md, marginTop: SPACE.md },
  label: { fontSize: FONT.micro },
  projected: { fontSize: FONT.large, fontWeight: '800' },
  target: { fontSize: FONT.small, fontWeight: '600' },
  track: { height: 10, borderRadius: RADIUS.pill, overflow: 'hidden', marginTop: SPACE.md },
  fill: { position: 'absolute', top: 0, bottom: 0, borderRadius: RADIUS.pill },
  note: { fontSize: FONT.small, lineHeight: FONT.small * 1.5, marginTop: SPACE.sm },
  today: { fontSize: FONT.small, lineHeight: FONT.small * 1.5, fontWeight: '700', marginTop: SPACE.sm },
});
