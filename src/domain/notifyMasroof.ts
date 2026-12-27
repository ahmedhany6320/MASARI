import { isDiscretionary } from './classify';
import { addDays, fromYmd, kindOf, ymd } from './masroof/days';
import type {
  CardPlanState,
  DayKind,
  GoalIndicators,
  MasroofDay,
  MasroofSettings,
  MasroofState,
  MealBudget,
  MealSlot,
  OverspendChoice,
} from './masroof/types';
import { formatAmount, formatEgp, formatMoney } from './money';
import {
  commitmentReminder,
  dueCommitments,
  dueTodayReminder,
  type NotificationContent,
  type NotifyOptions,
} from './notify';
import type { Commitment, Lang, Tx } from './types';

/**
 * The مصروف notifications — the product's voice. Contract: `docs/masroof-spec.md` §8.
 *
 * Three things live here, all pure, none of them touching expo-notifications:
 *
 *   1. CONTENT. One builder per message. Each takes what an engine already
 *      computed (`MasroofState`, `CardPlanState`, `GoalIndicators`) and returns
 *      the words — or `null` when there is nothing worth saying, because a
 *      notification that fires to report "all fine" is how the next one gets
 *      swiped away unread.
 *   2. DECISIONS. Which cap threshold was just crossed, whether a meal has
 *      already been bought, what a tapped button means.
 *   3. THE PLAN. `planNotifications` turns one snapshot into the dated list of
 *      everything to schedule for the days ahead, inside a fixed budget.
 *
 * THE VOICE, which the owner asked for in his own words: «جدع وقت الالتزام،
 * حازم وقت الغلط». On track it is a friend who noticed. Over, it says the
 * figure and what happens next, without softening and without a lecture.
 * Nothing here scolds twice, and nothing congratulates a day that was not his
 * doing.
 *
 * PRIVACY. Every builder takes `{ private }`. With it on, the text carries no
 * digit at all — no amount, no percentage, no day count — so the lock screen
 * says only that there is something to look at. The tests enforce that with a
 * regex over every builder rather than trusting each to remember.
 */

// ---------------------------------------------------------------------------
// Identifiers shared with the delivery layer
// ---------------------------------------------------------------------------

/** Action-button sets. Registered with the OS by `src/lib/notifications.ts`. */
export const NOTIFY_CATEGORY = {
  /** «صايم» / «عادي» / «خروجة» — set today's kind from the morning brief. */
  morning: 'masari-morning',
  /** «سجّل مصروف» — straight to quick add. */
  log: 'masari-log',
  /** «على الشهر» / «على الأسبوع» / «من الحلم» — where an overspend is recovered. */
  overspend: 'masari-overspend',
} as const;

export const NOTIFY_ACTION = {
  kindFast: 'kind:fast',
  kindWork: 'kind:work',
  kindOuting: 'kind:outing',
  log: 'log',
  spreadMonth: 'spread:month',
  spreadWeek: 'spread:week',
  spreadGoal: 'spread:goal',
} as const;

/** Button labels, per category, in display order. */
export function categoryActions(lang: Lang): Record<string, { id: string; title: string }[]> {
  const ar = lang === 'ar';
  return {
    [NOTIFY_CATEGORY.morning]: [
      { id: NOTIFY_ACTION.kindFast, title: ar ? 'صايم' : 'Fasting' },
      { id: NOTIFY_ACTION.kindWork, title: ar ? 'عادي' : 'Normal' },
      { id: NOTIFY_ACTION.kindOuting, title: ar ? 'خروجة' : 'Going out' },
    ],
    [NOTIFY_CATEGORY.log]: [{ id: NOTIFY_ACTION.log, title: ar ? 'سجّل مصروف' : 'Log a spend' }],
    [NOTIFY_CATEGORY.overspend]: [
      { id: NOTIFY_ACTION.spreadMonth, title: ar ? 'على الشهر' : 'Over the month' },
      { id: NOTIFY_ACTION.spreadWeek, title: ar ? 'على الأسبوع' : 'Over the week' },
      { id: NOTIFY_ACTION.spreadGoal, title: ar ? 'من الحلم' : 'From the dream' },
    ],
  };
}

/** How an overspend is being recovered, when that is already settled. */
export type SpreadKind = 'month' | 'week' | 'goal';

export interface AfterSpendOptions extends NotifyOptions {
  /** Where the overage goes. Omit when unknown; a pending choice is read from the state. */
  spread?: SpreadKind;
}

export interface EveningOptions extends AfterSpendOptions {
  card?: CardPlanState | null;
  goal?: GoalIndicators | null;
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const aed = (n: number, lang: Lang): string => formatMoney(Math.max(0, n), lang);
const num = (n: number): string => formatAmount(Math.max(0, n));
/** Amounts are shown in whole units, so decisions are made on whole units too. */
const whole = (n: number): number => (Number.isFinite(n) ? Math.round(n) : 0);

const KIND_AR: Record<DayKind, string> = {
  work: 'يوم شغل',
  fast: 'صيام',
  home: 'يوم بيت',
  outing: 'خروجة',
  travel: 'سفر',
};
const KIND_EN: Record<DayKind, string> = {
  work: 'Work day',
  fast: 'Fasting day',
  home: 'Home day',
  outing: 'Outing day',
  travel: 'Travel day',
};

/** The slot as a name: «الغدا», "Lunch". */
const SLOT_AR: Record<MealSlot, string> = {
  breakfast: 'الفطار',
  lunch: 'الغدا',
  dinner: 'العشا',
  iftar: 'الفطار',
  suhoor: 'السحور',
  groceries: 'طلبات البيت',
  outing: 'الخروجة',
  meals: 'الأكل',
};
const SLOT_EN: Record<MealSlot, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  iftar: 'Iftar',
  suhoor: 'Suhoor',
  groceries: 'Groceries',
  outing: 'The outing',
  meals: 'Food',
};

/** «للغدا» — the slot as the thing money is for. */
const forSlotAr = (s: MealSlot): string => `ل${SLOT_AR[s].replace(/^ال/, 'ل')}`;
const forSlotEn = (s: MealSlot): string => `for ${SLOT_EN[s].toLowerCase()}`;

/** «يوم» / «يومين» / «5 أيام» / «12 يوم». */
function daysAr(n: number): string {
  const d = Math.abs(whole(n));
  if (d === 1) return 'يوم';
  if (d === 2) return 'يومين';
  if (d >= 3 && d <= 10) return `${d} أيام`;
  return `${d} يوم`;
}
const daysEn = (n: number): string => {
  const d = Math.abs(whole(n));
  return d === 1 ? '1 day' : `${d} days`;
};

/**
 * How far the dream moved, in words: days when it is a day or more, HOURS when
 * it is less. An ordinary good day moves the dream by a fifth of a day;
 * rounding that to «0 يوم» — or saying nothing — would tell him every evening
 * that what he did made no difference, which is the one thing this voice must
 * never say. «الحلم قرّب 5 ساعات» is true and it lands. Null below an hour.
 */
export function dreamMoveAr(days: number): string | null {
  const d = Math.abs(Number.isFinite(days) ? days : 0);
  if (d >= 1) return daysAr(d);
  const h = Math.round(d * 24);
  if (h < 1) return null;
  if (h === 1) return 'ساعة';
  if (h === 2) return 'ساعتين';
  if (h <= 10) return `${h} ساعات`;
  return `${h} ساعة`;
}
export function dreamMoveEn(days: number): string | null {
  const d = Math.abs(Number.isFinite(days) ? days : 0);
  if (d >= 1) return daysEn(d);
  const h = Math.round(d * 24);
  if (h < 1) return null;
  return h === 1 ? '1 hour' : `${h} hours`;
}

/** «النهاردة» / «بكرة» / «بعد 3 أيام»; with `priv`, no digit ever appears. */
function whenAr(daysAway: number, priv: boolean): string {
  if (daysAway <= 0) return 'النهاردة';
  if (daysAway === 1) return 'بكرة';
  if (daysAway === 2) return 'بعد يومين';
  return priv ? 'خلال أيام' : `بعد ${daysAr(daysAway)}`;
}
function whenEn(daysAway: number, priv: boolean): string {
  if (daysAway <= 0) return 'today';
  if (daysAway === 1) return 'tomorrow';
  return priv ? 'in a few days' : `in ${daysEn(daysAway)}`;
}

function listAr(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} و${items[1]}`;
  return `${items.slice(0, -1).join('، ')}، و${items[items.length - 1]}`;
}
function listEn(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** A stable day number, so "which wording today" is a function of the date alone. */
function dayNumber(date: string): number {
  const d = fromYmd(date);
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
}

// ---------------------------------------------------------------------------
// Small derivations the builders share
// ---------------------------------------------------------------------------

/**
 * Splits `allowance` into the kind's meal budgets.
 *
 * The same arithmetic the engine uses for today, exposed here so a morning
 * brief scheduled for Thursday can carry Thursday's split.
 */
export function splitMeals(
  settings: Pick<MasroofSettings, 'mealRatios'>,
  kind: DayKind,
  allowance: number,
): MealBudget[] {
  const ratios = settings.mealRatios[kind] ?? [];
  const total = ratios.reduce((a, r) => a + Math.max(0, r.ratio), 0);
  if (total <= 0) return [];
  return ratios.map((r) => ({
    slot: r.slot,
    budget: (Math.max(0, allowance) * Math.max(0, r.ratio)) / total,
    optional: r.optional === true,
  }));
}

/**
 * Whole-number meal figures that add up to the whole-number allowance.
 *
 * Rounding each budget on its own can print «11، 20، 14» under a title that
 * says 46. The owner would add them up — once — and stop trusting the app's
 * arithmetic. Largest-remainder rounding keeps the parts and the total agreed.
 */
export function roundedShares(meals: MealBudget[], allowance: number): number[] {
  const target = whole(allowance);
  const floors = meals.map((m) => Math.floor(Math.max(0, m.budget)));
  let left = target - floors.reduce((a, b) => a + b, 0);
  const order = meals
    .map((m, i) => ({ i, frac: Math.max(0, m.budget) - (floors[i] ?? 0) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    floors[i] = (floors[i] ?? 0) + 1;
    left -= 1;
  }
  return floors;
}

/** Tomorrow's allowance as the engine forecasts it now; null on the cycle's last day. */
export function tomorrowAllowance(state: MasroofState): number | null {
  const next = addDays(state.today.date, 1);
  const day = state.days.find((d) => d.date === next);
  return day ? day.allowance : null;
}

/** Where an overspend on `date` is recovered; undefined while the user has not said. */
export function spreadFor(
  settings: Pick<MasroofSettings, 'overspendPolicy' | 'overspendChoices'>,
  date: string,
): SpreadKind | undefined {
  if (settings.overspendPolicy !== 'ask') return settings.overspendPolicy;
  return settings.overspendChoices[date];
}

/**
 * Where what is left of today would go if the day closed now — "debt first".
 *
 * The sweep in `MasroofState` covers closed days only. Today's share is worked
 * out the same way: card debt carried into the cycle is paid before the dream
 * sees anything, and what earlier days already set aside for it is not
 * counted twice.
 */
export function sweepOfToday(
  state: MasroofState,
  card?: CardPlanState | null,
): { saved: number; toDebt: number; toGoal: number } {
  const saved = Math.max(0, state.today.remaining);
  let debtLeft: number;
  if (card) {
    debtLeft = Math.max(0, card.carriedDebt - state.sweep.toDebt);
  } else {
    // Without the card plan: once the sweep has reached the goal the debt is
    // covered; if it has only ever fed the debt, assume there is more of it.
    debtLeft = state.sweep.toGoal > 0 ? 0 : state.sweep.toDebt > 0 ? Number.POSITIVE_INFINITY : 0;
  }
  const toDebt = Math.min(saved, debtLeft);
  return { saved, toDebt, toGoal: saved - toDebt };
}

// ---------------------------------------------------------------------------
// 1. Morning
// ---------------------------------------------------------------------------

interface MorningContext extends NotifyOptions {
  health?: MasroofState['health'];
  shortBy?: number;
  /** Saved so far this cycle, when the cycle is ahead. */
  savedSoFar?: number;
}

function splitLine(meals: MealBudget[], allowance: number, lang: Lang): string {
  const shown = meals.filter((m) => m.budget > 0);
  if (shown.length === 0) return '';
  const first = shown[0];
  if (shown.length === 1 && first) {
    return lang === 'ar' ? `كله ${forSlotAr(first.slot)}.` : `All of it ${forSlotEn(first.slot)}.`;
  }
  const shares = roundedShares(shown, allowance);
  if (lang === 'ar') {
    return `${listAr(
      shown.map((m, i) => `${num(shares[i] ?? 0)} ${forSlotAr(m.slot)}${m.optional ? ' لو احتجته' : ''}`),
    )}.`;
  }
  return `${listEn(
    shown.map((m, i) => `${num(shares[i] ?? 0)} ${forSlotEn(m.slot)}${m.optional ? ' (if you need it)' : ''}`),
  )}.`;
}

/**
 * The morning brief for any day of the cycle — today's, or one scheduled ahead
 * from the engine's forecast.
 *
 * The title is the figure and the kind of day, because that is all a lock
 * screen shows. The body is the meal split, plus at most ONE line of context:
 * three reasons in a notification are three reasons nobody reads.
 */
export function morningForDay(
  day: MasroofDay,
  meals: MealBudget[],
  lang: Lang,
  ctx: MorningContext = {},
): NotificationContent {
  const ar = lang === 'ar';
  const base = {
    categoryId: NOTIFY_CATEGORY.morning,
    data: { type: 'morning', date: day.date },
    channel: 'brief' as const,
  };

  if (ctx.private) {
    return ar
      ? { ...base, title: 'مصروف النهاردة جاهز', body: `النهاردة ${KIND_AR[day.kind]}. افتح مصاري تشوف مصروفك.` }
      : { ...base, title: "Today's allowance is ready", body: `${KIND_EN[day.kind]} today. Open Masari to see your allowance.` };
  }

  const title = ar
    ? `النهاردة ${KIND_AR[day.kind]}: ${aed(day.allowance, lang)}`
    : `${KIND_EN[day.kind]} today: ${aed(day.allowance, lang)}`;

  let context = '';
  const recovering = whole(day.recovering);
  if (ctx.health === 'short' && whole(ctx.shortBy ?? 0) > 0) {
    context = ar
      ? `الشهر ناقص ${aed(ctx.shortBy ?? 0, lang)} حتى على الحد الأدنى — كل درهم بيفرق.`
      : `The month is ${aed(ctx.shortBy ?? 0, lang)} short even at the minimum — every dirham counts.`;
  } else if (ctx.health === 'tight') {
    context = ar ? 'الشهر مشدود، فالرقم مضغوط شوية. التزم بيه.' : 'The month is tight, so the figure is squeezed. Hold to it.';
  } else if (recovering > 0) {
    context = ar
      ? `أقل من العادي بـ ${num(recovering)} — بنعوّض تجاوز قبل كده.`
      : `${num(recovering)} below a normal day — paying back an earlier overspend.`;
  } else if (day.kind === 'fast') {
    context = ar ? 'ربنا يتقبّل منك.' : 'May your fast be accepted.';
  } else if (whole(ctx.savedSoFar ?? 0) > 0) {
    context = ar
      ? `موفّر ${aed(ctx.savedSoFar ?? 0, lang)} من أول الشهر — كمّل كده.`
      : `${aed(ctx.savedSoFar ?? 0, lang)} saved so far this cycle — keep going.`;
  }

  const split = splitLine(meals, day.allowance, lang);
  const body = [split, context].filter(Boolean).join(' ') || (ar ? 'خليك جوّه الرقم.' : 'Stay inside the figure.');
  return { ...base, title, body };
}

/** Today's morning brief: the allowance, the meal split, and buttons to change the day's kind. */
export function morningMessage(state: MasroofState, lang: Lang, opts: NotifyOptions = {}): NotificationContent | null {
  if (state.health === 'unset') {
    // No base figure yet, so there is nothing to brief. Say what is needed
    // instead — once a morning, with no buttons that could not do anything.
    return lang === 'ar'
      ? {
          title: 'مصروفك اليومي لسه متحددش',
          body: 'قولّي يوم الشغل العادي بيكلّفك كام، وأنا أحسبلك مصروف كل يوم.',
          data: { type: 'setup', date: state.today.date },
          channel: 'brief',
        }
      : {
          title: "Your daily allowance isn't set yet",
          body: 'Tell Masari what a normal work day costs and it will work out every day for you.',
          data: { type: 'setup', date: state.today.date },
          channel: 'brief',
        };
  }
  return morningForDay(state.today, state.meals, lang, {
    private: opts.private,
    health: state.health,
    shortBy: state.shortBy,
    savedSoFar: state.deficit > 0.5 ? 0 : state.sweep.saved,
  });
}

// ---------------------------------------------------------------------------
// 2. After a purchase
// ---------------------------------------------------------------------------

/** The three figures a pending choice is between, as one line. */
function pendingLine(p: NonNullable<MasroofState['pending']>, lang: Lang): string {
  return lang === 'ar'
    ? `بكرة يبقى مصروفك: على الشهر ${num(p.ifMonth)}، على الأسبوع ${num(p.ifWeek)}، من الحلم ${num(p.ifGoal)}.`
    : `Tomorrow's allowance would be: over the month ${num(p.ifMonth)}, over the week ${num(p.ifWeek)}, from the dream ${num(p.ifGoal)}.`;
}

function spreadLine(spread: SpreadKind | undefined, tomorrow: number | null, lang: Lang): string {
  const ar = lang === 'ar';
  if (spread === 'goal') {
    return ar ? 'الزيادة دي اتحسبت على الحلم.' : 'This overage is charged to the dream.';
  }
  const tail =
    tomorrow == null
      ? ''
      : ar
        ? ` — مصروف بكرة ${aed(tomorrow, lang)}`
        : ` — tomorrow's allowance is ${aed(tomorrow, lang)}`;
  if (spread === 'week') {
    return ar ? `الزيادة هتتخصم من باقي الأسبوع${tail}.` : `The overage comes off the rest of the week${tail}.`;
  }
  if (spread === 'month') {
    return ar ? `الزيادة هتتخصم من باقي الشهر${tail}.` : `The overage comes off the rest of the month${tail}.`;
  }
  return ar ? `الزيادة هتتخصم من الأيام الجاية${tail}.` : `The overage comes off the days ahead${tail}.`;
}

/**
 * What he asked for by name: after every logged purchase, what is left until
 * the end of the day. Over, it turns firm — the figure, an instruction, and
 * what the overage will cost — and when the policy is 'ask' it carries the
 * three choices as buttons, priced.
 */
export function afterSpendMessage(
  state: MasroofState,
  lang: Lang,
  opts: AfterSpendOptions = {},
): NotificationContent | null {
  if (state.health === 'unset') return null;
  const ar = lang === 'ar';
  const { today } = state;
  const over = whole(today.over);
  const left = whole(today.remaining);
  const data = { type: 'after-spend', date: today.date };
  const pending = state.pending && state.pending.date === today.date ? state.pending : null;

  if (over > 0) {
    const choice = pending
      ? { categoryId: NOTIFY_CATEGORY.overspend, data: { ...data, date: pending.date } }
      : { data };
    if (opts.private) {
      return {
        ...choice,
        channel: 'feedback',
        title: ar ? 'عدّيت مصروف النهاردة' : "You're over today's allowance",
        body: pending
          ? ar
            ? 'اختار الزيادة تتخصم منين: الشهر، الأسبوع، ولا الحلم.'
            : 'Choose where the overage comes from: the month, the week, or the dream.'
          : ar
            ? 'وقّف صرف، وافتح مصاري تشوف الزيادة هتتعوّض إزاي.'
            : 'Stop spending, and open Masari to see how it will be made up.',
      };
    }
    return {
      ...choice,
      channel: 'feedback',
      title: ar ? `عدّيت مصروف النهاردة بـ ${aed(over, lang)}` : `You're ${aed(over, lang)} over today`,
      body: pending
        ? ar
          ? `اختار الزيادة تتخصم منين. ${pendingLine(pending, lang)}`
          : `Choose where it comes from. ${pendingLine(pending, lang)}`
        : `${ar ? 'وقّف صرف النهاردة.' : 'Stop spending for today.'} ${spreadLine(opts.spread, tomorrowAllowance(state), lang)}`,
    };
  }

  if (opts.private) {
    return {
      data,
      channel: 'feedback',
      title: ar ? 'اتسجّل' : 'Logged',
      body: ar ? 'افتح مصاري تشوف فاضلك كام لآخر اليوم.' : 'Open Masari to see what is left for today.',
    };
  }

  if (left <= 0) {
    return {
      data,
      channel: 'feedback',
      title: ar ? 'خلّصت مصروف النهاردة بالظبط' : "Today's allowance is used up exactly",
      body: ar
        ? 'أي حاجة تانية النهاردة تبقى زيادة، وتتخصم من الأيام الجاية.'
        : 'Anything more today is over, and comes off the days ahead.',
    };
  }

  const share = today.allowance > 0 ? today.remaining / today.allowance : 0;
  const body =
    share >= 0.5
      ? ar
        ? 'ماشي مظبوط. كمّل كده.'
        : 'Right on track. Keep going.'
      : share >= 0.25
        ? ar
          ? 'لسه في السليم. خلّي بالك من الباقي.'
          : "Still fine. Mind what's left."
        : ar
          ? 'قرّبت تخلّصه. اللي جاي يبقى بحساب.'
          : 'Nearly used up. Go carefully from here.';
  return {
    data,
    channel: 'feedback',
    title: ar ? `فاضلك ${aed(left, lang)} لآخر اليوم` : `${aed(left, lang)} left for today`,
    body,
  };
}

// ---------------------------------------------------------------------------
// 3. Meal-time nudges
// ---------------------------------------------------------------------------

export interface MealNudgeOptions extends NotifyOptions {
  /** The meal has evidently been bought already — see `mealAlreadyBought`. */
  slotSpent?: boolean;
}

/**
 * A purchase logged in the run-up to a meal's time means the meal is bought,
 * or he is at the till right now. Either way, "lunch: 20" arriving ten minutes
 * after he logged lunch is the app not listening.
 */
export const MEAL_WINDOW_MINUTES = 90;

export function mealAlreadyBought(spendTimes: number[], at: Date): boolean {
  const to = at.getTime();
  const from = to - MEAL_WINDOW_MINUTES * 60_000;
  return spendTimes.some((t) => t >= from && t <= to);
}

/**
 * The slot's budget, at the slot's time, for any day.
 *
 * Three shapes: the plain budget; the budget cut down to what the day still
 * has, when earlier spending ate into it; and — when the day is already spent
 * or over — a different, firm line, because "lunch: 20" would then be a lie.
 */
export function mealNudgeForDay(
  day: MasroofDay,
  meals: MealBudget[],
  slot: MealSlot,
  lang: Lang,
  opts: MealNudgeOptions = {},
): NotificationContent | null {
  if (opts.slotSpent) return null;
  const meal = meals.find((m) => m.slot === slot);
  if (!meal || day.allowance <= 0) return null;

  const ar = lang === 'ar';
  const name = ar ? SLOT_AR[slot] : SLOT_EN[slot];
  const base = {
    categoryId: NOTIFY_CATEGORY.log,
    data: { type: 'meal', date: day.date, slot },
    channel: 'nudge' as const,
  };
  const over = whole(day.over);
  const left = whole(day.remaining);
  const spentOut = over > 0 || left <= 0;

  if (opts.private) {
    return {
      ...base,
      title: ar ? `وقت ${name}` : `Time for ${name.toLowerCase()}`,
      body: spentOut
        ? ar
          ? 'مصروف النهاردة خلص. افتح مصاري قبل ما تصرف.'
          : "Today's allowance is gone. Open Masari before you spend."
        : ar
          ? 'افتح مصاري تشوف ميزانيته.'
          : 'Open Masari to see its budget.',
    };
  }

  if (spentOut) {
    return {
      ...base,
      title: ar ? `${name}: مصروف النهاردة خلص` : `${name}: today's allowance is gone`,
      body:
        over > 0
          ? ar
            ? `انت معدّي بـ ${aed(over, lang)}. لو لازم تصرف، أقل حاجة — وسجّلها.`
            : `You're ${aed(over, lang)} over. If you must spend, keep it minimal — and log it.`
          : ar
            ? 'خلّصته بالظبط. أي صرف دلوقتي يبقى زيادة.'
            : 'You have used exactly all of it. Anything now is over.',
    };
  }

  // The same whole-number figure the morning brief printed for this slot, so
  // "11 for breakfast" at nine is not "Breakfast: 12" at half past.
  const shown = meals.filter((m) => m.budget > 0);
  const idx = shown.findIndex((m) => m.slot === slot);
  const budget = idx >= 0 ? (roundedShares(shown, day.allowance)[idx] ?? whole(meal.budget)) : whole(meal.budget);
  const squeezed = left < budget;
  const figure = squeezed ? left : budget;
  const single = shown.length === 1;

  let body: string;
  if (squeezed) {
    body = ar
      ? `ميزانيته ${num(budget)}، بس اللي فاضل في اليوم ${aed(left, lang)}.`
      : `Its budget was ${num(budget)}, but only ${aed(left, lang)} is left today.`;
  } else if (meal.optional) {
    body = ar ? 'اختياري. لو استغنيت عنه، يروحوا للحلم.' : 'Optional. Skip it and the money goes to the dream.';
  } else if (single) {
    body = ar ? 'ده مصروف النهاردة كله.' : "That is today's whole allowance.";
  } else {
    const leftLine = ar ? `فاضلك في اليوم كله ${aed(left, lang)}.` : `${aed(left, lang)} left for the whole day.`;
    body = slot === 'iftar' ? (ar ? `صيام مقبول. ${leftLine}` : leftLine) : leftLine;
  }

  return {
    ...base,
    title: ar ? `${name}: ${aed(figure, lang)}` : `${name}: ${aed(figure, lang)}`,
    body,
  };
}

/** Today's nudge for `slot`. Null when the slot is not part of today, or already bought. */
export function mealNudgeMessage(
  state: MasroofState,
  slot: MealSlot,
  lang: Lang,
  opts: MealNudgeOptions = {},
): NotificationContent | null {
  if (state.health === 'unset') return null;
  return mealNudgeForDay(state.today, state.meals, slot, lang, opts);
}

// ---------------------------------------------------------------------------
// 4. Evening close
// ---------------------------------------------------------------------------

function closingTitle(saved: number, date: string, lang: Lang): string {
  const x = aed(saved, lang);
  const pick = dayNumber(date) % 3;
  if (lang === 'ar') {
    return pick === 0 ? `جدع — وفّرت ${x} النهاردة` : pick === 1 ? `يوم نضيف: وفّرت ${x}` : `قفلت اليوم وموفّر ${x}`;
  }
  return pick === 0 ? `Well done — ${x} saved today` : pick === 1 ? `Clean day: ${x} saved` : `Day closed with ${x} to spare`;
}

/** Where today's saving is headed, as words. */
function destinationLine(sweep: { saved: number; toDebt: number; toGoal: number }, lang: Lang): string {
  const ar = lang === 'ar';
  const debt = whole(sweep.toDebt);
  const goal = whole(sweep.toGoal);
  if (debt > 0 && goal > 0) {
    return ar ? `${num(debt)} للكارت الأول و${num(goal)} للحلم.` : `${num(debt)} to the card first and ${num(goal)} to the dream.`;
  }
  if (debt > 0) {
    return ar
      ? 'رايحين للكارت الأول — دينه يخلص، وبعدها كله للحلم.'
      : 'It goes to the card first — clear that, then everything goes to the dream.';
  }
  return ar ? 'لو قفلت على كده، رايحين للحلم.' : 'If the day ends like this, it goes to the dream.';
}

/**
 * The evening close: what was saved and where it is going, or what was
 * exceeded and what that does to tomorrow.
 *
 * It is sent while the day is still open, so a saving is phrased as where the
 * money is HEADED, not where it went — at nine in the evening dinner may not
 * have been bought yet, and a notification that banked the money early would
 * be contradicted by the next one.
 */
export function eveningCloseMessage(
  state: MasroofState,
  lang: Lang,
  opts: EveningOptions = {},
): NotificationContent | null {
  if (state.health === 'unset') return null;
  const ar = lang === 'ar';
  const { today } = state;
  const over = whole(today.over);
  const left = whole(today.remaining);
  const data = { type: 'evening', date: today.date };
  const pending = state.pending;
  const days = opts.goal?.todayDays ?? 0;
  const moved = ar ? dreamMoveAr(days) : dreamMoveEn(days);

  if (over > 0 || pending) {
    const choice = pending
      ? { categoryId: NOTIFY_CATEGORY.overspend, data: { ...data, date: pending.date } }
      : { data };
    const title =
      over > 0
        ? opts.private
          ? ar
            ? 'النهاردة قفل بزيادة'
            : 'Today closed over'
          : ar
            ? `النهاردة قفل بزيادة ${aed(over, lang)}`
            : `Today closed ${aed(over, lang)} over`
        : ar
          ? 'لسه في تجاوز مستني قرارك'
          : 'An overspend is waiting for your decision';

    if (opts.private) {
      return {
        ...choice,
        channel: 'warning',
        title,
        body: pending
          ? ar
            ? 'اختار الزيادة تتخصم منين: الشهر، الأسبوع، ولا الحلم.'
            : 'Choose where the overage comes from: the month, the week, or the dream.'
          : ar
            ? 'افتح مصاري تشوف هتتعوّض إزاي.'
            : 'Open Masari to see how it will be made up.',
      };
    }

    let body: string;
    if (pending) {
      body = ar
        ? `لسه ماخترتش الزيادة تتخصم منين. ${pendingLine(pending, lang)}`
        : `You haven't chosen where it comes from. ${pendingLine(pending, lang)}`;
    } else {
      body = spreadLine(opts.spread, tomorrowAllowance(state), lang);
      if (days < 0 && moved) body += ar ? ` الحلم اتأخر ${moved}.` : ` The dream slipped ${moved}.`;
    }
    return { ...choice, channel: 'warning', title, body };
  }

  const base = { categoryId: NOTIFY_CATEGORY.log, data, channel: 'brief' as const };
  const sweep = sweepOfToday(state, opts.card);

  if (whole(today.spent) <= 0) {
    // Either a genuinely free day or a day he forgot to log. One message has
    // to serve both, so it names the reward AND asks.
    if (opts.private) {
      return {
        ...base,
        title: ar ? 'مسجّلتش ولا مصروف النهاردة' : 'Nothing logged today',
        body: ar ? 'لو صرفت حاجة، سجّلها دلوقتي.' : 'If you spent anything, log it now.',
      };
    }
    const where =
      whole(sweep.toDebt) > 0 && whole(sweep.toGoal) <= 0
        ? ar
          ? 'يسدّوا في الكارت'
          : 'goes to the card'
        : ar
          ? 'يروحوا للحلم'
          : 'goes to the dream';
    return {
      ...base,
      title: ar ? 'مسجّلتش ولا مصروف النهاردة' : 'Nothing logged today',
      body: ar
        ? `لو فعلاً مصرفتش، الـ${num(today.allowance)} كلهم ${where}. لو صرفت، سجّل دلوقتي.`
        : `If you really spent nothing, all ${num(today.allowance)} ${where}. If you did, log it now.`,
    };
  }

  if (left <= 0) {
    return {
      ...base,
      title: ar ? 'قفلت على الرقم بالظبط' : 'Closed exactly on the figure',
      body: ar ? 'لا زيادة ولا نقص. كده تمام.' : 'Not over, not under. That works.',
    };
  }

  if (opts.private) {
    return {
      ...base,
      title: ar ? 'يوم نضيف' : 'A clean day',
      body: ar
        ? 'قفلت تحت مصروفك. افتح مصاري تشوف وفّرت كام ورايحين فين.'
        : 'You closed under your allowance. Open Masari to see what was saved and where it goes.',
    };
  }

  let body = destinationLine(sweep, lang);
  // Only when the money actually reaches the dream: a saving that goes to the
  // card first has not moved it yet, and saying it had would be a kind lie.
  if (days > 0 && moved && whole(sweep.toGoal) > 0) {
    body += ar ? ` الحلم قرّب ${moved}.` : ` The dream moved ${moved} closer.`;
  }
  return { ...base, title: closingTitle(left, today.date, lang), body };
}

/**
 * The evening prompt for a day scheduled AHEAD. Nothing can be known yet about
 * a day that has not been lived, so it asks rather than reports; opening the
 * app that day replaces it with the real close.
 */
export function eveningCheckInMessage(date: string, lang: Lang): NotificationContent {
  return {
    categoryId: NOTIFY_CATEGORY.log,
    data: { type: 'evening', date },
    channel: 'brief',
    title: lang === 'ar' ? 'قفّل يومك' : 'Close out your day',
    body:
      lang === 'ar'
        ? 'سجّل اللي صرفته النهاردة، وشوف اليوم قفل على إيه.'
        : 'Log what you spent today and see how the day ended.',
  };
}

// ---------------------------------------------------------------------------
// 5. Weekly cash
// ---------------------------------------------------------------------------

export interface CashOptions extends NotifyOptions {
  /**
   * For a cash day scheduled ahead: the figure depends on a week that has not
   * started, so announce the day without one.
   */
  noFigure?: boolean;
}

/** "اسحب X كاش — ده مصروف الأسبوع". Null when the wallet already holds the week. */
export function weeklyCashMessage(card: CardPlanState, lang: Lang, opts: CashOptions = {}): NotificationContent | null {
  const ar = lang === 'ar';
  const base = { data: { type: 'cash', date: card.nextCashDay }, channel: 'brief' as const };

  if (opts.noFigure || opts.private) {
    if (!opts.noFigure && whole(card.withdrawNow) <= 0) return null;
    return {
      ...base,
      title: ar ? 'معاد سحب كاش الأسبوع' : "Time for the week's cash",
      body: ar ? 'افتح مصاري تشوف تسحب كام.' : 'Open Masari to see how much to withdraw.',
    };
  }

  if (whole(card.withdrawNow) <= 0) return null;
  const inHand = whole(card.cashInHand);
  return {
    ...base,
    title: ar ? `اسحب ${aed(card.withdrawNow, lang)} كاش` : `Withdraw ${aed(card.withdrawNow, lang)} cash`,
    body:
      inHand > 0
        ? ar
          ? `مع الـ${num(inHand)} اللي في المحفظة يبقى ده مصروف الأسبوع. اصرف كاش، والكارت للطوارئ بس.`
          : `With the ${num(inHand)} already in your wallet, that is the week's allowance. Spend cash; the card is for emergencies.`
        : ar
          ? 'ده مصروف الأسبوع. اصرف من المحفظة، والكارت للطوارئ بس.'
          : "That is the week's allowance. Spend from the wallet; the card is for emergencies.",
  };
}

// ---------------------------------------------------------------------------
// 6. Card cap
// ---------------------------------------------------------------------------

export type CapThreshold = 70 | 90 | 100;

/**
 * The de-duplication key for one threshold in one cycle.
 *
 * Each of 70 / 90 / 100 is said once per cycle. Without this, every card
 * purchase after 70% would repeat the 70% warning, and the warning would stop
 * meaning anything by the third coffee. `cycle` is the cycle's first day
 * (`MasroofState.cycleStart`) or any other string unique to it.
 */
export function capThresholdKey(cycle: string, threshold: CapThreshold): string {
  return `cap:${cycle}:${threshold}`;
}

/**
 * The threshold a purchase just crossed, given the standing before and after
 * (`capWarning()` of each). Null when it moved within a band, or down.
 */
export function capThresholdCrossed(
  before: CapThreshold | null,
  after: CapThreshold | null,
): CapThreshold | null {
  if (after == null) return null;
  return before == null || after > before ? after : null;
}

/** Every threshold at or below `reached` — all of them are spoken for once it fires. */
export function capThresholdsUpTo(reached: CapThreshold): CapThreshold[] {
  return ([70, 90, 100] as const).filter((t) => t <= reached);
}

/** The cap warning at 70, 90 or 100%. The last is the firm one. */
export function cardCapMessage(
  card: CardPlanState,
  threshold: CapThreshold,
  lang: Lang,
  opts: NotifyOptions = {},
): NotificationContent | null {
  if (whole(card.used) <= 0) return null;
  // No cap yet (too little history to measure one) is not a cap of zero: a
  // new user's first coffee on the card must not read as "over the cap".
  if (card.capSource === 'none') return null;
  const ar = lang === 'ar';
  const base = { data: { type: 'cap', threshold }, channel: 'warning' as const };

  if (opts.private) {
    return threshold === 100
      ? {
          ...base,
          title: ar ? 'عدّيت سقف الكارت' : "You're over the card cap",
          body: ar ? 'شيل الكارت من إيدك، وافتح مصاري.' : 'Put the card away, and open Masari.',
        }
      : {
          ...base,
          title: ar ? 'الكارت قرّب من سقفه' : 'The card is nearing its cap',
          body: ar ? 'افتح مصاري تشوف وصلت لفين — وكمّل كاش.' : 'Open Masari to see where you stand — and switch to cash.',
        };
  }

  const used = aed(card.used, lang);
  const cap = aed(card.cap, lang);

  if (threshold === 100) {
    if (whole(card.cap) <= 0) {
      // A cap of zero is a decision: the card is for emergencies only.
      return {
        ...base,
        title: ar ? 'الكارت للطوارئ بس' : 'The card is for emergencies only',
        body: ar
          ? `اتصرف منه ${used} الشهر ده. لو مش طارئ، ارجع للكاش.`
          : `${used} has gone on it this cycle. If it wasn't an emergency, go back to cash.`,
      };
    }
    return {
      ...base,
      title: ar ? 'عدّيت سقف الكارت' : "You're over the card cap",
      body: ar
        ? `السقف ${cap} وصرفت ${used}. شيل الكارت من إيدك لآخر الشهر — أي دفعة بيه هتتسحب من راتبك الجاي.`
        : `Cap ${cap}, spent ${used}. Put the card away until payday — every tap now comes out of next month's salary.`,
    };
  }

  if (threshold === 90) {
    return {
      ...base,
      title: ar ? 'الكارت على آخره — 90%' : 'Card nearly at its cap — 90%',
      body: ar
        ? `فاضل ${aed(card.cap - card.used, lang)} بس تحت السقف. من هنا كاش وبس.`
        : `Only ${aed(card.cap - card.used, lang)} left under the cap. Cash only from here.`,
    };
  }

  return {
    ...base,
    title: ar ? 'الكارت وصل 70% من سقفه' : 'Card at 70% of its cap',
    body: ar ? `صرفت ${used} من ${cap}. كمّل الشهر كاش.` : `${used} of ${cap} used. Finish the month in cash.`,
  };
}

// ---------------------------------------------------------------------------
// 7. Statement auto-debit
// ---------------------------------------------------------------------------

export interface AutoDebitOptions extends NotifyOptions {
  /** How many days ahead the warning starts. */
  leadDays?: number;
}

export const AUTO_DEBIT_LEAD_DAYS = 3;

/**
 * N days before the bank takes the statement. Covered, it is a calm heads-up;
 * not covered, it leads with the shortfall — that is the number he has to act
 * on, and it is the one that fits on a lock screen.
 */
export function autoDebitMessage(
  card: CardPlanState,
  lang: Lang,
  opts: AutoDebitOptions = {},
): NotificationContent | null {
  const d = card.autoDebit;
  const lead = Math.max(0, whole(opts.leadDays ?? AUTO_DEBIT_LEAD_DAYS));
  if (whole(d.amount) <= 0 || d.daysAway < 0 || d.daysAway > lead) return null;

  const ar = lang === 'ar';
  const priv = opts.private === true;
  const when = ar ? whenAr(d.daysAway, priv) : whenEn(d.daysAway, priv);
  const base = { data: { type: 'auto-debit', date: d.date }, channel: 'warning' as const };
  const short = !d.covered && whole(d.shortBy) > 0;

  if (priv) {
    return {
      ...base,
      title: ar ? `كشف الكارت هيتسحب ${when}` : `The card statement debits ${when}`,
      body: short
        ? ar
          ? 'الرصيد مش مكفّي. افتح مصاري تشوف ناقص كام.'
          : "The balance won't cover it. Open Masari to see the gap."
        : ar
          ? 'رصيد البنك مغطّيه.'
          : 'Your bank balance covers it.',
    };
  }

  if (short) {
    return {
      ...base,
      title: ar
        ? `الكشف هيتسحب ${when} وناقصك ${aed(d.shortBy, lang)}`
        : `Statement debits ${when} — you're ${aed(d.shortBy, lang)} short`,
      body: ar
        ? `البنك هيسحب ${aed(d.amount, lang)} والرصيد مش مكفّي. دبّر الفرق قبلها.`
        : `The bank will take ${aed(d.amount, lang)} and the balance won't cover it. Find the difference before then.`,
    };
  }

  return {
    ...base,
    title: ar ? `الكشف هيتسحب ${when}: ${aed(d.amount, lang)}` : `Statement debits ${when}: ${aed(d.amount, lang)}`,
    body: ar ? 'رصيد البنك مغطّيه. سيبه مكانه لحد ما يتسحب.' : 'Your bank balance covers it. Leave it there until it goes.',
  };
}

// ---------------------------------------------------------------------------
// 8. Payday
// ---------------------------------------------------------------------------

/**
 * Payday: the new cycle's plan. `state` is the NEW cycle's state; pass null
 * when it cannot be computed yet and the message falls back to an invitation.
 *
 * It never says the salary has arrived. The app knows the date, not the bank.
 */
export function paydayMessage(state: MasroofState | null, lang: Lang, opts: NotifyOptions = {}): NotificationContent {
  const ar = lang === 'ar';
  const base = {
    data: { type: 'payday', date: state?.cycleStart ?? null },
    channel: 'brief' as const,
    title: ar ? 'يوم الراتب — شهر جديد' : 'Payday — a new month',
  };
  if (!state || state.health === 'unset' || opts.private) {
    return {
      ...base,
      body: ar ? 'افتح مصاري تشوف خطة الشهر ومصروفك اليومي.' : "Open Masari for the month's plan and your daily allowance.",
    };
  }

  const plan = ar
    ? `يوم الشغل ${aed(state.baseDaily, lang)}، وخطة الشهر ${aed(state.plannedRemaining, lang)} على ${daysAr(state.daysLeft)}.`
    : `A work day is ${aed(state.baseDaily, lang)}; the month's plan is ${aed(state.plannedRemaining, lang)} over ${daysEn(state.daysLeft)}.`;
  const close =
    state.health === 'short'
      ? ar
        ? `الشهر ناقص ${aed(state.shortBy, lang)} حتى على الحد الأدنى — راجع الالتزامات.`
        : `The month is ${aed(state.shortBy, lang)} short even at the minimum — review the commitments.`
      : state.health === 'tight'
        ? ar
          ? 'الشهر مشدود — كل يوم بحسابه.'
          : 'A tight month — every day counts.'
        : ar
          ? 'التزم بيها، واللي يفضل كله للحلم.'
          : 'Hold to it, and whatever is left goes to the dream.';
  return { ...base, body: `${plan} ${close}` };
}

// ---------------------------------------------------------------------------
// 9. Log nudges
// ---------------------------------------------------------------------------

/** How many wordings each nudge pool has. */
export const NUDGE_VARIANTS = 5;

/**
 * Which wording a nudge uses at `at` — a function of the date and the hour,
 * never of chance, so the schedule is reproducible and testable.
 *
 * Two nudges 1–4 hours apart on the same day never share a wording (the gap
 * is never a multiple of five), which covers every cadence the settings
 * offer; and the same hour moves on by two wordings each day, so the 9:00
 * nudge does not read the same every morning. Gaps of exactly five hours can
 * repeat — at that distance nobody notices.
 */
export function nudgeVariant(at: Date, count: number = NUDGE_VARIANTS): number {
  const n = Math.max(1, Math.floor(count));
  return (((dayNumber(ymd(at)) * 2 + at.getHours()) % n) + n) % n;
}

type Line = [title: string, body: string];

/**
 * "Did you spend anything?" — the reminder everything else rests on, and the
 * one most at risk of becoming wallpaper. So the wording rotates, each version
 * carries the remaining figure where it can, and when he is over the tone
 * changes with it. `state` may be null (a day scheduled ahead, or no engine):
 * the figure-free pool is used.
 */
export interface LogNudgeOptions extends NotifyOptions {
  /** The day's kind, when `state` is null (a day scheduled ahead). */
  kind?: DayKind;
}

/** The pool entry that asks about a coffee — wrong to send someone fasting. */
const COFFEE_LINE = 3;

export function logNudgeMessage(
  state: MasroofState | null,
  at: Date,
  lang: Lang,
  opts: LogNudgeOptions = {},
): NotificationContent {
  const ar = lang === 'ar';
  const v = nudgeVariant(at);
  const fasting = (opts.kind ?? state?.today.kind) === 'fast';
  const base = {
    categoryId: NOTIFY_CATEGORY.log,
    data: { type: 'log', date: ymd(at), tap: 'quick-add' },
    channel: 'nudge' as const,
  };
  /** `onFast` replaces the coffee line on a fasting day. */
  const pick = (pool: Line[], onFast?: Line): NotificationContent => {
    const i = v % pool.length;
    const line = (fasting && onFast && i === COFFEE_LINE ? onFast : pool[i]) ?? pool[0] ?? ['', ''];
    return { ...base, title: line[0], body: line[1] };
  };
  const fastPlain: Line = ar
    ? ['صايم النهاردة', 'لو اشتريت حاجة للفطار أو السحور، سجّلها دلوقتي.']
    : ['Fasting today', 'If you buy anything for iftar or suhoor, log it straight away.'];

  const plain: Line[] = ar
    ? [
        ['صرفت حاجة؟', 'سجّلها دلوقتي وهي في دماغك.'],
        ['اشتريت حاجة من شوية؟', 'ثواني وتسجّلها في مصاري.'],
        ['حساب النهاردة مظبوط؟', 'لو في حاجة اتدفعت ومتسجّلتش، دلوقتي وقتها.'],
        ['قهوة؟ ميّه؟ حاجة صغيرة؟', 'الصغير بيتنسي أول. سجّله.'],
        ['دقيقة لمصاري', 'سجّل اللي صرفته وشوف فاضلك كام.'],
      ]
    : [
        ['Spent anything?', 'Log it now while you remember.'],
        ['Bought something just now?', 'It takes seconds to log.'],
        ["Is today's tally right?", 'If something was paid and not logged, now is the time.'],
        ['A coffee? Water? Something small?', 'Small things are forgotten first. Log it.'],
        ['A minute for Masari', "Log what you spent and see what's left."],
      ];

  if (!state || state.health === 'unset' || opts.private) return pick(plain, fastPlain);

  const over = whole(state.today.over);
  if (over > 0) {
    const o = aed(over, lang);
    return pick(
      ar
        ? [
            [`انت معدّي بـ ${o} النهاردة`, 'لو صرفت حاجة تانية سجّلها — الحساب الصح أهم من الرقم الحلو.'],
            ['صرفت تاني؟', `سجّل بأمانة. الزيادة لحد دلوقتي ${o}.`],
            [`الزيادة واقفة عند ${o}`, 'خلّيها كده. ولو اتحرّكت، سجّلها.'],
            ['مصروف النهاردة خلص', `معدّي بـ ${o}. أي صرف جديد يتسجّل على طول.`],
            [`${o} فوق مصروف النهاردة`, 'مش هنخبّي الرقم. لو زاد، سجّله.'],
          ]
        : [
            [`You're ${o} over today`, 'If you spend again, log it — a true tally beats a flattering one.'],
            ['Spent again?', `Log it honestly. The overage so far is ${o}.`],
            [`The overage stands at ${o}`, 'Keep it there. If it moves, log it.'],
            ["Today's allowance is gone", `${o} over. Anything new gets logged straight away.`],
            [`${o} above today's allowance`, "We don't hide the number. If it grows, log it."],
          ],
    );
  }

  const x = aed(state.today.remaining, lang);
  if (whole(state.today.spent) <= 0 && at.getHours() >= 13 && v === 0) {
    // Past midday with nothing logged: more likely forgotten than unspent.
    // One turn in five says so (worded differently on alternate days); the
    // rest stay ordinary, so an afternoon of genuinely not spending is not
    // told the same thing every hour.
    if (dayNumber(ymd(at)) % 2 === 0) {
      return {
        ...base,
        title: ar ? 'ولا مصروف اتسجّل النهاردة' : 'Nothing logged yet today',
        body: ar
          ? `يوم من غير صرف؟ جدع. لو لأ، سجّل دلوقتي — فاضلك ${x}.`
          : `A day without spending? Well done. If not, log it now — ${x} left.`,
      };
    }
    return {
      ...base,
      title: ar ? 'النهاردة لسه فاضي' : 'Today is still blank',
      body: ar
        ? `مفيش ولا مصروف متسجّل. لو صرفت، دلوقتي وقتها — فاضلك ${x}.`
        : `Nothing logged so far. If you spent, now is the time — ${x} left.`,
    };
  }

  return pick(
    ar
      ? [
          [`فاضلك ${x} النهاردة`, 'صرفت حاجة؟ سجّلها دلوقتي وهي في دماغك.'],
          ['اشتريت حاجة من شوية؟', `ثواني وتسجّلها. فاضلك ${x} لآخر اليوم.`],
          [`${x} لسه معاك النهاردة`, 'لو في حاجة اتدفعت ومتسجّلتش، دلوقتي وقتها.'],
          ['حساب النهاردة مظبوط؟', `آخر رقم عندي: فاضلك ${x}. لو صرفت، قولّي.`],
          ['قهوة؟ ميّه؟ حاجة صغيرة؟', `الصغير بيتنسي أول. سجّله — فاضلك ${x}.`],
        ]
      : [
          [`${x} left today`, 'Spent anything? Log it now while you remember.'],
          ['Bought something just now?', `It takes seconds to log. ${x} left for today.`],
          [`${x} still yours today`, 'If something was paid and not logged, now is the time.'],
          ["Is today's tally right?", `Last I have: ${x} left. If you spent, tell me.`],
          ['A coffee? Water? Something small?', `Small things are forgotten first. Log it — ${x} left.`],
        ],
    ar
      ? ['صايم النهاردة', `اللي هتشتريه للفطار سجّله على طول — فاضلك ${x}.`]
      : ['Fasting today', `Log what you buy for iftar straight away — ${x} left.`],
  );
}

// ---------------------------------------------------------------------------
// 10. The dream
// ---------------------------------------------------------------------------

/**
 * A line when the dream's standing FLIPS — ahead, behind, back on plan, or out
 * of reach. Null when nothing changed, on the first observation (`previous`
 * null: there is nothing to compare with), and for the one flip not worth a
 * notification: slipping from ahead to merely on plan.
 */
export function dreamMessage(
  previous: GoalIndicators['status'] | null,
  goal: GoalIndicators,
  lang: Lang,
  opts: NotifyOptions = {},
): NotificationContent | null {
  const now = goal.status;
  if (previous == null || previous === now || now === 'unset' || previous === 'unset') return null;
  if (previous === 'ahead' && now === 'on-track') return null;

  const ar = lang === 'ar';
  const priv = opts.private === true;
  const m = (n: number): string => (goal.currency === 'EGP' ? formatEgp(Math.abs(n), lang) : formatMoney(Math.abs(n), lang));
  const data = { type: 'dream', status: now };
  const open = ar ? 'افتح مصاري تشوف الأرقام.' : 'Open Masari to see the figures.';
  const days = whole(goal.daysAhead);

  if (now === 'ahead') {
    return {
      data,
      channel: 'brief',
      title:
        priv || days <= 0
          ? ar
            ? 'الحلم سابق خطته 🎯'
            : 'The dream is ahead of plan 🎯'
          : ar
            ? `الحلم سابق خطته بـ ${daysAr(days)} 🎯`
            : `The dream is ${daysEn(days)} ahead of plan 🎯`,
      body: priv
        ? ar
          ? `ده شغلك انت. ${open}`
          : `That's your doing. ${open}`
        : ar
          ? `بالمعدل ده هتوصل ${m(goal.projected)} من ${m(goal.target)}. ده شغلك انت — كمّل.`
          : `At this pace you land on ${m(goal.projected)} of ${m(goal.target)}. That's your doing — keep going.`,
    };
  }

  if (now === 'on-track') {
    // Reached only from behind or unreachable: a recovery.
    return {
      data,
      channel: 'brief',
      title: ar ? 'رجعت على الخطة' : 'Back on plan',
      body: ar ? 'الحلم ماشي في معاده تاني. جدع.' : 'The dream is on schedule again. Well done.',
    };
  }

  if (now === 'behind') {
    if (previous === 'unreachable') {
      return {
        data,
        channel: 'brief',
        title: ar ? 'الحلم رجع يتلحق' : 'The dream is back within reach',
        body: ar ? 'لسه متأخر عن الخطة، بس بقى ممكن. كمّل.' : 'Still behind plan, but possible again. Keep going.',
      };
    }
    return {
      data,
      channel: 'warning',
      title:
        priv || days >= 0
          ? ar
            ? 'الحلم اتأخر عن خطته'
            : 'The dream has fallen behind plan'
          : ar
            ? `الحلم اتأخر عن خطته ${daysAr(days)}`
            : `The dream is ${daysEn(days)} behind plan`,
      body: priv
        ? ar
          ? 'كل يوم تقفله تحت مصروفك بيرجّعه. افتح مصاري تشوف الفرق.'
          : 'Every day closed under your allowance wins it back. Open Masari to see the gap.'
        : ar
          ? `ناقص ${m(goal.moneyAhead)} عن الخطة. كل يوم تقفله تحت مصروفك بيرجّعه.`
          : `${m(goal.moneyAhead)} short of plan. Every day closed under your allowance wins it back.`,
    };
  }

  // unreachable — said once, honestly, with the figure that IS reachable.
  return {
    data,
    channel: 'warning',
    title: ar ? 'بالمعدل ده الحلم مش هيتلحق في معاده' : "At this pace the dream won't land on time",
    body: priv
      ? ar
        ? 'نشدّ شوية، أو نعدّل المعاد — القرار ليك. افتح مصاري تشوف الواقعي.'
        : 'Tighten up, or move the date — your call. Open Masari for the honest figure.'
      : ar
        ? `الواقعي دلوقتي ${m(goal.projected)} من ${m(goal.target)}. نشدّ شوية، أو نعدّل المعاد — القرار ليك.`
        : `The honest figure is ${m(goal.projected)} of ${m(goal.target)}. Tighten up, or move the date — your call.`,
  };
}

/** A status announced within this many days is not announced again. */
export const DREAM_REPEAT_DAYS = 7;

/**
 * Whether a dream flip should be ANNOUNCED, given when each status was last
 * announced (`lastSaid`: status → 'YYYY-MM-DD').
 *
 * The status follows money within a 1% band, so a run of purchases can walk
 * it across a line and back several times in a day. Saying "ahead!" three
 * times by Thursday would empty the word. Each status is announced at most
 * once a week; `dreamMessage` still decides whether the flip is worth words.
 */
export function dreamFlipDue(
  previous: GoalIndicators['status'] | null,
  now: GoalIndicators['status'],
  lastSaid: Partial<Record<GoalIndicators['status'], string>>,
  today: string,
): boolean {
  if (previous == null || previous === now) return false;
  const said = lastSaid[now];
  if (said == null) return true;
  return said <= addDays(today, -DREAM_REPEAT_DAYS);
}

/** Sent once if the app has not been opened for the whole scheduling horizon. */
export function comeBackMessage(lang: Lang): NotificationContent {
  return {
    data: { type: 'come-back' },
    channel: 'nudge',
    title: lang === 'ar' ? 'بقالك أسبوع مافتحتش مصاري' : 'A week without Masari',
    body:
      lang === 'ar'
        ? 'الأرقام واقفة عند آخر مرة. افتح، سجّل اللي فات، وكمّل.'
        : 'The numbers stopped where you left them. Open it, log what you missed, and carry on.',
  };
}

// ---------------------------------------------------------------------------
// Decisions: a new purchase, a tapped button
// ---------------------------------------------------------------------------

/**
 * The purchase that was just recorded, if the change from `prev` to `next` is
 * exactly that: ONE new discretionary expense at the head of the list, stamped
 * within the last few seconds.
 *
 * Everything else that changes `ledger.tx` must stay silent — hydration from
 * disk, a restore, a cloud pull, a bulk import, a deletion, a backdated entry —
 * or opening the app on a new phone would greet him with forty notifications
 * about last month's lunches.
 */
export function newHeadSpend(
  prev: readonly Tx[],
  next: readonly Tx[],
  nowMs: number,
  windowMs = 15_000,
): Tx | null {
  if (next.length !== prev.length + 1) return null;
  const head = next[0];
  if (!head) return null;
  // The rest of the list must be the old list, untouched: same first and last.
  if (prev.length > 0) {
    if (next[1]?.id !== prev[0]?.id) return null;
    if (next[next.length - 1]?.id !== prev[prev.length - 1]?.id) return null;
  }
  if (prev.some((x) => x.id === head.id)) return null;
  if (!isDiscretionary(head)) return null;
  if (!Number.isFinite(head.ts) || Math.abs(nowMs - head.ts) > windowMs) return null;
  return head;
}

export type NotificationIntent =
  | { type: 'set-kind'; date: string; kind: DayKind }
  | { type: 'overspend-choice'; date: string; choice: OverspendChoice }
  | { type: 'quick-add' }
  | { type: 'open' };

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What a tapped notification, or one of its buttons, asks the app to do.
 *
 * `today` guards the kind buttons: a morning brief left in the tray since
 * yesterday must not, when tapped today, re-label a day it was never about.
 * An overspend choice is different — it belongs to the date it names, so it
 * is honoured whenever it arrives.
 */
export function parseNotificationAction(
  actionId: string,
  data: Record<string, unknown> | null | undefined,
  today: string,
): NotificationIntent {
  const date = typeof data?.date === 'string' && YMD.test(data.date) ? data.date : null;

  const kind: DayKind | null =
    actionId === NOTIFY_ACTION.kindFast
      ? 'fast'
      : actionId === NOTIFY_ACTION.kindWork
        ? 'work'
        : actionId === NOTIFY_ACTION.kindOuting
          ? 'outing'
          : null;
  if (kind) return date === today ? { type: 'set-kind', date, kind } : { type: 'open' };

  const choice: OverspendChoice | null =
    actionId === NOTIFY_ACTION.spreadMonth
      ? 'month'
      : actionId === NOTIFY_ACTION.spreadWeek
        ? 'week'
        : actionId === NOTIFY_ACTION.spreadGoal
          ? 'goal'
          : null;
  if (choice) return date ? { type: 'overspend-choice', date, choice } : { type: 'open' };

  if (actionId === NOTIFY_ACTION.log) return { type: 'quick-add' };

  // The notification body itself was tapped.
  return data?.tap === 'quick-add' ? { type: 'quick-add' } : { type: 'open' };
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

/** The reminder settings the plan reads. `Reminders` in the store satisfies it. */
export interface NotifyReminders {
  morning: boolean;
  morningHour: number;
  evening: boolean;
  eveningHour: number;
  commitments: boolean;
  logSpending?: boolean;
  logEveryHours?: number;
  logFromHour?: number;
  logToHour?: number;
  meals?: boolean;
  /** 'HH:MM', 24-hour. */
  breakfastAt?: string;
  lunchAt?: string;
  dinnerAt?: string;
  iftarAt?: string;
  suhoorAt?: string;
  outingAt?: string;
  weeklyCash?: boolean;
  cardWarnings?: boolean;
  autoDebitLeadDays?: number;
  afterSpend?: boolean;
  payday?: boolean;
  dream?: boolean;
}

/**
 * Default meal times.
 *
 * Iftar and suhoor are CLOCK TIMES THE USER SETS, not prayer times. Maghrib in
 * Dubai moves by almost two hours across the year and Fajr by nearly as much;
 * computing them properly needs a location and an astronomical method, and a
 * finance app that guessed would be wrong in a way that matters to the person
 * fasting. These defaults are placeholders he adjusts in settings.
 */
export const MEAL_TIME_DEFAULTS = {
  breakfastAt: '08:30',
  lunchAt: '13:00',
  dinnerAt: '20:00',
  iftarAt: '18:00',
  suhoorAt: '04:00',
  outingAt: '17:00',
} as const;

export type MealTimeKey = keyof typeof MEAL_TIME_DEFAULTS;

/** Which configured time each slot is nudged at. */
export const SLOT_TIME_KEY: Record<MealSlot, MealTimeKey> = {
  breakfast: 'breakfastAt',
  lunch: 'lunchAt',
  dinner: 'dinnerAt',
  iftar: 'iftarAt',
  suhoor: 'suhoorAt',
  groceries: 'lunchAt',
  meals: 'lunchAt',
  outing: 'outingAt',
};

/** 'HH:MM' → hour and minute; null when it is not a time. */
export function parseClock(s: string | null | undefined): { hour: number; minute: number } | null {
  const m = typeof s === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(s.trim()) : null;
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 ? { hour, minute } : null;
}

/** `clock` moved by `minutes`, wrapping at midnight, as 'HH:MM'. */
export function shiftClock(clock: string, minutes: number): string {
  const c = parseClock(clock) ?? { hour: 0, minute: 0 };
  const total = (((c.hour * 60 + c.minute + minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function at(date: string, hour: number, minute = 0): Date {
  const d = fromYmd(date);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour, minute, 0, 0);
}

/**
 * HOW FAR AHEAD, AND HOW MANY
 *
 * Local notifications are scheduled with their text already written; nothing
 * runs at fire time. So each day ahead gets its OWN notifications, carrying
 * that day's figures from the engine's forecast (its kind, its allowance, its
 * meal split), and the whole set is rebuilt whenever the ledger changes or the
 * app comes to the foreground.
 *
 *  - Days 0–1 (today, tomorrow): everything — morning, meals, evening, log
 *    nudges.
 *  - Days 2–6: the morning brief and one evening prompt.
 *  - Day 7: a single "come back" line. If he has not opened the app in a week
 *    the schedule has run dry, and it should say so rather than go silent.
 *
 * The budget is `NOTIFY_MAX_PENDING`. iOS keeps only the 64 soonest pending
 * local notifications and silently drops the rest; Android allows far more
 * alarms per app (hundreds), but some vendors' battery managers get hostile
 * well before that. Forty leaves room on both, and when a day is unusually
 * busy the plan drops the least valuable entries (far-off log nudges first),
 * never a warning.
 */
export const NOTIFY_HORIZON_DAYS = 7;
export const NOTIFY_DETAIL_DAYS = 2;
export const NOTIFY_MAX_PENDING = 40;

/** How long before the day's first meal nudge the morning brief must land. */
const MORNING_LEAD_MINUTES = 15;

/** A log nudge this close to a richer notification, or to a logged purchase, is noise. */
const NUDGE_CLEARANCE_MINUTES = 30;
const NUDGE_AFTER_LOG_MINUTES = 60;
/** Tomorrow gets a few figure-free nudges, not the full cadence. */
const NUDGES_TOMORROW = 3;

export interface PlannedNotification {
  /** Stable and unique, so scheduling the same plan twice replaces rather than duplicates. */
  id: string;
  at: Date;
  content: NotificationContent;
  /** Higher survives when the budget is tight. */
  priority: number;
}

export interface NotifyPlanInput {
  now: Date;
  lang: Lang;
  private: boolean;
  reminders: NotifyReminders;
  /**
   * The allowance engine's output. Null (or `unset`) when there is no
   * allowance to speak of; the plan then covers only what does not need one —
   * commitments, the auto-debit — and the caller keeps its older daily brief.
   */
  state: MasroofState | null;
  card: CardPlanState | null;
  goal: GoalIndicators | null;
  settings: MasroofSettings;
  commits: Commitment[];
  /** Timestamps of today's discretionary purchases. */
  spendTimes: number[];
  /** The engine run at the next payday, when that falls inside the horizon. */
  nextCycle?: MasroofState | null;
}

const PRIORITY = {
  warning: 100,
  dated: 95,
  today: 90,
  todayMeal: 85,
  comeBack: 80,
  tomorrowMorning: 75,
  todayLog: 70,
  tomorrow: 65,
  farMorning: 60,
  farEvening: 55,
  tomorrowLog: 50,
} as const;

/** Is there a usable allowance to build daily messages from? */
function live(state: MasroofState | null): state is MasroofState {
  return state != null && state.health !== 'unset';
}

export function planNotifications(input: NotifyPlanInput): PlannedNotification[] {
  const { now, lang, reminders: r, state, card, goal, settings } = input;
  const priv = input.private;
  const today = ymd(now);
  const out: PlannedNotification[] = [];

  const push = (id: string, when: Date, content: NotificationContent | null, priority: number) => {
    // A few seconds of margin: something due this very second would fire
    // while the rest of the plan is still being scheduled.
    if (!content || when.getTime() <= now.getTime() + 5_000) return;
    out.push({ id: `masari:${id}`, at: when, content, priority });
  };

  const morningHour = Math.min(23, Math.max(0, whole(r.morningHour)));
  const eveningHour = Math.min(23, Math.max(0, whole(r.eveningHour)));
  const clockFor = (slot: MealSlot) => {
    const key = SLOT_TIME_KEY[slot];
    return parseClock(r[key]) ?? parseClock(MEAL_TIME_DEFAULTS[key]) ?? { hour: 12, minute: 0 };
  };
  /**
   * The brief must arrive BEFORE the day's first meal nudge — a split that
   * lands after breakfast was bought is a split for nobody. So it moves up to
   * a quarter of an hour before that nudge when the configured hour is later
   * (breakfast 08:30 → brief 08:15 for a 09:00 setting). Meals before 06:00 —
   * suhoor — do not pull it: nobody wants the day's plan at four in the
   * morning, and the suhoor nudge carries its own figure.
   */
  const morningAt = (date: string, meals: MealBudget[]): Date => {
    let minutes = morningHour * 60;
    if (r.meals !== false) {
      for (const meal of meals) {
        const c = clockFor(meal.slot);
        const t = c.hour * 60 + c.minute;
        if (t >= 6 * 60) minutes = Math.min(minutes, t - MORNING_LEAD_MINUTES);
      }
    }
    return at(date, Math.floor(minutes / 60), minutes % 60);
  };

  // ---- the daily messages, which need an allowance -------------------------
  if (live(state)) {
    const dayOf = (date: string): { day: MasroofDay; owner: MasroofState } | null => {
      const here = state.days.find((d) => d.date === date);
      if (here) return { day: here, owner: state };
      const there = input.nextCycle && live(input.nextCycle) ? input.nextCycle.days.find((d) => d.date === date) : null;
      return there && input.nextCycle ? { day: there, owner: input.nextCycle } : null;
    };

    for (let i = 0; i < NOTIFY_HORIZON_DAYS; i++) {
      const date = addDays(today, i);
      const detail = i < NOTIFY_DETAIL_DAYS;
      const found = dayOf(date);
      const meals = i === 0 ? state.meals : found ? splitMeals(settings, found.day.kind, found.day.allowance) : [];
      /** Times already taken on this day by something richer than a log nudge. */
      const taken: number[] = [];

      if (r.morning) {
        const when = morningAt(date, meals);
        let content: NotificationContent | null;
        if (i === 0) {
          content = morningMessage(state, lang, { private: priv });
        } else if (found) {
          content = morningForDay(found.day, meals, lang, {
            private: priv,
            health: found.owner.health,
            shortBy: found.owner.shortBy,
          });
        } else {
          // Past the end of everything the engine has forecast: the kind is
          // still known from the weekly pattern, the figure is not.
          const blank: MasroofDay = {
            date, kind: kindOf(settings, date).kind, overridden: false, planned: 0, floor: 0, allowance: 0,
            spent: 0, remaining: 0, over: 0, recovering: 0, absorbed: 0, saved: 0, phase: 'future',
          };
          content = morningForDay(blank, [], lang, { private: true });
        }
        push(`morning:${date}`, when, content, i === 0 ? PRIORITY.today : i === 1 ? PRIORITY.tomorrowMorning : PRIORITY.farMorning);
        taken.push(when.getTime());
      }

      if (r.meals !== false && detail && found) {
        for (const meal of meals) {
          const c = clockFor(meal.slot);
          const when = at(date, c.hour, c.minute);
          const content =
            i === 0
              ? mealNudgeMessage(state, meal.slot, lang, {
                  private: priv,
                  slotSpent: mealAlreadyBought(input.spendTimes, when),
                })
              : mealNudgeForDay(found.day, meals, meal.slot, lang, { private: priv });
          push(`meal:${date}:${meal.slot}`, when, content, i === 0 ? PRIORITY.todayMeal : PRIORITY.tomorrow);
          if (content) taken.push(when.getTime());
        }
      }

      if (r.evening) {
        const when = at(date, eveningHour);
        const content =
          i === 0
            ? eveningCloseMessage(state, lang, {
                private: priv,
                spread: spreadFor(settings, today),
                card,
                goal,
              })
            : eveningCheckInMessage(date, lang);
        push(`evening:${date}`, when, content, i === 0 ? PRIORITY.today : i === 1 ? PRIORITY.tomorrow : PRIORITY.farEvening);
        taken.push(when.getTime());
      }

      if (r.logSpending && detail) {
        const step = Math.max(1, whole(r.logEveryHours ?? 2));
        const from = Math.max(0, Math.min(23, whole(r.logFromHour ?? 9)));
        const to = Math.max(from, Math.min(23, whole(r.logToHour ?? 23)));
        const lastLog = i === 0 ? Math.max(Number.NEGATIVE_INFINITY, ...input.spendTimes) : Number.NEGATIVE_INFINITY;

        const slots: Date[] = [];
        for (let hour = from; hour <= to; hour += step) {
          const when = at(date, hour);
          const t = when.getTime();
          if (taken.some((x) => Math.abs(x - t) < NUDGE_CLEARANCE_MINUTES * 60_000)) continue;
          // He logged something moments ago; asking again now is the nag.
          if (t > lastLog && t - lastLog < NUDGE_AFTER_LOG_MINUTES * 60_000) continue;
          slots.push(when);
        }

        const chosen =
          i === 0 || slots.length <= NUDGES_TOMORROW
            ? slots
            : // Spread what tomorrow is allowed across its day: first, middle, last.
              [slots[0], slots[Math.floor((slots.length - 1) / 2)], slots[slots.length - 1]].filter(
                (d): d is Date => d != null,
              );
        for (const when of chosen) {
          push(
            `log:${date}:${String(when.getHours()).padStart(2, '0')}`,
            when,
            logNudgeMessage(i === 0 ? state : null, when, lang, {
              private: priv,
              kind: found?.day.kind ?? kindOf(settings, date).kind,
            }),
            i === 0 ? PRIORITY.todayLog : PRIORITY.tomorrowLog,
          );
        }
      }
    }

    // ---- payday ------------------------------------------------------------
    if (r.payday !== false) {
      if (state.cycleStart === today) {
        push(`payday:${today}`, at(today, morningHour, 20), paydayMessage(state, lang, { private: priv }), PRIORITY.dated);
      }
      const next = addDays(state.cycleEnd, 1);
      if (next <= addDays(today, NOTIFY_HORIZON_DAYS - 1)) {
        const fresh = input.nextCycle && input.nextCycle.cycleStart === next ? input.nextCycle : null;
        push(`payday:${next}`, at(next, morningHour, 20), paydayMessage(fresh, lang, { private: priv }), PRIORITY.dated);
      }
    }

    // ---- weekly cash -------------------------------------------------------
    if (r.weeklyCash !== false && card) {
      const cashDay = card.nextCashDay;
      if (cashDay === today) {
        const content = weeklyCashMessage(card, lang, { private: priv });
        const morning = at(today, morningHour, 10);
        // Missed the morning slot and still not withdrawn: one more word
        // before the evening, not silence until next week.
        const when = morning.getTime() > now.getTime() + 5_000 ? morning : at(today, 18, 0);
        push(`cash:${today}`, when, content, PRIORITY.dated);
      } else if (cashDay > today && cashDay <= addDays(today, NOTIFY_HORIZON_DAYS - 1)) {
        push(`cash:${cashDay}`, at(cashDay, morningHour, 10), weeklyCashMessage(card, lang, { private: priv, noFigure: true }), PRIORITY.dated);
      }
    }

    // ---- come back ---------------------------------------------------------
    const last = addDays(today, NOTIFY_HORIZON_DAYS);
    push(`come-back:${last}`, at(last, morningHour), comeBackMessage(lang), PRIORITY.comeBack);
  }

  // ---- statement auto-debit (needs only the card plan) ---------------------
  if (r.cardWarnings !== false && card && whole(card.autoDebit.amount) > 0) {
    const lead = Math.max(1, whole(r.autoDebitLeadDays ?? AUTO_DEBIT_LEAD_DAYS));
    const debit = card.autoDebit.date;
    // Covered: one calm heads-up, `lead` days out. Not covered: every morning
    // until the day, because that one has to be acted on.
    const offsets = card.autoDebit.covered ? [lead] : Array.from({ length: lead }, (_, k) => lead - k);
    for (const before of offsets) {
      const fire = addDays(debit, -before);
      if (fire < today || fire > addDays(today, NOTIFY_HORIZON_DAYS - 1)) continue;
      const content = autoDebitMessage(
        { ...card, autoDebit: { ...card.autoDebit, daysAway: before } },
        lang,
        { private: priv, leadDays: lead },
      );
      push(`auto-debit:${fire}`, at(fire, morningHour, 40), content, PRIORITY.warning);
    }
  }

  // ---- commitments (need nothing but the list) -----------------------------
  if (r.commitments) {
    for (let i = 0; i < NOTIFY_HORIZON_DAYS; i++) {
      const date = addDays(today, i);
      const noon = at(date, 12);
      const dim = new Date(noon.getFullYear(), noon.getMonth() + 1, 0).getDate();
      const soon = dueCommitments({ commits: input.commits }, noon).filter((k) => k.day !== noon.getDate());
      // Today always; ahead, only on the days a bill is exactly three days or
      // one day out — not a fresh reminder every morning in between.
      const marks = soon.some((k) => {
        const delta = ((k.day ?? 0) - noon.getDate() + dim) % dim;
        return delta === 3 || delta === 1;
      });
      if (soon.length > 0 && (i === 0 || marks)) {
        push(`commit-soon:${date}`, at(date, morningHour, 30), commitmentReminder(soon, lang, { private: priv }), PRIORITY.warning);
      }
      push(
        `commit-today:${date}`,
        at(date, Math.max(8, morningHour - 1)),
        dueTodayReminder(input.commits, lang, noon, { private: priv }),
        PRIORITY.warning,
      );
    }
  }

  // ---- fit the budget ------------------------------------------------------
  return out
    .sort((a, b) => b.priority - a.priority || a.at.getTime() - b.at.getTime())
    .slice(0, NOTIFY_MAX_PENDING)
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
}
