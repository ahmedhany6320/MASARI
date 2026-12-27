import { cardClaim } from '../card';
import type { Ledger } from '../types';
import { cycleBounds, fromYmd } from './days';
import { withMasroofDefaults } from './defaults';

/**
 * Card debt that this cycle's plan has NOT already provided for.
 *
 * "Saved money pays debt first" needs a careful definition of debt. Last
 * month's statement is owed, but the cycle already reserves the money for it
 * — the bank debits it in full on the due day — so sending the day's savings
 * there as well would pay it twice on paper and mean the dream never receives
 * a dirham. What is genuinely unprovided-for is the installment plan's balance
 * beyond this month's charge: that is the debt extra money can actually retire.
 */
export function carriedCardDebt(ledger: Ledger, now: Date): number {
  const m = withMasroofDefaults(ledger.masroof);
  const { start } = cycleBounds(m.payday, now);
  const claim = cardClaim(ledger, fromYmd(start).getTime(), now);
  return Math.max(0, Number.isFinite(claim.deferred) ? claim.deferred : 0);
}
