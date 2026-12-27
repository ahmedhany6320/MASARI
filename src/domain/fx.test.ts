import { describe, expect, it } from 'vitest';
import {
  chooseRate,
  FX_REFRESH_EVERY_MS,
  FX_RETRY_AFTER_MS,
  FX_STALE_AFTER_MS,
  fxFetchDue,
  isFxStale,
  parseCurrencyApi,
  parseErApi,
  roundRate,
  type FxQuote,
} from './fx';

const NOW = Date.parse('2026-12-27T10:00:00Z');

const erApi = (egp: unknown, extra: Record<string, unknown> = {}) => ({
  result: 'success',
  base_code: 'AED',
  time_last_update_unix: Math.floor(Date.parse('2026-12-27T00:02:31Z') / 1000),
  rates: { AED: 1, USD: 0.2723, EGP: egp },
  ...extra,
});

const currencyApi = (egp: unknown, date = '2026-12-26') => ({ date, aed: { usd: 0.2723, egp } });

describe('parsing the two providers', () => {
  it('reads open.er-api.com', () => {
    expect(parseErApi(erApi(13.4721))).toEqual({
      rate: 13.4721,
      asOf: Date.parse('2026-12-27T00:02:31Z'),
      source: 'er-api',
    });
  });

  it('rejects an er-api error, a different base, or a missing EGP', () => {
    expect(parseErApi({ result: 'error', 'error-type': 'unsupported-code' })).toBeNull();
    expect(parseErApi(erApi(13.4, { base_code: 'USD' }))).toBeNull();
    expect(parseErApi(erApi(undefined))).toBeNull();
    expect(parseErApi(erApi(-1))).toBeNull();
    expect(parseErApi(erApi('abc'))).toBeNull();
    expect(parseErApi(null)).toBeNull();
    expect(parseErApi('<html>')).toBeNull();
    expect(parseErApi([])).toBeNull();
  });

  it('reads the currency-api JSON', () => {
    expect(parseCurrencyApi(currencyApi(13.46))).toEqual({
      rate: 13.46,
      asOf: Date.parse('2026-12-26T00:00:00Z'),
      source: 'currency-api',
    });
  });

  it('rejects a currency-api payload of the wrong shape', () => {
    expect(parseCurrencyApi({ date: '26/12/2026', aed: { egp: 13 } })).toBeNull();
    expect(parseCurrencyApi({ date: '2026-12-26', usd: { egp: 50 } })).toBeNull();
    expect(parseCurrencyApi(currencyApi(0))).toBeNull();
    expect(parseCurrencyApi(currencyApi(Number.NaN))).toBeNull();
    expect(parseCurrencyApi(undefined)).toBeNull();
  });
});

const q = (rate: number, source: FxQuote['source'] = 'er-api', asOf = NOW - 3_600_000): FxQuote => ({
  rate,
  source,
  asOf,
});

describe('the plausibility rule', () => {
  it('takes the primary when it is within 20 % of the last good rate', () => {
    const d = chooseRate([q(13.5), q(13.4, 'currency-api')], 13.4, NOW);
    expect(d).toEqual({ ok: true, quote: q(13.5), corroborated: false });
  });

  it('falls back to the second provider when the first is missing or implausible', () => {
    expect(chooseRate([null, q(13.4, 'currency-api')], 13.4, NOW)).toMatchObject({
      ok: true,
      quote: { source: 'currency-api' },
    });
    // er-api answered with the inverse (AED per EGP): out of the absolute band.
    expect(chooseRate([q(0.074), q(13.4, 'currency-api')], 13.4, NOW)).toMatchObject({
      ok: true,
      quote: { rate: 13.4 },
    });
  });

  it('refuses a big jump that only one provider reports', () => {
    expect(chooseRate([q(19)], 13.4, NOW)).toEqual({ ok: false, reason: 'implausible-jump' });
    expect(chooseRate([q(19), q(13.9, 'currency-api')], 13.4, NOW)).toMatchObject({
      ok: true,
      quote: { rate: 13.9 },
    });
  });

  it('accepts a real devaluation when two providers agree on it', () => {
    const d = chooseRate([q(21.4), q(21.1, 'currency-api')], 13.4, NOW);
    expect(d).toEqual({ ok: true, quote: q(21.4), corroborated: true });
  });

  it('does not count one provider twice as corroboration', () => {
    expect(chooseRate([q(21.4), q(21.3)], 13.4, NOW)).toEqual({ ok: false, reason: 'implausible-jump' });
  });

  it('with no previous good rate, applies only the absolute band', () => {
    expect(chooseRate([q(25)], null, NOW)).toMatchObject({ ok: true, quote: { rate: 25 } });
    expect(chooseRate([q(1.5)], null, NOW)).toEqual({ ok: false, reason: 'out-of-range' });
    expect(chooseRate([q(500)], null, NOW)).toEqual({ ok: false, reason: 'out-of-range' });
  });

  it('says when nothing came back at all', () => {
    expect(chooseRate([null, null], 13.4, NOW)).toEqual({ ok: false, reason: 'no-quote' });
    expect(chooseRate([], 13.4, NOW)).toEqual({ ok: false, reason: 'no-quote' });
  });

  it('refuses a quote dated well in the future', () => {
    expect(chooseRate([q(13.4, 'er-api', NOW + 3 * 86_400_000)], 13.4, NOW)).toEqual({
      ok: false,
      reason: 'from-the-future',
    });
  });
});

describe('staleness and schedule', () => {
  it('labels a rate stale after three days, or when it has no date', () => {
    expect(isFxStale(NOW - FX_STALE_AFTER_MS + 1, NOW)).toBe(false);
    expect(isFxStale(NOW - FX_STALE_AFTER_MS - 1, NOW)).toBe(true);
    expect(isFxStale(null, NOW)).toBe(true);
  });

  it('fetches at most once a day after a success, and backs off after a failure', () => {
    expect(fxFetchDue({ lastSuccessAt: null, lastAttemptAt: null }, NOW)).toBe(true);
    expect(fxFetchDue({ lastSuccessAt: NOW - 3_600_000, lastAttemptAt: NOW - 3_600_000 }, NOW)).toBe(false);
    expect(
      fxFetchDue({ lastSuccessAt: NOW - FX_REFRESH_EVERY_MS - 1, lastAttemptAt: NOW - FX_REFRESH_EVERY_MS - 1 }, NOW),
    ).toBe(true);
    // Failed an hour ago: wait.
    expect(fxFetchDue({ lastSuccessAt: null, lastAttemptAt: NOW - 3_600_000 }, NOW)).toBe(false);
    expect(fxFetchDue({ lastSuccessAt: null, lastAttemptAt: NOW - FX_RETRY_AFTER_MS - 1 }, NOW)).toBe(true);
    // A clock that went backwards does not block forever.
    expect(fxFetchDue({ lastSuccessAt: NOW + 86_400_000 * 10, lastAttemptAt: NOW + 86_400_000 * 10 }, NOW)).toBe(true);
  });

  it('rounds to four decimals', () => {
    expect(roundRate(13.472149)).toBe(13.4721);
  });
});
