import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { fromYmd, ymd } from '../../domain';
import { MONTHS } from '../../i18n';
import { useLocalization, usePalette } from '../../store/selectors';
import { FONT, RADIUS, SPACE, TABULAR } from '../../theme/tokens';
import { Field } from '../fields';
import { WEEKDAYS_SHORT, WEEK_ORDER, formatFullDate } from './format';

/**
 * A date picker made of the same month grid the calendar tab uses.
 *
 * Built here rather than pulled in: a native date picker is a new binary, and
 * an event's date is usually months away ("the ticket in April"), which a
 * spinner makes tedious and a typed 'YYYY-MM-DD' makes error-prone. Collapsed
 * it is one row showing the date in words; opened, it is a month to tap in,
 * with the year a single tap away for the far-off ones.
 */
export function DateField({
  label,
  hint,
  value,
  onChange,
  min,
  startOpen = false,
}: {
  label: string;
  hint?: string;
  /** 'YYYY-MM-DD' */
  value: string;
  onChange: (date: string) => void;
  /** Earliest pickable date, 'YYYY-MM-DD'. */
  min?: string;
  startOpen?: boolean;
}) {
  const p = usePalette();
  const { lang, rtl, t } = useLocalization();
  const [open, setOpen] = useState(startOpen);

  const picked = fromYmd(value);
  // The month on show, tracked apart from the value so browsing does not
  // change the date until a day is actually tapped.
  const [view, setView] = useState(() => ({ y: picked.getFullYear(), m: picked.getMonth() }));

  const daysInMonth = new Date(view.y, view.m + 1, 0).getDate();
  // Monday-first column of the 1st.
  const lead = (new Date(view.y, view.m, 1).getDay() + 6) % 7;
  const cells: (number | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];

  const move = (months: number) =>
    setView((v) => {
      const d = new Date(v.y, v.m + months, 1);
      return { y: d.getFullYear(), m: d.getMonth() };
    });

  const today = ymd(new Date());
  const row = { flexDirection: rtl ? ('row-reverse' as const) : ('row' as const) };

  const navButton = (glyph: string, months: number, a11y: string) => (
    <Pressable
      onPress={() => move(months)}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      style={styles.nav}
    >
      <Text style={{ color: p.accent, fontSize: FONT.title, fontWeight: '700' }}>{glyph}</Text>
    </Pressable>
  );

  return (
    <Field label={label} hint={hint}>
      <Pressable
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${formatFullDate(value, lang)}`}
        accessibilityState={{ expanded: open }}
        style={[styles.summary, row, { borderColor: open ? p.accent : p.faint }]}
      >
        <Text style={[{ color: p.ink, fontSize: FONT.body, fontWeight: '700' }, TABULAR]}>
          {formatFullDate(value, lang)}
        </Text>
        <Text style={{ color: p.sub, fontSize: FONT.small }}>{open ? '▴' : '▾'}</Text>
      </Pressable>

      {open ? (
        <View style={[styles.panel, { borderColor: p.faint, backgroundColor: p.surfaceMuted }]}>
          <View style={[styles.navRow, row]}>
            <View style={row}>
              {navButton(rtl ? '»' : '«', -12, t('mzDatePrevYear'))}
              {navButton(rtl ? '›' : '‹', -1, t('mzDatePrevMonth'))}
            </View>
            <Text style={[{ color: p.ink, fontSize: FONT.body, fontWeight: '700' }, TABULAR]}>
              {`${MONTHS[lang][view.m] ?? ''} ${view.y}`}
            </Text>
            <View style={row}>
              {navButton(rtl ? '‹' : '›', 1, t('mzDateNextMonth'))}
              {navButton(rtl ? '«' : '»', 12, t('mzDateNextYear'))}
            </View>
          </View>

          <View style={[styles.grid, row]}>
            {WEEK_ORDER.map((wd) => (
              <View key={`h${wd}`} style={styles.headCell}>
                <Text style={{ color: p.sub, fontSize: FONT.micro }} numberOfLines={1}>
                  {WEEKDAYS_SHORT[lang][wd]}
                </Text>
              </View>
            ))}
            {cells.map((day, i) => {
              if (day == null) return <View key={`p${i}`} style={styles.cell} />;
              const date = ymd(new Date(view.y, view.m, day));
              const on = date === value;
              const off = min != null && date < min;
              return (
                <Pressable
                  key={date}
                  disabled={off}
                  onPress={() => {
                    onChange(date);
                    setOpen(false);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on, disabled: off }}
                  accessibilityLabel={formatFullDate(date, lang)}
                  style={styles.cell}
                >
                  <View
                    style={[
                      styles.day,
                      {
                        backgroundColor: on ? p.accent : 'transparent',
                        borderColor: date === today && !on ? p.accent : 'transparent',
                      },
                    ]}
                  >
                    <Text
                      style={[
                        {
                          color: on ? p.onAccent : p.ink,
                          opacity: off ? 0.3 : 1,
                          fontSize: FONT.small,
                          fontWeight: on ? '800' : '500',
                        },
                        TABULAR,
                      ]}
                    >
                      {day}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
    </Field>
  );
}

const styles = StyleSheet.create({
  summary: {
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
    borderBottomWidth: 1,
    marginTop: SPACE.sm,
    paddingVertical: SPACE.sm,
  },
  panel: { borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, padding: SPACE.sm, marginTop: SPACE.sm },
  navRow: { alignItems: 'center', justifyContent: 'space-between' },
  nav: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  grid: { flexWrap: 'wrap' },
  headCell: { width: `${100 / 7}%`, alignItems: 'center', paddingVertical: SPACE.xs },
  cell: { width: `${100 / 7}%`, height: 44, alignItems: 'center', justifyContent: 'center' },
  day: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
