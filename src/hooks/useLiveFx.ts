import { useEffect } from 'react';
import { AppState } from 'react-native';
import { readFxCache, refreshFx, type FxCache } from '../lib/fxRate';
import { useSecureStorageStatus } from '../lib/secureStorage';
import { useLedger } from '../store/useLedger';

/**
 * Applies a cached live rate to settings — only while the automatic rate is
 * ON. With it off, the rate the owner typed is never touched.
 *
 * Without `force`, only a rate NEWER than the one already applied is written,
 * so a rate typed by hand (with automatic still on) stands until the next
 * day's rate is published. `force` is for the moment the owner switches the
 * automatic rate back on, or taps "update now".
 */
export function applyLiveRate(cache: FxCache, force = false): boolean {
  const { settings, setFxRate, setFxUpdatedAt } = useLedger.getState();
  if (!settings.fxAuto) return false;
  if (cache.rate == null || cache.asOf == null) return false;
  const newer = settings.fxUpdatedAt == null || cache.asOf > settings.fxUpdatedAt;
  if (!force && !newer) return false;
  if (settings.fxRate !== cache.rate) setFxRate(cache.rate);
  if (settings.fxUpdatedAt !== cache.asOf) setFxUpdatedAt(cache.asOf);
  return true;
}

/** Fetches now (subject to a one-minute floor) and applies the result. */
export async function refreshLiveRateNow(): Promise<boolean> {
  const res = await refreshFx({ force: true });
  return applyLiveRate(res.cache, res.kind === 'updated');
}

/** Called when the owner turns the automatic rate on: use the last good live rate at once. */
export async function applyCachedLiveRate(): Promise<boolean> {
  return applyLiveRate(await readFxCache(), true);
}

/**
 * Keeps `settings.fxRate` on the live AED→EGP rate, at most once a day
 * (see FX_REFRESH_EVERY_MS / FX_RETRY_AFTER_MS in src/domain/fx.ts).
 *
 * Mount once, in the root layout. Does nothing until the ledger has loaded,
 * while saved data is locked, or when the automatic rate is off.
 */
export function useLiveFx(): void {
  const hydrated = useLedger((s) => s.hydrated);
  const fxAuto = useLedger((s) => s.settings.fxAuto);
  const locked = useSecureStorageStatus((s) => s.state === 'locked');

  useEffect(() => {
    if (!hydrated || !fxAuto || locked) return;
    let cancelled = false;

    const run = async () => {
      const res = await refreshFx();
      if (!cancelled) applyLiveRate(res.cache);
    };

    void run();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void run();
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, [hydrated, fxAuto, locked]);
}
