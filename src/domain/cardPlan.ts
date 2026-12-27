import { bankBalance, cashBalance, posts } from './balances';
import { isDiscretionary } from './classify';
import { cycleKey } from './commitments';
import { addDays, cycleBounds, dayBounds, eachDay, fromYmd, plannedFor, ymd } from './masroof/days';
import { carriedCardDebt } from './masroof/debt';
import { withMasroofDefaults } from './masroof/defaults';
import type { CardPlanState, MasroofSettings } from './masroof/types';
import { MONEY_EPSILON, normalizeAmount } from './money';
import { statementCycle } from './statement';
import type { Commitment, Ledger, Tx } from './types';

/**
 * Card cap, weekly cash and the statement auto-debit.
 * Contract: `docs/masroof-spec.md` §6.
 *
 * The owner's card is not a debt problem — the bank takes the whole statement
 * on the due day, so nothing revolves. It is a FRICTION problem: tapping a
 * card costs nothing in the moment, the bill arrives a month later as one
 * figure, and by then no single lunch can be blamed for it. This module puts
 * the friction back in three ways:
 *
 *   - a CAP on the month's discretionary card spending, which steps down until
 *     the card is for emergencies only;
 *   - a weekly CASH withdrawal sized to the week's allowance, so the money for
 *     the week is something he can see getting thinner;
 *   - an early word on the AUTO-DEBIT, so the 1st is never a surprise.
 *
 * Nothing here blocks a purchase. If the wallet is at home he pays by card;
 * it is counted, once, and the cap says how close he is.
 *
 * Pure and clock-injected like the rest of the domain. Every figure is
 * derived from the ledger; nothing is stored that could drift from it.
 */

export interface CardPlanOptions {
  /**
   * Allowance still to be lived this week — today's remainder plus every
   * later day up to the day before the next cash day — from the allowance
   * engine. When omitted the plan falls back to the un-adjusted planned
   * figures, which is right unless a deficit is being recovered.
   */
  weekAllowance?: number;
}

/**
 * Where the cap in force came from.
 *
 *  - 'pinned'  — the user fixed it by hand; no stepping.
 *  - 'set'     — an explicit starting cap, stepped down since `startCycle`.
 *  - 'derived' — no starting cap was given, so it was measured from his own
 *                card spending in recent complete cycles, then stepped.
 *  - 'none'    — nothing was set and there is no complete cycle to measure.
 *                `cap` is 0 and MEANS "unknown", not "emergencies only".
 *
 * The last case is why this field exists. A cap of 0 reached by stepping down
 * is a real limit that any purchase breaks; a cap of 0 because the app has
 * watched for less than a month is the absence of a limit. Rendering the
 * second as the first would greet a new user with "over the cap" on his first
 * coffee.
 */
export type CapSource = 'pinned' | 'set' | 'derived' | 'none';

/** `CardPlanState` plus what a screen needs to tell an unknown cap from a zero one. */
export interface CardPlan extends CardPlanState {
  capSource: CapSource;
}

/**
 * The smallest note a UAE ATM commonly dispenses, in AED.
 *
 * The withdrawal figure is rounded UP to a multiple of this, because a figure
 * he cannot actually withdraw is a figure he has to do arithmetic on at the
 * machine — and the whole product is that he does no arithmetic. Up rather
 * than down so the week is covered; the surplus is not lost, it is still in
 * the wallet next cash day and comes off that withdrawal.
 */
export const CASH_NOTE_STEP = 50;

/** Share of the cap at which the first and second warnings fire; the third is the cap itself. */
export const CAP_WARN_AT = 0.7;
export const CAP_HIGH_AT = 0.9;

/**
 * How many recent complete cycles a derived cap is measured from.
 *
 * Three is enough for a middle value to exist and recent enough to describe
 * how he lives now rather than how he lived last year.
 */
export const CAP_HISTORY_CYCLES = 3;

/**
 * A cycle counts as fully observed when the ledger's records begin within its
 * first few days.
 *
 * Demanding a record on the very first day would throw away a month imported
 * "from the 1st" whose first purchase happened to be on the 2nd. Accepting a
 * cycle the app joined on the 20th would do the opposite harm: ten days of
 * card spending presented as a month's, and a cap set at a third of what he
 * really uses, blown through in the second week of every cycle after.
 */
export const CAP_HISTORY_GRACE_DAYS = 3;

// ---------------------------------------------------------------------------
// Small guards
// ---------------------------------------------------------------------------

/** A finite number or `fallback` — one NaN in a save must not reach a screen. */
function num(n: unknown, fallback = 0): number {
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
}

type Span = { start: string; end: string };

function inSpan(x: Tx, span: Span): boolean {
  return x.ts >= dayBounds(span.start).from && x.ts <= dayBounds(span.end).to;
}

/** JS weekday (0 = Sunday … 6 = Saturday) for a `cashDay` setting; 7 also means Sunday. */
function weekdayOf(cashDay: number): number {
  const d = Math.round(num(cashDay, 1));
  return ((d % 7) + 7) % 7;
}

// ---------------------------------------------------------------------------
// The cap
// ---------------------------------------------------------------------------

/**
 * The key of the salary cycle containing `now`, as 'YYYY-MM' — the month its
 * payday fell in. This is the format `cardCap.startCycle` is compared against.
 *
 * It is NOT `commitments.cycleKey(now)`, which is the calendar month. The two
 * agree for a payday on the 1st and disagree otherwise: paid on the 25th, the
 * 10th of December is still November's cycle. Stamping the start with the
 * calendar key would make the cap step a cycle late for that user, so
 * whatever writes `startCycle` should write this.
 */
export function cardCapCycle(payday: number, now: Date): string {
  return cycleBounds(payday, now).start.slice(0, 7);
}

/** Months since year 0 for a 'YYYY-MM' key, so cycles can be subtracted. Null when malformed. */
function cycleIndex(key: string | null | undefined): number | null {
  const m = typeof key === 'string' ? /^(\d{4})-(\d{2})$/.exec(key) : null;
  if (!m) return null;
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  return Number(m[1]) * 12 + (mo - 1);
}

/** The salary cycle whose payday fell in the month `index` names. */
function cycleAt(payday: number, index: number): Span {
  // The LAST day of the month is on or after any payday in it — including a
  // payday of the 31st clamped into February — so it is always inside the
  // cycle that month opened.
  return cycleBounds(payday, new Date(Math.floor(index / 12), (index % 12) + 1, 0));
}

/**
 * Discretionary card spending inside `span`.
 *
 * Three things are deliberately absent, and each would be a double count:
 *
 *  - Commitment settlements on the card (a subscription billed to it). The
 *    salary already gave that money up as a claim; charging it to the cap as
 *    well would have a 90-dirham subscription eat 90 of a budget meant for
 *    lunches, every month, with nothing he could do to bring it down.
 *  - `ccpay` rows. Paying the statement is the purchase leaving the bank, not
 *    a second purchase (financial contract §3). Only the purchase counts.
 *  - Cash and bank spending. The cap is about the card.
 */
function cardUse(tx: Tx[], span: Span): number {
  let total = 0;
  for (const x of tx) {
    if (x.acct !== 'card' || !isDiscretionary(x) || !inSpan(x, span)) continue;
    total += Math.max(0, num(x.amt));
  }
  return total;
}

function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  if (v.length === 0) return 0;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 === 1 ? (v[mid] ?? 0) : ((v[mid - 1] ?? 0) + (v[mid] ?? 0)) / 2;
}

/**
 * The cap after `cycles` step-downs.
 *
 * Each cycle removes `stepDown` of the STARTING cap, so the cap falls in equal
 * steps: 1,000 at 15% goes 1,000 → 850 → 700 … and arrives at zero in the
 * seventh cycle. The other reading — 15% of whatever the cap has become — was
 * rejected because it never arrives: 1,000 is still 142 a year on, and the
 * spec's default floor of "0 = card for emergencies only" would be a
 * destination the arithmetic can approach but not reach. Equal steps are also
 * a figure he can be told in advance: "ينزل 150 كل شهر".
 *
 * The floor stops the descent; it never lifts a cap that started below it.
 */
function steppedCap(start: number, stepDown: number, floor: number, cycles: number): number {
  const s = Math.max(0, num(start));
  const step = Math.min(1, Math.max(0, num(stepDown)));
  const fl = Math.max(0, num(floor));
  if (s <= fl) return normalizeAmount(s);
  return normalizeAmount(Math.max(fl, s * Math.max(0, 1 - step * Math.max(0, cycles))));
}

interface CapResult {
  cap: number;
  nextCap: number;
  source: CapSource;
}

function resolveCap(tx: Tx[], m: MasroofSettings, now: Date): CapResult {
  const cfg = m.cardCap;

  // A pinned figure overrides everything, next cycle included: he chose a
  // number, and a cap that quietly moved off it would not be his any more.
  if (typeof cfg.pinned === 'number' && Number.isFinite(cfg.pinned) && cfg.pinned >= 0) {
    const pinned = normalizeAmount(cfg.pinned);
    return { cap: pinned, nextCap: pinned, source: 'pinned' };
  }

  const current = cycleIndex(cardCapCycle(m.payday, now));
  if (current == null) return { cap: 0, nextCap: 0, source: 'none' };
  const started = cycleIndex(cfg.startCycle);

  const stepped = (start: number, anchor: number, source: CapSource): CapResult => ({
    cap: steppedCap(start, cfg.stepDown, cfg.floor, current - anchor),
    nextCap: steppedCap(start, cfg.stepDown, cfg.floor, current - anchor + 1),
    source,
  });

  /*
   * With no `startCycle` the cap cannot know how far it has come, so this
   * cycle is treated as the first one. That is the right answer on the day the
   * cap is switched on and the wrong one a month later — which is why setup
   * must stamp `startCycle` (see `cardCapCycle`). A start in the future is
   * read as "starts now" rather than as a cap that has un-stepped.
   */
  if (typeof cfg.startCap === 'number' && Number.isFinite(cfg.startCap) && cfg.startCap >= 0) {
    return stepped(cfg.startCap, started == null ? current : Math.min(started, current), 'set');
  }

  /*
   * No starting cap: measure one from what he really put on the card.
   *
   * The statistic is the MEDIAN of his discretionary card spending over up to
   * `CAP_HISTORY_CYCLES` complete cycles before the cap began. The median,
   * because one cycle is routinely not like the others in either direction —
   * the month a flight went on the card, or the month he barely logged — and a
   * mean would hand the first a cap he never needs and the second a cap he
   * cannot meet. With two cycles it is their average; with one, that cycle.
   *
   * The current cycle is never part of the sample. It is unfinished, so it
   * understates; and a cap computed from the spending it is supposed to limit
   * would rise every time he ignored it.
   *
   * For the same reason the sample is taken from BEFORE the cap began, not
   * from the cycles since: once anchored, the starting figure is fixed history
   * and overspending cannot talk it back up.
   */
  const posted = tx.filter((x) => posts(x) && Number.isFinite(x.ts));
  const firstTs = posted.reduce((a, x) => Math.min(a, x.ts), Number.POSITIVE_INFINITY);
  if (!Number.isFinite(firstTs)) return { cap: 0, nextCap: 0, source: 'none' };
  const firstIndex = cycleIndex(cardCapCycle(m.payday, new Date(firstTs))) ?? current;

  const observed = (span: Span): boolean =>
    firstTs <= dayBounds(addDays(span.start, CAP_HISTORY_GRACE_DAYS - 1)).to &&
    // A cycle with no entry of any kind is a month the app was not used, not a
    // month the card was not: counting it as zero would drag the cap to zero.
    posted.some((x) => inSpan(x, span));

  const sampleBefore = (anchor: number): number[] => {
    const out: number[] = [];
    for (let i = Math.min(anchor, current) - 1; i >= firstIndex && out.length < CAP_HISTORY_CYCLES; i--) {
      const span = cycleAt(m.payday, i);
      if (observed(span)) out.push(cardUse(posted, span));
    }
    return out;
  };

  let anchor = started == null ? current : Math.min(started, current);
  let sample = sampleBefore(anchor);

  /*
   * A cap switched on before there was any history to measure — a new user,
   * who sets everything up in his first week. Nothing precedes the start, so
   * the first complete cycle the app DID watch becomes the measure, and the
   * cap begins the cycle after it. Without this the cap would stay unknown for
   * good: there is never going to be history from before he installed.
   */
  if (sample.length === 0 && started != null) {
    for (let i = Math.max(anchor, firstIndex); i < current; i++) {
      if (!observed(cycleAt(m.payday, i))) continue;
      anchor = i + 1;
      sample = sampleBefore(anchor);
      break;
    }
  }

  // No complete cycle to measure. Zero is returned as "unknown" rather than
  // inventing a figure — a guessed cap is a number nobody chose.
  if (sample.length === 0) return { cap: 0, nextCap: 0, source: 'none' };
  return stepped(median(sample), anchor, 'derived');
}

function capStanding(
  used: number,
  cap: number,
  source: CapSource,
): { ratio: number; level: CardPlanState['level'] } {
  // An unknown cap warns about nothing.
  if (source === 'none') return { ratio: 0, level: 'ok' };

  if (cap <= MONEY_EPSILON) {
    /*
     * A real cap of zero: the card is for emergencies only, so any use is over
     * it. used / 0 would be Infinity (or NaN with nothing spent), which turns
     * into a progress bar of infinite width and a `null` in JSON — so the
     * ratio is pinned to exactly "all of it" instead.
     */
    return used > MONEY_EPSILON ? { ratio: 1, level: 'over' } : { ratio: 0, level: 'ok' };
  }

  /*
   * Thresholds are compared in money, with a fils of tolerance, not as a bare
   * ratio. 23.1 three times is 69.30000000000001 in binary; the mirror-image
   * drift would leave someone sitting exactly on 70% of his cap with no
   * warning, on the one purchase the warning was written for.
   */
  const reached = (share: number) => used + MONEY_EPSILON >= cap * share;
  const level = reached(1) ? 'over' : reached(CAP_HIGH_AT) ? 'high' : reached(CAP_WARN_AT) ? 'warn' : 'ok';
  return { ratio: used / cap, level };
}

// ---------------------------------------------------------------------------
// Weekly cash
// ---------------------------------------------------------------------------

/**
 * The seven days a withdrawal is meant to last: from the most recent cash day
 * through the day before the next one.
 *
 * With the default cash day (Monday) this is exactly the Monday–Sunday week of
 * `weekBounds`. It is anchored on the cash day rather than on Monday because
 * the cash has to last until he next withdraws: a Thursday cash day measured
 * against a Monday week would fund Thursday to Sunday and leave Monday to
 * Wednesday with an empty wallet and a card.
 */
export function cashWeek(cashDay: number, date: string): Span {
  const since = (fromYmd(date).getDay() - weekdayOf(cashDay) + 7) % 7;
  const start = addDays(date, -since);
  return { start, end: addDays(start, 6) };
}

function withdrewIn(tx: Tx[], span: Span): boolean {
  return tx.some((x) => x.type === 'wd' && posts(x) && inSpan(x, span));
}

/** `amount` rounded up to a whole number of notes; a sliver under a fils is nothing. */
function roundUpToNote(amount: number): number {
  if (!(amount > MONEY_EPSILON)) return 0;
  return Math.ceil((amount - MONEY_EPSILON) / CASH_NOTE_STEP) * CASH_NOTE_STEP;
}

/**
 * True on the cash day until a withdrawal has been recorded for the week.
 *
 * It says WHEN to nudge, not how much: pair it with `cardPlan().withdrawNow`,
 * which is zero when the wallet already holds the week. A ledger that never
 * set the allowance up is never reminded — there is no week's allowance for
 * the cash to be.
 */
export function cashReminderDue(ledger: Ledger, now: Date = new Date()): boolean {
  if (ledger.masroof == null || !Number.isFinite(now.getTime())) return false;
  const m = withMasroofDefaults(ledger.masroof);
  if (now.getDay() !== weekdayOf(m.cashDay)) return false;
  const tx = Array.isArray(ledger.tx) ? ledger.tx : [];
  return !withdrewIn(tx, cashWeek(m.cashDay, ymd(now)));
}

// ---------------------------------------------------------------------------
// Auto-debit
// ---------------------------------------------------------------------------

/**
 * Commitments that will leave the bank from today up to, but not including,
 * `debitDay`.
 *
 * A bill whose day has passed this month without being ticked is included.
 * Either it is genuinely unpaid and will still go out, or it was paid and
 * never recorded — in which case the bank balance this is subtracted from is
 * overstated by exactly that amount. Both ways the money is not there.
 */
function commitmentsBefore(commits: Commitment[], now: Date, debitDay: string): number {
  const today = ymd(now);
  if (debitDay <= today) return 0;
  const thisMonth = cycleKey(now);
  let total = 0;

  for (const c of commits) {
    const amt = num(c.amt);
    if (c.paused || amt <= 0 || c.day == null || !Number.isFinite(c.day)) continue;

    // Month by month from this one to the debit's; two years is a guard, not
    // a horizon — a statement is due within weeks.
    for (let k = 0; k < 24; k++) {
      const first = new Date(now.getFullYear(), now.getMonth() + k, 1);
      if (ymd(first) >= debitDay) break;
      const key = cycleKey(first);
      // The legacy unstamped flag speaks for the current month only, exactly
      // as `isPaidFor` reads it; it must not pre-pay next month's rent.
      const paid = c.paidFor != null ? c.paidFor === key : key === thisMonth && c.paidMonth === true;
      if (paid) continue;
      const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
      const due = ymd(new Date(first.getFullYear(), first.getMonth(), Math.min(Math.max(1, Math.round(c.day)), last)));
      if (due < debitDay) total += amt;
    }
  }
  return total;
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

export function cardPlan(
  ledger: Ledger,
  now: Date = new Date(),
  opts: CardPlanOptions = {},
): CardPlan {
  // An invalid clock would make every date 'NaN-NaN-NaN', and a loop over
  // days that never reaches its end. A fixed instant keeps it finite.
  const clock = Number.isFinite(now.getTime()) ? now : new Date(0);

  // The shape is trusted as far as the type goes; the few fields the card
  // math dereferences are made safe so a damaged save renders zeros rather
  // than taking the screen down.
  const tx = Array.isArray(ledger.tx) ? ledger.tx : [];
  const safe: Ledger = {
    ...ledger,
    tx,
    commits: Array.isArray(ledger.commits) ? ledger.commits : [],
    cardCfg: ledger.cardCfg ?? { limit: 0, closeDay: 1, dueDay: 25 },
    cardAdj: num(ledger.cardAdj),
    bankOpen: num(ledger.bankOpen),
  };

  const m = withMasroofDefaults(ledger.masroof);
  const today = ymd(clock);
  const cycle = cycleBounds(m.payday, clock);

  // ---- the cap ----------------------------------------------------------
  const used = normalizeAmount(cardUse(tx, cycle));
  const { cap, nextCap, source } = resolveCap(tx, m, clock);
  const { ratio, level } = capStanding(used, cap, source);

  // ---- weekly cash ------------------------------------------------------
  const week = cashWeek(m.cashDay, today);

  /*
   * Cash in hand. When cash is not tracked there is no balance to read, but
   * the week's own movements are still recorded — and ignoring them would
   * have the app say "withdraw 400" on Monday, watch him do it, and say
   * "withdraw 400" again on Tuesday. So an untracked wallet is taken to hold
   * what this week's withdrawals put in it, less what was spent from it.
   *
   * Floored at zero either way: a negative cash balance is a withdrawal that
   * was never recorded, not a hole in the wallet that needs filling at the ATM.
   */
  const tracked = cashBalance(safe);
  const cashInHand = normalizeAmount(
    Math.max(0, num(tracked ?? cashBalance({ cashOpen: 0, tx: tx.filter((x) => inSpan(x, week)) }))),
  );

  let weekPlanned: number;
  if (typeof opts.weekAllowance === 'number' && Number.isFinite(opts.weekAllowance)) {
    weekPlanned = Math.max(0, opts.weekAllowance);
  } else {
    const base = Math.max(0, num(m.baseDaily));
    // Today counts only for what is left of it. Lunch already bought — by
    // cash or by card — is not allowance still to be lived, and asking for
    // the notes to buy it a second time is how a wallet ends up holding more
    // than the week.
    const day = dayBounds(today);
    const spentToday = tx
      .filter((x) => isDiscretionary(x) && x.ts >= day.from && x.ts <= day.to)
      .reduce((a, x) => a + Math.max(0, num(x.amt)), 0);
    weekPlanned = eachDay(today, week.end).reduce(
      (a, d) => a + (d === today ? Math.max(0, plannedFor(m, d, base) - spentToday) : plannedFor(m, d, base)),
      0,
    );
  }
  weekPlanned = normalizeAmount(weekPlanned);

  /*
   * What to withdraw: the week's allowance, less the cash already in hand.
   *
   * The room left under the card cap is deliberately NOT subtracted, although
   * the first draft of the spec did. Subtracting it turns the cap from a
   * ceiling into a budget: with 800 of cap unused and a 365 week ahead, the
   * instruction would be "withdraw nothing" — live on the card, in the feature
   * built to get him off it — and the app would keep saying so until the cap
   * was used up. The cash IS the week's allowance. The card is what happens
   * when the wallet was left at home, and when it does happen nothing is
   * funded twice: the notes he did not spend are still in hand next cash day,
   * and come off that withdrawal.
   */
  const withdrawNow = roundUpToNote(weekPlanned - cashInHand);

  const ahead = (weekdayOf(m.cashDay) - clock.getDay() + 7) % 7;
  const nextCashDay = addDays(today, ahead === 0 ? (withdrewIn(tx, week) ? 7 : 0) : ahead);

  // ---- the auto-debit ---------------------------------------------------
  const st = statementCycle(safe, clock);
  const amount = normalizeAmount(Math.max(0, num(st.billed)));
  const date = ymd(st.dueAt);

  /*
   * Will the bank cover it? An approximation, and a deliberately plain one:
   * the bank balance as it stands, less every commitment falling due before
   * the debit day. It does NOT add a salary expected before then, and it does
   * not count bills, the rent included, that fall on the debit day itself —
   * so for someone paid on the day the bank collects, the question it answers
   * is "does the money already in the account cover the card?", which is the
   * one worth being warned about. Planned transfers and events are not
   * subtracted, nor can it tell a subscription billed to the card from one
   * billed to the bank. Read `covered: false` as "not from what is there now".
   *
   * `daysAway` goes negative once the day has passed. An amount still showing
   * then means the bank has taken it and the payment was never recorded.
   */
  const available = num(bankBalance(safe)) - commitmentsBefore(safe.commits, clock, date);
  const covered = amount <= MONEY_EPSILON || available + MONEY_EPSILON >= amount;

  return {
    cap,
    used,
    ratio,
    level,
    nextCap,
    capSource: source,
    cashInHand,
    withdrawNow,
    nextCashDay,
    weekPlanned,
    autoDebit: {
      amount,
      date,
      daysAway: num(st.daysToDue),
      covered,
      shortBy: covered ? 0 : normalizeAmount(amount - available),
    },
    /*
     * One definition of "debt", shared with the allowance engine's sweep:
     * the installment balance beyond this month's charge. Last cycle's
     * statement is NOT in it — the cycle already holds the money the bank
     * will collect on the due day, and it is shown above as `autoDebit`. A
     * second, larger figure here would have the card screen promise savings
     * to a statement while the engine sent the same savings to the dream.
     */
    carriedDebt: normalizeAmount(Math.max(0, num(carriedCardDebt(safe, clock)))),
  };
}

/**
 * The highest cap threshold crossed, for the 70 / 90 / 100% notifications.
 *
 * Read from `level` rather than recomputed from `ratio`, so the notification
 * and the screen can never disagree about which side of a line he is on.
 */
export function capWarning(state: CardPlanState): 70 | 90 | 100 | null {
  switch (state.level) {
    case 'over':
      return 100;
    case 'high':
      return 90;
    case 'warn':
      return 70;
    default:
      return null;
  }
}
