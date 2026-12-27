import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { deflateSync, inflateSync } from 'fflate';
import { Platform } from 'react-native';
import { create } from 'zustand';
import type { StateStorage } from 'zustand/middleware';
import {
  base64Decode,
  base64Encode,
  createKeyRing,
  createSealedStorage,
  type EnvelopeCrypto,
  type KeyValueBackend,
  type KeyVault,
  type LockReason,
  type PlainReason,
  type SealedStatus,
} from '../domain/cryptoEnvelope';

/**
 * Encrypted storage for everything the app keeps on the phone.
 *
 * AsyncStorage is an ordinary database file in the app's private folder. On a
 * healthy, locked phone nothing else can read it — but a backup, a file
 * manager on a rooted device, or a repair shop with the right cable can. So
 * every value is sealed with XChaCha20-Poly1305 before it is written, under a
 * random 256-bit key that lives only in the platform keystore (Android
 * Keystore / iOS Keychain, via expo-secure-store) and is never backed up or
 * synced.
 *
 * All the rules — the format, the migration from unencrypted saves, what
 * happens when the key is missing — live in `domain/cryptoEnvelope.ts`, where
 * they are pure and tested. This file only plugs in the four real things:
 * the disk, the keystore, the cipher and the random source.
 *
 * Every native module is loaded lazily inside a try/catch. This file runs
 * before the first frame; if it threw, the app would not open at all — and an
 * app that will not open cannot even show a backup-restore screen.
 */

/** The keystore entry holding the storage key. */
const KEY_NAME = 'masari.storage.key.v1';

// ---------------------------------------------------------------------------
// The four real things.
// ---------------------------------------------------------------------------

const backend: KeyValueBackend = {
  getItem: (name) => AsyncStorage.getItem(name),
  setItem: (name, value) => AsyncStorage.setItem(name, value),
  removeItem: (name) => AsyncStorage.removeItem(name),
};

type SecureStoreModule = typeof import('expo-secure-store');
type ExpoCryptoModule = typeof import('expo-crypto');

let secureStore: SecureStoreModule | null | undefined;
function loadSecureStore(): SecureStoreModule | null {
  if (secureStore !== undefined) return secureStore;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    secureStore = require('expo-secure-store') as SecureStoreModule;
  } catch {
    secureStore = null;
  }
  return secureStore;
}

let expoCrypto: ExpoCryptoModule | null | undefined;
function loadExpoCrypto(): ExpoCryptoModule | null {
  if (expoCrypto !== undefined) return expoCrypto;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    expoCrypto = require('expo-crypto') as ExpoCryptoModule;
  } catch {
    // An APK built before expo-crypto was added. Storage then stays
    // unencrypted, exactly as it was on that APK, rather than failing.
    expoCrypto = null;
  }
  return expoCrypto;
}

/**
 * Secure random bytes, or an exception — never a weak fallback. A key or a
 * nonce drawn from Math.random would look fine and protect nothing.
 *
 * `getRandomValues` is used rather than expo-crypto's `getRandomBytes`
 * because the latter quietly substitutes Math.random in some development
 * configurations.
 */
function secureRandomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  const native = loadExpoCrypto();
  if (native && typeof native.getRandomValues === 'function') {
    native.getRandomValues(out);
    return out;
  }
  const web = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (web && typeof web.getRandomValues === 'function') {
    web.getRandomValues(out);
    return out;
  }
  throw new Error('no secure random source on this device');
}

const crypto: EnvelopeCrypto = {
  cipher: {
    seal: (key, nonce, plaintext, aad) => xchacha20poly1305(key, nonce, aad).encrypt(plaintext),
    open: (key, nonce, sealed, aad) => xchacha20poly1305(key, nonce, aad).decrypt(sealed),
  },
  randomBytes: secureRandomBytes,
  // Pure JavaScript, no native code: present in every build that has this file.
  compression: {
    // Level 1: a ledger is so repetitive that the fastest setting already
    // shrinks it several-fold, and this runs on the UI's JavaScript thread.
    deflate: (data) => deflateSync(data, { level: 1 }),
    inflate: (data) => inflateSync(data),
  },
};

/**
 * The keystore. `null` on web, which has none: there, values are stored as
 * they always were.
 */
function createVault(): KeyVault | null {
  if (Platform.OS === 'web') return null;

  const options = () => {
    const ss = loadSecureStore();
    // After first unlock, so a notification action handled while the phone
    // is locked can still read the ledger; this device only, so the key is
    // never copied into a backup or onto another phone.
    return ss ? { keychainAccessible: ss.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY } : {};
  };

  return {
    async load() {
      const ss = loadSecureStore();
      // Throwing — not returning null — is deliberate: "could not ask" must
      // never be mistaken for "there is no key".
      if (!ss) throw new Error('expo-secure-store is not available');
      if (!(await ss.isAvailableAsync())) throw new Error('the keystore is not available');
      const stored = await ss.getItemAsync(KEY_NAME, options());
      if (stored == null) return null;
      const key = base64Decode(stored);
      if (!key) throw new Error('the stored key is not readable');
      return key;
    },
    async save(key) {
      const ss = loadSecureStore();
      if (!ss) throw new Error('expo-secure-store is not available');
      await ss.setItemAsync(KEY_NAME, base64Encode(key), options());
    },
  };
}

// ---------------------------------------------------------------------------
// Status, for the UI.
// ---------------------------------------------------------------------------

export interface SecureStorageStatus {
  /**
   * `idle`      nothing read yet
   * `encrypted` the ledger is sealed on disk
   * `plain`     the ledger is stored unencrypted — `plainReason` says why
   * `locked`    a saved ledger exists and cannot be opened — `lockReason`
   *             says why. THE APP IS SHOWING AN EMPTY LEDGER, AND NOTHING IS
   *             BEING SAVED, until `retrySecureStorage` succeeds or the owner
   *             calls `startFreshSecureStorage`.
   */
  state: SealedStatus['state'];
  lockReason: LockReason | null;
  plainReason: PlainReason | null;
  /** The last save did not reach the disk. It is retried on the next change. */
  writeFailed: boolean;
  /**
   * A copy of an unreadable ledger is kept on this phone under a backup key.
   * It is made the moment the ledger locks because its key is missing (and
   * again, if needed, when the owner chooses to start fresh). It can be
   * retried (`recoverLockedCopy`) or deleted (`discardLockedCopy`).
   */
  hasLockedCopy: boolean;
}

export const useSecureStorageStatus = create<SecureStorageStatus>(() => ({
  state: 'idle',
  lockReason: null,
  plainReason: null,
  writeFailed: false,
  hasLockedCopy: false,
}));

/** True while a saved ledger exists that this phone cannot open. */
export function isSecureStorageLocked(): boolean {
  return useSecureStorageStatus.getState().state === 'locked';
}

// ---------------------------------------------------------------------------
// The two stores, sharing one key.
// ---------------------------------------------------------------------------

const keys = createKeyRing(createVault(), secureRandomBytes);

/** Yields to the event loop so the frame that triggered a save paints first. */
const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * A ledger somebody has actually set up. Only such a state is worth keeping
 * as the "previous" copy — otherwise a blank ledger saved by mistake would,
 * one launch later, replace the very copy that could undo it.
 */
function isOnboardedSave(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as { state?: { settings?: { onboarded?: unknown } } };
    return parsed?.state?.settings?.onboarded === true;
  } catch {
    return false;
  }
}

/** Slots the ledger store has used, so their set-aside copies can be found. */
const ledgerSlots = new Set<string>();

const ledgerStore = createSealedStorage({
  backend,
  keys,
  crypto,
  // The ledger is never overwritten while it cannot be read.
  onUnreadable: 'hold',
  // Zustand parses whatever comes back; anything that is not JSON would throw
  // inside it, hydrate empty, and be saved over. Caught here instead.
  validate: isJson,
  keepPrevious: isOnboardedSave,
  defer: nextTick,
  onStatus: (s) => {
    useSecureStorageStatus.setState({
      state: s.state,
      lockReason: s.lockReason,
      plainReason: s.plainReason,
      writeFailed: s.writeFailed,
    });
  },
});

async function refreshLockedCopyFlag(): Promise<void> {
  try {
    const found = await ledgerStore.setAside([...ledgerSlots]);
    useSecureStorageStatus.setState({ hasLockedCopy: found.length > 0 });
  } catch {
    // Unknown is shown as "none".
  }
}

/**
 * The storage adapter for the ledger store (zustand `StateStorage`).
 *
 * Reads return the saved JSON whether it was stored sealed or, by an older
 * build, in the clear. Writes are sealed. Neither ever rejects: a storage
 * error inside zustand's hydration makes it start empty and save over
 * whatever was there, which is the one outcome this exists to prevent.
 */
export const secureStorage: StateStorage = {
  async getItem(name) {
    ledgerSlots.add(name);
    try {
      const value = await ledgerStore.getItem(name);
      void refreshLockedCopyFlag();
      return value;
    } catch {
      // The disk itself could not be read. Reported as empty — and because
      // nothing was read, nothing is known to be at risk from the next write
      // that the previous, unencrypted adapter would not also have risked.
      return null;
    }
  },
  async setItem(name, value) {
    ledgerSlots.add(name);
    await ledgerStore.setItem(name, value);
  },
  async removeItem(name) {
    try {
      await ledgerStore.removeItem(name);
    } catch {
      // Never rejects.
    }
  },
};

/** Resolves once every queued save has reached the disk. */
export function flushSecureStorage(): Promise<void> {
  return ledgerStore.flush();
}

/**
 * Asks the keystore again. Returns true when the saved ledger became readable;
 * the caller must then reload it: `await useLedger.persist.rehydrate()`.
 */
export async function retrySecureStorage(): Promise<boolean> {
  try {
    return await ledgerStore.retry();
  } catch {
    return false;
  }
}

/**
 * The owner's decision to carry on with an empty ledger on this phone. The
 * unreadable one is kept (see `hasLockedCopy`), saving resumes, and the usual
 * next step is to restore from the cloud or from a backup file.
 *
 * Returns false if the unreadable ledger could not be set aside safely — in
 * which case nothing has changed and it is still protected.
 */
export async function startFreshSecureStorage(): Promise<boolean> {
  try {
    await ledgerStore.startFresh();
    await refreshLockedCopyFlag();
    return true;
  } catch {
    return false;
  }
}

/**
 * Tries once more to open the ledger that was set aside. On success it has
 * replaced the current one on disk and the caller must reload it:
 * `await useLedger.persist.rehydrate()`.
 */
export async function recoverLockedCopy(): Promise<boolean> {
  let recovered = false;
  for (const name of ledgerSlots) {
    if (await ledgerStore.recoverSetAside(name)) recovered = true;
  }
  await refreshLockedCopyFlag();
  return recovered;
}

/** Permanently deletes the ledger that was set aside. Cannot be undone. */
export async function discardLockedCopy(): Promise<void> {
  for (const name of ledgerSlots) await ledgerStore.discardSetAside(name);
  await refreshLockedCopyFlag();
}

/**
 * Puts back the ledger as it was when the PREVIOUS session started — one
 * generation of undo, kept sealed next to the live one. On success the caller
 * must reload it: `await useLedger.persist.rehydrate()`.
 */
export async function restorePreviousSession(): Promise<boolean> {
  let restored = false;
  for (const name of ledgerSlots) {
    if (await ledgerStore.restorePrevious(name)) restored = true;
  }
  return restored;
}

// ---------------------------------------------------------------------------
// The sign-in session.
// ---------------------------------------------------------------------------

const sessionStore = createSealedStorage({
  backend,
  keys,
  crypto,
  // A session that cannot be read is simply a signed-out state; it is not
  // worth holding the app for, and the next sign-in replaces it.
  onUnreadable: 'discard',
});

/**
 * Storage for the Supabase session, sealed with the same key.
 *
 * The session's refresh token opens the whole cloud copy of the ledger. Left
 * in the clear beside an encrypted ledger, it would be the easier thing to
 * steal and would make the encryption next to it decorative.
 *
 * A session saved by an older build, unencrypted, is read as-is (so nobody is
 * signed out by this update) and sealed the next time it is refreshed.
 */
export const secureSessionStorage = {
  async getItem(name: string): Promise<string | null> {
    try {
      return await sessionStore.getItem(name);
    } catch {
      return null;
    }
  },
  async setItem(name: string, value: string): Promise<void> {
    await sessionStore.setItem(name, value);
  },
  async removeItem(name: string): Promise<void> {
    try {
      await sessionStore.removeItem(name);
    } catch {
      // Never rejects.
    }
  },
};
