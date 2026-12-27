import type { CardPlanState } from './masroof/types';
import type { Ledger } from './types';

/**
 * Card cap and weekly cash. Contract: `docs/masroof-spec.md` §6.
 * PLACEHOLDER — signature fixed, body owned by the card/cash workstream.
 */
export function cardPlan(_ledger: Ledger, _now: Date = new Date()): CardPlanState {
  throw new Error('cardPlan not implemented yet');
}
