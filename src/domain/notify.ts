import { isPaidFor } from './commitments';
import { formatAmount } from './money';
import type { SafeSpend } from './safeSpend';
import type { Commitment, Lang, Ledger } from './types';

/**
 * Notification message text.
 *
 * Lives in the domain layer, with no dependency on expo-notifications, so the
 * wording and the decision of *whether* a notification is warranted can be
 * unit-tested without a device. `src/lib/notifications.ts` handles delivery.
 */

/** Which Android channel a message belongs on, so each can be tuned in system settings. */
export type NotificationChannel = 'brief' | 'feedback' | 'nudge' | 'warning';

export interface NotificationContent {
  title: string;
  body: string;
  /** The action-button set to attach — see `NOTIFY_CATEGORY` in `notifyMasroof.ts`. */
  categoryId?: string;
  /** Handed back to the app when the notification, or one of its buttons, is tapped. */
  data?: Record<string, string | number | boolean | null>;
  /** Absent means the daily-brief channel, which is what every older caller meant. */
  channel?: NotificationChannel;
}

/**
 * Options every content builder accepts.
 *
 * `private` is the owner's "no amounts on the lock screen" switch. A builder
 * given it must return text with NO figure in it at all — not a rounded one,
 * not a percentage — because a notification is read by whoever is standing
 * next to the phone.
 */
export interface NotifyOptions {
  private?: boolean;
}

function money(n: number, lang: Lang): string {
  return `${formatAmount(n)} ${lang === 'ar' ? 'د.إ' : 'AED'}`;
}

/**
 * The morning brief: what is safe to spend today.
 *
 * Deliberately leads with the number rather than a greeting — this is read on
 * a lock screen, where only the first few words survive truncation.
 */
export function morningBrief(c: SafeSpend, lang: Lang, opts: NotifyOptions = {}): NotificationContent {
  if (opts.private) {
    return lang === 'ar'
      ? { title: 'مصروف النهاردة جاهز', body: 'افتح مصاري تشوف تقدر تصرف كام النهاردة.' }
      : { title: "Today's limit is ready", body: 'Open Masari to see what you can spend today.' };
  }
  if (lang === 'ar') {
    if (c.ssl <= 0) {
      return {
        title: 'مصاري',
        body: `مفيش حد آمن النهارده. فاضل ${c.daysLeft} يوم على الراتب.`,
      };
    }
    return {
      title: `النهارده: ${money(c.ssl, lang)}`,
      body: `ده اللي تقدر تصرفه من غير ما تتأخر عن أهدافك. فاضل ${c.daysLeft} يوم على الراتب.`,
    };
  }
  if (c.ssl <= 0) {
    return {
      title: 'Masari',
      body: `Nothing safe to spend today. ${c.daysLeft} days until payday.`,
    };
  }
  return {
    title: `Today: ${money(c.ssl, lang)}`,
    body: `That is what you can spend without falling behind. ${c.daysLeft} days until payday.`,
  };
}

/**
 * Evening check-in, sent only when the day has gone over. A notification that
 * fires every evening to say "all fine" trains people to ignore it, so silence
 * is the default and the alert means something.
 */
export function overspendAlert(
  c: SafeSpend,
  lang: Lang,
  opts: NotifyOptions = {},
): NotificationContent | null {
  if (c.overToday <= 0) return null;
  if (opts.private) {
    return lang === 'ar'
      ? { title: 'تجاوزت حد النهارده', body: 'افتح مصاري تشوف الزيادة وحد بكرة.' }
      : { title: "You went over today's limit", body: "Open Masari to see by how much, and tomorrow's limit." };
  }
  if (lang === 'ar') {
    return {
      title: 'تجاوزت حد النهارده',
      body: `صرفت ${money(c.overToday, lang)} زيادة. حد بكرة هيبقى ${money(c.tomorrow, lang)}.`,
    };
  }
  return {
    title: "You went over today's limit",
    body: `${money(c.overToday, lang)} over. Tomorrow's limit will be ${money(c.tomorrow, lang)}.`,
  };
}

/**
 * Warning as the day's allowance runs low. Fires once, at the threshold, not
 * on every purchase after it.
 */
export function nearLimitAlert(
  c: SafeSpend,
  lang: Lang,
  threshold = 0.8,
  opts: NotifyOptions = {},
): NotificationContent | null {
  if (c.allowance <= 0) return null;
  const used = c.flexToday / c.allowance;
  if (used < threshold || used >= 1) return null;
  if (opts.private) {
    return lang === 'ar'
      ? { title: 'قربت على حد النهارده', body: 'افتح مصاري تشوف فاضلك كام.' }
      : { title: "You're close to today's limit", body: 'Open Masari to see what is left.' };
  }
  if (lang === 'ar') {
    return {
      title: 'قربت على حد النهارده',
      body: `فاضلك ${money(c.ssl, lang)} بس النهارده.`,
    };
  }
  return {
    title: "You're close to today's limit",
    body: `${money(c.ssl, lang)} left for today.`,
  };
}

/**
 * Commitments falling due within `withinDays`.
 *
 * Paused and already-paid commitments are excluded — reminding someone about a
 * bill they have already settled is how an app loses trust.
 */
export function dueCommitments(
  ledger: Pick<Ledger, 'commits'>,
  now: Date,
  withinDays = 3,
): Commitment[] {
  const today = now.getDate();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return ledger.commits.filter((k) => {
    if (k.paused || isPaidFor(k, now) || !k.day || !k.amt) return false;
    // Wraps across the month boundary, so a bill due on the 2nd still warns
    // from the 30th.
    const delta = (k.day - today + daysInMonth) % daysInMonth;
    return delta <= withinDays;
  });
}

export function commitmentReminder(
  commits: Commitment[],
  lang: Lang,
  opts: NotifyOptions = {},
): NotificationContent | null {
  if (commits.length === 0) return null;
  const total = commits.reduce((a, k) => a + (k.amt ?? 0), 0);
  const names = commits.map((k) => k[lang]).join('، ');
  // In private mode the names stay — "the rent is coming" gives nothing away —
  // and only the figure goes.
  if (lang === 'ar') {
    return {
      title: commits.length === 1 ? 'التزام قرّب' : 'التزامات قرّبت',
      body: opts.private ? names : `${names} — ${money(total, lang)}`,
      channel: 'warning',
    };
  }
  const namesEn = commits.map((k) => k.en).join(', ');
  return {
    title: commits.length === 1 ? 'A commitment is due' : 'Commitments are due',
    body: opts.private ? namesEn : `${namesEn} — ${money(total, lang)}`,
    channel: 'warning',
  };
}

/**
 * The nudge that keeps the ledger honest.
 *
 * Every figure in this app is only as good as what was recorded, and the
 * single largest source of error is spending that simply never got entered —
 * measured at 11 recorded days out of 91 on a real ledger. A short, frequent
 * prompt costs almost nothing and is the only thing that closes that gap.
 *
 * It leads with what is left rather than a bare "did you spend?", because a
 * prompt carrying information gets read and a prompt asking a favour does not.
 */
export function logSpendingNudge(c: SafeSpend, lang: Lang, opts: NotifyOptions = {}): NotificationContent {
  if (opts.private) {
    return lang === 'ar'
      ? { title: 'صرفت حاجة؟', body: 'سجّلها دلوقتي وهي في دماغك.', channel: 'nudge' }
      : { title: 'Spent anything?', body: 'Log it now while you remember.', channel: 'nudge' };
  }
  const left = money(c.ssl, lang);
  return lang === 'ar'
    ? { title: `باقي ${left} النهاردة`, body: 'صرفت حاجة؟ سجّلها دلوقتي وهي في دماغك.', channel: 'nudge' }
    : { title: `${left} left today`, body: 'Spent anything? Log it now while you remember.', channel: 'nudge' };
}

/** Reminder that a specific commitment falls due today. */
export function dueTodayReminder(
  commits: Commitment[],
  lang: Lang,
  now: Date,
  opts: NotifyOptions = {},
): NotificationContent | null {
  const today = now.getDate();
  const due = commits.filter(
    (k) => !k.paused && !isPaidFor(k, now) && k.day === today && (k.amt ?? 0) > 0,
  );
  if (due.length === 0) return null;

  const total = due.reduce((a, k) => a + (k.amt ?? 0), 0);
  const names = due.map((k) => (lang === 'ar' ? k.ar : k.en)).join(' + ');

  if (opts.private) {
    return lang === 'ar'
      ? { title: `${names} مستحق النهاردة`, body: 'سجّل المبلغ الفعلي لما تدفع.', channel: 'warning' }
      : { title: `${names} is due today`, body: 'Record what you actually pay.', channel: 'warning' };
  }

  return lang === 'ar'
    ? { title: `${names} مستحق النهاردة`, body: `${money(total, lang)} — سجّل المبلغ الفعلي لما تدفع.`, channel: 'warning' }
    : { title: `${names} is due today`, body: `${money(total, lang)} — record what you actually pay.`, channel: 'warning' };
}
