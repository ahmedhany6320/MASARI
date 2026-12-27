import { describe, expect, it } from 'vitest';
import { hintForTitle, hintsForEvents, normalizeTitle } from './calendarHints';

// The suite runs with TZ=UTC (vitest.config.ts), so local dates are UTC dates.
const at = (iso: string) => Date.parse(iso);

describe('hintForTitle', () => {
  it('suggests travel for trips, in Arabic and English', () => {
    for (const t of ['سفر القاهرة', 'رحلة دهب', 'طيارة 7 الصبح', 'المطار', 'إجازة العيد', 'Flight EK923', 'Trip to Cairo', 'Airport pickup']) {
      expect(hintForTitle(t)).toBe('travel');
    }
  });

  it('suggests an outing for going out', () => {
    for (const t of ['عشا مع أحمد', 'خروجة مع الشلة', 'سينما', 'عيد ميلاد سارة', 'غداء شغل', 'Dinner with Omar', 'Birthday party', 'Movie night']) {
      expect(hintForTitle(t)).toBe('outing');
    }
  });

  it('prefers travel when both kinds of word appear', () => {
    expect(hintForTitle('Dinner then airport')).toBe('travel');
    expect(hintForTitle('عشا قبل السفر')).toBe('travel');
  });

  it('ignores diacritics, tatweel and alef/ta-marbuta spelling variants', () => {
    expect(hintForTitle('سَفَر')).toBe('travel');
    expect(hintForTitle('رحـــلة')).toBe('travel');
    expect(hintForTitle('اجازه')).toBe('travel');
    expect(normalizeTitle('إجازة')).toBe(normalizeTitle('اجازه'));
  });

  it('accepts common Arabic prefixes but not words that merely contain the letters', () => {
    expect(hintForTitle('للمطار')).toBe('travel');
    expect(hintForTitle('والسينما')).toBe('outing');
    // "مسافة" (distance) shares letters with "سفر" but is not travel.
    expect(hintForTitle('مسافة الجري')).toBeNull();
  });

  it('matches English whole words only', () => {
    expect(hintForTitle('Buy a tripod')).toBeNull();
    expect(hintForTitle('Dentist')).toBeNull();
    expect(hintForTitle('Team standup')).toBeNull();
  });

  it('returns null for empty or ordinary titles', () => {
    expect(hintForTitle('')).toBeNull();
    expect(hintForTitle('دكتور الأسنان')).toBeNull();
    expect(hintForTitle('اجتماع')).toBeNull();
    // "tomorrow" and a first name, not lunch and a wedding.
    expect(hintForTitle('اجتماع غداً')).toBeNull();
    expect(hintForTitle('كلم فرح')).toBeNull();
  });
});

describe('hintsForEvents', () => {
  it('marks each day a multi-day trip covers, with an exclusive end', () => {
    const out = hintsForEvents([
      { title: 'Trip to Cairo', start: at('2026-12-30T00:00:00Z'), end: at('2027-01-02T00:00:00Z'), allDay: true },
    ]);
    expect(out).toEqual({ '2026-12-30': 'travel', '2026-12-31': 'travel', '2027-01-01': 'travel' });
  });

  it('lets travel win over an outing on the same day, in either order', () => {
    const outing = { title: 'Dinner', start: at('2026-12-28T19:00:00Z'), end: at('2026-12-28T21:00:00Z') };
    const trip = { title: 'Flight', start: at('2026-12-28T06:00:00Z'), end: at('2026-12-28T09:00:00Z') };
    expect(hintsForEvents([outing, trip])).toEqual({ '2026-12-28': 'travel' });
    expect(hintsForEvents([trip, outing])).toEqual({ '2026-12-28': 'travel' });
  });

  it('skips events with no hint and caps absurdly long ones', () => {
    expect(hintsForEvents([{ title: 'Work', start: at('2026-12-28T09:00:00Z'), end: at('2026-12-28T17:00:00Z') }])).toEqual({});
    const long = hintsForEvents([
      { title: 'Vacation', start: at('2027-01-01T00:00:00Z'), end: at('2027-06-01T00:00:00Z'), allDay: true },
    ]);
    expect(Object.keys(long)).toHaveLength(31);
  });

  it('handles a zero-length or backwards event as a single day', () => {
    expect(hintsForEvents([{ title: 'party', start: at('2026-12-28T20:00:00Z'), end: at('2026-12-28T20:00:00Z') }])).toEqual({
      '2026-12-28': 'outing',
    });
  });
});
