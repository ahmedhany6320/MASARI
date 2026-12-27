import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import {
  chooseRate,
  fxFetchDue,
  parseCurrencyApi,
  parseErApi,
  roundRate,
  withinJump,
  type FxDecision,
  type FxQuote,
  type FxSource,
} from '../domain/fx';

/**
 * Live AED→EGP rate — the network part. All the judgment (parsing, the
 * plausibility band, staleness, the once-a-day schedule) is in
 * `src/domain/fx.ts`; this file only fetches and remembers.
 *
 * Privacy: these are plain anonymous GETs for a public price list. No account,
 * no identifier, no ledger data — the providers learn only that some phone
 * asked for today's dirham rate. Turning "automatic rate" off stops them.
 */

const CACHE_KEY = 'masari.fx.v1';
const TIMEOUT_MS = 10_000;

/** Primary provider, then the same fallback API from two independent hosts. */
const PRIMARY = 'https://open.er-api.com/v6/latest/AED';
const SECONDARY = [
  'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/aed.json',
  'https://latest.currency-api.pages.dev/v1/currencies/aed.json',
];

export interface FxCache {
  /** Last GOOD live rate (EGP per AED), or null if none yet. */
  rate: number | null;
  /** When that rate was published (epoch ms). */
  asOf: number | null;
  source: FxSource | null;
  lastSuccessAt: number | null;
  lastAttemptAt: number | null;
}

const EMPTY: FxCache = { rate: null, asOf: null, source: null, lastSuccessAt: null, lastAttemptAt: null };

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export async function readFxCache(): Promise<FxCache> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (!raw) return { ...EMPTY };
    const j = JSON.parse(raw) as Record<string, unknown>;
    return {
      rate: num(j.rate),
      asOf: num(j.asOf),
      source: j.source === 'er-api' || j.source === 'currency-api' ? j.source : null,
      lastSuccessAt: num(j.lastSuccessAt),
      lastAttemptAt: num(j.lastAttemptAt),
    };
  } catch {
    return { ...EMPTY };
  }
}

async function writeFxCache(c: FxCache): Promise<void> {
  try {
    await AsyncStorage.setItem(CACHE_KEY, JSON.stringify(c));
  } catch {
    // A cache that cannot be written only means asking again sooner.
  }
}

async function getJson(url: string): Promise<unknown> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as unknown;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSecondary(): Promise<FxQuote | null> {
  for (const url of SECONDARY) {
    const q = parseCurrencyApi(await getJson(url));
    if (q) return q;
  }
  return null;
}

/** What the last check did, for the settings screen. Memory only. */
export interface FxStatus {
  checking: boolean;
  /** Epoch ms of the last check that finished, this session. */
  lastCheckAt: number | null;
  /** Why the last check did not produce a rate; null if it did (or none ran). */
  lastFailure: Exclude<FxDecision, { ok: true }>['reason'] | null;
}

export const useFxStatus = create<FxStatus>(() => ({ checking: false, lastCheckAt: null, lastFailure: null }));

let inFlight: Promise<FxRefreshResult> | null = null;

export type FxRefreshResult =
  | { kind: 'skipped'; cache: FxCache }
  | { kind: 'updated'; cache: FxCache; corroborated: boolean }
  | { kind: 'failed'; cache: FxCache; reason: Exclude<FxDecision, { ok: true }>['reason'] };

/**
 * Fetches a fresh rate if one is due (or `force`), and caches it if it passes
 * the plausibility rule. Never throws. Never writes to the ledger store — the
 * caller decides whether the rate is applied (it must not be when the owner
 * has turned the automatic rate off).
 */
export function refreshFx(options: { force?: boolean; now?: number } = {}): Promise<FxRefreshResult> {
  if (inFlight) return inFlight;
  inFlight = (async (): Promise<FxRefreshResult> => {
    const now = options.now ?? Date.now();
    const cache = await readFxCache();
    // Even a forced refresh waits a minute between attempts.
    const tooSoon = cache.lastAttemptAt != null && now >= cache.lastAttemptAt && now - cache.lastAttemptAt < 60_000;
    if (tooSoon || (!options.force && !fxFetchDue(cache, now))) return { kind: 'skipped', cache };

    useFxStatus.setState({ checking: true });
    const attempted: FxCache = { ...cache, lastAttemptAt: now };
    await writeFxCache(attempted);
    try {
      const primary = parseErApi(await getJson(PRIMARY));
      // The second provider is asked when the first failed, or when the first
      // moved too far to be believed on its own (it may be a real devaluation,
      // which only a second, agreeing source can confirm).
      const needSecond = primary == null || !withinJump(primary.rate, cache.rate);
      const secondary = needSecond ? await fetchSecondary() : null;
      const decision = chooseRate([primary, secondary], cache.rate, Date.now());
      if (!decision.ok) {
        useFxStatus.setState({ lastFailure: decision.reason });
        return { kind: 'failed', cache: attempted, reason: decision.reason };
      }
      const next: FxCache = {
        rate: roundRate(decision.quote.rate),
        asOf: decision.quote.asOf,
        source: decision.quote.source,
        lastSuccessAt: now,
        lastAttemptAt: now,
      };
      await writeFxCache(next);
      useFxStatus.setState({ lastFailure: null });
      return { kind: 'updated', cache: next, corroborated: decision.corroborated };
    } finally {
      useFxStatus.setState({ checking: false, lastCheckAt: Date.now() });
    }
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
