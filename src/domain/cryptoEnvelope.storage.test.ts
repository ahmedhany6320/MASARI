import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { deflateSync, inflateSync } from 'fflate';
import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createJSONStorage, persist } from 'zustand/middleware';
import { createStore } from 'zustand/vanilla';
import {
  COMPRESS_FROM,
  createKeyRing,
  createSealedStorage,
  EnvelopeError,
  isEnvelope,
  KEY_BYTES,
  LOCKED_SUFFIX,
  openText,
  sealText,
  type EnvelopeCrypto,
  type KeyValueBackend,
  type KeyVault,
} from './cryptoEnvelope';

/*
 * The second half of the encryption-at-rest suite: compression inside the
 * envelope, a disk that refuses to read, the copy made the moment a ledger
 * locks, and — the one that matters most — the real zustand `persist`
 * middleware upgrading a pre-encryption save exactly the way the app does.
 *
 * Same real cipher and real compressor the app ships.
 */
const crypto: EnvelopeCrypto = {
  cipher: {
    seal: (key, nonce, plaintext, aad) => xchacha20poly1305(key, nonce, aad).encrypt(plaintext),
    open: (key, nonce, sealed, aad) => xchacha20poly1305(key, nonce, aad).decrypt(sealed),
  },
  randomBytes: (n) => new Uint8Array(nodeRandomBytes(n)),
  compression: {
    deflate: (data) => deflateSync(data, { level: 6 }),
    inflate: (data) => inflateSync(data),
  },
};
const noCompression: EnvelopeCrypto = { cipher: crypto.cipher, randomBytes: crypto.randomBytes };

const newKey = () => new Uint8Array(nodeRandomBytes(KEY_BYTES));
const SLOT = 'masari.ledger.v1';

class MemoryBackend implements KeyValueBackend {
  data = new Map<string, string>();
  failReads = false;
  async getItem(name: string) {
    if (this.failReads) throw new Error('Row too big to fit into CursorWindow');
    return this.data.has(name) ? (this.data.get(name) as string) : null;
  }
  async setItem(name: string, value: string) {
    this.data.set(name, value);
  }
  async removeItem(name: string) {
    this.data.delete(name);
  }
}

class MemoryVault implements KeyVault {
  key: Uint8Array | null = null;
  failLoad = false;
  async load() {
    if (this.failLoad) throw new Error('keystore unavailable');
    return this.key;
  }
  async save(key: Uint8Array) {
    this.key = key;
  }
}

const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

function launch(backend: MemoryBackend, vault: MemoryVault | null, c: EnvelopeCrypto = crypto) {
  const storage = createSealedStorage({
    backend,
    keys: createKeyRing(vault, c.randomBytes),
    crypto: c,
    onUnreadable: 'hold',
    validate: isJson,
  });
  return storage;
}

/** A ledger the size of a couple of years of daily logging. */
function bigLedgerJson(n = 4000): string {
  const tx = Array.from({ length: n }, (_, i) => ({
    id: `0000${i}-aaaa-4bbb-8ccc-${String(i).padStart(12, '0')}`,
    ts: 1_760_000_000_000 + i * 3_600_000,
    type: 'spend',
    cat: 'food',
    acct: i % 3 === 0 ? 'cash' : 'bank',
    amt: (i % 97) + 0.5,
    m: i % 2 ? 'قهوة' : 'Lunch ☕',
  }));
  return JSON.stringify({ state: { ledger: { tx }, settings: { onboarded: true } }, version: 7 });
}

describe('compression inside the envelope', () => {
  it('compresses a large ledger well below its plaintext size, and round-trips it exactly', () => {
    const key = newKey();
    const text = bigLedgerJson();
    const sealed = sealText(text, key, crypto, SLOT);
    // Sealed + base64 is still far smaller than the JSON it holds.
    expect(sealed.length).toBeLessThan(text.length / 3);
    expect(openText(sealed, key, crypto, SLOT)).toEqual({ kind: 'decrypted', text });
  });

  it('leaves short values uncompressed, and still opens them', () => {
    const key = newKey();
    const text = '{"a":1}';
    expect(text.length).toBeLessThan(COMPRESS_FROM);
    const sealed = sealText(text, key, crypto, SLOT);
    expect(openText(sealed, key, noCompression, SLOT).text).toBe(text);
  });

  it('opens values written without compression by a build that has it', () => {
    const key = newKey();
    const text = bigLedgerJson(50);
    const sealed = sealText(text, key, noCompression, SLOT);
    expect(openText(sealed, key, crypto, SLOT).text).toBe(text);
  });

  it('refuses — never garbles — a compressed value when it has no decompressor', () => {
    const key = newKey();
    const sealed = sealText(bigLedgerJson(50), key, crypto, SLOT);
    expect(() => openText(sealed, key, noCompression, SLOT)).toThrowError(EnvelopeError);
    try {
      openText(sealed, key, noCompression, SLOT);
    } catch (e) {
      expect((e as EnvelopeError).code).toBe('unsupported-version');
    }
  });

  it('stores raw when compression would not help, or throws', () => {
    const key = newKey();
    const text = 'x'.repeat(COMPRESS_FROM + 10);
    const throwing: EnvelopeCrypto = {
      ...crypto,
      compression: {
        deflate: () => {
          throw new Error('boom');
        },
        inflate: crypto.compression!.inflate,
      },
    };
    const sealed = sealText(text, key, throwing, SLOT);
    expect(openText(sealed, key, noCompression, SLOT).text).toBe(text);
  });
});

describe('a disk that refuses to read', () => {
  it('locks instead of reading as empty, and nothing is saved over the value', async () => {
    const backend = new MemoryBackend();
    const original = bigLedgerJson(10);
    backend.data.set(SLOT, original);
    backend.failReads = true;

    const storage = launch(backend, new MemoryVault());
    expect(await storage.getItem(SLOT)).toBeNull();
    expect(storage.status()).toMatchObject({ state: 'locked', lockReason: 'read-failed' });

    await storage.setItem(SLOT, JSON.stringify({ state: { settings: { onboarded: false } }, version: 7 }));
    await storage.flush();
    expect(backend.data.get(SLOT)).toBe(original);

    // Start fresh cannot copy what it cannot read, so it refuses and changes nothing.
    await expect(storage.startFresh()).rejects.toThrow();
    expect(backend.data.get(SLOT)).toBe(original);
    expect(storage.status().state).toBe('locked');

    // Once the disk answers, "try again" brings it back.
    backend.failReads = false;
    expect(await storage.retry()).toBe(true);
    expect(await storage.getItem(SLOT)).toBe(original);
  });
});

describe('the copy made the moment a ledger locks', () => {
  async function sealedInstall() {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    const first = launch(backend, vault);
    await first.getItem(SLOT);
    await first.setItem(SLOT, bigLedgerJson(20));
    return { backend, vault, sealed: backend.data.get(SLOT) as string };
  }

  it('copies a sealed ledger whose key is gone to the backup slot before any button is pressed', async () => {
    const { backend, sealed } = await sealedInstall();
    const storage = launch(backend, new MemoryVault());
    expect(await storage.getItem(SLOT)).toBeNull();
    expect(storage.status().lockReason).toBe('key-missing');
    expect(backend.data.get(SLOT)).toBe(sealed);
    expect(backend.data.get(SLOT + LOCKED_SUFFIX)).toBe(sealed);
    expect(await storage.setAside([SLOT])).toEqual([SLOT]);

    // Choosing "start fresh" afterwards does not make a duplicate.
    await storage.startFresh();
    const asideKeys = [...backend.data.keys()].filter((k) => k.startsWith(SLOT + LOCKED_SUFFIX));
    expect(asideKeys).toEqual([SLOT + LOCKED_SUFFIX]);
  });

  it('copies a value no key opens as well', async () => {
    const { backend, sealed } = await sealedInstall();
    const wrong = new MemoryVault();
    wrong.key = newKey();
    const storage = launch(backend, wrong);
    expect(await storage.getItem(SLOT)).toBeNull();
    expect(storage.status().lockReason).toBe('cannot-decrypt');
    expect(backend.data.get(SLOT + LOCKED_SUFFIX)).toBe(sealed);
  });

  it('makes no copy for a keystore that is only briefly unreadable, and leaves none behind after recovery', async () => {
    const { backend, vault } = await sealedInstall();
    vault.failLoad = true;
    const storage = launch(backend, vault);
    expect(await storage.getItem(SLOT)).toBeNull();
    expect(storage.status().lockReason).toBe('vault-error');
    expect(backend.data.has(SLOT + LOCKED_SUFFIX)).toBe(false);
    vault.failLoad = false;
    expect(await storage.retry()).toBe(true);
    expect(backend.data.has(SLOT + LOCKED_SUFFIX)).toBe(false);
  });

  it('removes the lock-time copy when "try again" succeeds', async () => {
    const { backend, vault } = await sealedInstall();
    const key = vault.key;
    vault.key = null; // keystore reports nothing...
    const storage = launch(backend, vault);
    expect(await storage.getItem(SLOT)).toBeNull();
    expect(backend.data.has(SLOT + LOCKED_SUFFIX)).toBe(true);
    vault.key = key; // ...and then finds it again.
    expect(await storage.retry()).toBe(true);
    expect(backend.data.has(SLOT + LOCKED_SUFFIX)).toBe(false);
    expect(storage.status().state).toBe('encrypted');
  });
});

describe('the real zustand persist middleware over sealed storage', () => {
  type S = { ledger: { tx: { amt: number; m: string }[] }; settings: { onboarded: boolean }; add: (amt: number) => void };

  function makeStore(backend: MemoryBackend, vault: MemoryVault | null) {
    const sealed = launch(backend, vault);
    const store = createStore<S>()(
      persist(
        (set) => ({
          ledger: { tx: [] },
          settings: { onboarded: false },
          add: (amt) => set((s) => ({ ledger: { tx: [...s.ledger.tx, { amt, m: 'new' }] } })),
        }),
        {
          name: SLOT,
          version: 7,
          storage: createJSONStorage(() => sealed),
          partialize: (s) => ({ ledger: s.ledger, settings: s.settings }),
        },
      ),
    );
    return { store, sealed };
  }

  const hydrated = (store: ReturnType<typeof makeStore>['store']) =>
    new Promise<void>((resolve) => {
      if (store.persist.hasHydrated()) resolve();
      else store.persist.onFinishHydration(() => resolve());
    });

  it('upgrades an existing install without losing a single record', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    // Exactly what the unencrypted build left under this key.
    const legacy = JSON.stringify({
      state: { ledger: { tx: [{ amt: 18.5, m: 'قهوة ☕' }, { amt: 250, m: 'rent share' }] }, settings: { onboarded: true } },
      version: 7,
    });
    backend.data.set(SLOT, legacy);

    const a = makeStore(backend, vault);
    await hydrated(a.store);
    expect(a.store.getState().ledger.tx).toHaveLength(2);
    expect(a.store.getState().settings.onboarded).toBe(true);
    // Hydrating alone does not rewrite the save.
    expect(backend.data.get(SLOT)).toBe(legacy);

    a.store.getState().add(7);
    await a.sealed.flush();
    const raw = backend.data.get(SLOT) as string;
    expect(isEnvelope(raw)).toBe(true);
    expect(raw).not.toContain('rent share');

    // Next launch: same records, read back through the envelope.
    const b = makeStore(backend, vault);
    await hydrated(b.store);
    expect(b.store.getState().ledger.tx.map((t) => t.amt)).toEqual([18.5, 250, 7]);
    expect(b.store.getState().settings.onboarded).toBe(true);
  });

  it('on a phone whose key is gone, hydrates empty but can never save the empty state over the ledger', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    const a = makeStore(backend, vault);
    await hydrated(a.store);
    a.store.setState({ settings: { onboarded: true } });
    a.store.getState().add(99);
    await a.sealed.flush();
    const sealed = backend.data.get(SLOT) as string;

    const b = makeStore(backend, new MemoryVault());
    await hydrated(b.store);
    expect(b.store.getState().ledger.tx).toHaveLength(0);
    expect(b.sealed.status()).toMatchObject({ state: 'locked', lockReason: 'key-missing' });
    b.store.getState().add(1);
    await b.sealed.flush();
    expect(backend.data.get(SLOT)).toBe(sealed);
    expect(backend.data.get(SLOT + LOCKED_SUFFIX)).toBe(sealed);
  });
});
