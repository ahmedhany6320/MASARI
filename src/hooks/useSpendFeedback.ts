import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect } from 'react';
import {
  afterSpendMessage,
  capThresholdKey,
  capThresholdsUpTo,
  capWarning,
  cardCapCycle,
  cardCapMessage,
  cardPlan,
  masroof,
  newHeadSpend,
  spreadFor,
  withMasroofDefaults,
  ymd,
  type Lang,
  type Ledger,
  type Tx,
} from '../domain';
import { canNotify, notifyAfterSpend, presentNow } from '../lib/notifications';
import { weekAllowanceLeft } from '../store/selectors';
import { useLedger } from '../store/useLedger';
import { isSecureStorageLocked } from '../lib/secureStorage';

/**
 * The line he asked for by name: right after each logged purchase, what is
 * left until the end of the day — or, over, the firm version. And when that
 * purchase was on the card and carried it across 70, 90 or 100% of the cap,
 * the cap warning, once per threshold per cycle.
 *
 * WHAT COUNTS AS "A PURCHASE JUST LOGGED". Exactly one new discretionary
 * expense at the head of `ledger.tx`, stamped within the last few seconds
 * (`newHeadSpend`). Hydration from disk, a backup restore, a cloud pull, a
 * bulk import, an edit or a deletion all change `tx` too, and every one of
 * them must stay silent — opening the app on a new phone must not produce
 * forty notifications about last month's lunches. The previous list is only
 * tracked from the moment the store has hydrated.
 *
 * Mount once, at the root (see the report for where).
 */
export function useSpendFeedback(): void {
  useEffect(() => {
    if (!canNotify()) return;
    let prev: readonly Tx[] | null = useLedger.getState().hydrated ? useLedger.getState().ledger.tx : null;

    return useLedger.subscribe((s) => {
      if (!s.hydrated) return;
      // A locked store is an empty stand-in; nothing in it is his spending.
      if (isSecureStorageLocked()) return;
      const next = s.ledger.tx;
      if (prev === null) {
        // First sight after hydration: a baseline, never a purchase.
        prev = next;
        return;
      }
      if (next === prev) return;
      const before = prev;
      prev = next;
      const head = newHeadSpend(before, next, Date.now());
      if (head) void respond(s.ledger, s.settings.lang, s.settings.reminders, s.settings.fxRate, head);
    });
  }, []);
}

const CAP_SAID_KEY = 'masari:notify:cap-said';

async function respond(
  ledger: Ledger,
  lang: Lang,
  reminders: { afterSpend?: boolean; cardWarnings?: boolean },
  fxRate: number,
  head: Tx,
): Promise<void> {
  try {
    const now = new Date();
    const priv = ledger.masroof?.privateNotifications === true;
    const settings = withMasroofDefaults(ledger.masroof);
    const state = masroof(ledger, now, { fx: fxRate });
    const live = state.health !== 'unset';

    if (reminders.afterSpend !== false && live) {
      const content = afterSpendMessage(state, lang, {
        private: priv,
        spread: spreadFor(settings, ymd(now)),
      });
      if (content) await notifyAfterSpend(content, lang);
    }

    // The cap speaks only about a CARD purchase: a cash coffee did not move
    // the card, and a card warning in answer to it would read as a mistake.
    if (reminders.cardWarnings !== false && head.acct === 'card') {
      const card = cardPlan(ledger, now, live ? { weekAllowance: weekAllowanceLeft(state, settings) } : {});
      const threshold = capWarning(card);
      if (threshold != null) {
        const cycle = cardCapCycle(settings.payday, now);
        const said = await loadSaid(cycle);
        const key = capThresholdKey(cycle, threshold);
        if (!said.has(key)) {
          const content = cardCapMessage(card, threshold, lang, { private: priv });
          if (content) await presentNow(content, lang);
          // Crossing straight to 90 also spends the 70: it is not news later.
          for (const t of capThresholdsUpTo(threshold)) said.add(capThresholdKey(cycle, t));
          await AsyncStorage.setItem(CAP_SAID_KEY, JSON.stringify([...said]));
        }
      }
    }
  } catch {
    // Feedback is a courtesy; a fault here must never reach the purchase flow.
  }
}

/** The thresholds already announced in `cycle`. Older cycles' keys are dropped. */
async function loadSaid(cycle: string): Promise<Set<string>> {
  try {
    const raw = await AsyncStorage.getItem(CAP_SAID_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    const current = new Set(capThresholdsUpTo(100).map((t) => capThresholdKey(cycle, t)));
    return new Set((Array.isArray(list) ? list : []).filter((k): k is string => typeof k === 'string' && current.has(k)));
  } catch {
    return new Set();
  }
}
