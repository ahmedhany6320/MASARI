import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { useLedger } from '../store/useLedger';
import { isSecureStorageLocked } from './secureStorage';
import { supabase } from './supabase';
import { pushLedger } from './sync';

/**
 * Automatic cloud backup.
 *
 * When someone is signed in, the whole ledger is pushed (with the same
 * `pushLedger` the manual button uses) a short while after the last change and
 * when the app goes to the background. It ONLY ever pushes; it never pulls —
 * replacing what is on the phone stays a deliberate, confirmed action.
 *
 * The one way an automatic push could destroy data is by overwriting a good
 * cloud copy with a fresh phone's empty ledger (new phone, signed in before
 * restoring). So the first automatic push for an account on this phone is
 * allowed only when the cloud holds nothing for that account yet. If it does
 * hold data, automatic backup waits (`needs-choice`) until the owner either
 * restores from the cloud or presses "upload" by hand — either of which links
 * this phone to the account (`markLinked`).
 *
 * It also stays out of the way while the ledger is still loading, before
 * onboarding, and while saved data is locked (see secureStorage.ts): in that
 * state the app is showing an EMPTY ledger, which must never reach the cloud.
 */

const META_KEY = 'masari.cloudBackup.v1';

interface Meta {
  /** The account this phone's ledger has been linked to (pushed to or pulled from). */
  linkedUserId: string | null;
  lastOkAt: number | null;
  /** A change has been made since the last successful push. */
  dirty: boolean;
}

export type CloudBackupState =
  /** No backend configured, or nobody signed in. */
  | 'off'
  | 'idle'
  /** Changes are waiting for the debounce. */
  | 'waiting'
  | 'pushing'
  /** The cloud already has data for this account; the owner must choose. */
  | 'needs-choice'
  | 'error';

export interface CloudBackupStatus {
  state: CloudBackupState;
  lastOkAt: number | null;
  /** Safe to show; null after a success. */
  lastError: string | null;
  lastErrorAt: number | null;
}

export const useCloudBackupStatus = create<CloudBackupStatus>(() => ({
  state: 'off',
  lastOkAt: null,
  lastError: null,
  lastErrorAt: null,
}));

let meta: Meta | null = null;

async function loadMeta(): Promise<Meta> {
  if (meta) return meta;
  try {
    const raw = await AsyncStorage.getItem(META_KEY);
    const j = raw ? (JSON.parse(raw) as Partial<Meta>) : {};
    meta = {
      linkedUserId: typeof j.linkedUserId === 'string' ? j.linkedUserId : null,
      lastOkAt: typeof j.lastOkAt === 'number' ? j.lastOkAt : null,
      dirty: j.dirty === true,
    };
  } catch {
    meta = { linkedUserId: null, lastOkAt: null, dirty: false };
  }
  return meta;
}

async function saveMeta(patch: Partial<Meta>): Promise<void> {
  const m = await loadMeta();
  meta = { ...m, ...patch };
  try {
    await AsyncStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch {
    // Worst case: one extra push, or one "waiting" that resolves on the next change.
  }
}

/** Reads the saved state into the status store. Call once at startup. */
export async function initCloudBackupStatus(): Promise<Meta> {
  const m = await loadMeta();
  useCloudBackupStatus.setState({ lastOkAt: m.lastOkAt });
  return m;
}

async function currentUserId(): Promise<string | null> {
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.user.id ?? null;
  } catch {
    return null;
  }
}

/** Whether the cloud already holds a ledger with something in it for this account. */
async function remoteHasData(userId: string): Promise<boolean | 'error'> {
  if (!supabase) return 'error';
  try {
    // Sign-up creates an empty `ledgers` row (0001_init.sql), so the row's
    // existence means nothing; `doc_version` is only set by a real push.
    const led = await supabase
      .from('ledgers')
      .select('doc_version, base_salary, bank_open')
      .eq('user_id', userId)
      .maybeSingle();
    if (led.error) return 'error';
    const row = led.data as { doc_version: number | null; base_salary: number | null; bank_open: number | null } | null;
    if (row && (row.doc_version != null || Number(row.base_salary) > 0 || Number(row.bank_open) !== 0)) return true;
    const tx = await supabase.from('transactions').select('id', { count: 'exact', head: true }).eq('user_id', userId);
    if (tx.error) return 'error';
    return (tx.count ?? 0) > 0;
  } catch {
    return 'error';
  }
}

/** This phone and that account now hold the same ledger; automatic pushes may start. */
export async function markLinked(userId: string, pushedNow = false): Promise<void> {
  const now = Date.now();
  await saveMeta(pushedNow ? { linkedUserId: userId, lastOkAt: now, dirty: false } : { linkedUserId: userId });
  useCloudBackupStatus.setState((s) => ({
    state: s.state === 'needs-choice' || s.state === 'error' ? 'idle' : s.state,
    ...(pushedNow ? { lastOkAt: now, lastError: null, lastErrorAt: null } : {}),
  }));
}

/**
 * Forgets which account this phone's ledger belongs to, so the next automatic
 * push must again find the cloud empty (or wait for the owner's choice).
 *
 * Called on sign-out, and whenever the ledger is not onboarded — after "erase
 * everything", after "start fresh" on a phone whose saved data could not be
 * opened, or on a phone whose app data was copied from another phone. In all
 * of those the phone's ledger is NOT the one in the cloud, even if the same
 * account signs in again.
 */
export async function unlink(): Promise<void> {
  const m = await loadMeta();
  if (m.linkedUserId != null) await saveMeta({ linkedUserId: null });
}

let changeSeq = 0;

/** Records that the ledger changed since the last push. Cheap; call on every change. */
export function markDirty(): void {
  changeSeq++;
  if (meta && !meta.dirty) void saveMeta({ dirty: true });
  else if (!meta) void loadMeta().then((m) => (m.dirty ? undefined : saveMeta({ dirty: true })));
}

export function isDirty(): boolean {
  return meta?.dirty === true;
}

let pushing = false;
let again = false;

export type BackupOutcome = 'pushed' | 'skipped' | 'needs-choice' | 'failed';

/**
 * Pushes the ledger now, if every guard allows it. Never throws, never pulls.
 * Concurrent calls collapse into one push followed by at most one more.
 */
export async function backupNow(): Promise<BackupOutcome> {
  if (!supabase) {
    useCloudBackupStatus.setState({ state: 'off' });
    return 'skipped';
  }
  const st = useLedger.getState();
  if (!st.hydrated || !st.settings.onboarded || isSecureStorageLocked()) return 'skipped';

  const userId = await currentUserId();
  if (!userId) {
    useCloudBackupStatus.setState({ state: 'off' });
    return 'skipped';
  }
  if (pushing) {
    again = true;
    return 'skipped';
  }

  pushing = true;
  try {
    const m = await loadMeta();
    if (m.linkedUserId !== userId) {
      const has = await remoteHasData(userId);
      if (has === 'error') {
        useCloudBackupStatus.setState({ state: 'error', lastError: 'check-failed', lastErrorAt: Date.now() });
        return 'failed';
      }
      if (has) {
        useCloudBackupStatus.setState({ state: 'needs-choice' });
        return 'needs-choice';
      }
      await saveMeta({ linkedUserId: userId });
    }

    useCloudBackupStatus.setState({ state: 'pushing' });
    const seq = changeSeq;
    // Read the state at push time, not when the push was scheduled.
    const now = useLedger.getState();
    if (!now.settings.onboarded || isSecureStorageLocked()) {
      useCloudBackupStatus.setState({ state: 'idle' });
      return 'skipped';
    }
    const res = await pushLedger(now.ledger, {
      lang: now.settings.lang,
      theme: now.settings.theme,
      fxRate: now.settings.fxRate,
      onboarded: now.settings.onboarded,
    });
    if (!res.ok) {
      useCloudBackupStatus.setState({
        state: 'error',
        lastError: res.error ?? 'unknown',
        lastErrorAt: Date.now(),
      });
      return 'failed';
    }
    const at = Date.now();
    await saveMeta({ lastOkAt: at, dirty: seq !== changeSeq });
    useCloudBackupStatus.setState({ state: 'idle', lastOkAt: at, lastError: null, lastErrorAt: null });
    return 'pushed';
  } catch (e) {
    useCloudBackupStatus.setState({
      state: 'error',
      lastError: e instanceof Error ? e.message : String(e),
      lastErrorAt: Date.now(),
    });
    return 'failed';
  } finally {
    pushing = false;
    if (again) {
      again = false;
      void backupNow();
    }
  }
}
