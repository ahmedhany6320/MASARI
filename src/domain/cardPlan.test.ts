import { describe, expect, it } from 'vitest';
import {
  CASH_NOTE_STEP,
  capWarning,
  cardCapCycle,
  cardPlan,
  cashReminderDue,
  cashWeek,
} from './cardPlan';
import { emptyLedger } from './defaults';
import { fromYmd, weekBounds } from './masroof/days';
import { carriedCardDebt } from './masroof/debt';
import { withMasroofDefaults } from './masroof/defaults';
import type { CardCapSettings, MasroofSettings } from './masroof/types';
import type { Commitment, Ledger, Tx } from './types';

/*
 * The clock is injected everywhere and the suite runs in UTC. For reference:
 * 21 December 2026 is a Monday, the 24th a Thursday, the 27th a Sunday.
 */

let n = 0;
const id = () => `cp-${++n}`;

/** Noon (or `h`) on a 'YYYY-MM-DD' day. */
const at = (date: string, h = 12): Date => {
  const d = fromYmd(date);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, 0);
};

/**
 * The owner's rhythm: fasting Monday and Thursday, Friday at home, Saturday
 * and Sunday out. At a base of 50 a full Monday–Sunday week is
 * 22.5 + 50 + 50 + 22.5 + 40 + 90 + 90 = 365.
 */
function settings(over: Partial<MasroofSettings> = {}, cap: Partial<CardCapSettings> = {}): MasroofSettings {
  return withMasroofDefaults({
    baseDaily: 50,
    weekPattern: ['outing', 'fast', 'work', 'work', 'fast', 'home', 'outing'],
    ...over,
    cardCap: cap as CardCapSettings,
  });
}

function ledger(over: Partial<Ledger> = {}): Ledger {
  return { ...emptyLedger(id), masroof: settings(), ...over };
}

const tx = (type: Tx['type'], date: string, amt: number, extra: Partial<Tx> = {}): Tx => ({
  id: id(),
  ts: at(date).getTime(),
  type,
  amt,
  ...extra,
});
const card = (date: string, amt: number, extra: Partial<Tx> = {}) => tx('expense', date, amt, { acct: 'card', ...extra });
const cash = (date: string, amt: number, extra: Partial<Tx> = {}) => tx('expense', date, amt, { acct: 'cash', ...extra });
const wd = (date: string, amt: number, extra: Partial<Tx> = {}) => tx('wd', date, amt, extra);

const commit = (day: number, amt: number, extra: Partial<Commitment> = {}): Commitment => ({
  id: id(),
  ar: 'التزام',
  en: 'Commitment',
  amt,
  day,
  paused: false,
  paidMonth: false,
  ...extra,
});

/** Every number anywhere in the state is finite — no NaN, no Infinity. */
function expectFinite(value: unknown, path = 'state'): void {
  if (typeof value === 'number') {
    expect(Number.isFinite(value), `${path} = ${value}`).toBe(true);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) expectFinite(v, `${path}.${k}`);
  }
}

const DEC_27 = at('2026-12-27');

describe('what counts against the cap', () => {
  it('is discretionary card spending inside the salary cycle, and nothing outside it', () => {
    const l = ledger({
      tx: [
        card('2026-11-30', 500), // last cycle
        card('2026-12-01', 40),
        card('2026-12-27', 60),
        card('2026-12-31', 25), // later this cycle, already entered
        card('2027-01-01', 999), // next cycle
      ],
    });
    expect(cardPlan(l, DEC_27).used).toBe(125);
  });

  it('counts a card purchase once: paying the statement is not a second purchase', () => {
    // Financial contract §3 — the purchase and the later payment are ONE movement.
    const bought = ledger({ bankOpen: 5_000, tx: [card('2026-12-10', 120)] });
    const paid = ledger({
      bankOpen: 5_000,
      tx: [card('2026-12-10', 120), tx('ccpay', '2026-12-20', 120, { acct: 'bank' })],
    });

    expect(cardPlan(bought, DEC_27).used).toBe(120);
    // Not 240 (purchase + payment), and not 0 (payment "undoing" it).
    expect(cardPlan(paid, DEC_27).used).toBe(120);
  });

  it('does not charge a commitment settled on the card', () => {
    // A subscription billed to the card was already given up as a claim on the
    // salary. Counted here too, it would eat the lunch budget every month.
    const l = ledger({
      tx: [card('2026-12-05', 90, { commitId: 'ai-sub' }), card('2026-12-06', 35)],
    });
    expect(cardPlan(l, DEC_27).used).toBe(35);
  });

  it('ignores cash and bank spending, and rows that do not post', () => {
    const l = ledger({
      cashOpen: 500,
      tx: [
        cash('2026-12-05', 70),
        tx('expense', '2026-12-06', 80, { acct: 'bank' }),
        card('2026-12-07', 300, { post: false }),
        card('2026-12-08', 45),
      ],
    });
    expect(cardPlan(l, DEC_27).used).toBe(45);
  });

  it('follows the salary cycle, not the calendar month, when payday is not the 1st', () => {
    // Paid on the 25th: 10 December belongs to the cycle that opened on
    // 25 November, and 26 December to the next one.
    const l = ledger({
      masroof: settings({ payday: 25 }),
      tx: [card('2026-11-24', 100), card('2026-11-26', 30), card('2026-12-10', 20), card('2026-12-26', 400)],
    });
    expect(cardPlan(l, at('2026-12-12')).used).toBe(50);
    expect(cardPlan(l, at('2026-12-27')).used).toBe(400);
  });
});

describe('the cap steps down', () => {
  const stepped = (cap: Partial<CardCapSettings>, over: Partial<MasroofSettings> = {}) =>
    ledger({ masroof: settings(over, cap) });

  it('in equal steps, one per cycle since it began', () => {
    const l = stepped({ startCap: 1_000, startCycle: '2026-09', stepDown: 0.15 });
    const capOn = (date: string) => cardPlan(l, at(date)).cap;

    expect(capOn('2026-09-15')).toBe(1_000);
    expect(capOn('2026-10-15')).toBe(850);
    expect(capOn('2026-11-15')).toBe(700);
    expect(capOn('2026-12-15')).toBe(550);
  });

  it('says what next cycle will be', () => {
    const l = stepped({ startCap: 1_000, startCycle: '2026-09', stepDown: 0.15 });
    const dec = cardPlan(l, at('2026-12-15'));
    expect(dec.nextCap).toBe(400);
    // And next cycle agrees with what this one promised.
    expect(cardPlan(l, at('2027-01-15')).cap).toBe(dec.nextCap);
  });

  it('keeps counting across a year end and arrives at zero', () => {
    const l = stepped({ startCap: 1_000, startCycle: '2026-09', stepDown: 0.15 });
    expect(cardPlan(l, at('2027-03-15')).cap).toBe(100);
    expect(cardPlan(l, at('2027-03-15')).nextCap).toBe(0);
    expect(cardPlan(l, at('2027-04-15')).cap).toBe(0);
    // Never negative, however long it runs.
    expect(cardPlan(l, at('2029-04-15')).cap).toBe(0);
  });

  it('stops at the floor', () => {
    const l = stepped({ startCap: 1_000, startCycle: '2026-09', stepDown: 0.15, floor: 600 });
    expect(cardPlan(l, at('2026-11-15')).cap).toBe(700);
    expect(cardPlan(l, at('2026-11-15')).nextCap).toBe(600);
    expect(cardPlan(l, at('2026-12-15')).cap).toBe(600);
    expect(cardPlan(l, at('2027-06-15')).cap).toBe(600);
  });

  it('is never lifted by a floor above where it started', () => {
    const l = stepped({ startCap: 300, startCycle: '2026-09', stepDown: 0.15, floor: 500 });
    expect(cardPlan(l, at('2026-12-15')).cap).toBe(300);
  });

  it('is overridden by a pinned figure, this cycle and next', () => {
    const l = stepped({ startCap: 1_000, startCycle: '2026-09', stepDown: 0.15, pinned: 300 });
    const plan = cardPlan(l, at('2026-12-15'));
    expect(plan.cap).toBe(300);
    expect(plan.nextCap).toBe(300);
    expect(plan.capSource).toBe('pinned');
  });

  it('treats this cycle as the first when no start was stamped', () => {
    const l = stepped({ startCap: 1_000, startCycle: null, stepDown: 0.15 });
    const plan = cardPlan(l, at('2026-12-15'));
    expect(plan.cap).toBe(1_000);
    expect(plan.nextCap).toBe(850);
    expect(plan.capSource).toBe('set');
  });

  it('does not un-step for a start in the future or a malformed one', () => {
    expect(cardPlan(stepped({ startCap: 1_000, startCycle: '2027-06' }), at('2026-12-15')).cap).toBe(1_000);
    expect(cardPlan(stepped({ startCap: 1_000, startCycle: 'soon' }), at('2026-12-15')).cap).toBe(1_000);
  });

  it('steps on the salary cycle when payday is not the 1st', () => {
    // 10 December is still the cycle that opened on 25 November.
    expect(cardCapCycle(25, at('2026-12-10'))).toBe('2026-11');
    expect(cardCapCycle(1, at('2026-12-10'))).toBe('2026-12');

    const l = stepped({ startCap: 1_000, startCycle: '2026-11', stepDown: 0.15 }, { payday: 25 });
    expect(cardPlan(l, at('2026-12-10')).cap).toBe(1_000);
    expect(cardPlan(l, at('2026-12-26')).cap).toBe(850);
  });
});

describe('a cap derived from real card usage', () => {
  it('is the median of the last three complete cycles', () => {
    const l = ledger({
      tx: [card('2026-09-02', 900), card('2026-10-10', 1_500), card('2026-11-10', 1_100)],
    });
    const plan = cardPlan(l, at('2026-12-15'));
    expect(plan.cap).toBe(1_100);
    expect(plan.nextCap).toBe(935);
    expect(plan.capSource).toBe('derived');
  });

  it('is not moved by one blow-out month', () => {
    // The month a flight went on the card must not buy a cap nine times too big.
    const l = ledger({
      tx: [card('2026-09-02', 900), card('2026-10-10', 9_000), card('2026-11-10', 1_100)],
    });
    expect(cardPlan(l, at('2026-12-15')).cap).toBe(1_100);
  });

  it('looks no further back than three cycles', () => {
    const l = ledger({
      tx: [
        card('2026-07-02', 5_000),
        card('2026-08-10', 5_000),
        card('2026-09-10', 900),
        card('2026-10-10', 1_000),
        card('2026-11-10', 1_100),
      ],
    });
    expect(cardPlan(l, at('2026-12-15')).cap).toBe(1_000);
  });

  it('averages two cycles and takes one as it is', () => {
    const two = ledger({ tx: [card('2026-10-02', 800), card('2026-11-10', 1_200)] });
    expect(cardPlan(two, at('2026-12-15')).cap).toBe(1_000);

    const one = ledger({ tx: [card('2026-11-02', 640)] });
    expect(cardPlan(one, at('2026-12-15')).cap).toBe(640);
  });

  it('measures discretionary card spending only', () => {
    const l = ledger({
      cashOpen: 0,
      tx: [
        card('2026-11-02', 400),
        card('2026-11-05', 90, { commitId: 'ai-sub' }),
        cash('2026-11-06', 250),
        tx('ccpay', '2026-11-25', 400, { acct: 'bank' }),
      ],
    });
    expect(cardPlan(l, at('2026-12-15')).cap).toBe(400);
  });

  it('never samples the cycle it is limiting', () => {
    // Otherwise ignoring the cap would raise it.
    const l = ledger({ tx: [card('2026-11-02', 500), card('2026-12-05', 5_000)] });
    expect(cardPlan(l, at('2026-12-15')).cap).toBe(500);
  });

  it('with no complete cycle is unknown: zero, quiet, and marked as such', () => {
    const l = ledger({ tx: [card('2026-12-05', 80), card('2026-12-20', 300)] });
    const plan = cardPlan(l, DEC_27);

    expect(plan.cap).toBe(0);
    expect(plan.nextCap).toBe(0);
    expect(plan.capSource).toBe('none');
    // He IS using the card, but with nothing to measure against there is
    // nothing to warn about — and no division by the zero.
    expect(plan.used).toBe(380);
    expect(plan.ratio).toBe(0);
    expect(plan.level).toBe('ok');
    expect(capWarning(plan)).toBeNull();
  });

  it('does not mistake a cycle the app joined late for a whole one', () => {
    // First record on 20 November: ten days of spending is not a month's.
    const late = ledger({ tx: [card('2026-11-20', 300)] });
    expect(cardPlan(late, at('2026-12-15')).capSource).toBe('none');

    // An import "from the 1st" whose first row is the 3rd still covers it…
    const day3 = ledger({ tx: [card('2026-11-03', 300)] });
    expect(cardPlan(day3, at('2026-12-15')).cap).toBe(300);
    // …the 4th does not.
    const day4 = ledger({ tx: [card('2026-11-04', 300)] });
    expect(cardPlan(day4, at('2026-12-15')).capSource).toBe('none');
  });

  it('skips a cycle with no entries at all rather than reading it as zero', () => {
    // October: the app was not opened. That is not a month without the card.
    const l = ledger({ tx: [card('2026-09-02', 900), card('2026-11-10', 1_100)] });
    expect(cardPlan(l, at('2026-12-15')).cap).toBe(1_000);
  });

  it('reads a watched cycle with no card spending as a real zero', () => {
    const l = ledger({
      cashOpen: 500,
      tx: [cash('2026-10-02', 40), cash('2026-11-10', 60)],
    });
    const plan = cardPlan(l, at('2026-12-15'));
    expect(plan.cap).toBe(0);
    expect(plan.capSource).toBe('derived');
  });

  it('once anchored, steps from the usage BEFORE the start and cannot be talked up', () => {
    const l = ledger({
      masroof: settings({}, { startCycle: '2026-10', stepDown: 0.15 }),
      tx: [
        card('2026-08-02', 1_000),
        card('2026-09-10', 1_200),
        // Since the cap began he has overspent it badly, twice.
        card('2026-10-10', 3_000),
        card('2026-11-10', 3_000),
      ],
    });
    // Baseline 1,100 (August and September), two steps on by December.
    expect(cardPlan(l, at('2026-10-15')).cap).toBe(1_100);
    expect(cardPlan(l, at('2026-12-15')).cap).toBe(770);
    expect(cardPlan(l, at('2026-12-15')).nextCap).toBe(605);
  });

  it('switched on before any history: begins the cycle after the first one watched', () => {
    const nov = [card('2026-11-02', 250), card('2026-11-18', 350)];
    const l = (more: Tx[] = []) =>
      ledger({ masroof: settings({}, { startCycle: '2026-11', stepDown: 0.15 }), tx: [...nov, ...more] });

    // November itself: still watching.
    expect(cardPlan(l(), at('2026-11-20')).capSource).toBe('none');

    // December: November is the measure, and this is the first capped cycle.
    const dec = cardPlan(l(), at('2026-12-15'));
    expect(dec.cap).toBe(600);
    expect(dec.nextCap).toBe(510);
    expect(dec.capSource).toBe('derived');

    // January: one step down from the SAME measure, whatever December was.
    expect(cardPlan(l([card('2026-12-10', 2_000)]), at('2027-01-15')).cap).toBe(510);
  });
});

describe('cap levels', () => {
  const withUsed = (used: number) =>
    ledger({ masroof: settings({}, { startCap: 1_000 }), tx: [card('2026-12-05', used)] });

  it.each([
    [0, 'ok', null],
    [699.99, 'ok', null],
    [700, 'warn', 70],
    [899.99, 'warn', 70],
    [900, 'high', 90],
    [999.99, 'high', 90],
    [1_000, 'over', 100],
    [1_250, 'over', 100],
  ] as const)('%d of 1,000 is %s', (used, level, warning) => {
    const plan = cardPlan(withUsed(used), DEC_27);
    expect(plan.level).toBe(level);
    expect(capWarning(plan)).toBe(warning);
    expect(plan.ratio).toBeCloseTo(used / 1_000, 10);
  });

  it('is not fooled by binary drift sitting exactly on a threshold', () => {
    // 25.4 + 39.8 + 39.8 is 104.99999999999999 in floating point; 70% of 150
    // is 105. He is on the line, and the warning must fire.
    const l = ledger({
      masroof: settings({}, { startCap: 150 }),
      tx: [card('2026-12-05', 25.4), card('2026-12-06', 39.8), card('2026-12-07', 39.8)],
    });
    expect(cardPlan(l, DEC_27).level).toBe('warn');
  });

  it('a real cap of zero is over at the first purchase, with a finite ratio', () => {
    const none = ledger({ masroof: settings({}, { pinned: 0 }) });
    expect(cardPlan(none, DEC_27)).toMatchObject({ cap: 0, ratio: 0, level: 'ok', capSource: 'pinned' });

    const some = ledger({ masroof: settings({}, { pinned: 0 }), tx: [card('2026-12-05', 12)] });
    const plan = cardPlan(some, DEC_27);
    expect(plan.level).toBe('over');
    expect(plan.ratio).toBe(1);
    expect(capWarning(plan)).toBe(100);
  });
});

describe('the weekly withdrawal', () => {
  const MONDAY = at('2026-12-21', 8);
  const THURSDAY = at('2026-12-24', 8);

  it('on Monday is the whole week, rounded up to a note', () => {
    const plan = cardPlan(ledger(), MONDAY);
    expect(plan.weekPlanned).toBe(365);
    expect(plan.cashInHand).toBe(0);
    expect(plan.withdrawNow).toBe(400);
  });

  it('mid-week covers only the days still to be lived', () => {
    // Thursday (fast) + Friday (home) + Saturday + Sunday (out).
    const plan = cardPlan(ledger(), THURSDAY);
    expect(plan.weekPlanned).toBe(242.5);
    expect(plan.withdrawNow).toBe(250);
  });

  it('takes off the cash already in hand', () => {
    const plan = cardPlan(ledger({ cashOpen: 100 }), MONDAY);
    expect(plan.cashInHand).toBe(100);
    expect(plan.withdrawNow).toBe(300); // 265, up to a note
  });

  it('asks for nothing when the wallet already holds the week', () => {
    expect(cardPlan(ledger({ cashOpen: 365 }), MONDAY).withdrawNow).toBe(0);
    expect(cardPlan(ledger({ cashOpen: 900 }), MONDAY).withdrawNow).toBe(0);
  });

  it('rounds UP to the note step, and leaves an exact multiple alone', () => {
    expect(CASH_NOTE_STEP).toBe(50);
    const need = (weekAllowance: number) => cardPlan(ledger(), MONDAY, { weekAllowance }).withdrawNow;

    expect(need(0)).toBe(0);
    expect(need(1)).toBe(50);
    expect(need(300)).toBe(300);
    expect(need(300.01)).toBe(350);
    expect(need(349.99)).toBe(350);
    // Drift under a fils is not a reason for another note.
    expect(need(300.000_000_1)).toBe(300);
  });

  it('does NOT subtract the room left under the card cap', () => {
    // 2,000 of cap untouched. Subtracting it would say "withdraw nothing" and
    // send him to live on the card, in the feature built to get him off it.
    const l = ledger({ masroof: settings({}, { startCap: 2_000 }) });
    const plan = cardPlan(l, MONDAY);
    expect(plan.cap - plan.used).toBe(2_000);
    expect(plan.withdrawNow).toBe(400);
  });

  it('counts today only for what is left of it', () => {
    // Wednesday, a work day of 50, with 30 already spent — on the card.
    const l = ledger({ tx: [card('2026-12-23', 30)] });
    const plan = cardPlan(l, at('2026-12-23', 18));
    expect(plan.weekPlanned).toBe(20 + 22.5 + 40 + 90 + 90);

    // Overspending today does not go negative and eat tomorrow's notes.
    const over = ledger({ tx: [card('2026-12-23', 80)] });
    expect(cardPlan(over, at('2026-12-23', 18)).weekPlanned).toBe(242.5);
  });

  it("uses the engine's figure for the week when given one", () => {
    const plan = cardPlan(ledger({ cashOpen: 40 }), MONDAY, { weekAllowance: 310 });
    expect(plan.weekPlanned).toBe(310);
    expect(plan.withdrawNow).toBe(300); // 270, up to a note

    // A figure that is not a number is ignored, not propagated.
    expect(cardPlan(ledger(), MONDAY, { weekAllowance: Number.NaN }).weekPlanned).toBe(365);
  });

  it('does not ask twice in a week when cash is not tracked', () => {
    // No cash balance to read — but Monday's withdrawal is on record.
    const tuesday = at('2026-12-22');
    const before = ledger({ cashOpen: null });
    expect(cardPlan(before, tuesday).withdrawNow).toBe(350); // 342.5 still to live

    const after = ledger({ cashOpen: null, tx: [wd('2026-12-21', 400), cash('2026-12-21', 22)] });
    const plan = cardPlan(after, tuesday);
    expect(plan.cashInHand).toBe(378);
    expect(plan.withdrawNow).toBe(0);
  });

  it('does not send him to the ATM to fill a negative cash balance', () => {
    // More cash spending recorded than cash held: an unrecorded withdrawal,
    // not a hole in the wallet.
    const l = ledger({ cashOpen: 0, tx: [cash('2026-12-20', 60)] });
    const plan = cardPlan(l, MONDAY);
    expect(plan.cashInHand).toBe(0);
    expect(plan.withdrawNow).toBe(400);
  });

  it('plans nothing while no base figure is set', () => {
    const plan = cardPlan(ledger({ masroof: settings({ baseDaily: null }) }), MONDAY);
    expect(plan.weekPlanned).toBe(0);
    expect(plan.withdrawNow).toBe(0);
  });

  it('honours a day overridden for this week', () => {
    // This Saturday he is staying in: 40 instead of 90.
    const l = ledger({ masroof: settings({ dayOverrides: { '2026-12-26': 'home' } }) });
    expect(cardPlan(l, MONDAY).weekPlanned).toBe(315);
  });
});

describe('the cash day', () => {
  it('is the next Monday, from any other day', () => {
    expect(cardPlan(ledger(), at('2026-12-23')).nextCashDay).toBe('2026-12-28');
    expect(cardPlan(ledger(), at('2026-12-27')).nextCashDay).toBe('2026-12-28');
  });

  it('is today on the cash day itself, until the withdrawal is recorded', () => {
    const monday = at('2026-12-28');
    expect(cardPlan(ledger(), monday).nextCashDay).toBe('2026-12-28');

    const done = ledger({ cashOpen: 0, tx: [wd('2026-12-28', 400, { ts: at('2026-12-28', 9).getTime() })] });
    expect(cardPlan(done, monday).nextCashDay).toBe('2027-01-04');
  });

  it("does not count last week's withdrawal as this week's", () => {
    const l = ledger({ cashOpen: 0, tx: [wd('2026-12-22', 400)] });
    expect(cardPlan(l, at('2026-12-28')).nextCashDay).toBe('2026-12-28');
    expect(cashReminderDue(l, at('2026-12-28'))).toBe(true);
  });

  it('reads 7 and 0 both as Sunday', () => {
    for (const cashDay of [0, 7]) {
      const l = ledger({ masroof: settings({ cashDay }) });
      expect(cardPlan(l, at('2026-12-27')).nextCashDay).toBe('2026-12-27');
      expect(cardPlan(l, at('2026-12-28')).nextCashDay).toBe('2027-01-03');
    }
  });

  it('with the default cash day the cash week is the Monday–Sunday week', () => {
    for (const date of ['2026-12-20', '2026-12-21', '2026-12-24', '2026-12-27', '2026-12-28', '2027-01-01']) {
      expect(cashWeek(1, date)).toEqual(weekBounds(date));
    }
  });

  it('with another cash day the withdrawal lasts until the next one', () => {
    // Thursday cash day: Thursday to the following Wednesday, a full seven
    // days — not Thursday to Sunday with three days left unfunded.
    expect(cashWeek(4, '2026-12-27')).toEqual({ start: '2026-12-24', end: '2026-12-30' });
    const l = ledger({ masroof: settings({ cashDay: 4 }) });
    expect(cardPlan(l, at('2026-12-24', 8)).weekPlanned).toBe(365);
  });

  it('reminds on the cash day until a withdrawal is recorded', () => {
    const monday = at('2026-12-21');
    expect(cashReminderDue(ledger(), monday)).toBe(true);
    expect(cashReminderDue(ledger({ tx: [wd('2026-12-21', 400, { ts: at('2026-12-21', 9).getTime() })] }), monday)).toBe(false);
    // Not on other days, withdrawn or not.
    expect(cashReminderDue(ledger(), at('2026-12-22'))).toBe(false);
    expect(cashReminderDue(ledger(), at('2026-12-27'))).toBe(false);
  });

  it('never reminds a ledger that has not set the allowance up', () => {
    expect(cashReminderDue(emptyLedger(id), at('2026-12-21'))).toBe(false);
  });
});

describe('the statement auto-debit', () => {
  /** Statement closes on the 7th; the bank collects it in full on the 1st. */
  const enbd = (over: Partial<Ledger> = {}): Ledger =>
    ledger({
      cardCfg: { limit: 20_000, closeDay: 7, dueDay: 1 },
      cardSetup: { stmt0: 0, unbilled0: 0, instBal: 0, instMo: 0, setupAt: at('2026-10-01').getTime() },
      bankOpen: 2_000,
      ...over,
      tx: [card('2026-11-20', 1_500), ...(over.tx ?? [])],
    });

  it('is what the closed statement demands, on the due date', () => {
    // A purchase after the close is on the NEXT statement, not this debit.
    const plan = cardPlan(enbd({ tx: [card('2026-12-10', 200)] }), DEC_27);
    expect(plan.autoDebit.amount).toBe(1_500);
    expect(plan.autoDebit.date).toBe('2027-01-01');
    expect(plan.autoDebit.daysAway).toBe(5);
    // And the statement is not this cycle's card spending.
    expect(plan.used).toBe(200);
  });

  it('is covered when the bank holds it', () => {
    const { autoDebit } = cardPlan(enbd(), DEC_27);
    expect(autoDebit.covered).toBe(true);
    expect(autoDebit.shortBy).toBe(0);
  });

  it('is not covered when the bank does not, and says by how much', () => {
    const { autoDebit } = cardPlan(enbd({ bankOpen: 1_200 }), DEC_27);
    expect(autoDebit.covered).toBe(false);
    expect(autoDebit.shortBy).toBe(300);
  });

  it('a card purchase does not touch the bank; paying it does', () => {
    // 2,000 in the bank, 1,500 demanded. Buying more on the card changes
    // neither side; the money moves once, when the statement is paid.
    const bought = cardPlan(enbd({ tx: [card('2026-12-10', 900)] }), DEC_27);
    expect(bought.autoDebit).toMatchObject({ amount: 1_500, covered: true });

    const paid = cardPlan(enbd({ tx: [tx('ccpay', '2026-12-26', 1_500, { acct: 'bank' })] }), DEC_27);
    expect(paid.autoDebit).toMatchObject({ amount: 0, covered: true, shortBy: 0 });
  });

  it('takes off commitments that fall due before the debit', () => {
    // Internet on the 30th will leave the bank first: 2,000 − 600 < 1,500.
    const due = cardPlan(enbd({ commits: [commit(30, 600)] }), DEC_27);
    expect(due.autoDebit.covered).toBe(false);
    expect(due.autoDebit.shortBy).toBe(100);

    // Already paid for December: nothing more to leave.
    const paid = cardPlan(enbd({ commits: [commit(30, 600, { paidFor: '2026-12' })] }), DEC_27);
    expect(paid.autoDebit.covered).toBe(true);
  });

  it('still counts a bill whose day passed without being ticked', () => {
    // Unpaid, or paid and never recorded: either way the money is not there.
    const { autoDebit } = cardPlan(enbd({ commits: [commit(17, 600)] }), DEC_27);
    expect(autoDebit.covered).toBe(false);
    expect(autoDebit.shortBy).toBe(100);
  });

  it('ignores paused commitments and ones that fall on the debit day itself', () => {
    const l = enbd({
      commits: [
        commit(30, 600, { paused: true }),
        // January's rent is due on the day the bank collects, alongside the
        // salary: neither is counted.
        commit(1, 3_000, { paidFor: '2026-12' }),
      ],
    });
    expect(cardPlan(l, DEC_27).autoDebit.covered).toBe(true);
  });

  it("counts next month's bill when it falls before a debit in that month", () => {
    // Closes on the 20th, due on the 10th of January; a bill on the 5th.
    const card2010 = (c: Commitment) =>
      enbd({ cardCfg: { limit: 20_000, closeDay: 20, dueDay: 10 }, commits: [c] });

    const stamped = cardPlan(card2010(commit(5, 600, { paidFor: '2026-12' })), DEC_27);
    expect(stamped.autoDebit.date).toBe('2027-01-10');
    expect(stamped.autoDebit.daysAway).toBe(14);
    // December's is paid; January's is not, and leaves on the 5th.
    expect(stamped.autoDebit.shortBy).toBe(100);

    // The legacy unstamped flag speaks for this month only.
    const legacy = cardPlan(card2010(commit(5, 600, { paidMonth: true })), DEC_27);
    expect(legacy.autoDebit.shortBy).toBe(100);

    // A bill on the 10th itself is the same day as the debit, not before it.
    const sameDay = cardPlan(card2010(commit(10, 600, { paidFor: '2026-12' })), DEC_27);
    expect(sameDay.autoDebit.covered).toBe(true);
  });

  it('with nothing billed is covered even by an empty bank', () => {
    const l = ledger({ bankOpen: 0, cardCfg: { limit: 20_000, closeDay: 7, dueDay: 1 } });
    expect(cardPlan(l, DEC_27).autoDebit).toMatchObject({ amount: 0, covered: true, shortBy: 0 });
  });

  it('goes negative once the day has passed with the payment unrecorded', () => {
    const plan = cardPlan(enbd({ commits: [commit(30, 600)] }), at('2027-01-03'));
    expect(plan.autoDebit.date).toBe('2027-01-01');
    expect(plan.autoDebit.daysAway).toBe(-2);
    expect(plan.autoDebit.amount).toBe(1_500);
    // Nothing is "still due before" a day already gone.
    expect(plan.autoDebit.covered).toBe(true);
  });
});

describe('carried debt', () => {
  it("is the engine's figure: the installment balance beyond this month's charge", () => {
    const l = ledger({
      cardCfg: { limit: 20_000, closeDay: 7, dueDay: 1 },
      cardSetup: { stmt0: 500, unbilled0: 200, instBal: 1_200, instMo: 100, setupAt: at('2026-12-01').getTime() },
      tx: [card('2026-12-10', 150)],
    });
    const plan = cardPlan(l, DEC_27);
    expect(plan.carriedDebt).toBe(1_100);
    expect(plan.carriedDebt).toBe(carriedCardDebt(l, DEC_27));
    // The statement is the auto-debit's business, not "debt first"'s.
    expect(plan.autoDebit.amount).toBe(800);
  });

  it('is zero with no installment plan', () => {
    const l = ledger({
      cardSetup: { stmt0: 500, unbilled0: 200, instBal: 0, instMo: 0, setupAt: null },
    });
    expect(cardPlan(l, DEC_27).carriedDebt).toBe(0);
  });
});

describe('degenerate ledgers', () => {
  it('an empty ledger yields a complete, quiet, finite state', () => {
    const plan = cardPlan(emptyLedger(id), DEC_27);
    expect(plan).toEqual({
      cap: 0,
      used: 0,
      ratio: 0,
      level: 'ok',
      nextCap: 0,
      capSource: 'none',
      cashInHand: 0,
      withdrawNow: 0,
      nextCashDay: '2026-12-28',
      weekPlanned: 0,
      autoDebit: { amount: 0, date: '2026-12-25', daysAway: -2, covered: true, shortBy: 0 },
      carriedDebt: 0,
    });
    expect(capWarning(plan)).toBeNull();
  });

  it('works with no card set up', () => {
    const l = ledger({ cardSetup: null, cashOpen: 80, bankOpen: 1_000 });
    const plan = cardPlan(l, at('2026-12-21', 8));
    expectFinite(plan);
    expect(plan.used).toBe(0);
    expect(plan.level).toBe('ok');
    expect(plan.autoDebit).toMatchObject({ amount: 0, covered: true, shortBy: 0 });
    expect(plan.carriedDebt).toBe(0);
    // The cash half does not need a card at all.
    expect(plan.withdrawNow).toBe(300);
  });

  it('survives damaged figures without a NaN reaching the screen', () => {
    const l = ledger({
      bankOpen: Number.NaN,
      cardAdj: Number.NaN,
      masroof: settings(
        { baseDaily: Number.NaN, cashDay: Number.NaN, payday: Number.NaN },
        { startCap: Number.NaN, stepDown: Number.NaN, floor: Number.NaN, pinned: Number.NaN },
      ),
      commits: [commit(Number.NaN, Number.NaN)],
      tx: [card('2026-12-05', Number.NaN), card('2026-11-02', 300), wd('2026-12-21', Number.NaN)],
    });
    expect(() => cardPlan(l, DEC_27)).not.toThrow();
    expectFinite(cardPlan(l, DEC_27));
  });

  it('survives an invalid clock', () => {
    const bad = new Date(Number.NaN);
    expect(() => cardPlan(ledger(), bad)).not.toThrow();
    expectFinite(cardPlan(ledger(), bad));
    expect(cashReminderDue(ledger(), bad)).toBe(false);
  });
});
