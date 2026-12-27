import { describe, expect, it } from 'vitest';
import { emptyLedger } from '../defaults';
import type { Ledger, Tx } from '../types';
import { defaultMasroofSettings } from './defaults';
import { masroof } from './engine';
import type { DayKind, MasroofSettings } from './types';

/**
 * December 2026 starts on a Tuesday. With the owner's rhythm — fasting Monday
 * and Thursday, home Friday, out Saturday and Sunday — the month weighs:
 * 10 work days (Tue/Wed), 8 fast days, 4 home, 9 outing... counted by the
 * tests themselves rather than trusted from this comment.
 */
const PATTERN: DayKind[] = ['outing', 'fast', 'work', 'work', 'fast', 'home', 'outing'];
const NOW = new Date(2026, 11, 10, 12, 0, 0); // Thursday 10 Dec — a fast day

let n = 0;
const id = () => `m-${++n}`;

function settings(patch: Partial<MasroofSettings> = {}): MasroofSettings {
  return { ...defaultMasroofSettings(), baseDaily: 45, weekPattern: PATTERN, ...patch };
}

function led(tx: Tx[] = [], patch: Partial<Ledger> = {}, m: Partial<MasroofSettings> = {}): Ledger {
  return { ...emptyLedger(id), masroof: settings(m), tx, ...patch };
}

const buy = (day: number, amt: number, patch: Partial<Tx> = {}): Tx => ({
  id: id(),
  ts: new Date(2026, 11, day, 13, 0).getTime(),
  type: 'expense',
  acct: 'card',
  amt,
  ...patch,
});

/** Spends exactly the allowance on every closed day, so nothing is over or under. */
function onPlan(until: number, m: Partial<MasroofSettings> = {}): Tx[] {
  const probe = masroof(led([], {}, m), new Date(2026, 11, until + 1, 12, 0));
  return probe.days.filter((d) => d.phase === 'past').map((d) => buy(Number(d.date.slice(8)), d.planned));
}

const day = (s: ReturnType<typeof masroof>, d: number) =>
  s.days.find((x) => x.date === `2026-12-${String(d).padStart(2, '0')}`)!;

describe('a day costs the base figure times its kind', () => {
  const s = masroof(led(), NOW);

  it('covers the whole salary cycle', () => {
    expect(s.cycleStart).toBe('2026-12-01');
    expect(s.cycleEnd).toBe('2026-12-31');
    expect(s.days).toHaveLength(31);
    expect(s.daysLeft).toBe(22);
  });

  it('prices each kind of day', () => {
    expect(day(s, 15).planned).toBe(45); // Tuesday, work
    expect(day(s, 14).planned).toBeCloseTo(20.25, 6); // Monday, fast
    expect(day(s, 11).planned).toBeCloseTo(36, 6); // Friday, home
    expect(day(s, 12).planned).toBeCloseTo(81, 6); // Saturday, outing
  });

  it('knows today is a fasting day and splits it into iftar and suhoor', () => {
    expect(s.today.kind).toBe('fast');
    expect(s.meals.map((x) => x.slot)).toEqual(['iftar', 'suhoor']);
    expect(s.meals.reduce((a, x) => a + x.budget, 0)).toBeCloseTo(s.today.allowance, 6);
  });

  it('marks dinner optional on a work day', () => {
    const w = masroof(led(), new Date(2026, 11, 15, 9, 0));
    expect(w.meals.map((x) => [x.slot, x.optional])).toEqual([
      ['breakfast', false],
      ['lunch', false],
      ['dinner', true],
    ]);
    expect(w.meals[1]?.budget).toBeCloseTo(45 * 0.45, 6);
  });

  it('lets one date be something else', () => {
    const o = masroof(led([], {}, { dayOverrides: { '2026-12-10': 'outing' } }), NOW);
    expect(o.today.kind).toBe('outing');
    expect(o.today.overridden).toBe(true);
    expect(o.today.planned).toBeCloseTo(81, 6);
  });
});

describe('going over is spread across the rest of the month, not charged to tomorrow', () => {
  // On plan through the 8th, then 80 on a 45 day (Wednesday the 9th).
  const tx = [...onPlan(8), buy(9, 80)];
  const s = masroof(led(tx), NOW);

  it('records the overspend on the day it happened', () => {
    expect(day(s, 9).over).toBeCloseTo(35, 6);
    expect(s.deficit).toBeCloseTo(35, 6);
  });

  it('takes only a small bite out of today', () => {
    // 35 spread by weight over the 22 days left: today (a fast day) gives up
    // well under a dirham. Tomorrow-pays-it-all would have left it at zero.
    expect(s.today.planned - s.today.allowance).toBeGreaterThan(0);
    expect(s.today.planned - s.today.allowance).toBeLessThan(1.5);
  });

  it('shares it by weight, so an outing day gives back more than a fast day', () => {
    expect(day(s, 12).recovering).toBeGreaterThan(day(s, 14).recovering);
    expect(day(s, 12).recovering / day(s, 14).recovering).toBeCloseTo(1.8 / 0.45, 4);
  });

  it('gets all of it back by the end of the month', () => {
    const given = s.days.filter((d) => d.phase !== 'past').reduce((a, d) => a + d.recovering, 0);
    expect(given).toBeCloseTo(35, 4);
  });

  it('says he is behind and offers the cheapest way back on a work day', () => {
    expect(s.suggestions.some((x) => x.kind === 'behind')).toBe(true);
    const w = masroof(led(tx), new Date(2026, 11, 15, 9, 0));
    const skip = w.suggestions.find((x) => x.kind === 'skip-optional-meal');
    expect(skip?.slot).toBe('dinner');
  });
});

describe('the week policy recovers inside the week', () => {
  const tx = [...onPlan(8, { overspendPolicy: 'week' }), buy(9, 80)];
  const s = masroof(led(tx, {}, { overspendPolicy: 'week' }), NOW);

  it('asks more of the days left this week than the month policy would', () => {
    const month = masroof(led([...onPlan(8), buy(9, 80)]), NOW);
    expect(s.today.recovering).toBeGreaterThan(month.today.recovering * 3);
  });

  it('is square again by Sunday', () => {
    // The week of the 9th ends Sunday the 13th.
    const thisWeek = [10, 11, 12, 13].reduce((a, d) => a + day(s, d).recovering, 0);
    expect(thisWeek).toBeCloseTo(35, 4);
    expect(day(s, 14).recovering).toBeCloseTo(0, 6);
  });
});

describe('asking how to recover an overspend', () => {
  const tx = [...onPlan(8, { overspendPolicy: 'ask' }), buy(9, 80)];

  it('offers the three ways, priced as tomorrow’s allowance', () => {
    const s = masroof(led(tx, {}, { overspendPolicy: 'ask' }), NOW);
    expect(s.pending?.date).toBe('2026-12-09');
    expect(s.pending?.amount).toBeCloseTo(35, 6);
    // Tomorrow is a home day: 36 untouched if the dream pays, a little less
    // over the month, noticeably less inside the week.
    expect(s.pending?.ifGoal).toBeCloseTo(36, 6);
    expect(s.pending!.ifMonth).toBeLessThan(s.pending!.ifGoal);
    expect(s.pending!.ifWeek).toBeLessThan(s.pending!.ifMonth);
  });

  it('stops asking once he has chosen', () => {
    const s = masroof(led(tx, {}, { overspendPolicy: 'ask', overspendChoices: { '2026-12-09': 'week' } }), NOW);
    expect(s.pending).toBeNull();
  });

  it('leaves every allowance alone when the dream pays for it', () => {
    const s = masroof(led(tx, {}, { overspendPolicy: 'ask', overspendChoices: { '2026-12-09': 'goal' } }), NOW);
    expect(s.deficit).toBeCloseTo(0, 6);
    expect(s.today.allowance).toBeCloseTo(s.today.planned, 6);
  });
});

describe('what is saved is swept, not carried', () => {
  it('does not make tomorrow richer', () => {
    // 10 spent on a 45 day: tomorrow is still its own plan.
    const s = masroof(led([...onPlan(8), buy(9, 10)]), NOW);
    expect(day(s, 9).saved).toBeCloseTo(35, 6);
    expect(s.today.allowance).toBeCloseTo(s.today.planned, 6);
    expect(s.sweep.saved).toBeCloseTo(35, 6);
  });

  it('counts today’s unspent money as today’s, not as saved', () => {
    const s = masroof(led(onPlan(9)), NOW);
    expect(s.today.remaining).toBeCloseTo(s.today.allowance, 6);
    expect(s.today.saved).toBe(0);
    expect(s.sweep.saved).toBeCloseTo(0, 6);
  });

  it('sends it to the dream when no debt is waiting', () => {
    const s = masroof(led([...onPlan(8), buy(9, 10)]), NOW);
    expect(s.sweep).toEqual({ saved: 35, toDebt: 0, toGoal: 35 });
    expect(s.suggestions.some((x) => x.kind === 'ahead')).toBe(true);
  });

  it('pays the installment plan first when there is one', () => {
    const card = {
      cardCfg: { limit: 20_000, closeDay: 1, dueDay: 1 },
      cardSetup: { stmt0: 0, unbilled0: 0, instBal: 220, instMo: 200, setupAt: new Date(2026, 10, 1).getTime() },
    };
    const s = masroof(led([...onPlan(8), buy(9, 10)], card), NOW);
    // 20 of the plan's balance lies beyond this month's charge.
    expect(s.sweep.toDebt).toBeCloseTo(20, 6);
    expect(s.sweep.toGoal).toBeCloseTo(15, 6);
  });

  it('a light day pays back an earlier overspend before anything is swept', () => {
    // Over by 35 on the 8th... then a normal month. The days after give their
    // share back; what they have left after that is all that counts as saved.
    const s = masroof(led([...onPlan(7), buy(8, 20.25 + 35), buy(9, 10)]), NOW);
    const ninth = day(s, 9);
    expect(ninth.recovering).toBeGreaterThan(0);
    expect(ninth.saved).toBeCloseTo(ninth.allowance - 10, 6);
    expect(ninth.saved).toBeLessThan(35);
  });
});

describe('the floor holds, and the dream pays for holding it', () => {
  // A ruinous day: 3,000 on the 9th.
  const s = masroof(led([...onPlan(8), buy(9, 3000)]), NOW);

  it('never asks him to live under the floor', () => {
    for (const d of s.days.filter((x) => x.phase !== 'past')) {
      expect(d.allowance).toBeGreaterThanOrEqual(d.floor - 1e-9);
    }
    expect(s.today.allowance).toBeCloseTo(20.25 * 0.6, 6);
  });

  it('reports what the floor refused to give up', () => {
    expect(s.today.absorbed).toBeGreaterThan(0);
  });
});

describe('only living counts', () => {
  it('ignores rent, the card payment and a transfer home', () => {
    const noise: Tx[] = [
      buy(1, 1800, { acct: 'bank', commitId: 'rent' }),
      { id: id(), ts: new Date(2026, 11, 1, 9, 0).getTime(), type: 'ccpay', acct: 'bank', amt: 1200 },
      { id: id(), ts: new Date(2026, 11, 5, 9, 0).getTime(), type: 'remit', acct: 'bank', amt: 850 },
    ];
    const a = masroof(led(onPlan(9)), NOW);
    const b = masroof(led([...onPlan(9), ...noise]), NOW);
    expect(b.today.allowance).toBeCloseTo(a.today.allowance, 6);
    expect(b.deficit).toBeCloseTo(a.deficit, 6);
  });

  it('counts a cash purchase and a card purchase alike', () => {
    const s = masroof(led([...onPlan(9), buy(10, 5, { acct: 'cash' }), buy(10, 7)]), NOW);
    expect(s.today.spent).toBe(12);
    expect(s.today.remaining).toBeCloseTo(s.today.allowance - 12, 6);
  });
});

describe('a cycle the salary cannot carry', () => {
  const tight = { base: 2000, commits: [{ id: 'r', ar: 'إيجار', en: 'Rent', amt: 900, day: 1, paused: false, paidMonth: false }] };

  it('squeezes the remaining days toward the floor and says so', () => {
    // 1,100 for a month planned at about 1,330.
    const s = masroof(led([], tight), new Date(2026, 11, 1, 9, 0));
    expect(s.health).toBe('tight');
    expect(s.plannedRemaining).toBeCloseTo(1100, 1);
    for (const d of s.days) expect(d.allowance).toBeGreaterThanOrEqual(d.floor - 1e-9);
  });

  it('holds the floor and names the gap when even that does not fit', () => {
    const s = masroof(led([], { ...tight, base: 1200 }), new Date(2026, 11, 1, 9, 0));
    expect(s.health).toBe('short');
    expect(s.shortBy).toBeGreaterThan(0);
    expect(s.today.allowance).toBeCloseTo(s.today.floor, 6);
  });

  it('does not let a settled rent hand the money back', () => {
    const paid = {
      ...tight,
      commits: [{ ...tight.commits[0]!, paidFor: '2026-12', paidMonth: true, actual: 900 }],
    };
    const before = masroof(led([], tight), new Date(2026, 11, 2, 9, 0));
    const after = masroof(led([buy(1, 900, { acct: 'bank', commitId: 'r' })], paid), new Date(2026, 11, 2, 9, 0));
    expect(after.today.allowance).toBeCloseTo(before.today.allowance, 6);
  });

  it('passes no verdict when no salary is on record', () => {
    expect(masroof(led(), NOW).health).toBe('ok');
  });

  it('takes a planned event in this cycle out of what the cycle can afford', () => {
    const roomy = { base: 3000 };
    const plain = masroof(led([], roomy), new Date(2026, 11, 1, 9, 0));
    const withTrip = masroof(
      led([], { ...roomy, events: [{ id: 'e', title: 'تذكرة', date: '2026-12-20', amount: 1800, direction: 'out', status: 'planned' }] }),
      new Date(2026, 11, 1, 9, 0),
    );
    expect(plain.health).toBe('ok');
    expect(withTrip.health).not.toBe('ok');
  });
});

describe('starting part-way through a month', () => {
  const baseline = { ts: new Date(2026, 11, 9, 8, 0).getTime(), cycleSpentBefore: 0 };

  it('treats the days before tracking as neutral', () => {
    const s = masroof(led([], { baseline }), NOW);
    expect(day(s, 5).saved).toBe(0);
    expect(day(s, 5).over).toBe(0);
    // The 9th itself IS tracked — nothing was recorded on it, so it saved its
    // whole allowance — and it is the only day that did.
    expect(s.sweep.saved).toBeCloseTo(day(s, 9).allowance, 6);
  });

  it('carries in only what was spent beyond the plan', () => {
    const plannedBefore = masroof(led(), NOW).days.filter((d) => d.date < '2026-12-09').reduce((a, d) => a + d.planned, 0);
    const s = masroof(led([], { baseline: { ...baseline, cycleSpentBefore: plannedBefore + 100 } }), NOW);
    expect(s.deficit).toBeGreaterThan(90);
    expect(s.deficit).toBeLessThanOrEqual(100);
  });
});

describe('with no base figure', () => {
  const s = masroof(led([], {}, { baseDaily: null }), NOW);

  it('asks for one instead of inventing it', () => {
    expect(s.health).toBe('unset');
    expect(s.baseSource).toBe('none');
    expect(s.suggestions).toEqual([{ kind: 'set-base' }]);
  });

  it('is still safe to render', () => {
    expect(s.days).toHaveLength(31);
    expect(s.today.allowance).toBe(0);
    expect(JSON.stringify(s)).not.toMatch(/NaN|null,"allowance"/);
  });

  it('works on a ledger that has never heard of the allowance', () => {
    expect(() => masroof(emptyLedger(id), NOW)).not.toThrow();
  });
});

describe('nothing leaks', () => {
  it('produces no NaN or Infinity in any state', () => {
    const cases = [
      led(),
      led([buy(9, 3000)]),
      led([], {}, { weights: { work: 0, fast: 0, home: 0, outing: 0, travel: 0 } }),
      led([], {}, { floorRatio: 5 }),
      led([buy(9, 80)], {}, { overspendPolicy: 'ask' }),
    ];
    for (const l of cases) {
      const text = JSON.stringify(masroof(l, NOW), (_k, v) => (typeof v === 'number' && !Number.isFinite(v) ? 'BAD' : v));
      expect(text).not.toContain('BAD');
    }
  });

  it('is the same answer however many times it is asked', () => {
    const l = led([...onPlan(8), buy(9, 80)]);
    expect(masroof(l, NOW)).toEqual(masroof(l, NOW));
  });

  it('the last day of the cycle takes whatever is left', () => {
    const s = masroof(led([...onPlan(29), buy(30, 100)]), new Date(2026, 11, 31, 9, 0));
    expect(s.daysLeft).toBe(1);
    expect(s.today.recovering + s.today.absorbed).toBeGreaterThan(0);
  });
});
