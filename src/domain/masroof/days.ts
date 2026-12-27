import type { DayKind, MasroofSettings } from './types';

/**
 * Calendar-day helpers shared by the allowance engine, the card plan and the
 * timeline. A day here is a LOCAL calendar date written 'YYYY-MM-DD' — the
 * allowance belongs to the day the user lived, so nothing in this file goes
 * through UTC or through a timestamp without saying so.
 */

const pad = (n: number): string => String(n).padStart(2, '0');

/** The local calendar date of `d`, as 'YYYY-MM-DD'. */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local midnight at the start of a 'YYYY-MM-DD' day. */
export function fromYmd(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

/** `date` moved by `n` whole days, as 'YYYY-MM-DD'. Safe across DST. */
export function addDays(date: string, n: number): string {
  const d = fromYmd(date);
  return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
}

/** Every date from `from` to `to`, inclusive. Empty when `to` is before `from`. */
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** [start, end] timestamps covering the whole local day, for filtering `Tx.ts`. */
export function dayBounds(date: string): { from: number; to: number } {
  const d = fromYmd(date);
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
  return { from: d.getTime(), to: next.getTime() - 1 };
}

/** The kind of `date`: an override if one exists, else the weekly pattern. */
export function kindOf(m: MasroofSettings, date: string): { kind: DayKind; overridden: boolean } {
  const over = m.dayOverrides[date];
  if (over) return { kind: over, overridden: true };
  return { kind: m.weekPattern[fromYmd(date).getDay()] ?? 'work', overridden: false };
}

/** base × weight for `date` — the day's cost with no deficit to recover. */
export function plannedFor(m: MasroofSettings, date: string, baseDaily: number): number {
  const { kind } = kindOf(m, date);
  return Math.max(0, baseDaily) * Math.max(0, m.weights[kind] ?? 1);
}

/**
 * The salary cycle containing `now`: from the most recent payday to the day
 * before the next one. A payday beyond the month's length lands on its last
 * day, so the 31st still means "end of February" in February.
 */
export function cycleBounds(payday: number, now: Date): { start: string; end: string } {
  const clamp = (y: number, m: number) =>
    Math.min(Math.max(1, Math.round(payday) || 1), new Date(y, m + 1, 0).getDate());
  const y = now.getFullYear();
  const m = now.getMonth();
  const thisPay = new Date(y, m, clamp(y, m));
  const start = now.getTime() >= thisPay.getTime() ? thisPay : new Date(y, m - 1, clamp(y, m - 1));
  const nextPay = new Date(start.getFullYear(), start.getMonth() + 1, clamp(start.getFullYear(), start.getMonth() + 1));
  return { start: ymd(start), end: addDays(ymd(nextPay), -1) };
}

/** The Monday-to-Sunday week containing `date`. */
export function weekBounds(date: string): { start: string; end: string } {
  const dow = fromYmd(date).getDay(); // 0 = Sunday
  const sinceMonday = (dow + 6) % 7;
  const start = addDays(date, -sinceMonday);
  return { start, end: addDays(start, 6) };
}
