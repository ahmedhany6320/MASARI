import { describe, expect, it } from 'vitest';
import { addDays, eachDay, kindOf } from './masroof/days';
import { defaultMasroofSettings } from './masroof/defaults';
import type {
  CardPlanState,
  DayKind,
  GoalIndicators,
  MasroofDay,
  MasroofSettings,
  MasroofState,
} from './masroof/types';
import type { NotificationContent } from './notify';
import {
  NOTIFY_ACTION,
  NOTIFY_CATEGORY,
  NOTIFY_MAX_PENDING,
  afterSpendMessage,
  autoDebitMessage,
  capThresholdCrossed,
  capThresholdKey,
  capThresholdsUpTo,
  cardCapMessage,
  categoryActions,
  comeBackMessage,
  dreamFlipDue,
  dreamMessage,
  dreamMoveAr,
  dreamMoveEn,
  eveningCheckInMessage,
  eveningCloseMessage,
  logNudgeMessage,
  mealAlreadyBought,
  mealNudgeForDay,
  mealNudgeMessage,
  morningForDay,
  morningMessage,
  newHeadSpend,
  nudgeVariant,
  parseClock,
  parseNotificationAction,
  paydayMessage,
  planNotifications,
  roundedShares,
  shiftClock,
  splitMeals,
  spreadFor,
  sweepOfToday,
  tomorrowAllowance,
  weeklyCashMessage,
  type NotifyPlanInput,
  type NotifyReminders,
} from './notifyMasroof';
import type { Commitment, Lang, Tx } from './types';

/*
 * Every state here is built by hand, not run through the engines: these tests
 * are about the WORDS and the DECISIONS, and an engine change must not be able
 * to make a wording test pass by accident.
 *
 * The suite runs in UTC (vitest.config.mts), so local dates below are UTC.
 * 2027-01-05 is a Tuesday.
 */

const LANGS: Lang[] = ['ar', 'en'];
const DIGIT = /\d/;
const TODAY = '2027-01-05';
const NOW = new Date(2027, 0, 5, 7, 0, 0);

/** The owner's week: Sun outing, Mon fast, Tue/Wed work, Thu fast, Fri home, Sat outing. */
const WEEK: DayKind[] = ['outing', 'fast', 'work', 'work', 'fast', 'home', 'outing'];

function settings(over: Partial<MasroofSettings> = {}): MasroofSettings {
  return { ...defaultMasroofSettings(), weekPattern: WEEK, baseDaily: 46, ...over };
}

function day(over: Partial<MasroofDay> = {}): MasroofDay {
  const allowance = over.allowance ?? 46;
  const spent = over.spent ?? 0;
  return {
    date: TODAY,
    kind: 'work',
    overridden: false,
    planned: 46,
    floor: 27.6,
    allowance,
    spent,
    remaining: Math.max(0, allowance - spent),
    over: Math.max(0, spent - allowance),
    recovering: 0,
    absorbed: 0,
    saved: 0,
    phase: 'today',
    ...over,
  };
}

/** A whole cycle (January) of days at base × weight, with `today` overridden. */
function state(today: Partial<MasroofDay> = {}, over: Partial<MasroofState> = {}): MasroofState {
  const m = settings();
  const days = eachDay('2027-01-01', '2027-01-31').map((date) => {
    const kind = kindOf(m, date).kind;
    const allowance = 46 * (m.weights[kind] ?? 1);
    return day({
      date,
      kind,
      planned: allowance,
      allowance,
      phase: date < TODAY ? 'past' : date === TODAY ? 'today' : 'future',
    });
  });
  const t = day({ ...today, date: today.date ?? TODAY });
  const merged = days.map((d) => (d.date === t.date ? t : d));
  return {
    cycleStart: '2027-01-01',
    cycleEnd: '2027-01-31',
    daysLeft: 27,
    health: 'ok',
    shortBy: 0,
    baseDaily: 46,
    baseSource: 'set',
    today: t,
    meals: splitMeals(m, t.kind, t.allowance),
    days: merged,
    deficit: 0,
    plannedRemaining: 1200,
    sweep: { saved: 0, toDebt: 0, toGoal: 0 },
    pending: null,
    suggestions: [],
    ...over,
  };
}

function card(over: Partial<CardPlanState> = {}): CardPlanState {
  return {
    cap: 1000,
    capSource: 'set',
    used: 720,
    ratio: 0.72,
    level: 'warn',
    nextCap: 850,
    cashInHand: 0,
    withdrawNow: 350,
    nextCashDay: '2027-01-11',
    weekPlanned: 340,
    autoDebit: { amount: 2400, date: '2027-01-08', daysAway: 3, covered: true, shortBy: 0 },
    carriedDebt: 0,
    ...over,
  };
}

function goal(over: Partial<GoalIndicators> = {}): GoalIndicators {
  return {
    goalId: 'g1',
    currency: 'EGP',
    target: 1_000_000,
    targetDate: '2027-04-30',
    projected: 1_050_000,
    progress: 1.05,
    gap: 0,
    daysAhead: 12,
    moneyAhead: 50_000,
    todayDelta: 300,
    todayDays: 0.25,
    reachDate: '2027-04-18',
    status: 'ahead',
    ...over,
  };
}

function commitment(over: Partial<Commitment> = {}): Commitment {
  return { id: 'k1', ar: 'الإيجار', en: 'Rent', amt: 3000, day: 8, paused: false, paidMonth: false, ...over };
}

const text = (c: NotificationContent | null): string => (c ? `${c.title}\n${c.body}` : '');

function expectPrivate(c: NotificationContent | null): void {
  if (!c) return;
  expect(c.title).not.toMatch(DIGIT);
  expect(c.body).not.toMatch(DIGIT);
}

// ---------------------------------------------------------------------------

describe('helpers', () => {
  it('rounds meal shares so the parts add up to the figure in the title', () => {
    const meals = splitMeals(settings(), 'work', 46);
    const shares = roundedShares(meals, 46);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(46);
    expect(shares).toEqual([11, 21, 14]); // 11.5, 20.7, 13.8 → largest remainders win
  });

  it('reads tomorrow from the forecast, and nothing past the cycle', () => {
    expect(tomorrowAllowance(state())).toBe(46); // Wednesday, a work day
    expect(tomorrowAllowance(state({ date: '2027-01-31', kind: 'outing' }))).toBeNull();
  });

  it('knows where an overspend goes, and when it is still undecided', () => {
    expect(spreadFor(settings({ overspendPolicy: 'week' }), TODAY)).toBe('week');
    expect(spreadFor(settings({ overspendPolicy: 'ask' }), TODAY)).toBeUndefined();
    expect(spreadFor(settings({ overspendPolicy: 'ask', overspendChoices: { [TODAY]: 'goal' } }), TODAY)).toBe('goal');
  });

  it('sends today’s saving to card debt first, the rest to the dream', () => {
    const s = state({ spent: 16 }); // 30 left
    expect(sweepOfToday(s, card({ carriedDebt: 20 }))).toEqual({ saved: 30, toDebt: 20, toGoal: 10 });
    expect(sweepOfToday(s, card({ carriedDebt: 0 }))).toEqual({ saved: 30, toDebt: 0, toGoal: 30 });
  });

  it('parses and shifts clock times', () => {
    expect(parseClock('08:30')).toEqual({ hour: 8, minute: 30 });
    expect(parseClock('25:00')).toBeNull();
    expect(parseClock(undefined)).toBeNull();
    expect(shiftClock('23:30', 45)).toBe('00:15');
  });

  it('turns a fraction of a day into hours rather than nothing', () => {
    expect(dreamMoveAr(0.25)).toBe('6 ساعات');
    expect(dreamMoveAr(2)).toBe('يومين');
    expect(dreamMoveAr(-1)).toBe('يوم');
    expect(dreamMoveAr(0.01)).toBeNull();
    expect(dreamMoveEn(0.5)).toBe('12 hours');
    expect(dreamMoveEn(3)).toBe('3 days');
  });

  it('labels every action button in both languages', () => {
    for (const lang of LANGS) {
      const sets = categoryActions(lang);
      expect(sets[NOTIFY_CATEGORY.morning]?.map((a) => a.id)).toEqual([
        NOTIFY_ACTION.kindFast,
        NOTIFY_ACTION.kindWork,
        NOTIFY_ACTION.kindOuting,
      ]);
      expect(sets[NOTIFY_CATEGORY.log]).toHaveLength(1);
      expect(sets[NOTIFY_CATEGORY.overspend]).toHaveLength(3);
    }
    expect(categoryActions('ar')[NOTIFY_CATEGORY.morning]?.map((a) => a.title)).toEqual(['صايم', 'عادي', 'خروجة']);
    expect(categoryActions('ar')[NOTIFY_CATEGORY.overspend]?.map((a) => a.title)).toEqual([
      'على الشهر',
      'على الأسبوع',
      'من الحلم',
    ]);
  });
});

// ---------------------------------------------------------------------------

describe('morning', () => {
  it('leads with the kind and the figure, then the meal split, with the kind buttons', () => {
    const ar = morningMessage(state(), 'ar');
    expect(ar?.title).toBe('النهاردة يوم شغل: 46 د.إ');
    expect(ar?.body).toContain('11 للفطار');
    expect(ar?.body).toContain('21 للغدا');
    expect(ar?.body).toContain('14 للعشا لو احتجته');
    expect(ar?.categoryId).toBe(NOTIFY_CATEGORY.morning);
    expect(ar?.data?.date).toBe(TODAY);

    const en = morningMessage(state(), 'en');
    expect(en?.title).toBe('Work day today: 46 AED');
    expect(en?.body).toContain('21 for lunch');
  });

  it('splits a fasting day into iftar and suhoor', () => {
    const m = settings();
    const d = day({ kind: 'fast', allowance: 20.7, planned: 20.7 });
    const msg = morningForDay(d, splitMeals(m, 'fast', 20.7), 'ar');
    expect(msg.title).toBe('النهاردة صيام: 21 د.إ');
    expect(msg.body).toContain('للفطار');
    expect(msg.body).toContain('للسحور');
    const en = morningForDay(d, splitMeals(m, 'fast', 20.7), 'en');
    expect(en.body).toContain('for iftar');
    expect(en.body).toContain('for suhoor');
  });

  it('gives a one-slot day one line', () => {
    const msg = morningForDay(day({ kind: 'home', allowance: 37 }), splitMeals(settings(), 'home', 37), 'ar');
    expect(msg.body).toContain('كله لطلبات البيت');
  });

  it('says why the figure is lower when a deficit is being paid back', () => {
    const s = state({ allowance: 40, recovering: 6 });
    expect(morningMessage(s, 'ar')?.body).toContain('بنعوّض');
    expect(morningMessage(s, 'en')?.body).toContain('paying back');
  });

  it('asks for the base figure when there is none, with no buttons', () => {
    const s = state({}, { health: 'unset' });
    for (const lang of LANGS) {
      const msg = morningMessage(s, lang);
      expect(msg?.categoryId).toBeUndefined();
      expect(msg?.data?.type).toBe('setup');
    }
  });

  it('carries no figure in private mode — but keeps the buttons', () => {
    for (const lang of LANGS) {
      const msg = morningMessage(state({ allowance: 46 }, { health: 'short', shortBy: 300 }), lang, { private: true });
      expectPrivate(msg);
      expect(msg?.categoryId).toBe(NOTIFY_CATEGORY.morning);
    }
  });
});

// ---------------------------------------------------------------------------

describe('after a purchase', () => {
  it('says what is left until the end of the day', () => {
    const s = state({ spent: 16 });
    expect(afterSpendMessage(s, 'ar')?.title).toBe('فاضلك 30 د.إ لآخر اليوم');
    expect(afterSpendMessage(s, 'en')?.title).toBe('30 AED left for today');
    expect(afterSpendMessage(s, 'ar')?.channel).toBe('feedback');
  });

  it('warms or cools with how much is left', () => {
    expect(afterSpendMessage(state({ spent: 10 }), 'ar')?.body).toContain('كمّل');
    expect(afterSpendMessage(state({ spent: 40 }), 'ar')?.body).toContain('قرّبت تخلّصه');
    expect(afterSpendMessage(state({ spent: 46 }), 'ar')?.title).toContain('بالظبط');
  });

  it('turns firm when over: the figure, an instruction, and what it costs tomorrow', () => {
    const s = state({ spent: 61 });
    const ar = afterSpendMessage(s, 'ar', { spread: 'month' });
    expect(ar?.title).toBe('عدّيت مصروف النهاردة بـ 15 د.إ');
    expect(ar?.body).toContain('وقّف صرف');
    expect(ar?.body).toContain('باقي الشهر');
    expect(ar?.body).toContain('مصروف بكرة 46 د.إ');
    const en = afterSpendMessage(s, 'en', { spread: 'week' });
    expect(en?.title).toBe("You're 15 AED over today");
    expect(en?.body).toContain('rest of the week');
    expect(afterSpendMessage(s, 'en', { spread: 'goal' })?.body).toContain('charged to the dream');
  });

  it('offers the three choices, priced, when the policy is to ask', () => {
    const s = state(
      { spent: 61 },
      { pending: { date: TODAY, amount: 15, ifMonth: 45, ifWeek: 42, ifGoal: 46 } },
    );
    const ar = afterSpendMessage(s, 'ar');
    expect(ar?.categoryId).toBe(NOTIFY_CATEGORY.overspend);
    expect(ar?.body).toContain('على الشهر 45');
    expect(ar?.body).toContain('على الأسبوع 42');
    expect(ar?.body).toContain('من الحلم 46');
    expect(afterSpendMessage(s, 'en')?.categoryId).toBe(NOTIFY_CATEGORY.overspend);
  });

  it('is silent with no allowance', () => {
    expect(afterSpendMessage(state({}, { health: 'unset' }), 'ar')).toBeNull();
  });

  it('carries no figure in private mode, on track or over', () => {
    for (const lang of LANGS) {
      expectPrivate(afterSpendMessage(state({ spent: 16 }), lang, { private: true }));
      expectPrivate(afterSpendMessage(state({ spent: 61 }), lang, { private: true, spread: 'month' }));
      const pending = state({ spent: 61 }, { pending: { date: TODAY, amount: 15, ifMonth: 45, ifWeek: 42, ifGoal: 46 } });
      const msg = afterSpendMessage(pending, lang, { private: true });
      expectPrivate(msg);
      expect(msg?.categoryId).toBe(NOTIFY_CATEGORY.overspend);
    }
  });
});

// ---------------------------------------------------------------------------

describe('meal nudges', () => {
  it('gives the slot its budget', () => {
    const msg = mealNudgeMessage(state(), 'lunch', 'ar');
    expect(msg?.title).toBe('الغدا: 21 د.إ');
    expect(msg?.categoryId).toBe(NOTIFY_CATEGORY.log);
    expect(mealNudgeMessage(state(), 'lunch', 'en')?.title).toBe('Lunch: 21 AED');
  });

  it('is suppressed once the meal is bought', () => {
    expect(mealNudgeMessage(state(), 'lunch', 'ar', { slotSpent: true })).toBeNull();
  });

  it('is suppressed for a slot that is not part of the day', () => {
    expect(mealNudgeMessage(state(), 'iftar', 'ar')).toBeNull();
  });

  it('cuts the figure down to what the day still has', () => {
    const msg = mealNudgeMessage(state({ spent: 36 }), 'lunch', 'ar'); // 10 left, lunch 21
    expect(msg?.title).toBe('الغدا: 10 د.إ');
    expect(msg?.body).toContain('ميزانيته 21');
  });

  it('says plainly when the day is already over', () => {
    const ar = mealNudgeMessage(state({ spent: 61 }), 'dinner', 'ar');
    expect(ar?.title).toContain('مصروف النهاردة خلص');
    expect(ar?.body).toContain('15 د.إ');
    expect(mealNudgeMessage(state({ spent: 61 }), 'dinner', 'en')?.title).toContain("today's allowance is gone");
  });

  it('calls an optional meal optional', () => {
    expect(mealNudgeMessage(state(), 'dinner', 'ar')?.body).toContain('اختياري');
  });

  it('carries no figure in private mode', () => {
    for (const lang of LANGS) {
      expectPrivate(mealNudgeMessage(state(), 'lunch', lang, { private: true }));
      expectPrivate(mealNudgeMessage(state({ spent: 61 }), 'lunch', lang, { private: true }));
    }
  });

  it('counts a purchase in the run-up to the meal as the meal', () => {
    const at = new Date(2027, 0, 5, 13, 0);
    expect(mealAlreadyBought([new Date(2027, 0, 5, 12, 20).getTime()], at)).toBe(true);
    expect(mealAlreadyBought([new Date(2027, 0, 5, 9, 0).getTime()], at)).toBe(false);
    expect(mealAlreadyBought([new Date(2027, 0, 5, 13, 30).getTime()], at)).toBe(false);
  });

  it('works for a day ahead from its own forecast', () => {
    const d = day({ date: '2027-01-07', kind: 'fast', allowance: 20.7, phase: 'future' });
    const msg = mealNudgeForDay(d, splitMeals(settings(), 'fast', 20.7), 'iftar', 'ar');
    expect(msg?.title).toBe('الفطار: 14 د.إ');
    expect(msg?.body).toContain('صيام مقبول');
  });

  it('prints the same figure the morning brief gave the slot', () => {
    const s = state();
    const brief = morningMessage(s, 'ar')?.body ?? '';
    for (const slot of ['breakfast', 'lunch', 'dinner'] as const) {
      const figure = /: (\d+)/.exec(mealNudgeMessage(s, slot, 'ar')?.title ?? '')?.[1];
      expect(brief).toContain(`${figure} ل`);
    }
  });
});

// ---------------------------------------------------------------------------

describe('evening close', () => {
  it('says what was saved and that it is headed for the dream, with how far it moved', () => {
    const s = state({ spent: 16 });
    const ar = eveningCloseMessage(s, 'ar', { card: card(), goal: goal({ todayDays: 0.25 }) });
    expect(ar?.title).toContain('30 د.إ');
    expect(ar?.body).toContain('للحلم');
    expect(ar?.body).toContain('الحلم قرّب 6 ساعات');
    const en = eveningCloseMessage(s, 'en', { card: card(), goal: goal({ todayDays: 1.2 }) });
    expect(en?.body).toContain('The dream moved 1 day closer');
  });

  it('pays the card first', () => {
    const s = state({ spent: 16 });
    expect(eveningCloseMessage(s, 'ar', { card: card({ carriedDebt: 500 }) })?.body).toContain('للكارت الأول');
    expect(eveningCloseMessage(s, 'ar', { card: card({ carriedDebt: 20 }) })?.body).toBe(
      '20 للكارت الأول و10 للحلم.',
    );
    // Not to the dream yet, so the dream did not move.
    expect(eveningCloseMessage(s, 'ar', { card: card({ carriedDebt: 500 }), goal: goal() })?.body).not.toContain(
      'الحلم قرّب',
    );
  });

  it('when over: by how much, how it is spread, and tomorrow’s figure', () => {
    const s = state({ spent: 61 });
    const ar = eveningCloseMessage(s, 'ar', { spread: 'month', goal: goal({ todayDays: -2 }) });
    expect(ar?.title).toBe('النهاردة قفل بزيادة 15 د.إ');
    expect(ar?.body).toContain('مصروف بكرة 46 د.إ');
    expect(ar?.body).toContain('الحلم اتأخر يومين');
    expect(ar?.channel).toBe('warning');
    const en = eveningCloseMessage(s, 'en', { spread: 'month' });
    expect(en?.title).toBe('Today closed 15 AED over');
    expect(en?.body).toContain("tomorrow's allowance is 46 AED");
  });

  it('asks for the pending decision, with the buttons', () => {
    const s = state({ spent: 61 }, { pending: { date: TODAY, amount: 15, ifMonth: 45, ifWeek: 42, ifGoal: 46 } });
    const msg = eveningCloseMessage(s, 'ar');
    expect(msg?.categoryId).toBe(NOTIFY_CATEGORY.overspend);
    expect(msg?.body).toContain('لسه ماخترتش');
  });

  it('on a day with nothing logged, names the reward and asks', () => {
    const msg = eveningCloseMessage(state(), 'ar');
    expect(msg?.title).toBe('مسجّلتش ولا مصروف النهاردة');
    expect(msg?.body).toContain('46');
    expect(msg?.categoryId).toBe(NOTIFY_CATEGORY.log);
  });

  it('is silent with no allowance', () => {
    expect(eveningCloseMessage(state({}, { health: 'unset' }), 'en')).toBeNull();
  });

  it('carries no figure in private mode', () => {
    for (const lang of LANGS) {
      expectPrivate(eveningCloseMessage(state({ spent: 16 }), lang, { private: true, goal: goal() }));
      expectPrivate(eveningCloseMessage(state({ spent: 61 }), lang, { private: true, spread: 'month', goal: goal({ todayDays: -3 }) }));
      expectPrivate(eveningCloseMessage(state(), lang, { private: true }));
      expectPrivate(eveningCloseMessage(state({ spent: 46 }), lang, { private: true }));
    }
  });

  it('the check-in for a day ahead asks rather than reports', () => {
    for (const lang of LANGS) {
      const msg = eveningCheckInMessage('2027-01-07', lang);
      expectPrivate(msg);
      expect(msg.categoryId).toBe(NOTIFY_CATEGORY.log);
    }
  });
});

// ---------------------------------------------------------------------------

describe('weekly cash', () => {
  it('says how much to withdraw', () => {
    expect(weeklyCashMessage(card(), 'ar')?.title).toBe('اسحب 350 د.إ كاش');
    expect(weeklyCashMessage(card(), 'en')?.title).toBe('Withdraw 350 AED cash');
    expect(weeklyCashMessage(card({ cashInHand: 40 }), 'ar')?.body).toContain('الـ40');
  });

  it('is silent when the wallet already holds the week', () => {
    expect(weeklyCashMessage(card({ withdrawNow: 0 }), 'ar')).toBeNull();
    expect(weeklyCashMessage(card({ withdrawNow: 0 }), 'ar', { private: true })).toBeNull();
  });

  it('carries no figure in private mode or when scheduled ahead', () => {
    for (const lang of LANGS) {
      expectPrivate(weeklyCashMessage(card(), lang, { private: true }));
      expectPrivate(weeklyCashMessage(card(), lang, { noFigure: true }));
    }
  });
});

// ---------------------------------------------------------------------------

describe('card cap', () => {
  it('warns at 70, 90 and 100%, the last one firm', () => {
    expect(cardCapMessage(card(), 70, 'ar')?.body).toBe('صرفت 720 د.إ من 1,000 د.إ. كمّل الشهر كاش.');
    expect(cardCapMessage(card({ used: 920 }), 90, 'en')?.body).toContain('Only 80 AED left');
    const over = cardCapMessage(card({ used: 1050 }), 100, 'ar');
    expect(over?.title).toBe('عدّيت سقف الكارت');
    expect(over?.body).toContain('شيل الكارت');
    expect(over?.channel).toBe('warning');
  });

  it('treats a zero cap as "emergencies only", and no cap at all as nothing to say', () => {
    expect(cardCapMessage(card({ cap: 0, used: 30 }), 100, 'en')?.title).toBe('The card is for emergencies only');
    expect(cardCapMessage(card({ cap: 0, used: 30, capSource: 'none' }), 100, 'en')).toBeNull();
    expect(cardCapMessage(card({ used: 0 }), 70, 'en')).toBeNull();
  });

  it('carries no figure in private mode', () => {
    for (const lang of LANGS) {
      for (const t of [70, 90, 100] as const) expectPrivate(cardCapMessage(card(), t, lang, { private: true }));
    }
  });

  it('de-duplicates per cycle and threshold', () => {
    expect(capThresholdKey('2027-01', 70)).toBe('cap:2027-01:70');
    expect(capThresholdKey('2027-01', 70)).not.toBe(capThresholdKey('2027-02', 70));
    expect(capThresholdKey('2027-01', 70)).not.toBe(capThresholdKey('2027-01', 90));
    expect(capThresholdCrossed(null, 70)).toBe(70);
    expect(capThresholdCrossed(70, 70)).toBeNull();
    expect(capThresholdCrossed(70, 100)).toBe(100);
    expect(capThresholdCrossed(90, 70)).toBeNull();
    expect(capThresholdsUpTo(90)).toEqual([70, 90]);
  });
});

// ---------------------------------------------------------------------------

describe('statement auto-debit', () => {
  it('is a calm heads-up when covered', () => {
    expect(autoDebitMessage(card(), 'ar')?.title).toBe('الكشف هيتسحب بعد 3 أيام: 2,400 د.إ');
    expect(autoDebitMessage(card(), 'en')?.body).toContain('covers it');
  });

  it('leads with the shortfall when not covered', () => {
    const c = card({ autoDebit: { amount: 2400, date: '2027-01-06', daysAway: 1, covered: false, shortBy: 600 } });
    expect(autoDebitMessage(c, 'ar')?.title).toBe('الكشف هيتسحب بكرة وناقصك 600 د.إ');
    expect(autoDebitMessage(c, 'en')?.title).toBe("Statement debits tomorrow — you're 600 AED short");
  });

  it('is silent outside the lead window or with nothing to debit', () => {
    expect(autoDebitMessage(card({ autoDebit: { amount: 2400, date: '2027-01-20', daysAway: 15, covered: true, shortBy: 0 } }), 'ar')).toBeNull();
    expect(autoDebitMessage(card({ autoDebit: { amount: 0, date: '2027-01-06', daysAway: 1, covered: true, shortBy: 0 } }), 'ar')).toBeNull();
  });

  it('carries no figure in private mode — not even the day count', () => {
    for (const lang of LANGS) {
      expectPrivate(autoDebitMessage(card(), lang, { private: true }));
      expectPrivate(
        autoDebitMessage(card({ autoDebit: { amount: 2400, date: '2027-01-08', daysAway: 3, covered: false, shortBy: 600 } }), lang, {
          private: true,
        }),
      );
    }
  });
});

// ---------------------------------------------------------------------------

describe('payday', () => {
  it('gives the new cycle’s plan', () => {
    const s = state({}, { cycleStart: '2027-01-01', daysLeft: 31, plannedRemaining: 1400 });
    expect(paydayMessage(s, 'ar').body).toContain('1,400 د.إ');
    expect(paydayMessage(s, 'en').body).toContain('31 days');
  });

  it('invites when the plan cannot be computed, and in private mode', () => {
    for (const lang of LANGS) {
      expectPrivate(paydayMessage(null, lang));
      expectPrivate(paydayMessage(state(), lang, { private: true }));
    }
  });
});

// ---------------------------------------------------------------------------

describe('log nudges', () => {
  it('chooses its wording from the date and hour alone', () => {
    const at = new Date(2027, 0, 5, 11, 0);
    expect(logNudgeMessage(state(), at, 'ar')).toEqual(logNudgeMessage(state(), at, 'ar'));
    expect(nudgeVariant(at)).toBe(nudgeVariant(new Date(2027, 0, 5, 11, 0)));
  });

  it('never repeats a wording between nudges 1–4 hours apart', () => {
    for (const step of [1, 2, 3, 4]) {
      for (let h = 9; h + step <= 23; h++) {
        const a = nudgeVariant(new Date(2027, 0, 5, h));
        const b = nudgeVariant(new Date(2027, 0, 5, h + step));
        expect(a).not.toBe(b);
      }
    }
  });

  it('moves the same hour on from one day to the next', () => {
    expect(nudgeVariant(new Date(2027, 0, 5, 9))).not.toBe(nudgeVariant(new Date(2027, 0, 6, 9)));
  });

  it('actually varies the copy through the day', () => {
    const titles = new Set([9, 10, 11, 12, 13].map((h) => logNudgeMessage(null, new Date(2027, 0, 5, h), 'ar').title));
    expect(titles.size).toBe(5);
  });

  it('carries what is left, and changes tone when over', () => {
    const left = [9, 10, 11, 12, 14].map((h) => text(logNudgeMessage(state({ spent: 10 }), new Date(2027, 0, 5, h), 'ar')));
    expect(left.every((x) => x.includes('36 د.إ'))).toBe(true);
    const over = [9, 10, 11, 12, 14].map((h) => text(logNudgeMessage(state({ spent: 61 }), new Date(2027, 0, 5, h), 'en')));
    expect(over.every((x) => x.includes('15 AED'))).toBe(true);
  });

  it('opens quick add when tapped', () => {
    const msg = logNudgeMessage(state(), new Date(2027, 0, 5, 11), 'ar');
    expect(msg.categoryId).toBe(NOTIFY_CATEGORY.log);
    expect(parseNotificationAction('', msg.data, TODAY)).toEqual({ type: 'quick-add' });
  });

  it('does not offer a fasting man a coffee', () => {
    // Find the hour whose wording is the coffee line, then make the day a fast.
    const hour = [9, 10, 11, 12, 13].find((h) => nudgeVariant(new Date(2027, 0, 5, h)) === 3) ?? 9;
    const at = new Date(2027, 0, 5, hour);
    expect(logNudgeMessage(null, at, 'ar').title).toContain('قهوة');
    expect(logNudgeMessage(null, at, 'ar', { kind: 'fast' }).title).toBe('صايم النهاردة');
    expect(logNudgeMessage(state({ kind: 'fast' }), at, 'en').title).toBe('Fasting today');
  });

  it('carries no figure in private mode, at any hour', () => {
    for (const lang of LANGS) {
      for (let h = 0; h < 24; h++) {
        expectPrivate(logNudgeMessage(state({ spent: 61 }), new Date(2027, 0, 5, h), lang, { private: true }));
        expectPrivate(logNudgeMessage(state({ spent: 10 }), new Date(2027, 0, 5, h), lang, { private: true }));
      }
    }
  });
});

// ---------------------------------------------------------------------------

describe('the dream', () => {
  it('speaks when the status flips, and only then', () => {
    expect(dreamMessage('on-track', goal(), 'ar')?.title).toBe('الحلم سابق خطته بـ 12 يوم 🎯');
    expect(dreamMessage('ahead', goal(), 'ar')).toBeNull();
    expect(dreamMessage(null, goal(), 'ar')).toBeNull();
    expect(dreamMessage('ahead', goal({ status: 'on-track' }), 'ar')).toBeNull();
  });

  it('is firm when it falls behind, honest when out of reach', () => {
    const behind = dreamMessage('on-track', goal({ status: 'behind', daysAhead: -9, moneyAhead: -40_000 }), 'ar');
    expect(behind?.title).toBe('الحلم اتأخر عن خطته 9 أيام');
    expect(behind?.body).toContain('40,000 ج.م');
    expect(behind?.channel).toBe('warning');
    const out = dreamMessage('behind', goal({ status: 'unreachable', projected: 700_000 }), 'en');
    expect(out?.body).toContain('700,000 EGP of 1,000,000 EGP');
    expect(dreamMessage('behind', goal({ status: 'on-track' }), 'en')?.title).toBe('Back on plan');
  });

  it('carries no figure in private mode', () => {
    for (const lang of LANGS) {
      expectPrivate(dreamMessage('on-track', goal(), lang, { private: true }));
      expectPrivate(dreamMessage('on-track', goal({ status: 'behind', daysAhead: -9 }), lang, { private: true }));
      expectPrivate(dreamMessage('behind', goal({ status: 'unreachable' }), lang, { private: true }));
    }
  });

  it('announces each status at most once a week', () => {
    expect(dreamFlipDue('on-track', 'ahead', {}, TODAY)).toBe(true);
    expect(dreamFlipDue('on-track', 'ahead', { ahead: '2027-01-03' }, TODAY)).toBe(false);
    expect(dreamFlipDue('on-track', 'ahead', { ahead: addDays(TODAY, -7) }, TODAY)).toBe(true);
    expect(dreamFlipDue('ahead', 'ahead', {}, TODAY)).toBe(false);
    expect(dreamFlipDue(null, 'ahead', {}, TODAY)).toBe(false);
  });

  it('the come-back line has no figure', () => {
    for (const lang of LANGS) expectPrivate(comeBackMessage(lang));
  });
});

// ---------------------------------------------------------------------------

describe('a new purchase', () => {
  const nowMs = NOW.getTime();
  const tx = (id: string, over: Partial<Tx> = {}): Tx => ({
    id,
    ts: nowMs - 86_400_000,
    type: 'expense',
    acct: 'cash',
    amt: 10,
    ...over,
  });
  const old = [tx('a'), tx('b'), tx('c')];

  it('is one fresh discretionary expense at the head', () => {
    const fresh = tx('n', { ts: nowMs - 2_000 });
    expect(newHeadSpend(old, [fresh, ...old], nowMs)?.id).toBe('n');
    expect(newHeadSpend([], [fresh], nowMs)?.id).toBe('n');
  });

  it('ignores hydration, restore and bulk replace', () => {
    const fresh = tx('n', { ts: nowMs - 2_000 });
    expect(newHeadSpend([], [fresh, ...old], nowMs)).toBeNull(); // hydration: many at once
    expect(newHeadSpend(old, [fresh, tx('x'), tx('y')], nowMs)).toBeNull(); // replaced list
    expect(newHeadSpend(old, [...old, fresh], nowMs)).toBeNull(); // not at the head
  });

  it('ignores backdated entries and what is not discretionary', () => {
    expect(newHeadSpend(old, [tx('n'), ...old], nowMs)).toBeNull(); // yesterday's
    expect(newHeadSpend(old, [tx('n', { ts: nowMs, type: 'income' }), ...old], nowMs)).toBeNull();
    expect(newHeadSpend(old, [tx('n', { ts: nowMs, commitId: 'k1' }), ...old], nowMs)).toBeNull();
  });
});

describe('a tapped notification', () => {
  it('sets today’s kind from the morning buttons — only for today', () => {
    const data = { type: 'morning', date: TODAY };
    expect(parseNotificationAction(NOTIFY_ACTION.kindFast, data, TODAY)).toEqual({ type: 'set-kind', date: TODAY, kind: 'fast' });
    expect(parseNotificationAction(NOTIFY_ACTION.kindWork, data, TODAY)).toEqual({ type: 'set-kind', date: TODAY, kind: 'work' });
    expect(parseNotificationAction(NOTIFY_ACTION.kindOuting, data, TODAY)).toEqual({ type: 'set-kind', date: TODAY, kind: 'outing' });
    expect(parseNotificationAction(NOTIFY_ACTION.kindFast, data, '2027-01-06')).toEqual({ type: 'open' });
  });

  it('records an overspend choice against the date it names', () => {
    const data = { type: 'after-spend', date: '2027-01-04' };
    expect(parseNotificationAction(NOTIFY_ACTION.spreadWeek, data, TODAY)).toEqual({
      type: 'overspend-choice',
      date: '2027-01-04',
      choice: 'week',
    });
    expect(parseNotificationAction(NOTIFY_ACTION.spreadGoal, {}, TODAY)).toEqual({ type: 'open' });
  });

  it('opens quick add from the log button', () => {
    expect(parseNotificationAction(NOTIFY_ACTION.log, null, TODAY)).toEqual({ type: 'quick-add' });
    expect(parseNotificationAction('expo.modules.notifications.actions.DEFAULT', { type: 'morning' }, TODAY)).toEqual({ type: 'open' });
  });
});

// ---------------------------------------------------------------------------

describe('the plan', () => {
  const reminders: NotifyReminders = {
    morning: true,
    morningHour: 9,
    evening: true,
    eveningHour: 21,
    commitments: true,
    logSpending: true,
    logEveryHours: 1,
    logFromHour: 9,
    logToHour: 23,
    meals: true,
    weeklyCash: true,
    cardWarnings: true,
    payday: true,
  };

  function input(over: Partial<NotifyPlanInput> = {}): NotifyPlanInput {
    return {
      now: NOW,
      lang: 'ar',
      private: false,
      reminders,
      state: state(),
      card: card({ nextCashDay: '2027-01-11' }),
      goal: goal(),
      settings: settings(),
      commits: [commitment()],
      spendTimes: [],
      nextCycle: null,
      ...over,
    };
  }

  it('stays inside the budget, with unique ids, in time order, all in the future', () => {
    const plan = planNotifications(input());
    expect(plan.length).toBeGreaterThan(15);
    expect(plan.length).toBeLessThanOrEqual(NOTIFY_MAX_PENDING);
    expect(new Set(plan.map((p) => p.id)).size).toBe(plan.length);
    for (let i = 1; i < plan.length; i++) {
      expect((plan[i]?.at.getTime() ?? 0) >= (plan[i - 1]?.at.getTime() ?? 0)).toBe(true);
    }
    expect(plan.every((p) => p.at.getTime() > NOW.getTime())).toBe(true);
  });

  it('gives each day ahead its own kind and figure', () => {
    const plan = planNotifications(input());
    const morning = (date: string) => plan.find((p) => p.id === `masari:morning:${date}`)?.content;
    expect(morning(TODAY)?.title).toBe('النهاردة يوم شغل: 46 د.إ'); // Tue
    expect(morning('2027-01-07')?.title).toBe('النهاردة صيام: 21 د.إ'); // Thu
    expect(morning('2027-01-08')?.title).toBe('النهاردة يوم بيت: 37 د.إ'); // Fri
    expect(morning('2027-01-09')?.title).toBe('النهاردة خروجة: 83 د.إ'); // Sat
  });

  it('lands the morning brief before the first meal nudge, but not at suhoor', () => {
    const plan = planNotifications(input());
    const at = (id: string) => plan.find((p) => p.id === id)?.at;
    expect(at(`masari:morning:${TODAY}`)).toEqual(new Date(2027, 0, 5, 8, 15)); // breakfast 08:30
    expect(at('masari:morning:2027-01-07')).toEqual(new Date(2027, 0, 7, 9, 0)); // fast: suhoor 04:00 ignored
  });

  it('nudges tomorrow’s meals by tomorrow’s kind', () => {
    const plan = planNotifications(input({ now: new Date(2027, 0, 6, 7) })); // Wed; Thu is a fast
    const ids = plan.map((p) => p.id);
    expect(ids).toContain('masari:meal:2027-01-07:iftar');
    expect(ids).toContain('masari:meal:2027-01-07:suhoor');
    expect(ids).not.toContain('masari:meal:2027-01-07:lunch');
  });

  it('drops a meal nudge once that meal has been logged', () => {
    const lunchBought = new Date(2027, 0, 5, 12, 40).getTime();
    const before = planNotifications(input()).map((p) => p.id);
    const after = planNotifications(input({ now: new Date(2027, 0, 5, 12, 41), spendTimes: [lunchBought] })).map(
      (p) => p.id,
    );
    expect(before).toContain(`masari:meal:${TODAY}:lunch`);
    expect(after).not.toContain(`masari:meal:${TODAY}:lunch`);
    expect(after).toContain(`masari:meal:${TODAY}:dinner`);
  });

  it('keeps log nudges clear of richer notifications and of a purchase just logged', () => {
    const plan = planNotifications(input({ now: new Date(2027, 0, 5, 9, 50), spendTimes: [new Date(2027, 0, 5, 9, 45).getTime()] }));
    const ids = plan.map((p) => p.id);
    expect(ids).not.toContain(`masari:log:${TODAY}:10`); // 15 minutes after a purchase
    expect(ids).not.toContain(`masari:log:${TODAY}:13`); // lunch nudge
    expect(ids).not.toContain(`masari:log:${TODAY}:21`); // evening close
    expect(ids).toContain(`masari:log:${TODAY}:11`);
  });

  it('carries no figure anywhere in private mode', () => {
    const plan = planNotifications(
      input({ private: true, card: card({ nextCashDay: TODAY, autoDebit: { amount: 2400, date: '2027-01-07', daysAway: 2, covered: false, shortBy: 300 } }) }),
    );
    expect(plan.length).toBeGreaterThan(15);
    for (const p of plan) expectPrivate(p.content);
    for (const lang of LANGS) {
      for (const p of planNotifications(input({ private: true, lang, state: state({ spent: 61 }) }))) expectPrivate(p.content);
    }
  });

  it('schedules the weekly cash, the statement warning, commitments and the come-back line', () => {
    const plan = planNotifications(
      input({ card: card({ nextCashDay: '2027-01-11', autoDebit: { amount: 2400, date: '2027-01-08', daysAway: 3, covered: true, shortBy: 0 } }) }),
    );
    const ids = plan.map((p) => p.id);
    expect(ids).toContain('masari:cash:2027-01-11');
    expect(ids).toContain('masari:auto-debit:2027-01-05');
    expect(ids).toContain('masari:commit-today:2027-01-08');
    expect(ids).toContain('masari:commit-soon:2027-01-05');
    expect(ids).toContain('masari:come-back:2027-01-12');
  });

  it('announces the next payday with the new cycle’s plan', () => {
    const next = state({ date: '2027-02-01', kind: 'work' }, { cycleStart: '2027-02-01', cycleEnd: '2027-02-28', daysLeft: 28 });
    const plan = planNotifications(input({ now: new Date(2027, 0, 28, 7), nextCycle: next }));
    const payday = plan.find((p) => p.id === 'masari:payday:2027-02-01');
    expect(payday?.content.body).toContain('28 يوم');
  });

  it('without an allowance, plans only what needs none', () => {
    const plan = planNotifications(input({ state: state({}, { health: 'unset' }) }));
    const kinds = new Set(plan.map((p) => p.id.split(':')[1]));
    expect([...kinds].every((k) => k === 'auto-debit' || k === 'commit-soon' || k === 'commit-today')).toBe(true);
  });

  it('respects switched-off reminders', () => {
    const plan = planNotifications(
      input({
        reminders: { ...reminders, meals: false, logSpending: false, weeklyCash: false, cardWarnings: false, commitments: false },
      }),
    );
    const kinds = new Set(plan.map((p) => p.id.split(':')[1]));
    expect(kinds.has('meal')).toBe(false);
    expect(kinds.has('log')).toBe(false);
    expect(kinds.has('cash')).toBe(false);
    expect(kinds.has('auto-debit')).toBe(false);
    expect(kinds.has('commit-today')).toBe(false);
  });
});
