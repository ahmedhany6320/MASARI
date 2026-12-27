import type { CardPlanState } from './masroof/types';
import type { Ledger } from './types';

/**
 * Card cap and weekly cash. Contract: `docs/masroof-spec.md` §6.
 * PLACEHOLDER — signature fixed, body owned by the card/cash workstream.
 */
export interface CardPlanOptions {
  /**
   * Allowance still to be lived this week, from the allowance engine. When
   * omitted the plan falls back to the un-adjusted planned figures, which is
   * right unless a deficit is being recovered.
   */
  weekAllowance?: number;
}

export function cardPlan(
  _ledger: Ledger,
  _now: Date = new Date(),
  _opts: CardPlanOptions = {},
): CardPlanState {
  throw new Error('cardPlan not implemented yet');
}
