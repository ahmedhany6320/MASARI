/**
 * Live AED→EGP rate — the pure part.
 *
 * Fetching lives in `src/lib/fxRate.ts`. Everything that decides whether a
 * number from the internet is allowed to become the rate the app plans with
 * lives here, where it is tested: parsing two providers' shapes, the
 * plausibility check, and how old a rate may be before it is called stale.
 *
 * THE PLAUSIBILITY RULE (documented because it is a judgment call)
 *
 *   1. Absolute band. A rate outside [FX_MIN, FX_MAX] EGP per AED is rejected
 *      outright. In 2026 the rate is around 13–14; the band is wide enough to
 *      survive years of devaluation and narrow enough to reject a provider
 *      returning the rate upside-down (≈0.07) or in the wrong unit.
 *
 *   2. Relative band. Against the previous GOOD live rate, a move of more than
 *      FX_MAX_JUMP (20 %) is suspicious. Normal daily moves are well under 1 %.
 *
 *   3. Corroboration. Egypt has devalued overnight by far more than 20 %
 *      (March 2024: roughly +60 %), and a rule that rejected that forever would
 *      leave the app planning with a dead rate. So a jump beyond the relative
 *      band IS accepted when two independent providers agree with each other
 *      to within FX_AGREE (2 %). One provider alone can never move the rate by
 *      more than the band.
 *
 *   With no previous good live rate (first run), only the absolute band
 *   applies — the manually typed or default rate is not used as a reference,
 *   because it may be the very thing that is out of date.
 */

/** EGP per AED. Below this, the number is not an AED→EGP rate. */
export const FX_MIN = 2;
/** EGP per AED. Above this, the number is not an AED→EGP rate. */
export const FX_MAX = 200;
/** Largest single move accepted from one provider: 20 %. */
export const FX_MAX_JUMP = 0.2;
/** Two providers "agree" when within 2 % of each other. */
export const FX_AGREE = 0.02;

/** A rate older than this is shown as stale, never as current. */
export const FX_STALE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
/** After a successful fetch, do not ask again for this long. */
export const FX_REFRESH_EVERY_MS = 24 * 60 * 60 * 1000;
/** After a failed attempt, wait at least this long before trying again. */
export const FX_RETRY_AFTER_MS = 6 * 60 * 60 * 1000;

export type FxSource = 'er-api' | 'currency-api';

export interface FxQuote {
  /** EGP per AED. */
  rate: number;
  /** When the provider says the rate was published (epoch ms). */
  asOf: number;
  source: FxSource;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function positiveNumber(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * open.er-api.com/v6/latest/AED
 *
 *   { "result": "success", "base_code": "AED",
 *     "time_last_update_unix": 1766793751, "rates": { "EGP": 13.47, ... } }
 */
export function parseErApi(json: unknown): FxQuote | null {
  if (!isObject(json)) return null;
  if (json.result !== 'success') return null;
  if (typeof json.base_code === 'string' && json.base_code.toUpperCase() !== 'AED') return null;
  if (!isObject(json.rates)) return null;
  const rate = positiveNumber(json.rates.EGP);
  const unix = positiveNumber(json.time_last_update_unix);
  if (rate == null || unix == null) return null;
  return { rate, asOf: Math.round(unix * 1000), source: 'er-api' };
}

/**
 * fawazahmed0 currency-api (jsDelivr / Cloudflare Pages), /v1/currencies/aed.json
 *
 *   { "date": "2026-12-26", "aed": { "egp": 13.46, ... } }
 *
 * The date is a calendar day; it is read as midnight UTC of that day.
 */
export function parseCurrencyApi(json: unknown): FxQuote | null {
  if (!isObject(json)) return null;
  if (typeof json.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(json.date)) return null;
  const asOf = Date.parse(`${json.date}T00:00:00Z`);
  if (!Number.isFinite(asOf)) return null;
  if (!isObject(json.aed)) return null;
  const rate = positiveNumber(json.aed.egp);
  if (rate == null) return null;
  return { rate, asOf, source: 'currency-api' };
}

export function withinAbsoluteBand(rate: number): boolean {
  return Number.isFinite(rate) && rate >= FX_MIN && rate <= FX_MAX;
}

export function withinJump(rate: number, previous: number | null): boolean {
  if (previous == null || !(previous > 0)) return true;
  return Math.abs(rate / previous - 1) <= FX_MAX_JUMP;
}

export function agree(a: number, b: number): boolean {
  if (!(a > 0) || !(b > 0)) return false;
  return Math.abs(a / b - 1) <= FX_AGREE;
}

export type FxDecision =
  | { ok: true; quote: FxQuote; corroborated: boolean }
  | { ok: false; reason: 'no-quote' | 'out-of-range' | 'implausible-jump' | 'from-the-future' };

/**
 * Picks the rate to adopt from what the providers returned, or says why none.
 *
 * `quotes` is in order of preference (primary first). `previous` is the last
 * GOOD live rate, not whatever is in settings. `now` bounds `asOf`: a quote
 * dated more than a day ahead is a broken clock somewhere and is refused.
 */
export function chooseRate(
  quotes: (FxQuote | null)[],
  previous: number | null,
  now: number,
): FxDecision {
  const sane = quotes.filter(
    (q): q is FxQuote => q != null && withinAbsoluteBand(q.rate),
  );
  if (quotes.every((q) => q == null)) return { ok: false, reason: 'no-quote' };
  if (sane.length === 0) return { ok: false, reason: 'out-of-range' };
  const timely = sane.filter((q) => q.asOf <= now + 24 * 60 * 60 * 1000);
  if (timely.length === 0) return { ok: false, reason: 'from-the-future' };

  const plausible = timely.find((q) => withinJump(q.rate, previous));
  if (plausible) return { ok: true, quote: plausible, corroborated: false };

  // Every quote is a big jump. Accept only if two providers agree.
  for (let i = 0; i < timely.length; i++) {
    for (let j = i + 1; j < timely.length; j++) {
      const a = timely[i] as FxQuote;
      const b = timely[j] as FxQuote;
      if (a.source !== b.source && agree(a.rate, b.rate)) {
        return { ok: true, quote: a, corroborated: true };
      }
    }
  }
  return { ok: false, reason: 'implausible-jump' };
}

/** True when a rate published at `asOf` should be labelled stale at `now`. */
export function isFxStale(asOf: number | null, now: number): boolean {
  if (asOf == null || !Number.isFinite(asOf)) return true;
  return now - asOf > FX_STALE_AFTER_MS;
}

export interface FxSchedule {
  /** Last successful fetch (epoch ms). */
  lastSuccessAt: number | null;
  /** Last attempt, successful or not (epoch ms). */
  lastAttemptAt: number | null;
}

/** Whether the app may go to the network for a rate now. */
export function fxFetchDue(s: FxSchedule, now: number): boolean {
  if (s.lastAttemptAt != null && now >= s.lastAttemptAt && now - s.lastAttemptAt < FX_RETRY_AFTER_MS) {
    return false;
  }
  if (s.lastSuccessAt != null && now >= s.lastSuccessAt && now - s.lastSuccessAt < FX_REFRESH_EVERY_MS) {
    return false;
  }
  return true;
}

/** Rounds a rate to 4 decimals for storage and display. */
export function roundRate(rate: number): number {
  return Math.round(rate * 10_000) / 10_000;
}
