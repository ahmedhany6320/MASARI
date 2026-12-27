import { Platform } from 'react-native';
import {
  categoryActions,
  commitmentReminder,
  dueTodayReminder,
  logSpendingNudge,
  dueCommitments,
  morningBrief,
  NOTIFY_ACTION,
  NOTIFY_CATEGORY,
  NOTIFY_MAX_PENDING,
  overspendAlert,
  planNotifications,
  safeSpend,
  withMasroofDefaults,
  type CardPlanState,
  type GoalIndicators,
  type Lang,
  type Ledger,
  type MasroofState,
  type NotificationChannel,
  type NotificationContent,
  type NotifyReminders,
  type PlannedNotification,
} from '../domain';
import { notificationsSupported } from './environment';

/**
 * Notification delivery.
 *
 * These are LOCAL scheduled notifications, not push. That matters: local
 * notifications are scheduled by the OS and fire with the phone fully closed
 * and no server involved — which is the exact capability the PWA could not
 * provide, and the reason this app is native at all.
 *
 * `expo-notifications` is loaded lazily rather than imported at the top of the
 * file. From SDK 53 the module THROWS on construction inside Expo Go on
 * Android, so a static import would take down the whole app at startup — even
 * for users who never turn notifications on. Requiring it behind
 * `notificationsSupported` keeps Expo Go usable for developing every other
 * screen, and a development build lifts the restriction with no code change.
 *
 * WHAT IS DECIDED WHERE. Every word, and every decision about whether and when
 * something is worth saying, lives in the pure domain layer
 * (`src/domain/notifyMasroof.ts`, `src/domain/notify.ts`) where it is tested.
 * This file only hands that plan to the OS: channels, action buttons, dated
 * triggers, and "show this now".
 */

/**
 * Android channels, one per kind of message, so each can be silenced or
 * tuned in system settings without losing the others — muting the hourly
 * log prompts must not also mute the warning that the card statement will
 * bounce.
 *
 * `masari-daily` is the original channel and stays the daily-brief channel:
 * app.json names it as the plugin's `defaultChannel`, and users who already
 * tuned it keep their choice.
 */
export const CHANNELS: Record<NotificationChannel, string> = {
  brief: 'masari-daily',
  feedback: 'masari-feedback',
  nudge: 'masari-nudges',
  warning: 'masari-warnings',
};

export type PermissionState = 'granted' | 'denied' | 'undetermined' | 'unsupported';

/* eslint-disable @typescript-eslint/no-require-imports */
export type NotificationsModule = typeof import('expo-notifications');

let cached: NotificationsModule | null = null;
let handlerSet = false;

/**
 * Returns the native module, or null where it cannot be loaded safely.
 * Exported for the response listener in `useNotificationActions`.
 */
export function loadNotifications(): NotificationsModule | null {
  if (!notificationsSupported) return null;
  if (cached) return cached;
  try {
    cached = require('expo-notifications') as NotificationsModule;
  } catch {
    return null;
  }
  if (!handlerSet) {
    // Show notifications even while the app is foregrounded — spending alerts
    // are worth surfacing mid-session, not only on the lock screen.
    cached.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });
    handlerSet = true;
  }
  return cached;
}
const load = loadNotifications;

/** Whether this build can deliver notifications at all. */
export function canNotify(): boolean {
  return notificationsSupported;
}

export async function getPermissionState(): Promise<PermissionState> {
  const N = load();
  if (!N) return 'unsupported';
  const { status } = await N.getPermissionsAsync();
  if (status === 'granted') return 'granted';
  if (status === 'denied') return 'denied';
  return 'undetermined';
}

// ---------------------------------------------------------------------------
// Channels and action buttons
// ---------------------------------------------------------------------------

const CHANNEL_NAMES: Record<Lang, Record<NotificationChannel, string>> = {
  ar: {
    brief: 'مصاري — الصبح وقفلة اليوم',
    feedback: 'مصاري — بعد كل مصروف',
    nudge: 'مصاري — تذكير التسجيل والوجبات',
    warning: 'مصاري — تحذيرات الكارت والالتزامات',
  },
  en: {
    brief: 'Masari — morning brief & day close',
    feedback: 'Masari — after each purchase',
    nudge: 'Masari — log & meal reminders',
    warning: 'Masari — card & bill warnings',
  },
};

let channelsLang: Lang | null = null;

/**
 * Creates (or renames) the Android channels. On Android a channel must exist
 * before anything is posted to it, or the notification is delivered silently
 * with no heads-up display. Re-running is cheap and only updates names.
 *
 * Every channel is PRIVATE on the lock screen: the system shows that Masari
 * has something to say, and the text only once the phone is unlocked — the
 * OS-level half of the owner's "no amounts on the lock screen", the
 * `privateNotifications` setting being the other half.
 */
async function ensureChannels(N: NotificationsModule, lang: Lang): Promise<void> {
  if (Platform.OS !== 'android' || channelsLang === lang) return;
  const names = CHANNEL_NAMES[lang];
  const common = {
    lockscreenVisibility: N.AndroidNotificationVisibility.PRIVATE,
    lightColor: '#ec3013',
  };
  await N.setNotificationChannelAsync(CHANNELS.brief, {
    ...common,
    name: names.brief,
    importance: N.AndroidImportance.DEFAULT,
    vibrationPattern: [0, 250],
  });
  await N.setNotificationChannelAsync(CHANNELS.feedback, {
    ...common,
    name: names.feedback,
    // Shown while he is holding the phone, having just logged: a heads-up
    // banner, no buzz.
    importance: N.AndroidImportance.DEFAULT,
    vibrationPattern: [0],
  });
  await N.setNotificationChannelAsync(CHANNELS.nudge, {
    ...common,
    name: names.nudge,
    importance: N.AndroidImportance.DEFAULT,
    vibrationPattern: [0, 150],
  });
  await N.setNotificationChannelAsync(CHANNELS.warning, {
    ...common,
    name: names.warning,
    importance: N.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 150, 250],
  });
  channelsLang = lang;
}

let categoriesLang: Lang | null = null;

/**
 * Registers the action-button sets (morning «صايم / عادي / خروجة», «سجّل
 * مصروف», and the three overspend choices) in the current language.
 *
 * Every button OPENS THE APP. The spec asks for the kind buttons to work
 * "without opening the app", and expo-notifications can do that only while
 * the app is alive in the background: with `opensAppToForeground: false` and
 * the app killed, the press is never delivered to JS on iOS, and is not
 * reliable on Android either. A button that silently does nothing is worse
 * than one that opens the app for a second, so reliability wins. Flip
 * `BUTTONS_OPEN_APP` to try background handling on a device.
 *
 * The buttons that change data also require the device to be unlocked on iOS
 * (`isAuthenticationRequired`), so a phone left on a desk cannot have its day
 * relabelled from the lock screen.
 */
const BUTTONS_OPEN_APP = true;

async function ensureCategories(N: NotificationsModule, lang: Lang): Promise<void> {
  if (categoriesLang === lang) return;
  const sets = categoryActions(lang);
  for (const [id, actions] of Object.entries(sets)) {
    await N.setNotificationCategoryAsync(
      id,
      actions.map((a) => ({
        identifier: a.id,
        buttonTitle: a.title,
        options: {
          opensAppToForeground: a.id === NOTIFY_ACTION.log ? true : BUTTONS_OPEN_APP,
          isAuthenticationRequired: a.id !== NOTIFY_ACTION.log,
        },
      })),
    );
  }
  categoriesLang = lang;
}

/**
 * Asks for permission, creating the Android channels first.
 *
 * On Android the channel must exist before anything is posted, or the
 * notification is delivered silently with no heads-up display.
 */
export async function requestPermission(lang: Lang = 'ar'): Promise<PermissionState> {
  const N = load();
  if (!N) return 'unsupported';

  await ensureChannels(N, lang);

  const existing = await N.getPermissionsAsync();
  if (existing.status === 'granted') return 'granted';
  // Asking again after an explicit denial does nothing on either platform —
  // the user has to change it in system settings.
  if (!existing.canAskAgain) return 'denied';

  const { status } = await N.requestPermissionsAsync();
  return status === 'granted' ? 'granted' : status === 'denied' ? 'denied' : 'undetermined';
}

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

function contentInput(content: NotificationContent) {
  return {
    title: content.title,
    body: content.body,
    ...(content.data ? { data: content.data } : {}),
    ...(content.categoryId ? { categoryIdentifier: content.categoryId } : {}),
  };
}

function channelOf(content: NotificationContent): string {
  return CHANNELS[content.channel ?? 'brief'];
}

async function scheduleDaily(
  N: NotificationsModule,
  content: NotificationContent,
  hour: number,
  minute: number,
): Promise<void> {
  await N.scheduleNotificationAsync({
    content: contentInput(content),
    trigger: {
      type: N.SchedulableTriggerInputTypes.DAILY,
      hour,
      minute,
      ...(Platform.OS === 'android' ? { channelId: channelOf(content) } : {}),
    },
  });
}

async function scheduleAt(N: NotificationsModule, p: PlannedNotification): Promise<void> {
  await N.scheduleNotificationAsync({
    // A stable identifier: scheduling the same plan twice replaces rather
    // than duplicates, even if two rebuilds overlap.
    identifier: p.id,
    content: contentInput(p.content),
    trigger: {
      type: N.SchedulableTriggerInputTypes.DATE,
      date: p.at,
      ...(Platform.OS === 'android' ? { channelId: channelOf(p.content) } : {}),
    },
  });
}

/** The reminder settings. `Reminders` in the store satisfies it. */
export type ReminderSettings = NotifyReminders;

/**
 * What the engines said about now, computed by the caller (see
 * `notificationSnapshot` in `useNotificationSync`). Every field may be null:
 * a fault in one engine costs only the messages built from it.
 */
export interface EngineSnapshot {
  state: MasroofState | null;
  card: CardPlanState | null;
  goal: GoalIndicators | null;
  /** The allowance engine run at the next payday, when that is within the horizon. */
  nextCycle: MasroofState | null;
  /** Timestamps of today's discretionary purchases. */
  spendTimes: number[];
}

/** True when there is a live allowance to build the مصروف schedule from. */
function liveState(s: MasroofState | null | undefined): s is MasroofState {
  return s != null && s.health !== 'unset';
}

/**
 * Rebuilds the whole schedule from the current ledger.
 *
 * Everything is cancelled and re-created rather than diffed. The messages
 * embed live figures (today's allowance, what is due), so a stale schedule
 * would quietly deliver yesterday's numbers.
 *
 * TWO MODES.
 *  - With a live allowance (`snapshot.state` set and not 'unset'): the مصروف
 *    plan from `planNotifications` — every message for the next seven days
 *    scheduled individually, each day with its OWN kind and figures, at most
 *    `NOTIFY_MAX_PENDING` (40) pending. See `NOTIFY_HORIZON_DAYS` there for
 *    the horizon and why. The caller re-runs this on every ledger change and
 *    every return to the foreground, so the near days always carry current
 *    figures.
 *  - Without one (not set up yet, or an engine failed): the original daily
 *    repeating brief / overspend / commitments / log prompts, exactly as
 *    before, plus the statement auto-debit warning if the card plan is known.
 */
export async function rescheduleAll(
  ledger: Ledger,
  fxRate: number,
  lang: Lang,
  reminders: ReminderSettings,
  now: Date = new Date(),
  snapshot: EngineSnapshot | null = null,
): Promise<void> {
  // Serialised: a ledger change and a return to the foreground can ask at
  // the same moment, and two interleaved cancel-then-schedule runs would
  // leave duplicates of the repeating (identifier-less) legacy triggers.
  pendingRun = { ledger, fxRate, lang, reminders, now, snapshot };
  if (running) return running;
  running = (async () => {
    try {
      while (pendingRun) {
        const args = pendingRun;
        pendingRun = null;
        await rebuild(args);
      }
    } finally {
      running = null;
    }
  })();
  return running;
}

interface RunArgs {
  ledger: Ledger;
  fxRate: number;
  lang: Lang;
  reminders: ReminderSettings;
  now: Date;
  snapshot: EngineSnapshot | null;
}

let running: Promise<void> | null = null;
let pendingRun: RunArgs | null = null;

async function rebuild({ ledger, fxRate, lang, reminders, now, snapshot }: RunArgs): Promise<void> {
  const N = load();
  if (!N) return;

  await N.cancelAllScheduledNotificationsAsync();
  if ((await getPermissionState()) !== 'granted') return;

  await ensureChannels(N, lang);
  await ensureCategories(N, lang);

  const priv = ledger.masroof?.privateNotifications === true;
  const settings = withMasroofDefaults(ledger.masroof);

  if (snapshot && liveState(snapshot.state)) {
    const plan = planNotifications({
      now,
      lang,
      private: priv,
      reminders,
      state: snapshot.state,
      card: snapshot.card,
      goal: snapshot.goal,
      settings,
      commits: ledger.commits,
      spendTimes: snapshot.spendTimes,
      nextCycle: snapshot.nextCycle,
    });
    for (const p of plan.slice(0, NOTIFY_MAX_PENDING)) {
      try {
        await scheduleAt(N, p);
      } catch {
        // One rejected trigger (a date the OS considers past, say) must not
        // cost the rest of the plan.
      }
    }
    return;
  }

  await scheduleLegacy(N, ledger, fxRate, lang, reminders, now, priv);

  // The statement warning needs only the card plan, not an allowance.
  if (snapshot?.card) {
    const extra = planNotifications({
      now,
      lang,
      private: priv,
      reminders: { ...reminders, commitments: false },
      state: null,
      card: snapshot.card,
      goal: null,
      settings,
      commits: [],
      spendTimes: [],
    });
    for (const p of extra) {
      try {
        await scheduleAt(N, p);
      } catch {
        /* see above */
      }
    }
  }
}

/** The pre-مصروف schedule: daily repeating triggers built from `safeSpend`. */
async function scheduleLegacy(
  N: NotificationsModule,
  ledger: Ledger,
  fxRate: number,
  lang: Lang,
  reminders: ReminderSettings,
  now: Date,
  priv: boolean,
): Promise<void> {
  const c = safeSpend(ledger, fxRate, now);
  const opts = { private: priv };

  if (reminders.morning) {
    await scheduleDaily(N, morningBrief(c, lang, opts), reminders.morningHour, 0);
  }

  if (reminders.evening) {
    // Only schedule the evening alert when today actually went over.
    // Tomorrow's reschedule re-evaluates against tomorrow's spending.
    const alert = overspendAlert(c, lang, opts);
    if (alert) await scheduleDaily(N, alert, reminders.eveningHour, 0);
  }

  if (reminders.commitments) {
    const msg = commitmentReminder(dueCommitments(ledger, now), lang, opts);
    if (msg) await scheduleDaily(N, msg, reminders.morningHour, 30);

    // A commitment falling due TODAY gets its own prompt naming it, because
    // the actual amount has to be recorded at the moment it is paid — a
    // general "something is coming up" does not produce that.
    const today = dueTodayReminder(ledger.commits, lang, now, opts);
    if (today) await scheduleDaily(N, today, Math.max(8, reminders.morningHour - 1), 0);
  }

  /*
   * The recording prompts. Every figure in the app is only as good as what was
   * entered, and unrecorded spending is by far the largest source of error, so
   * these are frequent by design — and each carries the remaining allowance so
   * it is worth reading rather than merely worth dismissing.
   */
  if (reminders.logSpending) {
    const step = Math.max(1, Math.round(reminders.logEveryHours ?? 2));
    const from = Math.max(0, Math.min(23, reminders.logFromHour ?? 9));
    const to = Math.max(from, Math.min(23, reminders.logToHour ?? 23));
    const nudge = { ...logSpendingNudge(c, lang, opts), categoryId: NOTIFY_CATEGORY.log, data: { tap: 'quick-add' } };

    for (let hour = from; hour <= to; hour += step) {
      await scheduleDaily(N, nudge, hour, 0);
    }
  }
}

// ---------------------------------------------------------------------------
// Immediate
// ---------------------------------------------------------------------------

/**
 * Presents a notification right now, on its own channel and with its buttons.
 * Used for the after-purchase line, a cap threshold just crossed, and a dream
 * milestone — the messages that answer something that just happened.
 */
export async function presentNow(content: NotificationContent, lang: Lang = 'ar'): Promise<void> {
  const N = load();
  if (!N) return;
  if ((await getPermissionState()) !== 'granted') return;
  await ensureChannels(N, lang);
  await ensureCategories(N, lang);
  await N.scheduleNotificationAsync({
    content: contentInput(content),
    // `{ channelId }` alone is the "deliver now" trigger that still names a channel.
    trigger: Platform.OS === 'android' ? { channelId: channelOf(content) } : null,
  });
}

/** "What's left until the end of the day" — shown the moment a purchase is logged. */
export async function notifyAfterSpend(content: NotificationContent, lang: Lang = 'ar'): Promise<void> {
  await presentNow(content, lang);
}

/** Fires a notification right now — used to confirm permissions actually work. */
export async function sendTestNotification(
  ledger: Ledger,
  fxRate: number,
  lang: Lang,
  now: Date = new Date(),
  content?: NotificationContent | null,
): Promise<void> {
  const priv = ledger.masroof?.privateNotifications === true;
  await presentNow(content ?? morningBrief(safeSpend(ledger, fxRate, now), lang, { private: priv }), lang);
}

export async function cancelAll(): Promise<void> {
  const N = load();
  if (!N) return;
  await N.cancelAllScheduledNotificationsAsync();
}
