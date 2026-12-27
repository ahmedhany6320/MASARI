import type { Ledger } from '../types';
import type { MasroofState } from './types';

/**
 * The allowance engine. Contract: `docs/masroof-spec.md` §4–5.
 *
 * PLACEHOLDER — the signature is fixed so the UI and notification workstreams
 * can compile against it; the body is implemented by the engine workstream.
 */
export interface MasroofOptions {
  /** AED→EGP rate. */
  fx?: number;
}

export function masroof(_ledger: Ledger, _now: Date = new Date(), _opts: MasroofOptions = {}): MasroofState {
  throw new Error('masroof engine not implemented yet');
}
