import { Pressable, StyleSheet, Text, View } from 'react-native';
import { DAY_KINDS, type DayKind } from '../../domain';
import { useLocalization, usePalette } from '../../store/selectors';
import { FONT, RADIUS, SPACE, TABULAR } from '../../theme/tokens';
import { Sheet } from '../fields';
import { Button, Caption } from '../ui';
import { KIND_GLYPH, KIND_HINT, KIND_LABEL, fill, formatDay } from './format';

/**
 * The day's kind, as a thing to tap.
 *
 * Filled with the kind's own hue — the same hue the ring and the calendar
 * cell use — so the chip is a label and a legend at once. The caret says it
 * opens; a kind that came from a one-off override rather than the weekly
 * rhythm carries a dot, because "why is Tuesday violet?" deserves an answer
 * on the chip itself.
 */
export function DayKindChip({
  kind,
  overridden,
  onPress,
}: {
  kind: DayKind;
  overridden?: boolean;
  onPress?: () => void;
}) {
  const p = usePalette();
  const { t, rtl } = useLocalization();
  const hue = p.kinds[kind];
  const label = t(KIND_LABEL[kind]);
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={fill(t('mzKindChipA11y'), { kind: label })}
      hitSlop={6}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: hue.solid,
          flexDirection: rtl ? 'row-reverse' : 'row',
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      <Text style={styles.glyph}>{KIND_GLYPH[kind]}</Text>
      <Text style={[styles.chipLabel, { color: hue.on }]}>{label}</Text>
      {overridden ? <View style={[styles.dot, { backgroundColor: hue.on }]} /> : null}
      {onPress ? <Text style={[styles.caret, { color: hue.on }]}>▾</Text> : null}
    </Pressable>
  );
}

/**
 * The five kinds as large rows: glyph, name, what it means, what it costs.
 *
 * Rows rather than a row of chips, because this is a decision with a price —
 * the figure on the far edge is what the day would be planned at — and a
 * price needs room to be read before it is tapped.
 */
export function KindOptions({
  value,
  onPick,
  priceOf,
}: {
  value: DayKind | null;
  onPick: (k: DayKind) => void;
  /** The planned figure for a kind, already formatted; omitted when unknown. */
  priceOf?: (k: DayKind) => string | null;
}) {
  const p = usePalette();
  const { t, rtl } = useLocalization();
  return (
    <View style={{ gap: SPACE.sm }} accessibilityRole="radiogroup">
      {DAY_KINDS.map((k) => {
        const hue = p.kinds[k];
        const on = k === value;
        const price = priceOf ? priceOf(k) : null;
        return (
          <Pressable
            key={k}
            onPress={() => onPick(k)}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            accessibilityLabel={`${t(KIND_LABEL[k])}. ${t(KIND_HINT[k])}${price ? `. ${price}` : ''}`}
            style={({ pressed }) => [
              styles.option,
              {
                flexDirection: rtl ? 'row-reverse' : 'row',
                backgroundColor: on ? hue.wash : 'transparent',
                borderColor: on ? hue.solid : p.faint,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <View style={[styles.optionGlyph, { backgroundColor: hue.wash }]}>
              <Text style={{ fontSize: 20 }}>{KIND_GLYPH[k]}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={{
                  color: on ? hue.ink : p.ink,
                  fontSize: FONT.body,
                  fontWeight: '700',
                  textAlign: rtl ? 'right' : 'left',
                }}
              >
                {t(KIND_LABEL[k])}
              </Text>
              <Text style={{ color: p.sub, fontSize: FONT.small, textAlign: rtl ? 'right' : 'left' }}>
                {t(KIND_HINT[k])}
              </Text>
            </View>
            {price ? (
              <Text style={[{ color: on ? hue.ink : p.ink, fontSize: FONT.body, fontWeight: '700' }, TABULAR]}>
                {price}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/** A bottom sheet for changing one date's kind. */
export function DayKindSheet({
  visible,
  date,
  kind,
  overridden,
  priceOf,
  onPick,
  onClose,
}: {
  visible: boolean;
  date: string;
  kind: DayKind;
  overridden: boolean;
  priceOf?: (k: DayKind) => string | null;
  /** `null` returns the date to the weekly rhythm. */
  onPick: (k: DayKind | null) => void;
  onClose: () => void;
}) {
  const { t, lang } = useLocalization();
  return (
    <Sheet visible={visible} title={formatDay(date, lang)} onClose={onClose}>
      <Caption style={{ marginBottom: SPACE.md }}>{t('mzKindSheetHint')}</Caption>
      <KindOptions value={kind} onPick={onPick} priceOf={priceOf} />
      {overridden ? (
        <View style={{ marginTop: SPACE.md }}>
          <Button label={t('mzKindBackToPattern')} variant="secondary" onPress={() => onPick(null)} />
        </View>
      ) : null}
      <View style={{ height: SPACE.md }} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignItems: 'center',
    gap: SPACE.xs + 2,
    minHeight: 44,
    paddingHorizontal: SPACE.lg,
    borderRadius: RADIUS.pill,
  },
  glyph: { fontSize: 18 },
  chipLabel: { fontSize: FONT.body, fontWeight: '700' },
  caret: { fontSize: FONT.small, opacity: 0.9 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  option: {
    alignItems: 'center',
    gap: SPACE.md,
    minHeight: 64,
    paddingVertical: SPACE.sm,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.md,
    borderWidth: 1.5,
  },
  optionGlyph: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
