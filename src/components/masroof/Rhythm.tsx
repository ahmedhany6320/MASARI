import { Pressable, StyleSheet, Text, View } from 'react-native';
import { DAY_KINDS, type DayKind } from '../../domain';
import type { StringKey } from '../../i18n';
import { useLocalization, usePalette } from '../../store/selectors';
import { FONT, RADIUS, SPACE } from '../../theme/tokens';
import { KIND_GLYPH, KIND_LABEL, WEEKDAYS, WEEK_ORDER } from './format';

/**
 * The weekly rhythm: which kind of day each weekday usually is.
 *
 * Patterns are indexed like `Date.getDay()` — 0 is Sunday — because that is
 * how `MasroofSettings.weekPattern` is stored. They are DRAWN Monday-first,
 * because that is where the allowance week starts.
 */

export interface RhythmPreset {
  id: string;
  label: StringKey;
  pattern: DayKind[];
}

/**
 * One-tap starting points. These are shapes, not money — proposing "Mondays
 * and Thursdays are fasting days" writes no figure anyone has to trust — and
 * none is applied unless it is tapped.
 */
export const RHYTHM_PRESETS: RhythmPreset[] = [
  {
    id: 'satsun',
    label: 'mzPresetSatSun',
    //        Sun       Mon     Tue     Wed     Thu     Fri     Sat
    pattern: ['outing', 'work', 'work', 'work', 'work', 'home', 'outing'],
  },
  {
    id: 'fast',
    label: 'mzPresetFast',
    pattern: ['outing', 'fast', 'work', 'work', 'fast', 'home', 'outing'],
  },
  {
    id: 'frisat',
    label: 'mzPresetFriSat',
    pattern: ['work', 'work', 'work', 'work', 'work', 'home', 'outing'],
  },
];

export function samePattern(a: readonly DayKind[], b: readonly DayKind[]): boolean {
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

export function RhythmPresets({
  value,
  onPick,
}: {
  /** The pattern in force, or `null` when none has been chosen. */
  value: readonly DayKind[] | null;
  onPick: (pattern: DayKind[]) => void;
}) {
  const p = usePalette();
  const { t, rtl } = useLocalization();
  return (
    <View style={[styles.presets, { flexDirection: rtl ? 'row-reverse' : 'row' }]} accessibilityRole="radiogroup">
      {RHYTHM_PRESETS.map((preset) => {
        const on = value != null && samePattern(value, preset.pattern);
        return (
          <Pressable
            key={preset.id}
            onPress={() => onPick([...preset.pattern])}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            style={[
              styles.preset,
              { borderColor: on ? p.accent : p.faint, backgroundColor: on ? p.accentWash : 'transparent' },
            ]}
          >
            <Text style={{ color: on ? p.accentDeep : p.ink, fontSize: FONT.small, fontWeight: on ? '700' : '500' }}>
              {t(preset.label)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * Weekdays down, kinds across: one tap sets one day.
 *
 * A grid rather than seven pickers, because the rhythm is a shape and is
 * easier to get right when all of it is visible at once — "fasting" reads as
 * two violet marks in one column, and a mistake reads as a mark out of place.
 */
export function RhythmGrid({
  value,
  onChange,
}: {
  value: readonly DayKind[];
  onChange: (pattern: DayKind[]) => void;
}) {
  const p = usePalette();
  const { t, rtl, lang } = useLocalization();
  const row = { flexDirection: rtl ? ('row-reverse' as const) : ('row' as const) };

  return (
    <View>
      <View style={[styles.gridRow, row]}>
        <View style={styles.dayLabel} />
        {DAY_KINDS.map((k) => (
          <View key={k} style={styles.headCell}>
            <Text style={{ color: p.kinds[k].ink, fontSize: FONT.micro, fontWeight: '700' }} numberOfLines={1}>
              {t(KIND_LABEL[k])}
            </Text>
          </View>
        ))}
      </View>

      {WEEK_ORDER.map((wd) => {
        const current = value[wd] ?? 'work';
        const dayName = WEEKDAYS[lang][wd] ?? '';
        return (
          <View key={wd} style={[styles.gridRow, row]} accessibilityRole="radiogroup" accessibilityLabel={dayName}>
            <View style={styles.dayLabel}>
              <Text style={{ color: p.ink, fontSize: FONT.small, fontWeight: '600', textAlign: rtl ? 'right' : 'left' }}>
                {dayName}
              </Text>
            </View>
            {DAY_KINDS.map((k) => {
              const on = current === k;
              const hue = p.kinds[k];
              return (
                <Pressable
                  key={k}
                  onPress={() => {
                    const next = [...value];
                    next[wd] = k;
                    onChange(next);
                  }}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`${dayName}: ${t(KIND_LABEL[k])}`}
                  style={styles.cell}
                >
                  <View
                    style={[
                      styles.mark,
                      {
                        backgroundColor: on ? hue.solid : 'transparent',
                        borderColor: on ? hue.solid : p.faint,
                      },
                    ]}
                  >
                    <Text style={{ fontSize: 16, opacity: on ? 1 : 0.28 }}>{KIND_GLYPH[k]}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  presets: { flexWrap: 'wrap', gap: SPACE.sm },
  preset: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
  },
  gridRow: { alignItems: 'center' },
  dayLabel: { width: 68 },
  headCell: { flex: 1, alignItems: 'center', paddingBottom: SPACE.xs },
  cell: { flex: 1, height: 48, alignItems: 'center', justifyContent: 'center' },
  mark: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
