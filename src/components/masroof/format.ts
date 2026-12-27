import {
  CURRENCY_LABEL,
  formatAmount,
  formatEgp,
  formatMoney,
  fromYmd,
  type DayKind,
  type Lang,
  type MealSlot,
} from '../../domain';
import { MONTHS, type StringKey } from '../../i18n';

/**
 * Words and glyphs for the allowance screens.
 *
 * Everything here is presentation: which string names a day kind, which glyph
 * stands for a meal, how a calendar day is written. No arithmetic — every
 * figure these screens show comes out of `src/domain`.
 */

/** Fills `{name}` placeholders. Unknown placeholders are left as written. */
export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : whole,
  );
}

export const KIND_LABEL: Record<DayKind, StringKey> = {
  work: 'mzKindWork',
  fast: 'mzKindFast',
  home: 'mzKindHome',
  outing: 'mzKindOuting',
  travel: 'mzKindTravel',
};

/** One line on what the kind means for spending. */
export const KIND_HINT: Record<DayKind, StringKey> = {
  work: 'mzKindWorkHint',
  fast: 'mzKindFastHint',
  home: 'mzKindHomeHint',
  outing: 'mzKindOutingHint',
  travel: 'mzKindTravelHint',
};

export const KIND_GLYPH: Record<DayKind, string> = {
  work: '💼',
  fast: '🌙',
  home: '🏠',
  outing: '🎈',
  travel: '✈️',
};

export const SLOT_LABEL: Record<MealSlot, StringKey> = {
  breakfast: 'mzSlotBreakfast',
  lunch: 'mzSlotLunch',
  dinner: 'mzSlotDinner',
  iftar: 'mzSlotIftar',
  suhoor: 'mzSlotSuhoor',
  groceries: 'mzSlotGroceries',
  outing: 'mzSlotOuting',
  meals: 'mzSlotMeals',
};

export const SLOT_GLYPH: Record<MealSlot, string> = {
  breakfast: '☕',
  lunch: '🍛',
  dinner: '🥗',
  iftar: '🌇',
  suhoor: '✨',
  groceries: '🛒',
  outing: '🎟️',
  meals: '🍽️',
};

/** Index 0 = Sunday, matching `Date.getDay()` and `MasroofSettings.weekPattern`. */
export const WEEKDAYS: Record<Lang, string[]> = {
  ar: ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};

/** Column headers for a month grid: narrow enough for a seventh of a phone. */
export const WEEKDAYS_SHORT: Record<Lang, string[]> = {
  ar: ['حد', 'اتنين', 'تلات', 'أربع', 'خميس', 'جمعة', 'سبت'],
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
};

/**
 * Weekday indices in the order a week is shown: Monday first, because the
 * allowance engine's week (and the weekly cash withdrawal) starts on Monday.
 */
export const WEEK_ORDER: readonly number[] = [1, 2, 3, 4, 5, 6, 0];

/** "الخميس 27 ديسمبر" / "Thursday, Dec 27". */
export function formatDay(date: string, lang: Lang): string {
  const d = fromYmd(date);
  const wd = WEEKDAYS[lang][d.getDay()] ?? '';
  const month = MONTHS[lang][d.getMonth()] ?? '';
  return lang === 'ar' ? `${wd} ${d.getDate()} ${month}` : `${wd}, ${month} ${d.getDate()}`;
}

/** "27 ديسمبر 2026" / "Dec 27, 2026". */
export function formatFullDate(date: string, lang: Lang): string {
  const d = fromYmd(date);
  const month = MONTHS[lang][d.getMonth()] ?? '';
  return lang === 'ar'
    ? `${d.getDate()} ${month} ${d.getFullYear()}`
    : `${month} ${d.getDate()}, ${d.getFullYear()}`;
}

/** "أبريل 2027" / "Apr 2027". */
export function formatMonth(date: string, lang: Lang): string {
  const d = fromYmd(date);
  return `${MONTHS[lang][d.getMonth()] ?? ''} ${d.getFullYear()}`;
}

/** An amount in the goal's own currency. */
export function goalMoney(n: number, currency: 'EGP' | 'AED', lang: Lang): string {
  return currency === 'EGP' ? formatEgp(n, lang) : formatMoney(n, lang);
}

/** The bare currency label, for figures drawn larger than their unit. */
export function aedLabel(lang: Lang): string {
  return CURRENCY_LABEL[lang].aed;
}

/**
 * A count of days, worded. Arabic counts are not one rule with a plural `s`:
 * one day, two days (a dual), three-to-ten (plural), eleven and up (singular
 * again). Getting it wrong is the difference between copy that sounds like a
 * person and copy that sounds like a form.
 */
export function daysWord(n: number, lang: Lang): string {
  const k = Math.abs(Math.round(n));
  if (lang === 'en') return k === 1 ? '1 day' : `${formatAmount(k)} days`;
  if (k === 1) return 'يوم';
  if (k === 2) return 'يومين';
  if (k >= 3 && k <= 10) return `${k} أيام`;
  return `${formatAmount(k)} يوم`;
}

/** True for a well-formed 'YYYY-MM-DD' that names a real calendar day. */
export function isYmd(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = fromYmd(s);
  const [y, m, day] = s.split('-').map(Number);
  return d.getFullYear() === y && d.getMonth() + 1 === m && d.getDate() === day;
}
