import { bankBalance, cashBalance, posts } from './balances';
import { cardPosition } from './card';
import { discretionaryIn, discretionaryTotal } from './classify';
import { commitmentsDue, cycleKey } from './commitments';
import { DEFAULT_FX_RATE } from './defaults';
import { drawsFromBalance } from './funding';
import { isEgpGoal } from './goals';
import { addDays, cycleBounds, dayBounds, fromYmd, plannedFor, ymd } from './masroof/days';
import { withMasroofDefaults } from './masroof/defaults';
import { masroof } from './masroof/engine';
import type { GoalIndicators, PlanEvent, TimelinePoint } from './masroof/types';
import { safeSpend } from './safeSpend';
import { statementCycle } from './statement';
import type { Goal, Ledger } from './types';

/**
 * Events, projection to a date, and the daily goal indicators.
 * Contract: `docs/masroof-spec.md` §7.
 *
 * WHAT THIS ANSWERS
 *
 * "وانا نازل يوم كذا هيبقى معايا كام؟ ولما أرجع دبي؟" — a question about a DATE,
 * with a ticket, a trip and an emergency in the way. `projection.simulate`
 * answers month-ends for a constant daily spend and knows nothing about
 * events or about which account the money is in. This walks the same model
 * one DAY at a time, so anything dated — a payday, a bill, the card's
 * auto-debit, an event — lands on its day and a figure can be read off any
 * date in between.
 *
 * WHY IT IS NOT A SECOND PROJECTOR
 *
 * The financial contract (§11) allows one answer to "where does the goal
 * land". This keeps to it by construction rather than by promise: it starts
 * from the same net position, charges the same commitments and transfers,
 * credits the same salary, reads the goal's standing the same way (what it
 * holds today plus the growth in net position), and takes the steering goal
 * from `safeSpend` instead of choosing again. With no events and a flat daily
 * figure its month-ends ARE `simulate`'s closing figures, to the fils — the
 * tests hold the two against each other.
 *
 * THE RULES THAT ARE LOAD-BEARING
 *
 *  - NET POSITION is the truth (contract §3). The card's auto-debit moves
 *    bank and debt together and never moves net; where living spending lands
 *    (card or cash) changes the split between the three stores and nothing
 *    else. So an imperfect guess about the card can misplace money between
 *    bank and card for a few weeks, and cannot make the goal wrong.
 *  - TODAY IS A FACT. The walk starts from the real balances and only ever
 *    adds what has not happened yet. Nothing dated today or earlier is
 *    applied a second time; anything the ledger says is still owed (an unpaid
 *    bill whose day has passed) is charged on the first projected day.
 *  - THE GOAL IS AN EARMARK (contract §4). It is never subtracted; it is read
 *    off the net position.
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
  /**
   * Share of projected living spending that goes on the card, 0–1. Omitted,
   * it is read from the user's own last 60 days (see `learnedCardShare`).
   * The card plan can pass its cap here as a share once the two are wired.
   * It moves money between bank, cash and card only — never net or the goal.
   */
  cardShare?: number;
}

/** How far forward a date may be asked about. Beyond it the date is clamped. */
export const MAX_PROJECT_YEARS = 50;
/** How far forward the search for the day the goal is reached looks. */
export const REACH_BOUND_YEARS = 20;
/** Within this share of the target, either side, the goal reads as on track. */
export const ON_TRACK_BAND = 0.01;
/** Days of history the card's share of living spending is measured over. */
export const CARD_SHARE_WINDOW_DAYS = 60;

const DAY_MS = 864e5;
const MAX_PROJECT_DAYS = Math.round(MAX_PROJECT_YEARS * 365.25);
const REACH_BOUND_DAYS = Math.round(REACH_BOUND_YEARS * 365.25);

// ---------------------------------------------------------------------------
// Small guards
// ---------------------------------------------------------------------------

/** A finite number or zero — one NaN in a save must not reach a screen. */
function num(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

/** Runs another engine without letting its failure become this one's. */
function attempt<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

function isYmd(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  // Round-tripped so '2027-02-31' is rejected rather than silently read as
  // the 3rd of March and filed under the wrong month.
  return ymd(fromYmd(s)) === s;
}

function daysInMonth(y: number, m: number): number {
  return new Date(y, m + 1, 0).getDate();
}

/** Whole days from `from` to `to`; rounded so a DST hour cannot shift a day. */
function dayDiff(from: string, to: string): number {
  return Math.round((fromYmd(to).getTime() - fromYmd(from).getTime()) / DAY_MS);
}

function signed(e: PlanEvent): number {
  const amt = Math.abs(num(e.amount));
  return e.direction === 'in' ? amt : -amt;
}

/**
 * A ledger this module can read without checking every field twice. The
 * optional collections are filled in so "no events", "no allowance settings"
 * and a save from before either existed all take the ordinary path.
 */
function normalise(ledger: Ledger): Ledger {
  return {
    ...ledger,
    tx: ledger.tx ?? [],
    commits: ledger.commits ?? [],
    planTf: ledger.planTf ?? [],
    goals: ledger.goals ?? [],
    events: ledger.events ?? [],
    cardCfg: ledger.cardCfg ?? { limit: 0, closeDay: 1, dueDay: 25 },
    cardAdj: num(ledger.cardAdj),
    bankOpen: num(ledger.bankOpen),
  };
}

// ---------------------------------------------------------------------------
// The plan — everything fixed before the first day is walked
// ---------------------------------------------------------------------------

/** A monthly movement out of the bank: a commitment or a planned transfer. */
interface Recurring {
  /** Day of month; null = no day declared, taken as the month's last day. */
  day: number | null;
  amt: number;
  /** A month (year × 12 + month) in which it is NOT charged, or null. */
  skipYm: number | null;
}

interface Plan {
  today: string;
  y0: number;
  m0: number;
  d0: number;
  dow0: number;

  fx: number;
  /** The steering goal, funded — `alloc` is what really stands behind it. */
  goal: Goal | null;
  egp: boolean;
  /** What the goal holds today, in AED, money in Egypt included. */
  heldAed: number;
  /** The part of that which is not in these accounts and cannot be spent from them. */
  floorAed: number;
  /** Balance no goal has claimed — what a fall is taken from before the goal is. */
  spareAed: number;
  targetAed: number;
  /** Net position today — the point every later growth is measured from. */
  netNow: number;

  bank: number;
  cash: number;
  /** Issued and awaiting its due day. */
  stmt: number;
  /** Charged to the card and not yet on a statement. */
  unbilled: number;
  /** Installment plan balance not yet billed. */
  inst: number;
  instMo: number;
  closeDay: number;
  dueDay: number;
  /** The issued statement's due day has come and the ledger shows it unpaid. */
  stmtOverdue: boolean;
  /** Today is the closing day: the statement closes tonight, before day one. */
  closesTonight: boolean;

  cashTracked: boolean;
  cardShare: number;
  cashDow: number;

  salary: number;
  payday: number;
  recurring: Recurring[];
  /** Owed for a day already past and not marked paid — charged on day one. */
  carryOut: number;
  /** What is left of today's allowance, assumed spent before the day ends. */
  todayRemainder: number;

  /** Living spend for an ordinary day, by weekday. */
  byDow: number[];
  /** Living spend for specific days, by offset from today, overriding `byDow`. */
  daily: Map<number, number>;
  /** Events still to be applied, by offset from today. */
  events: Map<number, PlanEvent[]>;
  /** The last day on which a one-off (an event, a carried-in charge) lands. */
  lastOneOff: number;
}

/**
 * The card's share of living spending, read from what the user actually did.
 *
 * No card → nothing lands on it. A card with no recent spending to read →
 * everything does, which is the assumption the rest of the app was built on
 * ("day-to-day spending runs on the credit card"). Otherwise the share of his
 * own last 60 days — so as he moves to cash, the projection moves with him
 * instead of going on predicting a statement he has stopped running up.
 */
function learnedCardShare(ledger: Ledger, now: Date): number {
  const hasCard =
    ledger.cardSetup != null ||
    num(ledger.cardCfg.limit) > 0 ||
    ledger.tx.some((x) => posts(x) && x.type === 'expense' && x.acct === 'card');
  if (!hasCard) return 0;

  const recent = discretionaryIn(ledger, now.getTime() - CARD_SHARE_WINDOW_DAYS * DAY_MS, now.getTime());
  const total = recent.reduce((a, x) => a + num(x.amt), 0);
  if (total <= 0) return 1;
  const onCard = recent.filter((x) => x.acct === 'card').reduce((a, x) => a + num(x.amt), 0);
  return Math.min(1, Math.max(0, onCard / total));
}

/**
 * Builds the plan. `shift` moves the opening bank balance and exists for one
 * purpose: pricing an event that has ALREADY happened, by asking where things
 * would stand had it not (see `eventImpact`).
 */
function prepare(input: Ledger, clock: Date, opts: TimelineOptions, shift = 0): Plan {
  const ledger = normalise(input);
  // A broken clock must not walk NaN through every figure below.
  const now = clock instanceof Date && Number.isFinite(clock.getTime()) ? clock : new Date(0);
  const fx = num(opts.fx) > 0 ? num(opts.fx) : DEFAULT_FX_RATE;
  const m = withMasroofDefaults(ledger.masroof);

  const today = ymd(now);
  const y0 = now.getFullYear();
  const m0 = now.getMonth();
  const d0 = now.getDate();
  const dim0 = daysInMonth(y0, m0);
  const ymNow = y0 * 12 + m0;
  const offsetOf = (date: string) => dayDiff(today, date);

  // ---- where the money is, today -------------------------------------------
  const bank = num(attempt(() => bankBalance(ledger))) + num(shift);
  const cashRaw = attempt(() => cashBalance(ledger));
  const cash = num(cashRaw);

  /*
   * The card, split the way a statement splits it. `cardPosition` knows what
   * is owed; `statementCycle` knows which part of it the closed statement
   * demands and by when. Only the timing of the bank debit depends on the
   * split — the total owed is `cardPosition`'s, to the fils, so today's net
   * here is `netPosition()` exactly.
   */
  const cc = attempt(() => cardPosition(ledger, now));
  const sc = attempt(() => statementCycle(ledger, now));
  const revolving = Math.max(0, num(cc?.stmtRem) + num(cc?.unbilled));
  const billed = Math.min(revolving, Math.max(0, revolving - num(sc?.sinceClose)));
  const instBal = Math.max(0, num(cc?.instBal));
  const instMo = Math.max(0, num(cc?.instMo));
  // One installment bills with the closed statement, as `statementCycle.billed`
  // says — capped by the balance so no debt is invented.
  const instNow = Math.min(instMo, instBal);
  const stmt = billed + instNow;
  const closeDay = sc?.closeDay ?? 1;
  const dueDay = sc?.dueDay ?? 25;

  // ---- the goal -------------------------------------------------------------
  /*
   * Read from `safeSpend`, not chosen again: it is the one place the steering
   * goal is picked and the one place an auto goal's `alloc` is resolved to
   * what the balance really holds for it. Choosing here as well is how the
   * app once steered by one goal and displayed another.
   */
  const ss = attempt(() => safeSpend(ledger, fx, now));
  const goal = ss?.steering ?? null;
  const egp = goal != null && isEgpGoal(goal);
  const extAed = goal != null && egp ? Math.max(0, num(goal.extEgp)) / fx : 0;
  const heldAed = goal != null ? Math.max(0, num(goal.alloc)) + extAed : 0;
  /*
   * A manual goal's money sits somewhere this app cannot see, and money in
   * Egypt is in Egypt: neither can be spent by a trip paid from the Dubai
   * account, so the goal's standing never falls below them. An auto goal's
   * money IS the balance, so it falls with it — honestly.
   */
  const raw = goal != null ? ledger.goals.find((g) => g.id === goal.id) : null;
  const floorAed = extAed + (raw != null && !drawsFromBalance(raw) ? Math.max(0, num(raw.alloc)) : 0);
  const target = goal != null ? Math.max(0, num(goal.target)) : 0;
  /*
   * A goal that is already fully funded holds exactly its target, and the
   * rest of the balance belongs to no goal. That spare money is what a quiet
   * week or a ticket is paid from first; without it, a dream reached months
   * ago would read as lost again the day after it bought lunch.
   */
  const spareAed = goal != null ? Math.max(0, num(ss?.funding.free)) : 0;

  // ---- living spending ------------------------------------------------------
  /*
   * The allowance engine owns the base figure (set, or learned from history)
   * and the CURRENT cycle: its allowances already carry any deficit being
   * paid back and any squeeze from a cycle that events have made tight, which
   * a plain Σ planned would miss. Beyond this cycle nothing is being recovered
   * and nothing is squeezed, so a day costs base × weight.
   *
   * With no base figure at all there is no allowance plan to project, and the
   * fallback is the daily figure the existing projection already steers by:
   * its monthly discretionary budget ÷ the days in the month when a living
   * range is declared, else the allowance `safeSpend` shows today. Flat, with
   * no day-kind weights — those weigh a work-day base, not an average day.
   */
  const ms = attempt(() => masroof(ledger, now));
  const base = ms != null && ms.baseSource !== 'none' ? Math.max(0, num(ms.baseDaily)) : 0;
  const daily = new Map<number, number>();
  const byDow: number[] = [0, 0, 0, 0, 0, 0, 0];
  let todayRemainder = 0;

  if (ms != null && base > 0) {
    const pattern = { ...m, dayOverrides: {} };
    for (let i = 0; i < 7; i++) {
      const date = addDays(today, i);
      byDow[fromYmd(date).getDay()] = num(plannedFor(pattern, date, base));
    }
    for (const [date, kind] of Object.entries(m.dayOverrides)) {
      if (kind && isYmd(date) && date > today) daily.set(offsetOf(date), num(plannedFor(m, date, base)));
    }
    // Set after the overrides, so inside this cycle the engine's figure wins.
    for (const day of ms.days) {
      if (day.date > today) daily.set(offsetOf(day.date), Math.max(0, num(day.allowance)));
    }
    todayRemainder = Math.max(0, num(ms.today.allowance) - num(ms.today.spent));
  } else {
    const flat = Math.max(
      0,
      ss?.projection != null ? num(ss.projection.monthlyDiscretionary) / dim0 : num(ss?.allowance),
    );
    byDow.fill(flat);
    const spentToday = num(attempt(() => discretionaryTotal(ledger, dayBounds(today).from)));
    todayRemainder = Math.max(0, flat - spentToday);
  }

  // ---- what recurs ----------------------------------------------------------
  const recurring: Recurring[] = [];
  let carryOut = 0;

  /*
   * `commitmentsDue` decides this month, so the projection and the daily
   * limit cannot disagree about what is still owed: settled → not charged
   * again; due later → charged on its day; its day passed and unticked →
   * still owed, charged on the first projected day; no day declared → not
   * claimed this month (it is 'incomplete' there too) and charged at the end
   * of every later one, which is what `simulate` totals.
   */
  const due = attempt(() => commitmentsDue(ledger.commits, now));
  for (const item of due?.items ?? []) {
    const c = item.commit;
    const amt = num(c.amt);
    if (c.paused || amt <= 0) continue;
    if (item.state === 'overdue' || item.state === 'today') carryOut += amt;
    recurring.push({
      day: c.day != null && Number.isFinite(c.day) ? Math.round(c.day) : null,
      amt,
      skipYm: item.state === 'paid' || item.state === 'incomplete' ? ymNow : null,
    });
  }

  const cycle = cycleKey(now);
  for (const tf of ledger.planTf) {
    const amt = num(tf.amt);
    if (amt <= 0) continue;
    const day = tf.day != null && Number.isFinite(tf.day) ? Math.round(tf.day) : null;
    const sent = tf.sentFor === cycle;
    const falls = day == null ? dim0 : Math.min(Math.max(1, day), dim0);
    if (!sent && falls <= d0) carryOut += amt;
    recurring.push({ day, amt, skipYm: sent ? ymNow : null });
  }

  // ---- events ---------------------------------------------------------------
  /*
   * WHICH EVENTS ARE STILL TO COME
   *
   *  - Dated after today: applied on its date. That includes an 'actual' one,
   *    which should not exist — "it happened" and "it is next month" cannot
   *    both be true — and is treated as the plan it evidently is.
   *  - 'actual', today or earlier: NOT applied. It happened, so it is already
   *    inside the balances this walk starts from, whether it reached them as a
   *    logged transaction or through a reconciled balance. Applying it here
   *    would charge the same money twice — once in the opening position and
   *    once on the walk.
   *  - 'planned', dated today or earlier in THIS salary cycle and never marked
   *    done: still expected, and charged on the first projected day — the same
   *    reading the allowance engine takes when it counts the cycle's events
   *    against the cycle's pool, and the same one an unticked bill gets.
   *  - 'planned' and older than this cycle: dropped. A plan nobody confirmed
   *    for a whole cycle is not a liability to carry forever; like a `paidFor`
   *    stamp, it expires when the cycle turns.
   */
  const cycleStart = cycleBounds(m.payday, now).start;
  const coming: { off: number; e: PlanEvent; i: number }[] = [];
  (ledger.events ?? []).forEach((e, i) => {
    if (e == null || !isYmd(e.date)) return;
    if (e.date > today) coming.push({ off: offsetOf(e.date), e, i });
    else if (e.status !== 'actual' && e.date >= cycleStart) coming.push({ off: 1, e, i });
  });
  coming.sort((a, b) => a.off - b.off || a.e.date.localeCompare(b.e.date) || a.i - b.i);
  const events = new Map<number, PlanEvent[]>();
  let lastOneOff = 1;
  for (const { off, e } of coming) {
    const list = events.get(off);
    if (list) list.push(e);
    else events.set(off, [e]);
    if (off > lastOneOff) lastOneOff = off;
  }

  const share = opts.cardShare != null && Number.isFinite(opts.cardShare)
    ? Math.min(1, Math.max(0, opts.cardShare))
    : learnedCardShare(ledger, now);

  return {
    today, y0, m0, d0, dow0: now.getDay(),
    fx, goal, egp, heldAed, floorAed, spareAed,
    targetAed: egp ? target / fx : target,
    netNow: bank - num(shift) + cash - (revolving + instBal),
    bank, cash,
    stmt,
    unbilled: revolving - billed,
    inst: instBal - instNow,
    instMo, closeDay, dueDay,
    stmtOverdue: stmt > 0 && sc != null && ymd(sc.dueAt) <= today,
    closesTonight: d0 === closeDay,
    cashTracked: cashRaw != null,
    cardShare: share,
    cashDow: ((Math.round(num(m.cashDay)) % 7) + 7) % 7,
    salary: Math.max(0, num(ledger.base)),
    payday: Math.min(31, Math.max(1, Math.round(num(m.payday)) || 1)),
    recurring, carryOut, todayRemainder,
    byDow, daily, events, lastOneOff,
  };
}

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

interface Walker {
  p: Plan;
  /** Days from today. 0 is today's real position. */
  offset: number;
  y: number;
  m: number;
  d: number;
  dim: number;
  dow: number;
  bank: number;
  cash: number;
  stmt: number;
  unbilled: number;
  inst: number;
  /** Events applied since the caller last collected them. */
  applied: PlanEvent[];
}

function begin(p: Plan): Walker {
  return {
    p, offset: 0,
    y: p.y0, m: p.m0, d: p.d0, dim: daysInMonth(p.y0, p.m0), dow: p.dow0,
    bank: p.bank, cash: p.cash, stmt: p.stmt, unbilled: p.unbilled, inst: p.inst,
    applied: [],
  };
}

const netOf = (w: Walker): number => w.bank + w.cash - (w.stmt + w.unbilled + w.inst);

function plannedAt(p: Plan, offset: number, dow: number): number {
  return p.daily.get(offset) ?? p.byDow[dow] ?? 0;
}

/**
 * The bank takes the whole statement. Net does not move: the bank and the
 * debt fall by the same amount (contract §3).
 */
function debitStatement(w: Walker): void {
  w.bank -= w.stmt;
  w.stmt = 0;
}

/** The statement closes: unbilled spending and one installment become due. */
function closeStatement(w: Walker): void {
  const inst = Math.min(w.p.instMo, w.inst);
  w.stmt += w.unbilled + inst;
  w.unbilled = 0;
  w.inst -= inst;
}

/**
 * One day's living. The card takes its share; the rest is cash when cash is
 * tracked (topped up from the bank if the wallet runs dry — a purchase is
 * never refused, it is just paid another way) and straight from the bank when
 * it is not.
 */
function live(w: Walker, amount: number): void {
  if (!(amount > 0)) return;
  const onCard = amount * w.p.cardShare;
  const rest = amount - onCard;
  w.unbilled += onCard;
  if (rest <= 0) return;
  if (!w.p.cashTracked) {
    w.bank -= rest;
    return;
  }
  if (w.cash < rest) {
    const top = rest - w.cash;
    w.bank -= top;
    w.cash += top;
  }
  w.cash -= rest;
}

/**
 * Advances one day and applies everything dated on it.
 *
 * ORDER WITHIN A DAY matters in two places. The due-day debit comes BEFORE
 * the close, so a card that closes and falls due on the same day pays the
 * statement issued a month ago, not the one being issued tonight. And the
 * close comes LAST, because a statement closes at the end of its day and a
 * purchase made on the closing day is on it.
 */
function step(w: Walker): void {
  const p = w.p;
  w.offset += 1;
  w.d += 1;
  if (w.d > w.dim) {
    w.d = 1;
    w.m += 1;
    if (w.m > 11) {
      w.m = 0;
      w.y += 1;
    }
    w.dim = daysInMonth(w.y, w.m);
  }
  w.dow = (w.dow + 1) % 7;

  if (w.offset === 1) {
    // Everything the ledger says should already have happened and has not.
    if (p.stmtOverdue) debitStatement(w);
    if (p.closesTonight) closeStatement(w);
    w.bank -= p.carryOut;
    live(w, p.todayRemainder);
  }

  // A payday beyond the month's length lands on its last day.
  if (w.d === Math.min(p.payday, w.dim)) w.bank += p.salary;
  if (w.d === p.dueDay) debitStatement(w);

  const ym = w.y * 12 + w.m;
  for (const r of p.recurring) {
    if (r.skipYm === ym) continue;
    const falls = r.day == null ? w.dim : Math.min(Math.max(1, r.day), w.dim);
    if (falls === w.d) w.bank -= r.amt;
  }

  const evs = p.events.get(w.offset);
  if (evs) {
    for (const e of evs) {
      w.bank += signed(e);
      w.applied.push(e);
    }
  }

  /*
   * The weekly withdrawal (spec §6): on the cash day, enough for the cash
   * share of the next seven days, less what is already in the wallet. It only
   * moves money from bank to cash — but it moves it a week EARLY, which is
   * what the bank balance on the morning of the auto-debit depends on.
   */
  const cashShare = 1 - p.cardShare;
  if (p.cashTracked && cashShare > 0 && w.dow === p.cashDow) {
    let need = 0;
    for (let k = 0; k < 7; k++) need += plannedAt(p, w.offset + k, (w.dow + k) % 7);
    need *= cashShare;
    if (w.cash < need) {
      const wd = need - w.cash;
      w.bank -= wd;
      w.cash += wd;
    }
  }

  live(w, plannedAt(p, w.offset, w.dow));

  if (w.d === p.closeDay) closeStatement(w);
}

/** Whether the day just walked is the last of its salary cycle. */
function endsCycle(w: Walker): boolean {
  // Tomorrow is a payday. On a month's last day that is only true for a
  // payday on the 1st; a payday of 31 in a 30-day month has already been
  // clamped onto today, so tomorrow is not it.
  return w.d < w.dim ? w.d + 1 === Math.min(w.p.payday, w.dim) : w.p.payday === 1;
}

// ---------------------------------------------------------------------------
// The goal's standing
// ---------------------------------------------------------------------------

/**
 * What the goal is worth, in AED, when net position is `net`.
 *
 * The existing projection's reading, kept: what the goal holds today plus the
 * growth in net position since. One difference, forced by events — the old
 * `max(0, growth)` hid any fall, which was harmless when nothing ever fell and
 * is exactly wrong for a trip: the ticket would cost the dream nothing. Here a
 * fall is shown — taken first from balance no goal has claimed, then from the
 * goal, down to the money that is not in these accounts at all.
 */
function standingAed(p: Plan, net: number): number {
  if (p.goal == null) return 0;
  const grown = net - p.netNow;
  const moved = grown >= 0 ? grown : Math.min(0, grown + p.spareAed);
  return Math.max(p.floorAed, p.heldAed + moved);
}

function inGoalCurrency(p: Plan, aed: number): number {
  return p.egp ? aed * p.fx : aed;
}

function pointOf(w: Walker): TimelinePoint {
  const cardOwed = w.stmt + w.unbilled + w.inst;
  const net = w.bank + w.cash - cardOwed;
  return {
    date: addDays(w.p.today, w.offset),
    bank: w.bank,
    cash: w.cash,
    cardOwed,
    net,
    goalAmount: inGoalCurrency(w.p, standingAed(w.p, net)),
    events: w.applied,
  };
}

/**
 * Walks to each offset in turn (ascending) and reads the position there. An
 * offset of zero or less reads today's real position without walking at all.
 * Each point lists the events applied since the one before it.
 */
function walkTo(p: Plan, offsets: number[]): TimelinePoint[] {
  const w = begin(p);
  const out: TimelinePoint[] = [];
  for (const target of offsets) {
    const until = Math.min(MAX_PROJECT_DAYS, target);
    while (w.offset < until) step(w);
    out.push(pointOf(w));
    w.applied = [];
  }
  return out;
}

/** The offset a requested date falls on; today for anything unreadable. */
function offsetFor(p: Plan, date: string | Date): number {
  let s: string | null = null;
  if (date instanceof Date) s = Number.isFinite(date.getTime()) ? ymd(date) : null;
  else if (typeof date === 'string' && isYmd(date.slice(0, 10))) s = date.slice(0, 10);
  return s == null ? 0 : Math.max(0, dayDiff(p.today, s));
}

// ---------------------------------------------------------------------------
// projectTo / timeline
// ---------------------------------------------------------------------------

/**
 * Where everything stands at the END of `date` (a 'YYYY-MM-DD' or a Date).
 *
 * Today or any earlier date returns today's real position, stamped today — a
 * past date is not projected, and labelling today's balances with last week's
 * date would claim something about last week that nobody computed. `events`
 * lists every event applied between today and that date.
 */
export function projectTo(
  ledger: Ledger,
  date: string | Date,
  now: Date = new Date(),
  opts: TimelineOptions = {},
): TimelinePoint {
  const p = prepare(ledger, now, opts);
  return walkTo(p, [offsetFor(p, date)])[0] as TimelinePoint;
}

/**
 * The date a goal's schedule ends on, or null when it has none.
 *
 * `Goal.months` is "months remaining", counted the way `projection.simulate`
 * counts them: month 0 is the current, part-elapsed month, so N months end on
 * the LAST DAY of the (N−1)th month after this one. In December, 5 months is
 * the 30th of April. Taking it any other way would put this module's target
 * date a month away from the one the feasibility verdict is computed for.
 */
export function goalTargetDate(goal: Pick<Goal, 'months'> | null | undefined, now: Date): string | null {
  const months = Math.ceil(num(goal?.months));
  if (!(months > 0) || !Number.isFinite(now.getTime())) return null;
  return ymd(new Date(now.getFullYear(), now.getMonth() + Math.min(months, MAX_PROJECT_YEARS * 12), 0));
}

/**
 * One point per month-end for `months` months — the current month's end
 * first, matching `simulate`'s month 0 — plus the steering goal's target date
 * when it falls inside the range and is not itself a month-end. Same walk as
 * `projectTo`, so the two cannot disagree about a date.
 */
export function timeline(
  ledger: Ledger,
  months: number,
  now: Date = new Date(),
  opts: TimelineOptions = {},
): TimelinePoint[] {
  const count = Math.min(MAX_PROJECT_YEARS * 12, Math.max(0, Math.floor(num(months))));
  if (count <= 0) return [];
  const p = prepare(ledger, now, opts);

  const offsets = new Set<number>();
  for (let i = 0; i < count; i++) {
    offsets.add(Math.max(0, dayDiff(p.today, ymd(new Date(p.y0, p.m0 + i + 1, 0)))));
  }
  const last = Math.max(...offsets);
  const target = goalTargetDate(p.goal, fromYmd(p.today));
  if (target != null) {
    const off = dayDiff(p.today, target);
    if (off > 0 && off < last) offsets.add(off);
  }
  return walkTo(p, [...offsets].sort((a, b) => a - b));
}

// ---------------------------------------------------------------------------
// Reaching the goal
// ---------------------------------------------------------------------------

/**
 * The day the goal is reached, or null if the search never finds one.
 *
 * MEASURED ON WHAT EACH SALARY CYCLE LEAVES BEHIND, not on the daily balance.
 * The morning after payday the account holds a month of rent, bills and food
 * that has not been spent yet; reading the dream off that balance would
 * announce it reached on the 1st and take it back by the 20th, every month.
 * So the standing is read at the end of each cycle — the day before a payday,
 * when the month's living is behind it — and the crossing is placed between
 * two cycle-ends in proportion. That is also what makes the figure move by
 * days rather than by whole months: half a month's saving short of the line
 * reads as about two weeks late, which is true.
 *
 * Returns today when the goal is already held AND still held at the end of
 * this cycle.
 */
function reachDate(p: Plan): string | null {
  if (p.goal == null || !(p.targetAed > 0)) return null;
  const eps = Math.max(0.005, p.targetAed * 1e-9);
  const hit = (s: number) => s >= p.targetAed - eps;

  const w = begin(p);
  let prevOff = 0;
  let prevS = standingAed(p, netOf(w));
  const nets: number[] = [];
  const offs: number[] = [];

  while (w.offset < REACH_BOUND_DAYS) {
    step(w);
    if (!endsCycle(w)) continue;

    const net = netOf(w);
    const s = standingAed(p, net);
    if (hit(s)) {
      if (hit(prevS)) return addDays(p.today, prevOff);
      const span = w.offset - prevOff;
      const frac = (p.targetAed - prevS) / (s - prevS);
      const off = prevOff + Math.min(span, Math.max(1, Math.ceil(frac * span - 1e-9)));
      return addDays(p.today, off);
    }
    prevOff = w.offset;
    prevS = s;

    /*
     * Once every one-off is behind us the year repeats. If a full year of it
     * left net position no higher, no later year will either — stop, rather
     * than walk two decades to confirm that a pace of zero arrives nowhere.
     * Compared on NET, not on the goal's standing: the standing can sit
     * pinned at its floor while net climbs back out of a hole beneath it.
     */
    nets.push(net);
    offs.push(w.offset);
    const k = nets.length - 1;
    const yearAgo = nets[k - 12];
    const yearAgoOff = offs[k - 12];
    if (yearAgo != null && yearAgoOff != null && yearAgoOff >= p.lastOneOff && net <= yearAgo) return null;
  }
  return null;
}

/**
 * The recurring daily growth in net position, in AED — the pace toward the
 * goal with one-offs taken out.
 *
 * Measured across exactly one year starting tomorrow, events excluded: a
 * whole number of salary cycles, so the saw-tooth of payday and month-end
 * cancels, and the charges carried in on day one fall before the window
 * rather than inside it. A trip is not part of the pace; counting it would
 * make an ordinary day's saving look like it moved the dream by a week.
 */
function dailyPace(p: Plan): number {
  const w = begin({ ...p, events: new Map(), lastOneOff: 1 });
  step(w);
  const from = netOf(w);
  const first = fromYmd(addDays(p.today, 1));
  const end = dayDiff(p.today, ymd(new Date(first.getFullYear() + 1, first.getMonth(), first.getDate())));
  while (w.offset < end) step(w);
  return end > 1 ? (netOf(w) - from) / (end - 1) : 0;
}

/**
 * Where the goal lands on its target date, and when it arrives.
 *
 * The two are read differently — the landing is the literal balance on the
 * day, the arrival is measured on cycle-ends — and for a payday that is not
 * the 1st the target date falls mid-cycle, so they can disagree: the money is
 * in hand on the day while the cycle that contains it has not closed above
 * the line. Holding the target on the target date IS arriving by it, so the
 * arrival is never reported later than a date on which the target is held.
 * Without this the screen could say "on track" and "40 days late" at once.
 */
function landing(p: Plan): { targetDate: string | null; projected: number; reach: string | null } {
  if (p.goal == null) return { targetDate: null, projected: 0, reach: null };
  const targetDate = goalTargetDate(p.goal, fromYmd(p.today));
  const at = walkTo(p, [targetDate != null ? Math.max(0, dayDiff(p.today, targetDate)) : 0])[0];
  const projected = num(at?.goalAmount);
  let reach = reachDate(p);
  const target = inGoalCurrency(p, p.targetAed);
  if (targetDate != null && target > 0 && projected >= target * (1 - 1e-9) && (reach == null || reach > targetDate)) {
    reach = targetDate;
  }
  return { targetDate, projected, reach };
}

const UNSET: GoalIndicators = {
  goalId: null, currency: 'AED', target: 0, targetDate: null, projected: 0, progress: 0, gap: 0,
  daysAhead: 0, moneyAhead: 0, todayDelta: 0, todayDays: 0, reachDate: null, status: 'unset',
};

/**
 * The daily indicators for the steering goal.
 *
 * AHEAD OR BEHIND WHAT. A goal stores a target and the months remaining — no
 * start date and no starting amount — so there is no historical line to stand
 * above or below today. The plan is therefore read forward: a straight line
 * from where the goal stands now to the target on the target date, which the
 * projection either beats or misses.
 *
 *  - `moneyAhead` = projected − target, on the target date. Negative = short.
 *  - `daysAhead`  = target date − reach date. Negative = arrives late. Zero
 *    when the goal is never reached inside the search bound; `status` says so.
 *  - `status` follows the MONEY on the target date, because that is the figure
 *    on screen: within 1% either side is on track, above is ahead, below is
 *    behind — or unreachable when the pace never gets there at all.
 *
 * WHAT TODAY DID. `todayDelta` is the caller's figure converted to the goal's
 * currency. `todayDays` is that figure over the recurring daily pace: saving
 * a day's worth of pace brings the dream one day nearer. Fractions are kept
 * (two decimals) — an ordinary day moves it by a fifth of a day, and rounding
 * that to zero would tell him every day that nothing he did mattered.
 *
 * The projection itself does NOT bank today's saving early: until the day
 * closes it assumes the rest of today's allowance is spent. An overspend, by
 * contrast, has already left the balance and is already in every figure here.
 */
export function goalIndicators(
  ledger: Ledger,
  now: Date = new Date(),
  opts: TimelineOptions = {},
): GoalIndicators {
  const p = prepare(ledger, now, opts);
  const goal = p.goal;
  const target = goal != null ? Math.max(0, num(goal.target)) : 0;
  if (goal == null || !(target > 0)) return { ...UNSET };

  const { targetDate, projected, reach } = landing(p);
  const pace = dailyPace(p);
  const rate = p.egp ? p.fx : 1;
  const todayAed = num(opts.todayDelta);

  const moneyAhead = projected - target;
  const band = target * ON_TRACK_BAND;
  let status: GoalIndicators['status'];
  if (moneyAhead >= -target * 1e-9) status = moneyAhead > band ? 'ahead' : 'on-track';
  else if (reach == null) status = 'unreachable';
  else status = moneyAhead >= -band ? 'on-track' : 'behind';

  return {
    goalId: goal.id,
    currency: p.egp ? 'EGP' : 'AED',
    target,
    targetDate,
    projected,
    progress: projected / target,
    gap: Math.max(0, target - projected),
    daysAhead: reach != null && targetDate != null ? dayDiff(reach, targetDate) : 0,
    moneyAhead,
    todayDelta: todayAed * rate,
    todayDays: pace > 0 ? Math.round((todayAed / pace) * 100) / 100 : 0,
    reachDate: reach,
    status,
  };
}

// ---------------------------------------------------------------------------
// Events — pure helpers for the screens
// ---------------------------------------------------------------------------

const byDate = (a: PlanEvent, b: PlanEvent): number => a.date.localeCompare(b.date);

/** Events dated from `from` to `to`, both inclusive, oldest first. */
export function eventsBetween(events: PlanEvent[] | null | undefined, from: string, to: string): PlanEvent[] {
  return (events ?? []).filter((e) => e != null && isYmd(e.date) && e.date >= from && e.date <= to).sort(byDate);
}

/**
 * Planned events whose date has come and that were never marked as happened.
 * The projection still counts the ones dated inside the current salary cycle
 * and silently drops older ones, so these are the events worth asking about:
 * "حصل ولا لسه؟".
 */
export function overdueEvents(events: PlanEvent[] | null | undefined, now: Date): PlanEvent[] {
  const today = ymd(now);
  return (events ?? [])
    .filter((e) => e != null && isYmd(e.date) && e.status !== 'actual' && e.date <= today)
    .sort(byDate);
}

export interface EventGroup {
  /** The group's name, or null for the events that belong to none. */
  group: string | null;
  /** Oldest first. */
  events: PlanEvent[];
  totalOut: number;
  totalIn: number;
  /** totalIn − totalOut: what the group does to the balance. */
  net: number;
  firstDate: string;
  lastDate: string;
}

const groupKey = (e: PlanEvent): string | null => {
  const g = typeof e.group === 'string' ? e.group.trim() : '';
  return g.length > 0 ? g : null;
};

/**
 * Events gathered by `group`, so a trip — ticket, spending money, the gift
 * bought on the way — reads as one thing with one cost. Named groups come in
 * the order they begin; everything ungrouped is one final entry.
 */
export function groupEvents(events: PlanEvent[] | null | undefined): EventGroup[] {
  const buckets = new Map<string | null, PlanEvent[]>();
  for (const e of events ?? []) {
    if (e == null || !isYmd(e.date)) continue;
    const key = groupKey(e);
    const list = buckets.get(key);
    if (list) list.push(e);
    else buckets.set(key, [e]);
  }

  const out: EventGroup[] = [];
  for (const [group, list] of buckets) {
    list.sort(byDate);
    let totalOut = 0;
    let totalIn = 0;
    for (const e of list) {
      const s = signed(e);
      if (s >= 0) totalIn += s;
      else totalOut -= s;
    }
    out.push({
      group, events: list, totalOut, totalIn, net: totalIn - totalOut,
      firstDate: (list[0] as PlanEvent).date,
      lastDate: (list[list.length - 1] as PlanEvent).date,
    });
  }
  return out.sort((a, b) =>
    a.group == null ? 1 : b.group == null ? -1 : a.firstDate.localeCompare(b.firstDate),
  );
}

export interface EventImpact {
  /** What the event does to the goal on its target date, in the goal's currency. Negative = costs it. */
  goalDeltaAtTarget: number;
  /** When the goal is reached without the event, and with it. */
  reachDateBefore: string | null;
  reachDateAfter: string | null;
  /** Days the reach date moves; positive = later. Null when either date is unknown. */
  daysMoved: number | null;
}

/**
 * What one event does to the dream: "النزلة دي بتأخر الحلم N يوم وبتكلفه X".
 *
 * Compares the ledger WITHOUT the event to the ledger WITH it, so it works
 * for an event already saved (it is removed for the first reading) and for
 * one still being typed (it is added for the second).
 *
 * An 'actual' event in the past is priced the other way round, because it is
 * already in the balances and cannot be removed from the list to un-happen:
 * "without" is today's position with the money put back.
 *
 * An event inside the CURRENT cycle may cost the goal less than its amount:
 * the allowance engine tightens the days left to help pay for it, and that
 * tightening is in the "with" reading. Beyond this cycle the cost is exact.
 */
export function eventImpact(
  ledger: Ledger,
  event: PlanEvent,
  now: Date = new Date(),
  opts: TimelineOptions = {},
): EventImpact {
  const others = (ledger.events ?? []).filter((e) => e != null && e.id !== event.id);
  const happened = event.status === 'actual' && isYmd(event.date) && event.date <= ymd(now);

  const without = landing(prepare({ ...ledger, events: others }, now, opts, happened ? -signed(event) : 0));
  const withIt = landing(prepare({ ...ledger, events: [...others, event] }, now, opts));

  return {
    goalDeltaAtTarget: withIt.projected - without.projected,
    reachDateBefore: without.reach,
    reachDateAfter: withIt.reach,
    daysMoved: without.reach != null && withIt.reach != null ? dayDiff(without.reach, withIt.reach) : null,
  };
}

export interface TripSummary extends EventGroup {
  group: string;
  /** The day before the group's first event: "وانت نازل معاك كذا". */
  before: TimelinePoint;
  /** The day after its last: "لما ترجع معاك كذا". Its `events` are those in between. */
  after: TimelinePoint;
  /** after.net − before.net: everything that happened in between, salary included. */
  change: number;
}

/**
 * A group of events read as one journey: where things stand the day before
 * it starts and the day after it ends. Null when the group has no events.
 *
 * Both readings come from one walk, so they are two points on the same line.
 * A side that falls today or earlier is today's real position — for a trip
 * already under way, "before" is simply now.
 */
export function tripSummary(
  ledger: Ledger,
  group: string,
  now: Date = new Date(),
  opts: TimelineOptions = {},
): TripSummary | null {
  const name = typeof group === 'string' ? group.trim() : '';
  const found = groupEvents(ledger.events).find((g) => g.group != null && g.group === name);
  if (found == null || found.group == null) return null;

  const p = prepare(ledger, now, opts);
  const [before, after] = walkTo(p, [
    Math.max(0, dayDiff(p.today, found.firstDate) - 1),
    Math.max(0, dayDiff(p.today, found.lastDate) + 1),
  ]);
  if (before == null || after == null) return null;
  return { ...found, group: found.group, before, after, change: after.net - before.net };
}
