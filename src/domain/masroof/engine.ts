import { posts } from '../balances';
import { cardClaim } from '../card';
import { discretionaryIn } from '../classify';
import { cycleKey, settlementFor } from '../commitments';
import { salaryCycle } from '../cycle';
import { recommendFloor } from '../floor';
import type { Ledger } from '../types';
import { addDays, cycleBounds, dayBounds, eachDay, fromYmd, kindOf, weekBounds, ymd } from './days';
import { carriedCardDebt } from './debt';
import { withMasroofDefaults } from './defaults';
import type {
  CycleHealth,
  DayKind,
  MasroofDay,
  MasroofSettings,
  MasroofState,
  MealBudget,
  OverspendChoice,
  OverspendOptions,
  Suggestion,
} from './types';

/**
 * The allowance engine — the مصروف. Contract: `docs/masroof-spec.md` §4–5.
 *
 * WHAT IT DECIDES, AND IN WHAT ORDER
 *
 * A day costs `base × weight(kind)`. That is the plan. Real days do not
 * follow plans, so the cycle is replayed in order, carrying what has been
 * overspent as a deficit that the days still to come give back a little each —
 * never tomorrow alone. The owner was explicit on this: one expensive day must
 * be felt, and absorbed across the rest of the month, not turn the next
 * morning into a punishment.
 *
 * Saving works the other way and is deliberately NOT symmetric. A day that
 * closes under its allowance does not make tomorrow richer; the difference is
 * swept — to card debt first, then to the dream. If unspent money rolled
 * forward it would simply be spent a day later, and the goal would only ever
 * see what was left when the month ran out.
 *
 * Everything here is derived. Nothing is stored that the ledger and the
 * settings cannot reproduce, so changing a day's kind or logging a purchase
 * re-runs the month and the answer is always consistent with itself.
 */
export interface MasroofOptions {
  /** AED→EGP rate. Unused by the allowance itself; accepted for symmetry. */
  fx?: number;
}

type Spread = 'month' | 'week';

/** One overspend still being paid back, and how widely it is spread. */
interface Bucket {
  left: number;
  spread: Spread;
}

interface Ctx {
  m: MasroofSettings;
  dates: string[];
  today: string;
  end: string;
  base: number;
  spent: Map<string, number>;
  /** Days before this date predate tracking and are treated as neutral. */
  trackedFrom: string;
  openingDeficit: number;
}

interface RunResult {
  days: MasroofDay[];
  /** Deficit outstanding at the START of today. */
  deficitAtToday: number;
  /** Charged to the goal: floor absorptions and overspends sent there. */
  goalCharged: number;
  /** Latest overspent day whose recovery the user has not chosen ('ask'). */
  pendingDate: string | null;
  pendingAmount: number;
}

const weightOf = (m: MasroofSettings, date: string): number =>
  Math.max(0, m.weights[kindOf(m, date).kind] ?? 1);

/** The dates a deficit bucket is spread across, starting at `date`. */
function windowFor(ctx: Ctx, date: string, spread: Spread): string[] {
  const until = spread === 'week' ? weekBounds(date).end : ctx.end;
  return eachDay(date, until < ctx.end ? until : ctx.end);
}

/**
 * Replays the cycle. `choices` overrides the stored per-day decisions so the
 * 'ask' alternatives can be priced without touching the ledger; `squeeze`
 * (1 = none, 0 = everything at the floor) is how an unaffordable cycle is
 * scaled, applied from today forward only — the past is not rewritten.
 */
function run(ctx: Ctx, choices: Record<string, OverspendChoice>, squeeze: number): RunResult {
  const { m, dates, today, base } = ctx;
  const policy = m.overspendPolicy;
  const buckets: Bucket[] = [];

  const days: MasroofDay[] = [];
  let deficitAtToday = 0;
  let goalCharged = 0;
  let pendingDate: string | null = null;
  let pendingAmount = 0;

  /** Files an overspend where the policy, or the user's choice, sends it. */
  const fileOverspend = (date: string, over: number) => {
    if (over <= 0) return;
    if (policy !== 'ask') {
      buckets.push({ left: over, spread: policy });
      return;
    }
    const choice = choices[date];
    if (choice === 'goal') {
      goalCharged += over;
      return;
    }
    if (choice == null) {
      // Until he decides, it is spread across the month — the gentlest
      // reading — and flagged so the app can ask.
      pendingDate = date;
      pendingAmount = over;
    }
    buckets.push({ left: over, spread: choice === 'week' ? 'week' : 'month' });
  };

  for (const date of dates) {
    const { kind, overridden } = kindOf(m, date);
    const w = Math.max(0, m.weights[kind] ?? 1);
    const planned = base * w;
    const floor = planned * Math.min(1, Math.max(0, m.floorRatio));
    const phase: MasroofDay['phase'] = date < today ? 'past' : date === today ? 'today' : 'future';

    /*
     * What was overspent before tracking began starts being paid back on the
     * first tracked day, not on the 1st. Filed at the start of the cycle it
     * would be "recovered" by days that had already happened — days nobody
     * could have lived differently — and arrive at today mostly forgiven.
     */
    if (date === ctx.trackedFrom && ctx.openingDeficit > 0) {
      buckets.push({ left: ctx.openingDeficit, spread: policy === 'week' ? 'week' : 'month' });
    }

    if (date === today) deficitAtToday = buckets.reduce((a, b) => a + b.left, 0);

    // Each bucket asks this day for its weighted share of what is left.
    let share = 0;
    const shares: number[] = [];
    for (const b of buckets) {
      const win = windowFor(ctx, date, b.spread);
      const total = win.reduce((a, d) => a + weightOf(m, d), 0);
      // A window whose remaining days all weigh nothing cannot carry a share
      // by weight; the last day takes what is left so it is not lost.
      const s = total > 0 ? (b.left * w) / total : win.length <= 1 ? b.left : 0;
      shares.push(s);
      share += s;
    }

    const raw = planned - share;
    let allowance = Math.max(floor, raw);
    /*
     * The floor is absolute. What it refuses to give up is not forgiven — the
     * goal pays it — and it is still retired from the deficit below, because
     * chasing an amount the floor will never release would keep every later
     * day pinned at its floor for the rest of the month.
     */
    const absorbed = Math.max(0, floor - raw);
    goalCharged += phase === 'future' ? 0 : absorbed;

    if (phase !== 'past' && squeeze < 1) {
      allowance = floor + Math.max(0, squeeze) * (allowance - floor);
    }

    buckets.forEach((b, i) => {
      b.left = Math.max(0, b.left - (shares[i] ?? 0));
    });

    // Days before tracking began are neutral: nothing recorded says what was
    // spent on each, so they neither save nor overspend.
    const untracked = date < ctx.trackedFrom;
    const spent = phase === 'future' ? 0 : untracked ? allowance : (ctx.spent.get(date) ?? 0);
    const over = Math.max(0, spent - allowance);
    const under = Math.max(0, allowance - spent);

    if (phase !== 'future') fileOverspend(date, over);

    days.push({
      date,
      kind,
      overridden,
      planned,
      floor,
      allowance,
      spent,
      remaining: under,
      over,
      recovering: Math.max(0, planned - allowance),
      absorbed,
      // Only a CLOSED day has saved anything. Today's unspent money is still
      // today's to spend, and counting it early would promise the dream money
      // that lunch has not been bought with yet.
      saved: phase === 'past' && !untracked ? under : 0,
      phase,
    });
  }

  return { days, deficitAtToday, goalCharged, pendingDate, pendingAmount };
}

/** What the cycle can afford for living, before anything is spent. */
function cyclePool(ledger: Ledger, m: MasroofSettings, start: string, end: string, now: Date): number | null {
  const income = salaryCycle(ledger, now).amount;
  // With no salary on record there is nothing to judge affordability against;
  // saying "you cannot afford this" to someone who has not said what they earn
  // would be a guess presented as a verdict.
  if (!(income > 0)) return null;

  const cycle = cycleKey(now);
  /*
   * The FULL claim of every commitment, paid or not. A rent already settled
   * left the bank, but it was this salary that paid it — dropping it from the
   * claim the moment it is ticked would make the living pool jump by the rent
   * on the day the rent clears.
   */
  const commitments = ledger.commits
    .filter((c) => !c.paused)
    .reduce((a, c) => a + (settlementFor(c, cycle)?.actual ?? c.amt ?? 0), 0);
  const transfers = ledger.planTf.reduce((a, t) => a + (t.amt ?? 0), 0);

  const from = fromYmd(start).getTime();
  const to = dayBounds(end).to;
  const claim = cardClaim(ledger, from, now);
  /*
   * What the card takes from this salary: what is still due, plus what has
   * already been paid this cycle. Without the second term, paying the
   * statement would shrink `due` and hand the same money back as allowance.
   */
  const cardPaid = ledger.tx
    .filter((x) => posts(x) && x.type === 'ccpay' && x.ts >= from && x.ts <= to)
    .reduce((a, x) => a + x.amt, 0);
  const card = Math.max(0, claim.due) + cardPaid;

  const events = (ledger.events ?? [])
    .filter((e) => e.date >= start && e.date <= end)
    .reduce((a, e) => a + (e.direction === 'in' ? e.amount : -e.amount), 0);

  // The goal is absent on purpose: living is protected first and the dream
  // receives what the plan leaves, not the other way round.
  return income - commitments - transfers - card + events;
}

function mealsFor(m: MasroofSettings, kind: DayKind, allowance: number): MealBudget[] {
  const ratios = m.mealRatios[kind] ?? [];
  const total = ratios.reduce((a, r) => a + Math.max(0, r.ratio), 0);
  if (total <= 0) return [];
  return ratios.map((r) => ({
    slot: r.slot,
    budget: (allowance * Math.max(0, r.ratio)) / total,
    optional: r.optional === true,
  }));
}

function emptyDay(m: MasroofSettings, date: string, phase: MasroofDay['phase']): MasroofDay {
  const { kind, overridden } = kindOf(m, date);
  return {
    date, kind, overridden, planned: 0, floor: 0, allowance: 0, spent: 0,
    remaining: 0, over: 0, recovering: 0, absorbed: 0, saved: 0, phase,
  };
}

export function masroof(ledger: Ledger, now: Date = new Date(), _opts: MasroofOptions = {}): MasroofState {
  const m = withMasroofDefaults(ledger.masroof);
  const { start, end } = cycleBounds(m.payday, now);
  const today = ymd(now);
  const dates = eachDay(start, end);
  const daysLeft = eachDay(today, end).length;

  // ---- the base figure ------------------------------------------------------
  let base = 0;
  let baseSource: MasroofState['baseSource'] = 'none';
  if (m.baseDaily != null && m.baseDaily > 0) {
    base = m.baseDaily;
    baseSource = 'set';
  } else {
    // Learned only from history dense enough to mean something; a figure read
    // off eleven recorded days out of ninety is a guess wearing a decimal.
    const advice = recommendFloor(ledger, now);
    if (advice.basis === 'measured' && advice.floor > 0) {
      base = advice.floor;
      baseSource = 'learned';
    }
  }

  if (baseSource === 'none') {
    const days = dates.map((d) => emptyDay(m, d, d < today ? 'past' : d === today ? 'today' : 'future'));
    return {
      cycleStart: start, cycleEnd: end, daysLeft, health: 'unset', shortBy: 0,
      baseDaily: 0, baseSource,
      today: days.find((d) => d.date === today) ?? emptyDay(m, today, 'today'),
      meals: [], days, deficit: 0, plannedRemaining: 0,
      sweep: { saved: 0, toDebt: 0, toGoal: 0 },
      pending: null,
      suggestions: [{ kind: 'set-base' }],
    };
  }

  // ---- what was spent, by day ----------------------------------------------
  /*
   * A baseline taken inside this cycle means the balances were declared
   * part-way through: spending before it lives in `cycleSpentBefore`, not in
   * the transactions, and no record says which day it fell on. So those days
   * are neutral, and only what was spent beyond their plan is carried in as an
   * opening deficit. Spending UNDER plan before tracking is not credited as
   * saving — it cannot be shown, and inventing it would inflate the dream.
   */
  const cycleFrom = fromYmd(start).getTime();
  const baselineTs =
    ledger.baseline && ledger.baseline.ts >= cycleFrom && ledger.baseline.ts <= now.getTime()
      ? ledger.baseline.ts
      : null;
  const trackedFrom = baselineTs != null ? ymd(new Date(baselineTs)) : start;
  const countFrom = baselineTs ?? cycleFrom;

  const spent = new Map<string, number>();
  for (const x of discretionaryIn(ledger, countFrom, dayBounds(today).to)) {
    const d = ymd(new Date(x.ts));
    spent.set(d, (spent.get(d) ?? 0) + x.amt);
  }

  let openingDeficit = 0;
  if (baselineTs != null) {
    const plannedBefore = eachDay(start, addDays(trackedFrom, -1)).reduce(
      (a, d) => a + base * weightOf(m, d),
      0,
    );
    openingDeficit = Math.max(0, (ledger.baseline?.cycleSpentBefore ?? 0) - plannedBefore);
  }

  const ctx: Ctx = { m, dates, today, end, base, spent, trackedFrom, openingDeficit };

  // ---- first pass, then squeeze if the cycle cannot afford it --------------
  let result = run(ctx, m.overspendChoices, 1);
  let health: CycleHealth = 'ok';
  let shortBy = 0;

  const pool = cyclePool(ledger, m, start, end, now);
  if (pool != null) {
    const ahead = result.days.filter((d) => d.phase !== 'past');
    const need = ahead.reduce((a, d) => a + d.allowance, 0);
    const floors = ahead.reduce((a, d) => a + d.floor, 0);
    const spentBefore =
      (baselineTs != null ? (ledger.baseline?.cycleSpentBefore ?? 0) : 0) +
      result.days.filter((d) => d.phase === 'past' && d.date >= trackedFrom).reduce((a, d) => a + d.spent, 0);
    const afford = pool - spentBefore;

    if (afford < need - 0.005) {
      if (afford >= floors) {
        health = 'tight';
        const squeeze = need > floors ? (afford - floors) / (need - floors) : 0;
        result = run(ctx, m.overspendChoices, squeeze);
      } else {
        // Even every remaining day at its floor does not fit. The floor still
        // holds — the app does not ask anyone to live on less than survival —
        // and the gap is named instead.
        health = 'short';
        shortBy = floors - afford;
        result = run(ctx, m.overspendChoices, 0);
      }
    }
  }

  const { days } = result;
  const todayDay = days.find((d) => d.date === today) ?? emptyDay(m, today, 'today');
  const squeezeUsed = health === 'ok' ? 1 : health === 'short' ? 0 : undefined;

  // ---- pending choice ('ask') ----------------------------------------------
  let pending: OverspendOptions | null = null;
  if (result.pendingDate != null) {
    const next = addDays(today, 1) <= end ? addDays(today, 1) : today;
    const priced = (choice: OverspendChoice): number => {
      const sq =
        squeezeUsed ??
        // Under a tight cycle re-use the same squeeze so the three figures
        // differ only by the choice being compared.
        (() => {
          const a = days.find((d) => d.phase !== 'past' && d.allowance > d.floor);
          const b = run(ctx, m.overspendChoices, 1).days.find((d) => d.date === a?.date);
          return a && b && b.allowance > b.floor ? (a.allowance - a.floor) / (b.allowance - b.floor) : 1;
        })();
      const alt = run(ctx, { ...m.overspendChoices, [result.pendingDate as string]: choice }, sq);
      return alt.days.find((d) => d.date === next)?.allowance ?? 0;
    };
    pending = {
      date: result.pendingDate,
      amount: result.pendingAmount,
      ifMonth: priced('month'),
      ifWeek: priced('week'),
      ifGoal: priced('goal'),
    };
  }

  // ---- sweep: debt first, then the dream -----------------------------------
  const saved = days.reduce((a, d) => a + d.saved, 0);
  const toDebt = Math.min(saved, carriedCardDebt(ledger, now));
  const sweep = { saved, toDebt, toGoal: saved - toDebt };

  const deficit = result.deficitAtToday + todayDay.over;
  const meals = mealsFor(m, todayDay.kind, todayDay.allowance);

  // ---- suggestions ----------------------------------------------------------
  const suggestions: Suggestion[] = [];
  if (health === 'tight' || health === 'short') {
    suggestions.push({ kind: 'tight-cycle', amount: shortBy });
  }
  if (deficit > 0.005) {
    suggestions.push({ kind: 'behind', amount: deficit });
    // Skipping the meal he often skips anyway is the cheapest way back.
    const optional = meals.find((x) => x.optional && x.budget > 0);
    if (optional) suggestions.push({ kind: 'skip-optional-meal', slot: optional.slot, amount: optional.budget });
  } else if (saved > 0.005) {
    suggestions.push({ kind: 'ahead', amount: saved });
  } else {
    suggestions.push({ kind: 'on-track' });
  }

  return {
    cycleStart: start,
    cycleEnd: end,
    daysLeft,
    health,
    shortBy,
    baseDaily: base,
    baseSource,
    today: todayDay,
    meals,
    days,
    deficit,
    plannedRemaining: days.filter((d) => d.phase !== 'past').reduce((a, d) => a + d.allowance, 0),
    sweep,
    pending,
    suggestions,
  };
}
