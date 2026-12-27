import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { parseNotificationAction, ymd, type NotificationIntent } from '../domain';
import { canNotify, loadNotifications, type NotificationsModule } from '../lib/notifications';
import { useLedger } from '../store/useLedger';
import { isSecureStorageLocked } from '../lib/secureStorage';

/**
 * Acts on a tapped notification or one of its buttons.
 *
 *  - «صايم» / «عادي» / «خروجة» on the morning brief → `setDayKind(today, …)`.
 *  - «على الشهر» / «على الأسبوع» / «من الحلم» → `setOverspendChoice(date, …)`.
 *  - «سجّل مصروف», or tapping a log reminder → home, with quick add open.
 *
 * What a press MEANS is decided by `parseNotificationAction` (pure, tested);
 * this hook only wires it to the store and the router.
 *
 * COLD START. A press that launched the app is delivered before any listener
 * exists, so it is also read once with `getLastNotificationResponse`.
 *
 * IDEMPOTENT. The same response can arrive twice (listener and cold-start
 * read, or a remount), so each is handled once per process, keyed on the
 * notification, the action and the delivery time. The store actions are
 * idempotent anyway — setting Thursday to fasting twice is still fasting —
 * but opening quick add twice is not.
 *
 * HYDRATION. A write made before the persisted ledger has been read back
 * would be overwritten by it, so presses are queued until `hydrated`.
 */
export function useNotificationActions(): void {
  const hydrated = useLedger((s) => s.hydrated);

  useEffect(() => {
    if (!canNotify()) return;
    const N = loadNotifications();
    if (!N) return;

    const sub = N.addNotificationResponseReceivedListener((r) => receive(r));
    const last = lastResponse(N);
    if (last) receive(last);
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (hydrated) flush();
  }, [hydrated]);
}

type Response = NonNullable<ReturnType<NotificationsModule['getLastNotificationResponse']>>;

const handled = new Set<string>();
const queue: NotificationIntent[] = [];

function lastResponse(N: NotificationsModule): Response | null {
  try {
    return N.getLastNotificationResponse();
  } catch {
    return null;
  }
}

function receive(r: Response): void {
  const key = `${r.notification.request.identifier}|${r.actionIdentifier}|${r.notification.date}`;
  if (handled.has(key)) return;
  handled.add(key);
  const data = (r.notification.request.content.data ?? null) as Record<string, unknown> | null;
  queue.push(parseNotificationAction(r.actionIdentifier, data, ymd(new Date())));
  flush();
}

function flush(): void {
  if (!useLedger.getState().hydrated) return;
  /*
   * While the saved ledger cannot be decrypted the store holds an empty
   * placeholder. Applying "today is a fasting day" to it would write into a
   * ledger that is not his — so the intent waits until the real one opens.
   */
  if (isSecureStorageLocked()) return;
  while (queue.length > 0) {
    const intent = queue.shift();
    if (intent) apply(intent);
  }
}

function apply(intent: NotificationIntent): void {
  const store = useLedger.getState();
  switch (intent.type) {
    case 'set-kind': {
      // Only a change is written: re-tapping the brief must not churn the
      // ledger (and with it a cloud sync and a full reschedule).
      const current = store.ledger.masroof?.dayOverrides?.[intent.date];
      if (current !== intent.kind) store.setDayKind(intent.date, intent.kind);
      return;
    }
    case 'overspend-choice': {
      const current = store.ledger.masroof?.overspendChoices?.[intent.date];
      if (current !== intent.choice) store.setOverspendChoice(intent.date, intent.choice);
      return;
    }
    case 'quick-add':
      requestQuickAdd();
      return;
    case 'open':
      return;
  }
}

// ---------------------------------------------------------------------------
// Quick add, which lives as local state in the tabs layout
// ---------------------------------------------------------------------------

type Listener = () => void;
const listeners = new Set<Listener>();
let wanted = false;

/**
 * Asks whoever owns the quick-add sheet to open it, going home first.
 * If nothing is listening yet (cold start, tabs not mounted), the request is
 * kept and honoured by the first `useQuickAddRequest` to mount.
 */
export function requestQuickAdd(): void {
  try {
    router.navigate('/');
  } catch {
    // The navigator may not be mounted yet on a cold start; the sheet will
    // still open once the tabs mount.
  }
  if (listeners.size === 0) {
    wanted = true;
    return;
  }
  for (const l of listeners) l();
}

/**
 * For the tabs layout: `useQuickAddRequest(() => setAdding(true))`.
 * Opens the sheet when a notification asks for it, including one that
 * launched the app before the tabs had mounted.
 */
export function useQuickAddRequest(open: () => void): void {
  const ref = useRef(open);
  ref.current = open;
  useEffect(() => {
    const l: Listener = () => ref.current();
    listeners.add(l);
    if (wanted) {
      wanted = false;
      ref.current();
    }
    return () => {
      listeners.delete(l);
    };
  }, []);
}
