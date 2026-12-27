/**
 * The مصروف contract.
 *
 * Every type the allowance engine, the card/cash plan, the timeline, the UI
 * and the notifications share lives here, so the workstreams can be built in
 * parallel against one agreed shape. The intent behind each field is in
 * `docs/masroof-spec.md`; this file is that document made checkable.
 *
 * Dates are local calendar days as 'YYYY-MM-DD' — never timestamps — because
 * a day's allowance belongs to the day the user lived, not to an instant.
 */

/** What kind of day it is. Drives the planned figure and the meal split. */
export type DayKind = 'work' | 'fast' | 'home' | 'outing' | 'travel';

export const DAY_KINDS: readonly DayKind[] = ['work', 'fast', 'home', 'outing', 'travel'];

/** Where a deficit is spread. 'ask' lets the user choose per overspend. */
export type OverspendPolicy = 'month' | 'week' | 'ask';

/** The user's answer for one overspent day under the 'ask' policy. */
export type OverspendChoice = 'month' | 'week' | 'goal';

export type MealSlot =
  | 'breakfast'
  | 'lunch'
  | 'dinner'
  | 'iftar'
  | 'suhoor'
  | 'groceries'
  | 'outing'
  | 'meals';

export interface MealRatio {
  slot: MealSlot;
  /** Share of the day's allowance, 0–1. A kind's ratios sum to 1. */
  ratio: number;
  /** A slot the user often skips (dinner on a work day). */
  optional?: boolean;
}

/** Monthly ceiling on discretionary card spending, stepping down over time. */
export interface CardCapSettings {
  /** The cap for the first cycle. Null → derive from recent real card usage. */
  startCap: number | null;
  /** When the cap was first set, as a cycle key 'YYYY-MM'. */
  startCycle: string | null;
  /** Fraction removed each cycle, e.g. 0.15. */
  stepDown: number;
  /** The cap never goes below this. 0 = card for emergencies only. */
  floor: number;
  /** A figure the user fixed by hand; overrides the stepping. */
  pinned: number | null;
}

/** Everything the user (or the app, on his behalf) has decided. Persisted. */
export interface MasroofSettings {
  /** What a normal work day costs. Null until set or learned. */
  baseDaily: number | null;
  /** The floor as a share of the planned figure, 0–1. */
  floorRatio: number;
  /** Kind for each weekday; index 0 = Sunday … 6 = Saturday. */
  weekPattern: DayKind[];
  /** Per-date overrides of the pattern. */
  dayOverrides: Record<string, DayKind>;
  /** Cost of each kind relative to a work day (work = 1). */
  weights: Record<DayKind, number>;
  mealRatios: Record<DayKind, MealRatio[]>;
  overspendPolicy: OverspendPolicy;
  /** Under 'ask': the choice made for each overspent date. */
  overspendChoices: Record<string, OverspendChoice>;
  /** Day of month the salary lands. */
  payday: number;
  cardCap: CardCapSettings;
  /** Weekday the weekly cash withdrawal is suggested; 1 = Monday. */
  cashDay: number;
  /** Hide amounts in notification text. */
  privateNotifications: boolean;
}

/** A dated one-off: a planned trip, a ticket, an emergency already paid. */
export interface PlanEvent {
  id: string;
  title: string;
  /** 'YYYY-MM-DD' */
  date: string;
  /** Positive magnitude, in AED. */
  amount: number;
  direction: 'out' | 'in';
  /** 'planned' is a forecast; 'actual' already happened and is in the ledger. */
  status: 'planned' | 'actual';
  /** Groups related events ("نزلة مصر"), so a trip reads as one thing. */
  group?: string | null;
  note?: string | null;
}

// ---------------------------------------------------------------------------
// Engine outputs — derived, never persisted.
// ---------------------------------------------------------------------------

export interface MealBudget {
  slot: MealSlot;
  budget: number;
  optional: boolean;
}

export type SuggestionKind =
  | 'skip-optional-meal'
  | 'slot-overspent'
  | 'on-track'
  | 'ahead'
  | 'behind'
  | 'set-base'
  | 'tight-cycle';

/** A machine-readable hint; the UI and notifications turn it into words. */
export interface Suggestion {
  kind: SuggestionKind;
  /** Money the suggestion is about (what skipping saves, how far behind…). */
  amount?: number;
  slot?: MealSlot;
  /** Days the goal moves, when that is what the suggestion is about. */
  days?: number;
}

export interface MasroofDay {
  /** 'YYYY-MM-DD' */
  date: string;
  kind: DayKind;
  /** True when `kind` came from an override rather than the weekly pattern. */
  overridden: boolean;
  /** base × weight — what the day costs with no deficit to recover. */
  planned: number;
  /** The least this day may be squeezed to. */
  floor: number;
  /** THE figure: what may be spent on this day. */
  allowance: number;
  /** Discretionary spending recorded on the day. */
  spent: number;
  /** allowance − spent, floored at 0. */
  remaining: number;
  /** spent − allowance, floored at 0. */
  over: number;
  /** Deficit recovery taken out of this day's planned figure. */
  recovering: number;
  /** What the floor refused to take — charged to the goal. */
  absorbed: number;
  /** Closed days only: what went unspent and was swept. */
  saved: number;
  /** 'past' days are closed; 'today' is open; 'future' is a forecast. */
  phase: 'past' | 'today' | 'future';
}

export type CycleHealth =
  /** The plan fits what the cycle can afford. */
  | 'ok'
  /** It fits only by squeezing days toward the floor. */
  | 'tight'
  /** Even at the floor it does not fit; `shortBy` says by how much. */
  | 'short'
  /** No base figure yet, so there is nothing to plan. */
  | 'unset';

export interface SweepPlan {
  /** Saved this cycle, total. */
  saved: number;
  /** Of that, the part that goes to card debt first. */
  toDebt: number;
  /** And the part that reaches the goal. */
  toGoal: number;
}

export interface OverspendOptions {
  /** Tomorrow's allowance under each choice, so the user can compare. */
  ifMonth: number;
  ifWeek: number;
  /** Charge it to the goal instead: allowances unchanged. */
  ifGoal: number;
  /** The overspend being decided. */
  amount: number;
  date: string;
}

export interface MasroofState {
  /** Cycle bounds, inclusive, 'YYYY-MM-DD'. */
  cycleStart: string;
  cycleEnd: string;
  /** Days left in the cycle, including today. */
  daysLeft: number;
  health: CycleHealth;
  /** When `short`: how far the cycle is from affordable, in AED. */
  shortBy: number;

  /** The base figure in force and where it came from. */
  baseDaily: number;
  baseSource: 'set' | 'learned' | 'none';

  today: MasroofDay;
  meals: MealBudget[];
  /** Every day of the cycle, in order. */
  days: MasroofDay[];

  /** Deficit still being recovered across the remaining days. */
  deficit: number;
  /** Money the cycle's plan needs from today to the end. */
  plannedRemaining: number;
  sweep: SweepPlan;
  /** Present when the policy is 'ask' and an overspend awaits a decision. */
  pending: OverspendOptions | null;
  suggestions: Suggestion[];
}

export interface CardPlanState {
  /** The cap in force this cycle. */
  cap: number;
  /**
   * Where the cap came from. 'none' means there is no history to derive one
   * from yet — which the UI must be able to tell apart from a real cap of
   * zero ("card for emergencies only").
   */
  capSource: 'pinned' | 'set' | 'derived' | 'none';
  /** Discretionary card spending this cycle. */
  used: number;
  /** used / cap, 0–1+ (can exceed 1). */
  ratio: number;
  /** 'ok' below 70%, then 'warn' (70), 'high' (90), 'over' (100+). */
  level: 'ok' | 'warn' | 'high' | 'over';
  /** Next cycle's cap, after the step-down. */
  nextCap: number;
  /** Cash in hand now. */
  cashInHand: number;
  /** What to withdraw for the current week, after cash in hand. */
  withdrawNow: number;
  /** The date the weekly withdrawal is due, 'YYYY-MM-DD'. */
  nextCashDay: string;
  /** Allowance still planned for the current week. */
  weekPlanned: number;
  /** The statement the bank will auto-debit, and when. */
  autoDebit: { amount: number; date: string; daysAway: number; covered: boolean; shortBy: number };
  /** Card debt beyond this cycle's own spending — what "debt first" pays. */
  carriedDebt: number;
}

export interface TimelinePoint {
  /** 'YYYY-MM-DD' */
  date: string;
  bank: number;
  cash: number;
  cardOwed: number;
  /** bank + cash − cardOwed */
  net: number;
  /** The steering goal's standing on that date, in the goal's currency. */
  goalAmount: number;
  /** Events applied on or before this point, since the previous one. */
  events: PlanEvent[];
}

export interface GoalIndicators {
  goalId: string | null;
  currency: 'EGP' | 'AED';
  target: number;
  targetDate: string | null;
  /** Where the goal lands on the target date at the current pace. */
  projected: number;
  /** projected / target, 0–1+. */
  progress: number;
  /** target − projected, floored at 0. */
  gap: number;
  /** Positive = ahead of plan, negative = behind. */
  daysAhead: number;
  moneyAhead: number;
  /** What today did to the goal, in the goal's currency. */
  todayDelta: number;
  /** Days the goal moved because of today. Negative = later. */
  todayDays: number;
  /** The date the target is reached at this pace; null if never. */
  reachDate: string | null;
  status: 'ahead' | 'on-track' | 'behind' | 'unreachable' | 'unset';
}
