import type { GoalIndicators, TimelinePoint } from './masroof/types';
import type { Ledger } from './types';

/**
 * Events, projection to a date, and the daily goal indicators.
 * Contract: `docs/masroof-spec.md` §7.
 * PLACEHOLDER — signatures fixed, bodies owned by the timeline workstream.
 */
export interface TimelineOptions {
  /** AED→EGP rate. */
  fx?: number;
  /**
   * What today did to the goal, in AED: positive when the day is closing
   * under its allowance, negative when over. Supplied by whoever ran the
   * allowance engine, so this module does not have to run it again.
   */
  todayDelta?: number;
}

/** Where everything stands on `date` (a future 'YYYY-MM-DD' or a Date). */
export function projectTo(
  _ledger: Ledger,
  _date: string | Date,
  _now: Date = new Date(),
  _opts: TimelineOptions = {},
): TimelinePoint {
  throw new Error('projectTo not implemented yet');
}

/** One point per month-end from now for `months` months, events applied. */
export function timeline(
  _ledger: Ledger,
  _months: number,
  _now: Date = new Date(),
  _opts: TimelineOptions = {},
): TimelinePoint[] {
  throw new Error('timeline not implemented yet');
}

export function goalIndicators(
  _ledger: Ledger,
  _now: Date = new Date(),
  _opts: TimelineOptions = {},
): GoalIndicators {
  throw new Error('goalIndicators not implemented yet');
}
