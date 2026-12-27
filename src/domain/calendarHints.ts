/**
 * Device-calendar suggestions — the pure part (spec §9).
 *
 * Reads event titles the phone already has and SUGGESTS a day kind:
 * 'travel' for trips, 'outing' for going out. It never changes a day by
 * itself; the calendar screen shows the suggestion and the owner taps to
 * accept it. Titles never leave the phone.
 *
 * The keyword list is deliberately small and literal. A missed suggestion
 * costs nothing (the owner sets the day by hand, as today); a wrong one is
 * noise on the calendar. So only words that almost always mean the thing are
 * listed, in Arabic (Egyptian and MSA spellings) and English.
 */

export type CalendarHint = 'outing' | 'travel';

export interface CalendarEventLite {
  title: string;
  /** Epoch ms. */
  start: number;
  /** Epoch ms, exclusive. */
  end: number;
  allDay?: boolean;
}

/** Travel wins over outing when both match ("dinner at the airport hotel"). */
const TRAVEL_WORDS = [
  // Arabic
  'سفر',
  'سفرية',
  'مسافر',
  'رحلة',
  'رحله',
  'طيارة',
  'طياره',
  'طيران',
  'مطار',
  'فيزا',
  'إجازة',
  'اجازة',
  'اجازه',
  'أجازة',
  'عمرة',
  'عمره',
  'حج',
  // English
  'flight',
  'travel',
  'trip',
  'airport',
  'vacation',
  'holiday',
  'boarding',
  'visa',
] as const;

const OUTING_WORDS = [
  // Arabic
  'خروجة',
  'خروجه',
  'عشا',
  'عشاء',
  // Not 'غدا': without its tanween it is also "tomorrow" ("اجتماع غداً").
  'غداء',
  'فطار',
  'سحور',
  'مطعم',
  'كافيه',
  'قهوة مع',
  'سينما',
  'فيلم',
  'حفلة',
  'حفله',
  'عيد ميلاد',
  // Not 'فرح' (wedding): it is also a common first name.
  'خطوبة',
  'مول',
  'شوبينج',
  'تسوق',
  // English
  'dinner',
  'lunch',
  'brunch',
  'breakfast with',
  'restaurant',
  'cafe',
  'café',
  'coffee with',
  'cinema',
  'movie',
  'concert',
  'party',
  'birthday',
  'wedding',
  'mall',
  'shopping',
  'outing',
  'drinks',
] as const;

/** Strips Arabic diacritics and tatweel, unifies alef/ya/ta-marbuta forms, lowercases. */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // harakat, superscript alef, tatweel
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

const norm = (words: readonly string[]) => [...new Set(words.map(normalizeTitle))];
const TRAVEL = norm(TRAVEL_WORDS);
const OUTING = norm(OUTING_WORDS);

/** Latin words must match whole words ("trip" not in "tripod"); Arabic matches as written. */
function contains(haystack: string, needle: string): boolean {
  if (/^[a-z ]+$/.test(needle)) {
    const re = new RegExp(`(^|[^a-z])${needle.replace(/ /g, '\\s+')}($|[^a-z])`);
    return re.test(haystack);
  }
  // Arabic: a word boundary is a space, punctuation or the string edge. The
  // prefixes و/ف/ب/ل/ال are allowed in front ("والسفر", "للمطار").
  const re = new RegExp(`(^|[^\\u0600-\\u06FF])(و|ف|ب|ل|ال|وال|بال|لل)?${needle}($|[^\\u0600-\\u06FF])`);
  return re.test(haystack);
}

/** The suggestion for one event title, or null when nothing obvious matches. */
export function hintForTitle(title: string): CalendarHint | null {
  const t = normalizeTitle(title ?? '');
  if (!t) return null;
  if (TRAVEL.some((w) => contains(t, w))) return 'travel';
  if (OUTING.some((w) => contains(t, w))) return 'outing';
  return null;
}

/** Local calendar date, YYYY-MM-DD. */
function localDate(ms: number): string {
  const d = new Date(ms);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/** A multi-day event longer than this is not walked day by day (a 3-month "trip" is noise). */
const MAX_SPAN_DAYS = 31;

/**
 * Suggestions per local date for the given events, travel beating outing on
 * the same day. A multi-day event suggests every day it covers.
 */
export function hintsForEvents(events: CalendarEventLite[]): Record<string, CalendarHint> {
  const out: Record<string, CalendarHint> = {};
  for (const e of events) {
    const hint = hintForTitle(e.title);
    if (!hint || !Number.isFinite(e.start)) continue;
    const end = Number.isFinite(e.end) && e.end > e.start ? e.end : e.start + 1;
    // `end` is exclusive: an all-day event on the 5th ends at 00:00 on the 6th.
    const lastMs = end - 1;
    const cursor = new Date(e.start);
    cursor.setHours(12, 0, 0, 0);
    for (let i = 0; i < MAX_SPAN_DAYS; i++) {
      const key = localDate(cursor.getTime());
      if (key > localDate(lastMs)) break;
      if (out[key] !== 'travel') out[key] = hint;
      cursor.setDate(cursor.getDate() + 1);
    }
  }
  return out;
}
