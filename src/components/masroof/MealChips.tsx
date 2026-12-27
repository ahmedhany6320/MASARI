import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { MealBudget, MealSlot } from '../../domain';
import { useLocalization, usePalette } from '../../store/selectors';
import { FONT, RADIUS, SPACE, TABULAR, type KindHue } from '../../theme/tokens';
import { SLOT_GLYPH, SLOT_LABEL, fill } from './format';

/**
 * Today's allowance, split by meal — and the way a purchase is logged.
 *
 * Each chip is both a figure ("lunch: 20") and a button ("I just bought
 * lunch"). That doubling is the point: the moment he is about to pay is the
 * moment he looks at what the slot allows, and the same tap that answers
 * "how much?" opens the sheet that records it. The last chip is everything
 * that is not a meal, so the row is a complete answer to "what did you buy?".
 */
export function MealChips({
  meals,
  hue,
  onPick,
}: {
  meals: MealBudget[];
  hue: KindHue;
  /** A slot, or `null` for "something else". */
  onPick: (slot: MealSlot | null) => void;
}) {
  const p = usePalette();
  const { t, rtl, money } = useLocalization();

  return (
    <View style={[styles.row, { flexDirection: rtl ? 'row-reverse' : 'row' }]}>
      {meals.map((m) => {
        const label = t(SLOT_LABEL[m.slot]);
        return (
          <Pressable
            key={m.slot}
            onPress={() => onPick(m.slot)}
            accessibilityRole="button"
            accessibilityLabel={fill(t('mzMealA11y'), { slot: label, amount: money(m.budget) })}
            style={({ pressed }) => [
              styles.chip,
              { backgroundColor: hue.wash, borderColor: hue.solid, opacity: pressed ? 0.8 : 1 },
            ]}
          >
            <View style={[styles.top, { flexDirection: rtl ? 'row-reverse' : 'row' }]}>
              <Text style={{ fontSize: 16 }}>{SLOT_GLYPH[m.slot]}</Text>
              <Text style={[styles.label, { color: hue.ink }]} numberOfLines={1}>
                {label}
              </Text>
            </View>
            <Text style={[styles.amount, { color: p.ink, textAlign: rtl ? 'right' : 'left' }, TABULAR]}>
              {money(m.budget)}
            </Text>
            {m.optional ? (
              <Text style={[styles.tag, { color: p.sub, textAlign: rtl ? 'right' : 'left' }]}>
                {t('mzOptional')}
              </Text>
            ) : null}
          </Pressable>
        );
      })}

      <Pressable
        onPress={() => onPick(null)}
        accessibilityRole="button"
        accessibilityLabel={t('mzOtherSpend')}
        style={({ pressed }) => [
          styles.chip,
          styles.other,
          { borderColor: p.faint, backgroundColor: p.surface, opacity: pressed ? 0.8 : 1 },
        ]}
      >
        <Text style={{ color: p.accent, fontSize: FONT.title, fontWeight: '700' }}>＋</Text>
        <Text style={[styles.label, { color: p.ink }]} numberOfLines={2}>
          {t('mzOtherSpend')}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexWrap: 'wrap', gap: SPACE.sm },
  chip: {
    flexGrow: 1,
    flexBasis: '30%',
    minHeight: 72,
    paddingVertical: SPACE.sm + 2,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    justifyContent: 'center',
  },
  other: { alignItems: 'center', borderStyle: 'dashed' },
  top: { alignItems: 'center', gap: SPACE.xs + 2 },
  label: { fontSize: FONT.small, fontWeight: '700', flexShrink: 1 },
  amount: { fontSize: FONT.title, fontWeight: '800', marginTop: 2 },
  tag: { fontSize: FONT.micro, marginTop: 1 },
});
