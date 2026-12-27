import { useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import {
  addDays,
  cardPlan,
  cardPosition,
  cashWeek,
  evaluateFinancialState,
  eventImpact,
  formatAmount,
  formatMoney,
  goalIndicators,
  groupEvents,
  masroof,
  plannedFor,
  projectTo,
  safeSpend,
  savingSummary,
  timeline,
  tripSummary,
  withMasroofDefaults,
  ymd,
  type CardPlan,
  type CardPosition,
  type EventGroup,
  type EventImpact,
  type FinancialState,
  type GoalIndicators,
  type Ledger,
  type MasroofSettings,
  type MasroofState,
  type PlanEvent,
  type SafeSpend,
  type SavingSummary,
  type TimelinePoint,
  type TripSummary,
} from '../domain';
import type { Capacity } from '../domain';
import { STRINGS, isRtl, type StringKey } from '../i18n';
import { paletteFor, type Palette } from '../theme/tokens';
import { useLedger } from './useLedger';

/**
 * Derived money figures.
 *
 * Recomputed from the ledger rather than stored, so they can never disagree
 * with the transactions behind them. The clock is read once per recompute and
 * handed to the pure engine.
 */
export function useSafeSpend(): SafeSpend {
  const ledger = useLedger((s) => s.ledger);
  const fxRate = useLedger((s) => s.settings.fxRate);
  return useMemo(() => safeSpend(ledger, fxRate, new Date()), [ledger, fxRate]);
}

/**
 * The whole financial picture, from the one entry point.
 *
 * Screens should read this rather than calling domain functions individually:
 * the figures here are guaranteed to describe the same goal, the same month
 * and the same instant, which separate calls were not. `state.detail` holds
 * everything `useSafeSpend` returned, so a screen can move across a field at
 * a time.
 */
export function useFinancialState(): FinancialState {
  const ledger = useLedger((s) => s.ledger);
  const fxRate = useLedger((s) => s.settings.fxRate);
  return useMemo(
    () => evaluateFinancialState(ledger, new Date(), { fx: fxRate }),
    [ledger, fxRate],
  );
}

export function useCardPosition(): CardPosition {
  const ledger = useLedger((s) => s.ledger);
  return useMemo(() => cardPosition(ledger), [ledger]);
}

export function useSavingSummary(): SavingSummary {
  const ledger = useLedger((s) => s.ledger);
  return useMemo(() => savingSummary(ledger, new Date()), [ledger]);
}

export interface Localization {
  lang: 'ar' | 'en';
  rtl: boolean;
  t: (key: StringKey) => string;
  /** Amount with the salary-currency label. */
  money: (n: number) => string;
  /** Bare grouped amount, no label. */
  num: (n: number) => string;
}

export function useLocalization(): Localization {
  const lang = useLedger((s) => s.settings.lang);
  return useMemo(() => {
    const table = STRINGS[lang];
    return {
      lang,
      rtl: isRtl(lang),
      t: (key: StringKey) => table[key],
      money: (n: number) => formatMoney(n, lang),
      num: formatAmount,
    };
  }, [lang]);
}

export function usePalette(): Palette {
  const theme = useLedger((s) => s.settings.theme);
  return useMemo(() => paletteFor(theme), [theme]);
}


/**
 * Monthly saving capacity — the figure every goal projection is built on.
 *
 * Uses PROJECTED month spending rather than month-to-date. Before payday the
 * to-date figure reads as near-zero and would make every projection
 * absurdly optimistic; projecting the whole month at the observed pace is the
 * honest basis for a plan.
 */
/**
 * Goal-planning capacity, read from the one evaluation that produced it.
 *
 * This used to build its own: a second `safeSpend` call at a second clock
 * reading, with the month's living estimated from the BURN RATE — a
 * straight-line extrapolation of whatever had been recorded so far. With two
 * purchases logged that read as 193 a month against a planned 1,200, so the
 * goal screen announced 6,327 a month of saving where the engine reserved 923.
 */
export function useCapacity(): Capacity {
  const ledger = useLedger((s) => s.ledger);
  const fxRate = useLedger((s) => s.settings.fxRate);
  return useMemo(() => safeSpend(ledger, fxRate, new Date()).capacity, [ledger, fxRate]);
}


// ---------------------------------------------------------------------------
// مصروف — the daily allowance, the card/cash plan and the dream indicators.
// Contract: docs/masroof-spec.md. Shapes: src/domain/masroof/types.ts.
// ---------------------------------------------------------------------------

/**
 * Today's local date, as 'YYYY-MM-DD', re-rendering when it changes.
 *
 * An allowance belongs to a day, and the app is routinely left open (or
 * backgrounded) across midnight. Memoising on the ledger alone would go on
 * showing yesterday's figure until the next purchase was logged. The check
 * runs when the app returns to the foreground and once a minute while it is
 * visible — cheap, and the state only changes once a day.
 */
export function useDayKey(): string {
  const [day, setDay] = useState(() => ymd(new Date()));
  useEffect(() => {
    const check = () => {
      const next = ymd(new Date());
      setDay((prev) => (prev === next ? prev : next));
    };
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    const timer = setInterval(check, 60_000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, []);
  return day;
}

/**
 * Runs a derivation and turns a throw into `null`.
 *
 * Home is the screen the app opens on. A fault anywhere in an engine must
 * cost that screen one card, not the whole render — an app that will not open
 * cannot even be used to fix the entry that broke it.
 */
function safely<T>(fn: () => T): T | null {
  try {
    const v = fn();
    return v == null ? null : v;
  } catch {
    return null;
  }
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** The least an allowance state must hold for the UI to draw it. */
function usableMasroof(s: MasroofState | null): MasroofState | null {
  if (s == null || s.today == null) return null;
  if (!Array.isArray(s.days) || !Array.isArray(s.meals) || !Array.isArray(s.suggestions)) return null;
  if (!finite(s.today.allowance) || !finite(s.today.spent)) return null;
  return s;
}

/*
 * One allowance evaluation per (ledger, rate, day), shared by every hook
 * below. `useCardPlan` and `useGoalIndicators` both need figures out of the
 * allowance state; without this each would run the whole cycle again, and —
 * worse than the wasted work — at a second clock reading.
 */
let masroofMemo: { ledger: Ledger; fx: number; day: string; value: MasroofState | null } | null = null;

function masroofFor(ledger: Ledger, fx: number, day: string): MasroofState | null {
  if (masroofMemo && masroofMemo.ledger === ledger && masroofMemo.fx === fx && masroofMemo.day === day) {
    return masroofMemo.value;
  }
  const value = usableMasroof(safely(() => masroof(ledger, new Date(), { fx })));
  masroofMemo = { ledger, fx, day, value };
  return value;
}

/**
 * Allowance still to be lived in the current CASH week: what is left of
 * today, plus every later day up to the day before the next cash day.
 *
 * The week is `cashWeek` — anchored on the user's cash day, not on Monday —
 * because that is the span the card plan sizes the withdrawal for; measuring
 * a different seven days here would have the two halves of one sentence
 * ("this week's allowance" / "withdraw this much") talking about different
 * weeks. Today counts as its REMAINDER, not its allowance: the cash already
 * spent this morning is no longer something to withdraw for. A week that runs
 * past the end of the cycle has no engine days for its tail; those are taken
 * at their planned figure, which is what they will open at.
 */
export function weekAllowanceLeft(state: MasroofState, settings: MasroofSettings): number {
  const today = state.today.date;
  const { end } = cashWeek(settings.cashDay, today);
  const byDate = new Map(state.days.map((d) => [d.date, d]));
  let sum = Math.max(0, state.today.remaining);
  for (let d = addDays(today, 1); d <= end; d = addDays(d, 1)) {
    const known = byDate.get(d);
    sum += known ? known.allowance : plannedFor(settings, d, state.baseDaily);
  }
  return Number.isFinite(sum) ? sum : 0;
}

/**
 * What today is doing to the goal, in AED: the unspent part of the allowance
 * while the day is under, the overspend (negative) once it is over.
 */
export function todayDeltaOf(state: MasroofState): number {
  return state.today.remaining > 0 ? state.today.remaining : -Math.max(0, state.today.over);
}

/** The allowance settings with every default filled in. Never null. */
export function useMasroofSettings(): MasroofSettings {
  const saved = useLedger((s) => s.ledger.masroof);
  return useMemo(() => withMasroofDefaults(saved), [saved]);
}

/**
 * Today's مصروف and the cycle around it.
 *
 * `null` means the engine could not produce a state (it threw, or returned
 * something unusable) — distinct from a state whose `health` is 'unset',
 * which is the engine saying "no base figure yet, ask him".
 */
export function useMasroof(): MasroofState | null {
  const ledger = useLedger((s) => s.ledger);
  const fxRate = useLedger((s) => s.settings.fxRate);
  const day = useDayKey();
  return useMemo(() => masroofFor(ledger, fxRate, day), [ledger, fxRate, day]);
}

/** Card cap, weekly cash and the auto-debit. `null` when not derivable. */
export function useCardPlan(): CardPlan | null {
  const ledger = useLedger((s) => s.ledger);
  const fxRate = useLedger((s) => s.settings.fxRate);
  const day = useDayKey();
  return useMemo(() => {
    const m = masroofFor(ledger, fxRate, day);
    // With no allowance yet the option is omitted rather than sent as zero:
    // the plan's own fallback (planned figures) is the better guess, and a
    // zero would read as "nothing to withdraw".
    const opts =
      m != null && m.health !== 'unset'
        ? { weekAllowance: weekAllowanceLeft(m, withMasroofDefaults(ledger.masroof)) }
        : {};
    const plan = safely(() => cardPlan(ledger, new Date(), opts));
    if (plan == null || !finite(plan.cap) || !finite(plan.used) || plan.autoDebit == null) return null;
    return plan;
  }, [ledger, fxRate, day]);
}

/** The dream, as of today. `null` when not derivable. */
export function useGoalIndicators(): GoalIndicators | null {
  const ledger = useLedger((s) => s.ledger);
  const fxRate = useLedger((s) => s.settings.fxRate);
  const day = useDayKey();
  return useMemo(() => {
    const m = masroofFor(ledger, fxRate, day);
    const opts =
      m != null && m.health !== 'unset' ? { fx: fxRate, todayDelta: todayDeltaOf(m) } : { fx: fxRate };
    const g = safely(() => goalIndicators(ledger, new Date(), opts));
    if (g == null || !finite(g.target) || !finite(g.projected)) return null;
    return g;
  }, [ledger, fxRate, day]);
}

/** One point per month for `months` months. Empty when not derivable. */
export function useTimeline(months: number): TimelinePoint[] {
  const ledger = useLedger((s) => s.ledger);
  const fxRate = useLedger((s) => s.settings.fxRate);
  const day = useDayKey();
  return useMemo(() => {
    const m = masroofFor(ledger, fxRate, day);
    const opts = m != null && m.health !== 'unset' ? { fx: fxRate, todayDelta: todayDeltaOf(m) } : { fx: fxRate };
    const points = safely(() => timeline(ledger, months, new Date(), opts));
    return Array.isArray(points) ? points.filter((pt) => pt != null && typeof pt.date === 'string') : [];
  }, [ledger, fxRate, day, months]);
}

/**
 * Where everything stands on one date. For screens that ask about a date the
 * user picked (or a ledger with a hypothetical event in it), so it takes its
 * inputs rather than reading the store. `null` when not derivable.
 */
export function projectSafely(ledger: Ledger, date: string, fx: number): TimelinePoint | null {
  const pt = safely(() => projectTo(ledger, date, new Date(), { fx }));
  if (pt == null || !finite(pt.net)) return null;
  return pt;
}

/**
 * What one event — saved, or still being typed — does to the dream.
 * `null` when not derivable.
 */
export function eventImpactSafely(ledger: Ledger, event: PlanEvent, fx: number): EventImpact | null {
  const impact = safely(() => eventImpact(ledger, event, new Date(), { fx }));
  if (impact == null || !finite(impact.goalDeltaAtTarget)) return null;
  return impact;
}

/** A group of events read as one journey. `null` when not derivable. */
export function tripSummarySafely(ledger: Ledger, group: string, fx: number): TripSummary | null {
  const trip = safely(() => tripSummary(ledger, group, new Date(), { fx }));
  if (trip == null || trip.before == null || trip.after == null || !finite(trip.after.net)) return null;
  return trip;
}

/** Events gathered by group. Empty when not derivable. */
export function groupEventsSafely(events: PlanEvent[] | null | undefined): EventGroup[] {
  return safely(() => groupEvents(events)) ?? [];
}
