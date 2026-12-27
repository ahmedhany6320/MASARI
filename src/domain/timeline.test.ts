import { describe, expect, it } from 'vitest';
import { bankBalance } from './balances';
import { DEFAULT_FX_RATE, emptyLedger } from './defaults';
import { evaluateFinancialState } from './engine';
import { addDays, eachDay, plannedFor } from './masroof/days';
import { defaultMasroofSettings } from './masroof/defaults';
import { masroof } from './masroof/engine';
import type { DayKind, MasroofSettings, PlanEvent, TimelinePoint } from './masroof/types';
import { netPosition, simulate } from './projection';
import {
  eventImpact, eventsBetween, goalIndicators, goalTargetDate, groupEvents, overdueEvents,
  projectTo, timeline, tripSummary,
} from './timeline';
import type { Commitment, Goal, Ledger, Tx } from './types';

/**
 * The clock is fixed: Sunday 27 December 2026, midday. Salary on the 1st, so
 * the cycle ends on the 31st; the card closes on the 5th and the bank takes
 * the statement on the 1st.
 *
 * The owner's week: fasting Monday and Thursday, home Friday, out Saturday
 * and Sunday. At a base of 45 that prices the days still to come this month
 * as: Sun 27 → 81, Mon 28 → 20.25, Tue 29 → 45, Wed 30 → 45, Thu 31 → 20.25.
 */
const FX = 13.6;
const NOW = new Date(2026, 11, 27, 12, 0, 0);
const TODAY = '2026-12-27';
const PATTERN: DayKind[] = ['outing', 'fast', 'work', 'work', 'fast', 'home', 'outing'];
const OPTS = { fx: FX };

let n = 0;
const id = () => `t-${++n}`;

const rent = (patch: Partial<Commitment> = {}): Commitment => ({
  id: 'rent', ar: 'إيجار', en: 'Rent', amt: 3000, day: 1, paused: false, paidMonth: false, paidFor: '2026-12', ...patch,
});
const internet = (patch: Partial<Commitment> = {}): Commitment => ({
  id: 'net', ar: 'نت', en: 'Internet', amt: 300, day: 17, paused: false, paidMonth: false, paidFor: '2026-12', ...patch,
});

const dream: Goal = {
  id: 'dream', ar: 'الحلم', en: 'The dream', currency: 'EGP',
  target: 1_000_000, alloc: 0, months: 5, extEgp: 0, auto: true,
};

function settings(patch: Partial<MasroofSettings> = {}): MasroofSettings {
  return { ...defaultMasroofSettings(), baseDaily: 45, weekPattern: PATTERN, ...patch };
}

/** 30,000 in the bank, 900 on a statement due on the 1st, this month's bills paid. */
function owner(over: Partial<Ledger> = {}, m: Partial<MasroofSettings> = {}): Ledger {
  return {
    ...emptyLedger(id),
    base: 11000,
    bankOpen: 30000,
    cardCfg: { limit: 20000, closeDay: 5, dueDay: 1 },
    cardSetup: { stmt0: 0, unbilled0: 900, instBal: 0, instMo: 0, setupAt: null },
    commits: [rent(), internet()],
    goals: [dream],
    masroof: settings(m),
    ...over,
  };
}

const ev = (date: string, amount: number, patch: Partial<PlanEvent> = {}): PlanEvent => ({
  id: id(), title: 'event', date, amount, direction: 'out', status: 'planned', ...patch,
});

const at = (l: Ledger, date: string, opts = OPTS) => projectTo(l, date, NOW, opts);

function finite(pt: TimelinePoint): void {
  for (const v of [pt.bank, pt.cash, pt.cardOwed, pt.net, pt.goalAmount]) expect(Number.isFinite(v)).toBe(true);
}

// ---------------------------------------------------------------------------

describe('today is a fact', () => {
  it('projectTo(now) is the real position, untouched', () => {
    const l = owner();
    const pt = at(l, TODAY);
    expect(pt.date).toBe(TODAY);
    expect(pt.bank).toBe(bankBalance(l));
    expect(pt.cash).toBe(0);
    expect(pt.cardOwed).toBe(900);
    expect(pt.net).toBe(netPosition(l, NOW));
    expect(pt.events).toEqual([]);
    // The goal stands where the rest of the app says it stands: an auto goal
    // holds the balance, read through the same funding plan.
    const held = evaluateFinancialState(l, NOW, OPTS).detail.steering?.alloc ?? 0;
    expect(held).toBe(30000);
    expect(pt.goalAmount).toBeCloseTo(held * FX, 6);
  });

  it('accepts a Date, and gives today for a past or unreadable date', () => {
    const l = owner();
    const today = at(l, TODAY);
    expect(projectTo(l, NOW, NOW, OPTS)).toEqual(today);
    expect(at(l, '2026-11-02')).toEqual(today);
    expect(at(l, 'next tuesday')).toEqual(today);
    expect(at(l, '2027-02-31')).toEqual(today);
    expect(projectTo(l, new Date(NaN), NOW, OPTS)).toEqual(today);
  });

  it('always satisfies net = bank + cash − card owed', () => {
    const l = owner({ cashOpen: 350, events: [ev('2027-02-10', 1800)] });
    for (const pt of timeline(l, 8, NOW, OPTS)) {
      expect(pt.net).toBeCloseTo(pt.bank + pt.cash - pt.cardOwed, 6);
    }
  });
});

describe('the walk, day by day', () => {
  it('spends the rest of today, then each day at its own kind', () => {
    const l = owner();
    // Nothing bought yet today, so Sunday's whole 81 is still to be spent.
    expect(at(l, '2026-12-28').net).toBeCloseTo(29100 - 81 - 20.25, 6);
    expect(at(l, '2026-12-31').net).toBeCloseTo(29100 - 211.5, 6);
  });

  it('counts only what is LEFT of today', () => {
    const lunch: Tx = { id: id(), ts: NOW.getTime() - 36e5, type: 'expense', acct: 'card', amt: 50 };
    const l = owner({ tx: [lunch] });
    // 50 of the 81 is already in the card balance; 31 is still to come.
    expect(at(l, TODAY).net).toBeCloseTo(29100 - 50, 6);
    expect(at(l, '2026-12-28').net).toBeCloseTo(29100 - 81 - 20.25, 6);
  });

  it('prices future cycles from the week pattern and its overrides', () => {
    const l = owner();
    const m = settings();
    const january = eachDay('2027-01-01', '2027-01-31').reduce((a, d) => a + plannedFor(m, d, 45), 0);
    const dec = at(l, '2026-12-31');
    const jan = at(l, '2027-01-31');
    // Salary in, rent and internet out, a month of living.
    expect(jan.net - dec.net).toBeCloseTo(11000 - 3300 - january, 6);

    // He will be travelling on a Tuesday that would otherwise be a work day.
    const away = owner({}, { dayOverrides: { '2027-01-12': 'fast' } });
    expect(at(away, '2027-01-11').net).toBeCloseTo(at(l, '2027-01-11').net, 6);
    expect(at(away, '2027-01-12').net - at(l, '2027-01-12').net).toBeCloseTo(45 - 20.25, 6);
  });

  it('uses the allowance engine for the current cycle, deficit recovery included', () => {
    // 400 blown on the 20th: the engine spreads it over the days left, so the
    // rest of December is lived below plan and the projection must say so.
    const binge: Tx = { id: id(), ts: new Date(2026, 11, 20, 20).getTime(), type: 'expense', acct: 'card', amt: 400 };
    const l = owner({ tx: [binge] });
    const state = masroof(l, NOW);
    const ahead = state.days.filter((d) => d.date > TODAY).reduce((a, d) => a + d.allowance, 0);
    expect(ahead).toBeLessThan(130.5); // 28–31 at plan would be 130.5
    const left = Math.max(0, state.today.allowance - state.today.spent);
    expect(at(l, '2026-12-31').net).toBeCloseTo(netPosition(l, NOW) - left - ahead, 6);
  });

  it('pays salary and commitments on their days', () => {
    const l = owner();
    const dec31 = at(l, '2026-12-31');
    const jan1 = at(l, '2027-01-01'); // a Friday at home: 36
    expect(jan1.net - dec31.net).toBeCloseTo(11000 - 3000 - 36, 6);
    // Internet on the 17th (a Sunday out: 81).
    expect(at(l, '2027-01-17').net - at(l, '2027-01-16').net).toBeCloseTo(-300 - 81, 6);
  });

  it('charges a bill whose day has passed unpaid, once, on the first day', () => {
    const l = owner({ commits: [rent(), internet({ paidFor: null })] });
    expect(at(l, '2026-12-28').bank).toBeCloseTo(30000 - 300, 6);
    // And not again until January's own falls due.
    expect(at(l, '2027-01-16').net).toBeCloseTo(at(owner(), '2027-01-16').net - 300, 6);
    expect(at(l, '2027-01-17').net).toBeCloseTo(at(owner(), '2027-01-17').net - 300, 6);
  });

  it('does not charge a paused commitment, and sends planned transfers on their day', () => {
    const l = owner({
      commits: [rent(), internet({ paused: true })],
      planTf: [{ id: 'tf', amt: 850, day: 20, sentFor: '2026-12' }],
    });
    expect(at(l, '2027-01-17').net - at(l, '2027-01-16').net).toBeCloseTo(-81, 6);
    // Monday the 20th of January — a fast day — and the transfer.
    expect(at(l, '2027-01-20').net - at(l, '2027-01-19').net).toBeCloseTo(-850 - 45, 6);
    // Sent already this month, so December is not charged for it again.
    expect(at(l, '2026-12-31').net).toBeCloseTo(29100 - 211.5, 6);
    const unsent = owner({ planTf: [{ id: 'tf', amt: 850, day: 20 }] });
    expect(at(unsent, '2026-12-28').bank).toBeCloseTo(30000 - 850, 6);
  });
});

describe('agreement with the existing projection', () => {
  // The fixture `projection.test.ts` uses, on its own clock.
  const SEP = new Date(2026, 8, 12, 12, 0, 0);
  const sep = (over: Partial<Ledger> = {}): Ledger => ({
    ...emptyLedger(id),
    base: 11000,
    bankOpen: 26186,
    cardSetup: { stmt0: 1356, unbilled0: 250, instBal: 0, instMo: 0, setupAt: null },
    commits: [
      { id: 'r', ar: 'إيجار', en: 'Rent', amt: 1800, day: 1, paused: false, paidMonth: false },
      { id: 'n', ar: 'نت', en: 'Internet', amt: 300, day: 18, paused: false, paidMonth: false },
    ],
    planTf: [{ id: 'tf', amt: 850, day: 20 }],
    goals: [{ ...dream, id: 'egypt', target: 1_100_000, months: 8 }],
    ...over,
  });
  const flat = { work: 1, fast: 1, home: 1, outing: 1, travel: 1 };

  it('with no events and a flat day, its month-ends are simulate’s closing figures', () => {
    const l = sep({ masroof: { ...defaultMasroofSettings(), baseDaily: 40, weights: flat } });
    const sim = simulate({ ledger: l, fx: FX, now: SEP, range: { min: 20, comfort: 40 } }, 40, 8);
    const pts = timeline(l, 8, SEP, OPTS);
    expect(pts).toHaveLength(8);
    pts.forEach((pt, i) => expect(pt.net).toBeCloseTo(sim[i]?.closingNet ?? NaN, 6));
    // It falls in the first, part-spent month and rises in every full one —
    // the same direction, for the same reasons.
    expect(pts[0]?.net).toBeLessThan(netPosition(l, SEP));
    expect(pts[2]?.net ?? 0).toBeGreaterThan(pts[1]?.net ?? 0);
  });

  it('with no allowance settings it falls back to the figure the projection steers by', () => {
    const l = sep({ minDailySpend: 20, comfortDailySpend: 40 });
    const state = evaluateFinancialState(l, SEP, OPTS);
    const proj = state.projection;
    expect(proj).not.toBeNull();
    const pts = timeline(l, 8, SEP, OPTS);
    pts.forEach((pt, i) => expect(pt.net).toBeCloseTo(proj?.months[i]?.closingNet ?? NaN, 6));

    // And the goal lands where that projection says: held plus growth.
    const held = state.detail.steering?.alloc ?? 0;
    const grown = proj?.months[7]?.accumulatedAed ?? 0;
    expect(grown).toBeGreaterThan(0);
    const g = goalIndicators(l, SEP, OPTS);
    expect(g.targetDate).toBe('2027-04-30');
    expect(g.projected).toBeCloseTo((held + grown) * FX, 4);
  });

  it('with neither a base figure nor a range it still answers', () => {
    const l = sep();
    for (const pt of timeline(l, 8, SEP, OPTS)) finite(pt);
    expect(goalIndicators(l, SEP, OPTS).status).not.toBe('unset');
  });
});

describe('events', () => {
  const ticket = ev('2027-02-10', 1800, { title: 'تذكرة مصر' });

  it('a planned outflow lowers every later point by exactly its amount, and no earlier one', () => {
    const base = timeline(owner(), 6, NOW, OPTS);
    const with_ = timeline(owner({ events: [ticket] }), 6, NOW, OPTS);
    expect(with_.map((p) => p.date)).toEqual(base.map((p) => p.date));
    with_.forEach((pt, i) => {
      const b = base[i] as TimelinePoint;
      const hit = pt.date >= ticket.date ? 1800 : 0;
      expect(pt.net).toBeCloseTo(b.net - hit, 6);
      expect(pt.bank).toBeCloseTo(b.bank - hit, 6);
      expect(pt.goalAmount).toBeCloseTo(b.goalAmount - hit * FX, 4);
    });
    // To the day.
    const l = owner({ events: [ticket] });
    expect(at(l, '2027-02-09').net).toBeCloseTo(at(owner(), '2027-02-09').net, 6);
    expect(at(l, '2027-02-10').net).toBeCloseTo(at(owner(), '2027-02-10').net - 1800, 6);
  });

  it('an inflow raises every later point', () => {
    const bonus = ev('2027-03-15', 5000, { direction: 'in', title: 'بونص' });
    const l = owner({ events: [bonus] });
    expect(at(l, '2027-03-14').net).toBeCloseTo(at(owner(), '2027-03-14').net, 6);
    expect(at(l, '2027-03-15').net).toBeCloseTo(at(owner(), '2027-03-15').net + 5000, 6);
    expect(at(l, '2027-04-30').goalAmount).toBeCloseTo(at(owner(), '2027-04-30').goalAmount + 5000 * FX, 4);
  });

  it('lists the events applied since the previous point', () => {
    const bonus = ev('2027-03-15', 5000, { direction: 'in' });
    const l = owner({ events: [bonus, ticket] });
    const pts = timeline(l, 5, NOW, OPTS);
    expect(pts.map((p) => p.events.map((e) => e.id))).toEqual([[], [], [ticket.id], [bonus.id], []]);
    expect(at(l, '2027-04-30').events.map((e) => e.id)).toEqual([ticket.id, bonus.id]);
    expect(at(l, '2027-02-09').events).toEqual([]);
  });

  it('an ACTUAL event in the past is already in the balances and is not applied again', () => {
    const sent = ev('2026-12-20', 2000, { status: 'actual', title: 'ظرف طارئ' });
    const l = owner({ events: [sent] });
    const clean = timeline(owner(), 6, NOW, OPTS);
    timeline(l, 6, NOW, OPTS).forEach((pt, i) => {
      expect(pt.net).toBeCloseTo(clean[i]?.net ?? NaN, 6);
      expect(pt.events).toEqual([]);
    });
    // Dated today counts as happened too.
    const today = owner({ events: [ev(TODAY, 2000, { status: 'actual' })] });
    expect(at(today, '2027-01-31').net).toBeCloseTo(at(owner(), '2027-01-31').net, 6);
  });

  it('a PLANNED event whose day passed this cycle is still expected, and charged on the first day', () => {
    const late = ev('2026-12-20', 2000);
    const l = owner({ events: [late] });
    expect(at(l, TODAY).net).toBe(29100);
    const next = at(l, '2026-12-28');
    expect(next.bank).toBeCloseTo(30000 - 2000, 6);
    expect(next.events).toEqual([late]);
    expect(overdueEvents(l.events, NOW)).toEqual([late]);
  });

  it('a planned event from an earlier cycle has lapsed and is dropped', () => {
    const stale = ev('2026-11-15', 2000);
    const l = owner({ events: [stale] });
    expect(at(l, '2027-01-31').net).toBeCloseTo(at(owner(), '2027-01-31').net, 6);
    // Still reported, so the app can ask what became of it.
    expect(overdueEvents(l.events, NOW)).toEqual([stale]);
  });

  it('an "actual" event dated in the future is treated as the plan it is', () => {
    const odd = ev('2027-01-15', 700, { status: 'actual' });
    const l = owner({ events: [odd] });
    expect(at(l, '2027-01-14').net).toBeCloseTo(at(owner(), '2027-01-14').net, 6);
    expect(at(l, '2027-01-15').net).toBeCloseTo(at(owner(), '2027-01-15').net - 700, 6);
  });

  it('ignores an event it cannot place and reads a negative amount as its magnitude', () => {
    const l = owner({
      events: [
        ev('soon', 9999),
        ev('2027-02-30', 9999),
        ev('2027-01-10', -500),
        ev('2027-01-10', Number.NaN),
      ],
    });
    expect(at(l, '2027-01-31').net).toBeCloseTo(at(owner(), '2027-01-31').net - 500, 6);
  });

  it('an event inside the current cycle is partly paid for by a tighter month', () => {
    // 4,000 a month and 2,000 of rent: a 1,900 surprise on the 30th leaves
    // 100 for five days that were planned at 211.5. The engine drops them to
    // their floor (60%), and the projection follows the allowance, not the plan.
    const tight = (events: PlanEvent[]) =>
      owner({ base: 4000, commits: [rent({ amt: 2000 })], cardSetup: null, events });
    const without = at(tight([]), '2026-12-31');
    const with_ = at(tight([ev('2026-12-30', 1900)]), '2026-12-31');
    expect(without.net - with_.net).toBeCloseTo(1900 - 0.4 * 211.5, 6);
  });
});

describe('the card', () => {
  it('settling the statement moves the bank and the debt, never net', () => {
    const l = owner();
    const dec31 = at(l, '2026-12-31');
    const jan1 = at(l, '2027-01-01');
    // The 900 statement is taken on the 1st, with the salary and the rent.
    expect(jan1.bank - dec31.bank).toBeCloseTo(11000 - 3000 - 900, 6);
    // Card: 900 settled, Friday's 36 charged.
    expect(jan1.cardOwed - dec31.cardOwed).toBeCloseTo(-900 + 36, 6);
    expect(jan1.net - dec31.net).toBeCloseTo(11000 - 3000 - 36, 6);
  });

  it('a card already paid off projects the same net as one still owed', () => {
    const paid: Tx = { id: id(), ts: NOW.getTime() - 864e5, type: 'ccpay', acct: 'bank', amt: 900 };
    const owed = timeline(owner(), 6, NOW, OPTS);
    const settled = timeline(owner({ tx: [paid] }), 6, NOW, OPTS);
    settled.forEach((pt, i) => expect(pt.net).toBeCloseTo(owed[i]?.net ?? NaN, 6));
    expect(at(owner({ tx: [paid] }), '2027-01-01').bank).toBeCloseTo(at(owner(), '2027-01-01').bank, 6);
  });

  it('the settlement does not move the goal either', () => {
    const l = owner();
    const moved = at(l, '2027-01-01').goalAmount - at(l, '2026-12-31').goalAmount;
    expect(moved).toBeCloseTo((11000 - 3000 - 36) * FX, 4);
  });

  it('bills on the closing day and debits in full on the next due day', () => {
    const l = owner();
    // Closing on 5 January: the rest of December (211.5) plus 1–5 January
    // (36 + 81 + 81 + 20.25 + 45).
    const billed = 211.5 + 263.25;
    const jan31 = at(l, '2027-01-31');
    const feb1 = at(l, '2027-02-01'); // a Monday: fast, 20.25
    expect(feb1.bank - jan31.bank).toBeCloseTo(11000 - 3000 - billed, 6);
    expect(feb1.net - jan31.net).toBeCloseTo(11000 - 3000 - 20.25, 6);
  });

  it('pays an installment through the statement without touching net', () => {
    const plan = owner({ cardSetup: { stmt0: 0, unbilled0: 900, instBal: 2400, instMo: 400, setupAt: null } });
    const plain = owner();
    expect(at(plan, TODAY).cardOwed).toBe(3300);
    for (const d of ['2027-01-01', '2027-02-01', '2027-04-30']) {
      // 2,400 more is owed from the start, and stays exactly that much lower.
      expect(at(plan, d).net).toBeCloseTo(at(plain, d).net - 2400, 6);
    }
    // One installment went with the statement on 1 January.
    expect(at(plan, '2027-01-01').bank).toBeCloseTo(at(plain, '2027-01-01').bank - 400, 6);
  });

  it('a statement past its due day and unpaid is debited on the first day', () => {
    // Closes on the 3rd, due on the 25th: two days ago.
    const l = owner({ cardCfg: { limit: 20000, closeDay: 3, dueDay: 25 } });
    const next = at(l, '2026-12-28');
    expect(next.bank).toBeCloseTo(30000 - 900, 6);
    expect(next.net).toBeCloseTo(29100 - 81 - 20.25, 6);
  });
});

describe('cash', () => {
  it('moves living to the wallet without changing net', () => {
    const l = owner({ cashOpen: 200 });
    const cash = { fx: FX, cardShare: 0 };
    const card = { fx: FX, cardShare: 1 };
    for (const d of eachDay('2026-12-28', '2027-02-10')) {
      const a = projectTo(l, d, NOW, cash);
      const b = projectTo(l, d, NOW, card);
      expect(a.net).toBeCloseTo(b.net, 6);
      expect(a.cash).toBeGreaterThanOrEqual(-1e-9);
    }
  });

  it('withdraws the week on the cash day, less what is already in the wallet', () => {
    const l = owner({ cashOpen: 200 });
    // Monday 28 December. The wallet paid Sunday's 81 (119 left); the week
    // ahead costs 328.5, so 209.5 comes out of the bank, then Monday's 20.25.
    const mon = projectTo(l, '2026-12-28', NOW, { fx: FX, cardShare: 0 });
    expect(mon.bank).toBeCloseTo(30000 - 209.5, 6);
    expect(mon.cash).toBeCloseTo(328.5 - 20.25, 6);
    expect(mon.cardOwed).toBe(900);
    // By Sunday night the week's cash is gone, exactly.
    expect(projectTo(l, '2027-01-03', NOW, { fx: FX, cardShare: 0 }).cash).toBeCloseTo(0, 6);
  });

  it('reads the card share from his own recent spending when not told', () => {
    const spend = (acct: 'card' | 'cash', amt: number, daysAgo: number): Tx => ({
      id: id(), ts: NOW.getTime() - daysAgo * 864e5, type: 'expense', acct, amt,
    });
    // 300 by card and 100 in cash over the last weeks: three quarters on card.
    const l = owner({ cashOpen: 500, tx: [spend('card', 300, 10), spend('cash', 100, 12)] });
    const learned = projectTo(l, '2027-01-20', NOW, OPTS);
    const told = projectTo(l, '2027-01-20', NOW, { fx: FX, cardShare: 0.75 });
    expect(learned.cardOwed).toBeCloseTo(told.cardOwed, 6);
    expect(learned.cash).toBeCloseTo(told.cash, 6);
  });
});

describe('timeline', () => {
  it('is the same walk as projectTo, point for point', () => {
    const l = owner({
      cashOpen: 120,
      events: [ev('2027-02-10', 1800), ev('2027-04-08', 6000), ev('2027-03-15', 5000, { direction: 'in' })],
    });
    const pts = timeline(l, 7, NOW, OPTS);
    expect(pts.map((p) => p.date)).toEqual([
      '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30',
    ]);
    const seen: PlanEvent[] = [];
    for (const pt of pts) {
      const one = at(l, pt.date);
      seen.push(...pt.events);
      expect({ ...pt, events: seen }).toEqual({ ...one, events: one.events });
    }
  });

  it('includes the goal’s target date', () => {
    expect(timeline(owner(), 6, NOW, OPTS).map((p) => p.date)).toContain('2027-04-30');
  });

  it('is empty for no months and survives a silly request', () => {
    expect(timeline(owner(), 0, NOW, OPTS)).toEqual([]);
    expect(timeline(owner(), -3, NOW, OPTS)).toEqual([]);
    expect(timeline(owner(), Number.NaN, NOW, OPTS)).toEqual([]);
    expect(timeline(owner(), 2.9, NOW, OPTS)).toHaveLength(2);
  });

  it('on the last day of a month, the first point is today', () => {
    const eve = new Date(2026, 11, 31, 9, 0, 0);
    const pts = timeline(owner(), 2, eve, OPTS);
    expect(pts[0]).toEqual(projectTo(owner(), eve, eve, OPTS));
    expect(pts[1]?.date).toBe('2027-01-31');
  });
});

describe('a trip, read as one thing', () => {
  const trip = [
    ev('2027-02-10', 1800, { title: 'تذكرة', group: 'نزلة مصر' }),
    ev('2027-04-02', 6000, { title: 'مصاريف النزلة', group: 'نزلة مصر' }),
    ev('2027-04-16', 400, { title: 'هدايا', group: ' نزلة مصر ' }),
    ev('2027-04-10', 1000, { title: 'رجّعوا لي', group: 'نزلة مصر', direction: 'in' }),
  ];
  const other = ev('2027-03-01', 250, { title: 'تجديد إقامة' });
  const l = owner({ events: [...trip, other] });

  it('groups events and totals them', () => {
    const groups = groupEvents(l.events);
    expect(groups.map((g) => g.group)).toEqual(['نزلة مصر', null]);
    const g = groups[0];
    expect(g?.events.map((e) => e.date)).toEqual(['2027-02-10', '2027-04-02', '2027-04-10', '2027-04-16']);
    expect(g?.totalOut).toBe(8200);
    expect(g?.totalIn).toBe(1000);
    expect(g?.net).toBe(-7200);
    expect(g?.firstDate).toBe('2027-02-10');
    expect(g?.lastDate).toBe('2027-04-16');
    expect(groups[1]?.events).toEqual([other]);
    expect(groupEvents(null)).toEqual([]);
  });

  it('says what he has the day before it starts and the day after it ends', () => {
    const s = tripSummary(l, 'نزلة مصر', NOW, OPTS);
    expect(s).not.toBeNull();
    expect(s?.before.date).toBe('2027-02-09');
    expect(s?.after.date).toBe('2027-04-17');
    expect(s?.before).toEqual(at(l, '2027-02-09'));
    expect(s?.after.net).toBeCloseTo(at(l, '2027-04-17').net, 6);
    // Against the same dates with no trip at all: nothing before, all of it after.
    const quiet = owner({ events: [other] });
    expect(s?.before.net).toBeCloseTo(at(quiet, '2027-02-09').net, 6);
    expect(s?.after.net).toBeCloseTo(at(quiet, '2027-04-17').net - 7200, 6);
    expect(s?.after.goalAmount).toBeCloseTo(at(quiet, '2027-04-17').goalAmount - 7200 * FX, 4);
    expect(s?.change).toBeCloseTo((s?.after.net ?? 0) - (s?.before.net ?? 0), 6);
    // What happened in between, the unrelated renewal included.
    expect(s?.after.events.map((e) => e.title)).toEqual(['تذكرة', 'تجديد إقامة', 'مصاريف النزلة', 'رجّعوا لي', 'هدايا']);
  });

  it('is null for a group that does not exist, and "before" is now for a trip under way', () => {
    expect(tripSummary(l, 'عمرة', NOW, OPTS)).toBeNull();
    expect(tripSummary(owner(), 'نزلة مصر', NOW, OPTS)).toBeNull();
    const started = owner({ events: [ev('2026-12-22', 900, { status: 'actual', group: 't' }), ev('2027-01-04', 300, { group: 't' })] });
    const s = tripSummary(started, 't', NOW, OPTS);
    expect(s?.before).toEqual(at(started, TODAY));
    expect(s?.after.date).toBe('2027-01-05');
  });

  it('finds the events in a range, inclusive', () => {
    expect(eventsBetween(l.events, '2027-03-01', '2027-04-10').map((e) => e.title)).toEqual([
      'تجديد إقامة', 'مصاريف النزلة', 'رجّعوا لي',
    ]);
    expect(eventsBetween(undefined, '2027-01-01', '2027-12-31')).toEqual([]);
  });
});

describe('the goal indicators', () => {
  it('derives the target date from the months remaining, month-end inclusive of this one', () => {
    expect(goalTargetDate(dream, NOW)).toBe('2027-04-30');
    expect(goalTargetDate({ months: 1 }, NOW)).toBe('2026-12-31');
    expect(goalTargetDate({ months: null }, NOW)).toBeNull();
    expect(goalTargetDate({ months: 0 }, NOW)).toBeNull();
    expect(goalTargetDate(null, NOW)).toBeNull();
  });

  it('reports the honest figure for a dream that is out of reach by its date', () => {
    const l = owner();
    const g = goalIndicators(l, NOW, OPTS);
    expect(g.goalId).toBe('dream');
    expect(g.currency).toBe('EGP');
    expect(g.target).toBe(1_000_000);
    expect(g.targetDate).toBe('2027-04-30');
    expect(g.projected).toBeCloseTo(at(l, '2027-04-30').goalAmount, 6);
    expect(g.projected).toBeGreaterThan(700_000);
    expect(g.projected).toBeLessThan(800_000);
    expect(g.progress).toBeCloseTo(g.projected / 1_000_000, 9);
    expect(g.gap).toBeCloseTo(1_000_000 - g.projected, 6);
    expect(g.moneyAhead).toBeCloseTo(g.projected - 1_000_000, 6);
    expect(g.status).toBe('behind');
    // It does arrive — later.
    expect(g.reachDate).not.toBeNull();
    expect((g.reachDate as string) > '2027-04-30').toBe(true);
    expect(g.daysAhead).toBeLessThan(0);
    expect(addDays('2027-04-30', -g.daysAhead)).toBe(g.reachDate);
  });

  it('places the reach date between the two salary cycles that straddle the target', () => {
    const l = owner();
    const g = goalIndicators(l, NOW, OPTS);
    const reach = g.reachDate as string;
    const monthEnd = (d: string) => {
      const [y, m] = d.split('-').map(Number) as [number, number];
      return `${d.slice(0, 8)}${new Date(y, m, 0).getDate()}`;
    };
    const after = monthEnd(reach);
    const before = addDays(`${reach.slice(0, 8)}01`, -1);
    expect(at(l, after).goalAmount).toBeGreaterThanOrEqual(1_000_000);
    expect(at(l, before).goalAmount).toBeLessThan(1_000_000);
  });

  it('is ahead when the target is nearer than the pace', () => {
    const l = owner({ goals: [{ ...dream, target: 600_000 }] });
    const g = goalIndicators(l, NOW, OPTS);
    expect(g.status).toBe('ahead');
    expect(g.gap).toBe(0);
    expect(g.moneyAhead).toBeGreaterThan(0);
    expect(g.progress).toBeGreaterThan(1);
    expect((g.reachDate as string) < '2027-04-30').toBe(true);
    expect(g.daysAhead).toBeGreaterThan(0);
  });

  it('is on track within one percent of the target', () => {
    const projected = goalIndicators(owner(), NOW, OPTS).projected;
    const near = (target: number) => goalIndicators(owner({ goals: [{ ...dream, target }] }), NOW, OPTS).status;
    expect(near(Math.round(projected * 1.005))).toBe('on-track');
    expect(near(Math.round(projected * 0.995))).toBe('on-track');
    expect(near(Math.round(projected * 1.05))).toBe('behind');
    expect(near(Math.round(projected * 0.95))).toBe('ahead');
  });

  it('says today when the goal is already held and the month will not eat it', () => {
    const l = owner({ goals: [{ ...dream, target: 300_000 }] });
    const g = goalIndicators(l, NOW, OPTS);
    expect(g.reachDate).toBe(TODAY);
    expect(g.daysAhead).toBe(124); // 27 December → 30 April
  });

  it('a goal already reached is not un-reached by a ticket the spare balance can pay', () => {
    // 300,000 EGP is 22,059 AED of the 30,000 held: 7,941 belongs to no goal.
    const small = { ...dream, target: 300_000 };
    const calm = owner({ goals: [small] });
    expect(at(calm, TODAY).goalAmount).toBeCloseTo(300_000, 4);
    expect(at(calm, '2026-12-31').goalAmount).toBeCloseTo(300_000, 4);
    const ticket = owner({ goals: [small], events: [ev('2026-12-29', 5000)] });
    expect(at(ticket, '2026-12-29').goalAmount).toBeCloseTo(300_000, 4);
    // A bigger one goes through the spare money and into the goal.
    const big = owner({ goals: [small], events: [ev('2026-12-29', 9000)] });
    expect(at(big, '2026-12-29').goalAmount).toBeLessThan(300_000);
  });

  it('never reports arriving later than a date on which the target is in hand', () => {
    // Paid on the 25th, the 30th of April is mid-cycle: the money is there on
    // the day, though the cycle around it has not yet closed above the line.
    const l = owner({ goals: [{ ...dream, target: 700_000 }] }, { payday: 25 });
    const g = goalIndicators(l, NOW, OPTS);
    expect(g.projected).toBeGreaterThan(700_000);
    expect(at(l, '2027-04-24').goalAmount).toBeLessThan(700_000);
    expect(g.reachDate).toBe('2027-04-30');
    expect(g.daysAhead).toBe(0);
    expect(g.status).toBe('ahead');
  });

  it('is unreachable when the month leaves nothing, and says so without NaN', () => {
    const l = owner({ base: 3000 });
    const g = goalIndicators(l, NOW, { fx: FX, todayDelta: 35 });
    expect(g.status).toBe('unreachable');
    expect(g.reachDate).toBeNull();
    expect(g.daysAhead).toBe(0);
    expect(g.gap).toBeGreaterThan(0);
    // No pace toward the goal, so a day cannot be said to move it.
    expect(g.todayDays).toBe(0);
    expect(g.todayDelta).toBeCloseTo(35 * FX, 6);
    for (const v of Object.values(g)) if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true);
  });

  it('reports what today did, in the goal’s currency and in days', () => {
    const l = owner();
    const saved = goalIndicators(l, NOW, { fx: FX, todayDelta: 35 });
    expect(saved.todayDelta).toBeCloseTo(35 * FX, 6);
    expect(saved.todayDays).toBeGreaterThan(0);
    const over = goalIndicators(l, NOW, { fx: FX, todayDelta: -80 });
    expect(over.todayDelta).toBeCloseTo(-80 * FX, 6);
    expect(over.todayDays).toBeLessThan(0);
    // Twice the money, twice the days (to the rounding of two decimals).
    expect(Math.abs(over.todayDays / saved.todayDays)).toBeCloseTo(80 / 35, 0);
    const none = goalIndicators(l, NOW, OPTS);
    expect(none.todayDelta).toBe(0);
    expect(none.todayDays).toBe(0);
    expect(goalIndicators(l, NOW, { fx: FX, todayDelta: Number.NaN }).todayDelta).toBe(0);
    // What today did is reported beside the projection, not folded into it.
    expect(saved.projected).toBe(none.projected);
  });

  it('measures a day against the recurring pace, which a one-off does not change', () => {
    const l = owner();
    // About 6,300 a month is left over: 35 saved is roughly a sixth of a day.
    const g = goalIndicators(l, NOW, { fx: FX, todayDelta: 35 });
    expect(g.todayDays).toBeGreaterThan(0.1);
    expect(g.todayDays).toBeLessThan(0.3);
    const trip = goalIndicators(owner({ events: [ev('2027-03-10', 8000)] }), NOW, { fx: FX, todayDelta: 35 });
    expect(trip.todayDays).toBe(g.todayDays);
  });

  it('converts to the goal’s currency: EGP through fx, AED as it is', () => {
    const egp = owner();
    const aed = owner({ goals: [{ ...dream, currency: 'AED', target: 70_000 }] });
    const a = goalIndicators(aed, NOW, OPTS);
    expect(a.currency).toBe('AED');
    expect(at(aed, '2027-04-30').goalAmount).toBeCloseTo(at(egp, '2027-04-30').goalAmount / FX, 4);
    expect(goalIndicators(aed, NOW, { fx: FX, todayDelta: 35 }).todayDelta).toBe(35);
    // A different rate moves an EGP figure and leaves the dirhams alone.
    expect(projectTo(egp, '2027-04-30', NOW, { fx: 15 }).goalAmount).toBeCloseTo(
      (at(egp, '2027-04-30').goalAmount / FX) * 15, 4,
    );
    expect(projectTo(egp, '2027-04-30', NOW, { fx: 15 }).net).toBeCloseTo(at(egp, '2027-04-30').net, 6);
    // No rate, or a nonsense one, falls back to the default rather than to zero.
    expect(projectTo(egp, TODAY, NOW).goalAmount).toBeCloseTo(30000 * DEFAULT_FX_RATE, 6);
    expect(projectTo(egp, TODAY, NOW, { fx: 0 }).goalAmount).toBeCloseTo(30000 * DEFAULT_FX_RATE, 6);
  });

  it('counts money already in Egypt, and never lets a trip spend it', () => {
    const l = owner({ goals: [{ ...dream, extEgp: 136_000 }] });
    expect(at(l, TODAY).goalAmount).toBeCloseTo(30000 * FX + 136_000, 4);
    // An outflow far larger than everything in Dubai cannot reach it.
    const ruin = owner({ goals: [{ ...dream, extEgp: 136_000 }], events: [ev('2027-01-10', 500_000)] });
    expect(at(ruin, '2027-01-10').goalAmount).toBeCloseTo(136_000, 4);
    expect(at(ruin, '2027-01-10').net).toBeLessThan(0);
  });

  it('is unset with no steering goal', () => {
    for (const goals of [[], [{ ...dream, months: null }], [{ ...dream, target: null }]] as Goal[][]) {
      const g = goalIndicators(owner({ goals }), NOW, { fx: FX, todayDelta: 35 });
      expect(g.status).toBe('unset');
      expect(g.goalId).toBeNull();
      expect(g.reachDate).toBeNull();
      expect(g.targetDate).toBeNull();
      expect(at(owner({ goals }), '2027-04-30').goalAmount).toBe(0);
    }
  });
});

describe('what an event does to the dream', () => {
  it('reports the cost on the target date and the days the dream moves', () => {
    const l = owner();
    const trip = ev('2027-03-10', 8000, { title: 'نزلة' });
    const impact = eventImpact(l, trip, NOW, OPTS);
    expect(impact.goalDeltaAtTarget).toBeCloseTo(-8000 * FX, 4);
    expect(impact.reachDateBefore).toBe(goalIndicators(l, NOW, OPTS).reachDate);
    expect((impact.reachDateAfter as string) > (impact.reachDateBefore as string)).toBe(true);
    // 8,000 at about 6,300 a month is a little over five weeks.
    expect(impact.daysMoved).toBeGreaterThan(30);
    expect(impact.daysMoved).toBeLessThan(50);

    // The indicators of the ledger with the event in it tell the same story.
    const saved = owner({ events: [trip] });
    const g = goalIndicators(saved, NOW, OPTS);
    expect(g.reachDate).toBe(impact.reachDateAfter);
    expect(g.projected).toBeCloseTo(goalIndicators(l, NOW, OPTS).projected - 8000 * FX, 4);
    // And asking about an event that is already saved gives the same answer.
    expect(eventImpact(saved, trip, NOW, OPTS)).toEqual(impact);
  });

  it('an inflow brings it nearer; an event after the target date costs it nothing there', () => {
    const l = owner();
    const bonus = eventImpact(l, ev('2027-02-01', 5000, { direction: 'in' }), NOW, OPTS);
    expect(bonus.goalDeltaAtTarget).toBeCloseTo(5000 * FX, 4);
    expect(bonus.daysMoved).toBeLessThan(0);

    const later = eventImpact(l, ev('2027-05-20', 4000), NOW, OPTS);
    expect(later.goalDeltaAtTarget).toBeCloseTo(0, 6);
    expect(later.daysMoved).toBeGreaterThan(0);
  });

  it('prices an event that already happened by putting the money back', () => {
    const sent = ev('2026-12-20', 2000, { status: 'actual', title: 'بعت للبيت' });
    const l = owner({ events: [sent] });
    const impact = eventImpact(l, sent, NOW, OPTS);
    expect(impact.goalDeltaAtTarget).toBeCloseTo(-2000 * FX, 4);
    expect(impact.reachDateAfter).toBe(goalIndicators(l, NOW, OPTS).reachDate);
    expect(impact.daysMoved).toBeGreaterThan(0);
  });

  it('is all zeros with no goal', () => {
    expect(eventImpact(owner({ goals: [] }), ev('2027-03-10', 8000), NOW, OPTS)).toEqual({
      goalDeltaAtTarget: 0, reachDateBefore: null, reachDateAfter: null, daysMoved: null,
    });
  });
});

describe('nothing to say', () => {
  const blank = emptyLedger(id);

  it('an empty ledger projects to zeros, never NaN, never a throw', () => {
    const pt = projectTo(blank, '2027-04-30', NOW);
    expect(pt).toEqual({ date: '2027-04-30', bank: 0, cash: 0, cardOwed: 0, net: 0, goalAmount: 0, events: [] });
    const pts = timeline(blank, 12, NOW);
    expect(pts).toHaveLength(12);
    pts.forEach(finite);
    expect(goalIndicators(blank, NOW).status).toBe('unset');
    expect(eventImpact(blank, ev('2027-01-01', 100), NOW).daysMoved).toBeNull();
    expect(tripSummary(blank, 'x', NOW)).toBeNull();
    expect(groupEvents(blank.events)).toEqual([]);
    expect(overdueEvents(blank.events, NOW)).toEqual([]);
  });

  it('a save from before events and allowance settings existed still loads', () => {
    const old = { ...owner(), masroof: undefined, events: undefined } as Ledger;
    timeline(old, 6, NOW, OPTS).forEach(finite);
    expect(goalIndicators(old, NOW, OPTS).status).not.toBe('unset');
    const older = { ...owner(), masroof: null, events: undefined, goals: undefined, planTf: undefined } as unknown as Ledger;
    timeline(older, 3, NOW, OPTS).forEach(finite);
    expect(goalIndicators(older, NOW, OPTS).status).toBe('unset');
  });

  it('a goal with events but no allowance and no salary still answers', () => {
    const l: Ledger = { ...blank, bankOpen: 5000, goals: [dream], events: [ev('2027-01-10', 1000)] };
    const g = goalIndicators(l, NOW, OPTS);
    expect(g.status).toBe('unreachable');
    expect(g.projected).toBeCloseTo(4000 * FX, 4);
    for (const v of Object.values(g)) if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true);
  });

  it('a broken clock does not poison the figures', () => {
    const pt = projectTo(owner(), '2027-04-30', new Date(NaN), OPTS);
    finite(pt);
    for (const v of Object.values(goalIndicators(owner(), new Date(NaN), OPTS))) {
      if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true);
    }
  });

  it('a date absurdly far away is clamped rather than walked', () => {
    const pt = projectTo(owner(), '9999-01-01', NOW, OPTS);
    finite(pt);
    expect(pt.date < '2078-01-01').toBe(true);
  });
});
