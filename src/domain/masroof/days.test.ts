import { describe, expect, it } from 'vitest';
import { addDays, cycleBounds, dayBounds, eachDay, fromYmd, kindOf, plannedFor, weekBounds, ymd } from './days';
import { defaultMasroofSettings } from './defaults';

describe('calendar days', () => {
  it('round-trips a local date', () => {
    expect(ymd(fromYmd('2026-12-27'))).toBe('2026-12-27');
    expect(ymd(new Date(2027, 0, 5, 23, 59))).toBe('2027-01-05');
  });

  it('moves across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });

  it('lists a range inclusively and tolerates an empty one', () => {
    expect(eachDay('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(eachDay('2027-01-02', '2027-01-01')).toEqual([]);
  });

  it('bounds a whole day', () => {
    const b = dayBounds('2026-12-27');
    expect(b.to - b.from).toBe(864e5 - 1);
  });
});

describe('the kind of a day', () => {
  const m = { ...defaultMasroofSettings(), weekPattern: ['outing', 'fast', 'work', 'work', 'fast', 'home', 'outing'] as const };
  const s = { ...m, weekPattern: [...m.weekPattern] };

  it('follows the weekly pattern', () => {
    expect(kindOf(s, '2026-12-28').kind).toBe('fast'); // Monday
    expect(kindOf(s, '2026-12-25').kind).toBe('home'); // Friday
    expect(kindOf(s, '2026-12-27').kind).toBe('outing'); // Sunday
  });

  it('lets one date override the pattern', () => {
    const o = { ...s, dayOverrides: { '2026-12-28': 'work' as const } };
    expect(kindOf(o, '2026-12-28')).toEqual({ kind: 'work', overridden: true });
  });

  it('prices a day as base times weight', () => {
    expect(plannedFor(s, '2026-12-29', 45)).toBe(45); // Tuesday, work
    expect(plannedFor(s, '2026-12-28', 45)).toBeCloseTo(45 * 0.45, 6); // fast
    expect(plannedFor(s, '2026-12-27', 45)).toBeCloseTo(81, 6); // outing
  });
});

describe('cycle and week bounds', () => {
  it('runs payday to the day before the next', () => {
    expect(cycleBounds(1, new Date(2026, 11, 27))).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(cycleBounds(25, new Date(2026, 11, 27))).toEqual({ start: '2026-12-25', end: '2027-01-24' });
    expect(cycleBounds(25, new Date(2026, 11, 10))).toEqual({ start: '2026-11-25', end: '2026-12-24' });
  });

  it('clamps a payday the month does not have', () => {
    expect(cycleBounds(31, new Date(2027, 1, 10))).toEqual({ start: '2027-01-31', end: '2027-02-27' });
  });

  it('weeks run Monday to Sunday', () => {
    expect(weekBounds('2026-12-27')).toEqual({ start: '2026-12-21', end: '2026-12-27' }); // a Sunday
    expect(weekBounds('2026-12-28')).toEqual({ start: '2026-12-28', end: '2027-01-03' }); // a Monday
  });
});
