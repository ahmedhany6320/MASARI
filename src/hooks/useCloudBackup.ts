import { useEffect } from 'react';
import { AppState } from 'react-native';
import { backupNow, initCloudBackupStatus, isDirty, markDirty, unlink, useCloudBackupStatus } from '../lib/cloudBackup';
import { supabase } from '../lib/supabase';
import { useLedger } from '../store/useLedger';

/** Push this long after the LAST change, so a burst of edits makes one upload. */
export const BACKUP_DEBOUNCE_MS = 25_000;

/**
 * Automatic cloud backup (see src/lib/cloudBackup.ts for the guards).
 *
 * Mount once, in the root layout. With no backend configured it does nothing
 * at all; with one, it pushes 25 s after the last change and immediately when
 * the app goes to the background — only while someone is signed in.
 */
export function useCloudBackup(): void {
  const hydrated = useLedger((s) => s.hydrated);

  useEffect(() => {
    const sb = supabase;
    if (!sb || !hydrated) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let alive = true;

    const schedule = () => {
      if (timer) clearTimeout(timer);
      useCloudBackupStatus.setState((s) => (s.state === 'idle' ? { state: 'waiting' } : s));
      timer = setTimeout(() => {
        timer = null;
        void backupNow();
      }, BACKUP_DEBOUNCE_MS);
    };

    const flush = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      void backupNow();
    };

    // A change made in an earlier session that never reached the cloud.
    void initCloudBackupStatus().then(async (m) => {
      // A ledger that is not set up is not the cloud's ledger, whatever the
      // saved link says (see `unlink`).
      if (!useLedger.getState().settings.onboarded) await unlink();
      if (alive && m.dirty) schedule();
    });

    // Every change to what a backup contains.
    const unsubscribe = useLedger.subscribe((s, prev) => {
      if (!s.hydrated || !prev.hydrated) return;
      const a = s.settings;
      const b = prev.settings;
      // "Erase everything" (or any reset): this phone no longer holds the cloud's ledger.
      if (b.onboarded && !a.onboarded) void unlink();
      if (
        s.ledger !== prev.ledger ||
        a.lang !== b.lang ||
        a.theme !== b.theme ||
        a.fxRate !== b.fxRate ||
        a.onboarded !== b.onboarded
      ) {
        markDirty();
        schedule();
      }
    });

    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'background' && (timer || isDirty())) flush();
    });

    // Signing in is when a pending change can finally go — or when the owner
    // learns the cloud already holds a copy and must choose.
    const { data: auth } = sb.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || !session) {
        if (event === 'SIGNED_OUT') void unlink();
        useCloudBackupStatus.setState({ state: 'off' });
        return;
      }
      if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') {
        useCloudBackupStatus.setState((s) => (s.state === 'off' ? { state: 'idle' } : s));
        if (isDirty() || event === 'SIGNED_IN') schedule();
      }
    });

    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      unsubscribe();
      appState.remove();
      auth.subscription.unsubscribe();
    };
  }, [hydrated]);
}
