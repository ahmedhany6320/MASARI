import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import {
  addDays,
  cardPlan,
  dayBounds,
  dreamFlipDue,
  dreamMessage,
  goalIndicators,
  isDiscretionary,
  masroof,
  NOTIFY_HORIZON_DAYS,
  withMasroofDefaults,
  ymd,
  type GoalIndicators,
  type Lang,
  type Ledger,
  type MasroofState,
} from '../domain';
import {
  canNotify,
  getPermissionState,
  presentNow,
  rescheduleAll,
  type EngineSnapshot,
  type ReminderSettings,
} from '../lib/notifications';
import { todayDeltaOf, weekAllowanceLeft } from '../store/selectors';
import { useLedger } from '../store/useLedger';

/**
 * Keeps the scheduled notifications in step with the ledger.
 *
 * The messages embed live figures — today's allowance, each meal's share,
 * what is due — so they go stale the moment anything changes. This
 * reschedules on every ledger or settings change, and again whenever the app
 * returns to the foreground, which covers the app sitting closed across
 * midnight while the day (and therefore the allowance) rolls over.
 *
 * Rescheduling is debounced because recording a purchase fires several store
 * updates in quick succession and each one would otherwise rebuild the queue.
 *
 * It also watches the dream: when the goal's standing flips (ahead, behind,
 * back on plan, out of reach) it says so once — see `dreamFlipDue`.
 */
export function useNotificationSync(): void {
  const ledger = useLedger((s) => s.ledger);
  const fxRate = useLedger((s) => s.settings.fxRate);
  const lang = useLedger((s) => s.settings.lang);
  const reminders = useLedger((s) => s.settings.reminders);
  const hydrated = useLedger((s) => s.hydrated);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The listener below is registered once; it reads the latest values here
  // rather than re-subscribing on every purchase.
  const latest = useRef({ ledger, fxRate, lang, reminders, hydrated });
  latest.current = { ledger, fxRate, lang, reminders, hydrated };

  useEffect(() => {
    // Scheduling before hydration would build the queue from an empty ledger.
    // `canNotify` short-circuits Expo Go on Android, where the native module
    // is absent and every call would be a no-op anyway.
    if (!hydrated || !canNotify()) return;

    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void sync(ledger, fxRate, lang, reminders);
    }, 800);

    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [hydrated, ledger, fxRate, lang, reminders]);

  useEffect(() => {
    if (!canNotify()) return;
    const sub = AppState.addEventListener('change', (state) => {
      const l = latest.current;
      if (state !== 'active' || !l.hydrated) return;
      void sync(l.ledger, l.fxRate, l.lang, l.reminders);
    });
    return () => sub.remove();
  }, []);
}

async function sync(ledger: Ledger, fxRate: number, lang: Lang, reminders: ReminderSettings): Promise<void> {
  try {
    if ((await getPermissionState()) !== 'granted') return;
    const now = new Date();
    const snapshot = notificationSnapshot(ledger, fxRate, now);
    await rescheduleAll(ledger, fxRate, lang, reminders, now, snapshot);
    if (snapshot.goal && reminders.dream !== false) {
      await announceDreamFlip(snapshot.goal, ledger, lang, now);
    }
  } catch {
    // A notification fault must never surface as an app fault.
  }
}

/** Runs `fn`, turning a throw (or a non-finite result) into null. */
function safely<T>(fn: () => T): T | null {
  try {
    const v = fn();
    return v == null ? null : v;
  } catch {
    return null;
  }
}

function usable(s: MasroofState | null): MasroofState | null {
  if (s == null || s.today == null || !Array.isArray(s.days) || !Array.isArray(s.meals)) return null;
  return Number.isFinite(s.today.allowance) && Number.isFinite(s.today.spent) ? s : null;
}

/**
 * Everything the scheduler needs from the engines, each one run inside its
 * own guard: a fault in the card plan costs the cash and cap messages, not the
 * morning brief. With no usable allowance state `rescheduleAll` falls back to
 * the original daily notifications, so the worst an engine bug can do is
 * return the app to how it notified before.
 *
 * Exported so the settings screen can build the same schedule after it is
 * granted permission.
 */
export function notificationSnapshot(ledger: Ledger, fxRate: number, now: Date): EngineSnapshot {
  const state = usable(safely(() => masroof(ledger, now, { fx: fxRate })));
  const live = state != null && state.health !== 'unset';
  const settings = withMasroofDefaults(ledger.masroof);

  const card = safely(() =>
    cardPlan(ledger, now, live ? { weekAllowance: weekAllowanceLeft(state, settings) } : {}),
  );
  const goal = safely(() =>
    goalIndicators(ledger, now, live ? { fx: fxRate, todayDelta: todayDeltaOf(state) } : { fx: fxRate }),
  );

  // The next cycle's state, run at noon on the next payday, so the payday
  // message and the days after it carry the new cycle's figures.
  let nextCycle: MasroofState | null = null;
  if (live) {
    const next = addDays(state.cycleEnd, 1);
    if (next <= addDays(state.today.date, NOTIFY_HORIZON_DAYS - 1)) {
      const [y, m, d] = next.split('-').map(Number);
      nextCycle = usable(safely(() => masroof(ledger, new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12), { fx: fxRate })));
    }
  }

  const { from, to } = dayBounds(ymd(now));
  const spendTimes = (Array.isArray(ledger.tx) ? ledger.tx : [])
    .filter((x) => x.ts >= from && x.ts <= to && isDiscretionary(x))
    .map((x) => x.ts);

  return {
    state,
    card: card && Number.isFinite(card.cap) && card.autoDebit != null ? card : null,
    goal: goal && Number.isFinite(goal.projected) ? goal : null,
    nextCycle,
    spendTimes,
  };
}

// ---------------------------------------------------------------------------
// The dream
// ---------------------------------------------------------------------------

const DREAM_KEY = 'masari:notify:dream';

interface DreamMemory {
  status: GoalIndicators['status'] | null;
  goalId: string | null;
  said: Partial<Record<GoalIndicators['status'], string>>;
}

async function announceDreamFlip(goal: GoalIndicators, ledger: Ledger, lang: Lang, now: Date): Promise<void> {
  let memory: DreamMemory = { status: null, goalId: null, said: {} };
  try {
    const raw = await AsyncStorage.getItem(DREAM_KEY);
    if (raw) memory = { ...memory, ...(JSON.parse(raw) as Partial<DreamMemory>) };
  } catch {
    /* a corrupt entry starts over */
  }

  // A different goal (or the first look) is a new baseline, not a flip.
  const previous = memory.goalId === goal.goalId ? memory.status : null;
  const today = ymd(now);
  const next: DreamMemory = { status: goal.status, goalId: goal.goalId, said: memory.said };

  if (dreamFlipDue(previous, goal.status, memory.said, today)) {
    const content = dreamMessage(previous, goal, lang, { private: ledger.masroof?.privateNotifications === true });
    if (content) {
      await presentNow(content, lang);
      next.said = { ...memory.said, [goal.status]: today };
    }
  }

  if (next.status !== memory.status || next.goalId !== memory.goalId || next.said !== memory.said) {
    await AsyncStorage.setItem(DREAM_KEY, JSON.stringify(next));
  }
}
