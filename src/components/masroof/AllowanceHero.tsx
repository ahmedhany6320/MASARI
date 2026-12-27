import { StyleSheet, Text, View } from 'react-native';
import type { GoalIndicators, MasroofSettings, MasroofState } from '../../domain';
import { useLocalization, usePalette } from '../../store/selectors';
import { FONT, RADIUS, SPACE, TABULAR, withAlpha } from '../../theme/tokens';
import { AllowanceRing } from './AllowanceRing';
import { aedLabel, daysWord, fill } from './format';
import { overSpreadLine, topSuggestion, whyLine } from './words';

/**
 * Today's مصروف — the one thing Home is.
 *
 * The card takes the day's colour: blue on a work day, violet when fasting,
 * magenta for an outing. The figure in the middle is what is LEFT, because
 * that is the question at a till; the dial around it is the same fact for the
 * eye. Underneath, one sentence on why the figure is what it is.
 *
 * Going over changes the card, not just a number on it. The wash turns from
 * the day's hue to the firm colour, the figure becomes the amount over, and
 * the sentence says what that did — plainly, and then what happens next,
 * because the product's promise is that one bad day is felt and then
 * absorbed, not carried into tomorrow whole.
 */
export function AllowanceHero({
  state,
  settings,
  goal,
}: {
  state: MasroofState;
  settings: MasroofSettings;
  goal: GoalIndicators | null;
}) {
  const p = usePalette();
  const { t, money, num, lang } = useLocalization();
  const w = { t, money, lang };

  const d = state.today;
  const hue = p.kinds[d.kind];
  const over = d.over > 0;
  const untouched = !over && d.spent <= 0;
  const spentOut = !over && d.spent > 0 && d.remaining <= 0;

  const caption = over
    ? t('mzHeroOver')
    : untouched
      ? t('mzHeroYours')
      : spentOut
        ? t('mzHeroDone')
        : t('mzHeroLeft');
  const figure = over ? d.over : d.remaining;
  const figureColor = over ? p.over : hue.ink;

  const why = whyLine(state, w);
  const hint = topSuggestion(state, w);
  const spread = overSpreadLine(state, settings, w);
  const lateDays = goal != null && goal.todayDays <= -1 ? Math.abs(Math.round(goal.todayDays)) : 0;

  const a11y = over
    ? fill(t('mzHeroA11yOver'), { x: money(d.over), a: money(d.allowance) })
    : fill(t('mzHeroA11y'), { x: money(d.remaining), a: money(d.allowance) });

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: over ? p.overWash : hue.wash, borderColor: over ? p.over : withAlpha(hue.solid, 0.35) },
      ]}
    >
      <AllowanceRing
        allowance={d.allowance}
        spent={d.spent}
        color={hue.solid}
        overColor={p.over}
        trackColor={withAlpha(over ? p.over : hue.solid, 0.16)}
        accessibilityLabel={a11y}
      >
        <Text style={[styles.caption, { color: over ? p.over : p.sub }]} maxFontSizeMultiplier={1.3}>
          {caption}
        </Text>
        <Text
          style={[styles.figure, { color: figureColor }, TABULAR]}
          numberOfLines={1}
          adjustsFontSizeToFit
          maxFontSizeMultiplier={1.15}
        >
          {num(figure)}
        </Text>
        <Text style={[styles.unit, { color: figureColor }]} maxFontSizeMultiplier={1.3}>
          {aedLabel(lang)}
        </Text>
        {!untouched ? (
          <Text style={[styles.of, { color: p.sub }, TABULAR]} maxFontSizeMultiplier={1.3}>
            {fill(t('mzHeroSpentOf'), { s: num(d.spent), a: num(d.allowance) })}
          </Text>
        ) : null}
      </AllowanceRing>

      {over ? (
        <View style={styles.lines}>
          <Text style={[styles.firm, { color: p.over }]}>
            {fill(t('mzOverBy'), { x: money(d.over) })}
            {lateDays > 0 ? ` ${fill(t('mzOverDreamLate'), { days: daysWord(lateDays, lang) })}` : ''}
          </Text>
          {spread ? <Text style={[styles.why, { color: p.ink }]}>{spread}</Text> : null}
        </View>
      ) : (
        <View style={styles.lines}>
          <Text
            style={[
              styles.why,
              { color: why.tone === 'firm' ? p.over : p.ink, fontWeight: why.tone === 'firm' ? '700' : '500' },
            ]}
          >
            {why.text}
          </Text>
          {hint ? (
            <Text style={[styles.hint, { color: hint.tone === 'firm' ? p.over : p.sub }]}>{hint.text}</Text>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: RADIUS.lg + 6,
    borderWidth: 1,
    paddingVertical: SPACE.xl,
    paddingHorizontal: SPACE.lg,
    alignItems: 'center',
    marginBottom: SPACE.md,
  },
  caption: { fontSize: FONT.small, fontWeight: '600', textAlign: 'center' },
  figure: { fontSize: 64, lineHeight: 72, fontWeight: '800', textAlign: 'center' },
  unit: { fontSize: FONT.body, fontWeight: '700', marginTop: -4, textAlign: 'center' },
  of: { fontSize: FONT.small, marginTop: SPACE.xs, textAlign: 'center' },
  lines: { marginTop: SPACE.lg, gap: SPACE.xs, alignSelf: 'stretch' },
  why: { fontSize: FONT.body, lineHeight: FONT.body * 1.5, textAlign: 'center' },
  firm: { fontSize: FONT.body, lineHeight: FONT.body * 1.5, fontWeight: '800', textAlign: 'center' },
  hint: { fontSize: FONT.small, lineHeight: FONT.small * 1.5, textAlign: 'center' },
});
