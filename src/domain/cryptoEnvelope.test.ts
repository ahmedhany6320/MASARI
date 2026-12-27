import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  base64Decode,
  base64Encode,
  createKeyRing,
  createSealedStorage,
  ENVELOPE_PREFIX,
  EnvelopeError,
  isEnvelope,
  KEY_BYTES,
  LOCKED_SUFFIX,
  NONCE_BYTES,
  openText,
  PREVIOUS_SUFFIX,
  sealText,
  utf8Decode,
  utf8Encode,
  type EnvelopeCrypto,
  type KeyValueBackend,
  type KeyVault,
  type SealedStatus,
} from './cryptoEnvelope';

/*
 * These run against the real cipher the app ships (@noble/ciphers
 * XChaCha20-Poly1305), not a stand-in: the point is to know that what a phone
 * writes today, the same phone can read tomorrow.
 */
const crypto: EnvelopeCrypto = {
  cipher: {
    seal: (key, nonce, plaintext, aad) => xchacha20poly1305(key, nonce, aad).encrypt(plaintext),
    open: (key, nonce, sealed, aad) => xchacha20poly1305(key, nonce, aad).decrypt(sealed),
  },
  randomBytes: (n) => new Uint8Array(nodeRandomBytes(n)),
};

const newKey = () => new Uint8Array(nodeRandomBytes(KEY_BYTES));

/** The shape zustand's persist middleware writes. */
const ledgerJson = (marker: string, onboarded = true) =>
  JSON.stringify({ state: { ledger: { marker, tx: [{ m: 'قهوة ☕ 😀', amt: 18.5 }] }, settings: { onboarded } }, version: 7 });

const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

const isOnboarded = (text: string) => {
  try {
    return JSON.parse(text)?.state?.settings?.onboarded === true;
  } catch {
    return false;
  }
};

class MemoryBackend implements KeyValueBackend {
  data = new Map<string, string>();
  writes = 0;
  failWrites = false;
  async getItem(name: string) {
    return this.data.has(name) ? (this.data.get(name) as string) : null;
  }
  async setItem(name: string, value: string) {
    if (this.failWrites) throw new Error('disk full');
    this.writes++;
    this.data.set(name, value);
  }
  async removeItem(name: string) {
    this.data.delete(name);
  }
}

class MemoryVault implements KeyVault {
  key: Uint8Array | null = null;
  failLoad = false;
  /** Accepts `save` and then does not keep the key — a keystore that lies. */
  dropOnSave = false;
  saves = 0;
  async load() {
    if (this.failLoad) throw new Error('keystore unavailable');
    return this.key;
  }
  async save(key: Uint8Array) {
    this.saves++;
    if (!this.dropOnSave) this.key = key;
  }
}

const SLOT = 'masari.ledger.v1';

/** A fresh "app launch" over the same disk and keystore. */
function launch(backend: MemoryBackend, vault: MemoryVault | null, policy: 'hold' | 'discard' = 'hold') {
  const statuses: SealedStatus[] = [];
  const keys = createKeyRing(vault, crypto.randomBytes);
  const storage = createSealedStorage({
    backend,
    keys,
    crypto,
    onUnreadable: policy,
    validate: isJson,
    keepPrevious: isOnboarded,
    onStatus: (s) => statuses.push(s),
  });
  return { storage, keys, statuses };
}

describe('bytes and text', () => {
  it('round-trips UTF-8 including Arabic, emoji and astral characters', () => {
    const samples = ['', 'plain ascii', 'مصاري — ١٢٣ جنيه', '😀👨‍👩‍👧 𝒜', 'a\u0000b', 'é€𐍈'];
    for (const s of samples) {
      expect(utf8Decode(utf8Encode(s))).toBe(s);
      // And agrees with the platform implementation byte for byte.
      expect(Array.from(utf8Encode(s))).toEqual(Array.from(new TextEncoder().encode(s)));
    }
  });

  it('encodes a lone surrogate as U+FFFD instead of producing invalid UTF-8', () => {
    expect(Array.from(utf8Encode('a\ud800b'))).toEqual(Array.from(new TextEncoder().encode('a\ud800b')));
  });

  it('decodes malformed UTF-8 to U+FFFD rather than throwing', () => {
    expect(utf8Decode(new Uint8Array([0x61, 0xff, 0x62]))).toBe('a\ufffdb');
    expect(utf8Decode(new Uint8Array([0xe2, 0x82]))).toContain('\ufffd');
  });

  it('survives a string long enough to need chunking', () => {
    const big = 'ج'.repeat(50_000) + '😀'.repeat(10_000);
    expect(utf8Decode(utf8Encode(big))).toBe(big);
  });

  it('round-trips base64 at every length and matches the platform', () => {
    for (let n = 0; n < 70; n++) {
      const bytes = new Uint8Array(nodeRandomBytes(n));
      const b64 = base64Encode(bytes);
      expect(b64).toBe(Buffer.from(bytes).toString('base64'));
      expect(Array.from(base64Decode(b64) as Uint8Array)).toEqual(Array.from(bytes));
    }
  });

  it('rejects text that is not base64', () => {
    expect(base64Decode('abc')).toBeNull();
    expect(base64Decode('ab!d')).toBeNull();
    expect(base64Decode('=abc')).toBeNull();
    expect(base64Decode('a=bc')).toBeNull();
    expect(base64Decode('ab==cd==')).toBeNull();
    expect(base64Decode('مصاري==')).toBeNull();
  });
});

describe('the envelope', () => {
  it('round-trips', () => {
    const key = newKey();
    const text = ledgerJson('round-trip');
    const sealed = sealText(text, key, crypto, SLOT);

    expect(isEnvelope(sealed)).toBe(true);
    expect(sealed.startsWith(`${ENVELOPE_PREFIX}v1:`)).toBe(true);
    // Nothing of the content is visible in what is stored.
    expect(sealed).not.toContain('round-trip');
    expect(sealed).not.toContain('قهوة');

    expect(openText(sealed, key, crypto, SLOT)).toEqual({ kind: 'decrypted', text });
  });

  it('round-trips the empty string', () => {
    const key = newKey();
    expect(openText(sealText('', key, crypto, SLOT), key, crypto, SLOT)).toEqual({ kind: 'decrypted', text: '' });
  });

  it('uses a fresh nonce every time, so equal saves do not look equal', () => {
    const key = newKey();
    const a = sealText('same', key, crypto, SLOT);
    const b = sealText('same', key, crypto, SLOT);
    expect(a).not.toBe(b);
    expect(a.split(':')[2]).not.toBe(b.split(':')[2]);
    expect((base64Decode(a.split(':')[2] as string) as Uint8Array).length).toBe(NONCE_BYTES);
  });

  it('fails with the wrong key', () => {
    const sealed = sealText(ledgerJson('x'), newKey(), crypto, SLOT);
    expect(() => openText(sealed, newKey(), crypto, SLOT)).toThrowError(EnvelopeError);
    try {
      openText(sealed, newKey(), crypto, SLOT);
    } catch (e) {
      expect((e as EnvelopeError).code).toBe('auth-failed');
    }
  });

  it('fails when any byte of the ciphertext is altered', () => {
    const key = newKey();
    const sealed = sealText(ledgerJson('tamper'), key, crypto, SLOT);
    const [prefix, version, nonce, body] = sealed.split(':') as [string, string, string, string];
    const bytes = base64Decode(body) as Uint8Array;

    for (const index of [0, Math.floor(bytes.length / 2), bytes.length - 1]) {
      const copy = bytes.slice();
      copy[index] = (copy[index] as number) ^ 0x01;
      const tampered = [prefix, version, nonce, base64Encode(copy)].join(':');
      let code = '';
      try {
        openText(tampered, key, crypto, SLOT);
      } catch (e) {
        code = (e as EnvelopeError).code;
      }
      expect(code).toBe('auth-failed');
    }
  });

  it('fails when the nonce is altered, or the value is truncated', () => {
    const key = newKey();
    const sealed = sealText(ledgerJson('nonce'), key, crypto, SLOT);
    const [prefix, version, nonce, body] = sealed.split(':') as [string, string, string, string];

    const n = base64Decode(nonce) as Uint8Array;
    n[3] = (n[3] as number) ^ 0x80;
    expect(() => openText([prefix, version, base64Encode(n), body].join(':'), key, crypto, SLOT)).toThrow();

    const shorter = base64Encode((base64Decode(body) as Uint8Array).slice(0, -4));
    expect(() => openText([prefix, version, nonce, shorter].join(':'), key, crypto, SLOT)).toThrow();
  });

  it('will not open a value moved into a different slot', () => {
    const key = newKey();
    const sealed = sealText('session', key, crypto, 'slot-a');
    expect(() => openText(sealed, key, crypto, 'slot-b')).toThrowError(EnvelopeError);
  });

  it('detects legacy plaintext and passes it through untouched, with no key', () => {
    const legacy = ledgerJson('legacy');
    expect(isEnvelope(legacy)).toBe(false);
    expect(openText(legacy, null, crypto, SLOT)).toEqual({ kind: 'plaintext', text: legacy });
    // Whatever it is — not just JSON.
    expect(openText('not json at all', null, crypto, SLOT)).toEqual({ kind: 'plaintext', text: 'not json at all' });
  });

  it('reports a malformed envelope as malformed, not as empty', () => {
    const key = newKey();
    const codeOf = (value: string) => {
      try {
        openText(value, key, crypto, SLOT);
        return 'opened';
      } catch (e) {
        return (e as EnvelopeError).code;
      }
    };
    expect(codeOf(`${ENVELOPE_PREFIX}v1:only-one-field`)).toBe('malformed');
    expect(codeOf(`${ENVELOPE_PREFIX}v1:!!!:###`)).toBe('malformed');
    expect(codeOf(`${ENVELOPE_PREFIX}v1:${base64Encode(new Uint8Array(5))}:AAAA`)).toBe('malformed');
    expect(codeOf(`${ENVELOPE_PREFIX}garbage`)).toBe('malformed');
    expect(codeOf(`${ENVELOPE_PREFIX}v1:a:b:c`)).toBe('malformed');
  });

  it('recognises a newer format it cannot read, rather than calling it corrupt', () => {
    let code = '';
    try {
      openText(`${ENVELOPE_PREFIX}v2:AAAA:BBBB`, newKey(), crypto, SLOT);
    } catch (e) {
      code = (e as EnvelopeError).code;
    }
    expect(code).toBe('unsupported-version');
  });

  it('refuses a key of the wrong size', () => {
    expect(() => sealText('x', new Uint8Array(16), crypto, SLOT)).toThrowError(EnvelopeError);
    const sealed = sealText('x', newKey(), crypto, SLOT);
    let code = '';
    try {
      openText(sealed, null, crypto, SLOT);
    } catch (e) {
      code = (e as EnvelopeError).code;
    }
    expect(code).toBe('bad-key');
  });
});

describe('the key ring', () => {
  it('creates a key once and confirms the keystore kept it', async () => {
    const vault = new MemoryVault();
    const keys = createKeyRing(vault, crypto.randomBytes);
    expect((await keys.read()).status).toBe('absent');
    const key = await keys.create();
    expect(key?.length).toBe(KEY_BYTES);
    expect(vault.saves).toBe(1);
    const again = await keys.create();
    expect(again).toBe(key);
    expect(vault.saves).toBe(1);
  });

  it('never creates a key when the keystore merely failed to answer', async () => {
    const vault = new MemoryVault();
    vault.key = newKey();
    vault.failLoad = true;
    const keys = createKeyRing(vault, crypto.randomBytes);
    expect((await keys.read()).status).toBe('error');
    expect(await keys.create()).toBeNull();
    expect(vault.saves).toBe(0);
  });

  it('does not trust a key the keystore failed to keep', async () => {
    const vault = new MemoryVault();
    vault.dropOnSave = true;
    const keys = createKeyRing(vault, crypto.randomBytes);
    expect(await keys.create()).toBeNull();
  });

  it('treats a stored key of the wrong size as unreadable, not as absent', async () => {
    const vault = new MemoryVault();
    vault.key = new Uint8Array(7);
    const keys = createKeyRing(vault, crypto.randomBytes);
    expect((await keys.read()).status).toBe('error');
    expect(await keys.create()).toBeNull();
    expect(vault.key.length).toBe(7);
  });
});

describe('sealed storage: a new install', () => {
  it('starts empty, then writes sealed and reads back', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    const { storage } = launch(backend, vault);

    expect(await storage.getItem(SLOT)).toBeNull();
    await storage.setItem(SLOT, ledgerJson('first'));

    const raw = backend.data.get(SLOT) as string;
    expect(isEnvelope(raw)).toBe(true);
    expect(raw).not.toContain('first');
    expect(vault.key?.length).toBe(KEY_BYTES);
    expect(storage.status().state).toBe('encrypted');

    // Next launch.
    const second = launch(backend, vault);
    expect(await second.storage.getItem(SLOT)).toBe(ledgerJson('first'));
    expect(second.storage.status().state).toBe('encrypted');
  });
});

describe('sealed storage: upgrading an existing install (the migration)', () => {
  it('reads a pre-encryption save as-is and seals it on the next write', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    const legacy = ledgerJson('a year of records');
    backend.data.set(SLOT, legacy);

    const { storage } = launch(backend, vault);

    // Read: exactly what was there, and the disk has not been touched.
    expect(await storage.getItem(SLOT)).toBe(legacy);
    expect(backend.data.get(SLOT)).toBe(legacy);
    expect(backend.writes).toBe(0);
    expect(storage.status()).toMatchObject({ state: 'plain', plainReason: 'legacy-pending' });

    // The app persists (as zustand does straight after hydrating).
    const next = ledgerJson('a year of records, plus today');
    await storage.setItem(SLOT, next);

    const raw = backend.data.get(SLOT) as string;
    expect(isEnvelope(raw)).toBe(true);
    expect(raw).not.toContain('records');
    expect(storage.status().state).toBe('encrypted');

    // The original, pre-migration save is still recoverable — sealed.
    const prev = backend.data.get(SLOT + PREVIOUS_SUFFIX) as string;
    expect(isEnvelope(prev)).toBe(true);
    expect(openText(prev, vault.key, crypto, SLOT)).toEqual({ kind: 'decrypted', text: legacy });

    // No plaintext copy of the ledger is left anywhere on disk.
    for (const value of backend.data.values()) expect(value).not.toContain('records');

    // And the next launch opens it.
    const second = launch(backend, vault);
    expect(await second.storage.getItem(SLOT)).toBe(next);
  });

  it('keeps working in plaintext when there is no keystore (web)', async () => {
    const backend = new MemoryBackend();
    const legacy = ledgerJson('web');
    backend.data.set(SLOT, legacy);
    const { storage } = launch(backend, null);

    expect(await storage.getItem(SLOT)).toBe(legacy);
    await storage.setItem(SLOT, ledgerJson('web 2'));
    expect(backend.data.get(SLOT)).toBe(ledgerJson('web 2'));
    expect(storage.status()).toMatchObject({ state: 'plain', plainReason: 'no-vault' });
  });

  it('stays in plaintext rather than sealing with a key the keystore will not keep', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    vault.dropOnSave = true;
    backend.data.set(SLOT, ledgerJson('keep me'));
    const { storage } = launch(backend, vault);

    expect(await storage.getItem(SLOT)).toBe(ledgerJson('keep me'));
    await storage.setItem(SLOT, ledgerJson('keep me 2'));
    expect(backend.data.get(SLOT)).toBe(ledgerJson('keep me 2'));
    expect(storage.status()).toMatchObject({ state: 'plain', plainReason: 'vault-unusable' });

    // Still readable next time.
    expect(await launch(backend, vault).storage.getItem(SLOT)).toBe(ledgerJson('keep me 2'));
  });

  it('stays in plaintext if the cipher fails its own round-trip check', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    backend.data.set(SLOT, ledgerJson('safe'));
    const broken: EnvelopeCrypto = {
      randomBytes: crypto.randomBytes,
      cipher: { seal: crypto.cipher.seal, open: () => utf8Encode('{"wrong":true}') },
    };
    const storage = createSealedStorage({
      backend,
      keys: createKeyRing(vault, crypto.randomBytes),
      crypto: broken,
      onUnreadable: 'hold',
      validate: isJson,
    });
    expect(await storage.getItem(SLOT)).toBe(ledgerJson('safe'));
    await storage.setItem(SLOT, ledgerJson('safe 2'));
    expect(backend.data.get(SLOT)).toBe(ledgerJson('safe 2'));
    expect(storage.status()).toMatchObject({ state: 'plain', plainReason: 'self-test-failed' });
  });
});

describe('sealed storage: the key is gone (restored or replaced phone)', () => {
  async function sealedInstall() {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    const first = launch(backend, vault);
    await first.storage.getItem(SLOT);
    await first.storage.setItem(SLOT, ledgerJson('precious'));
    return { backend, vault, sealed: backend.data.get(SLOT) as string };
  }

  it('starts empty, reports locked, and does not let the empty state be saved over the ledger', async () => {
    const { backend, sealed } = await sealedInstall();
    const emptyVault = new MemoryVault(); // the restored phone's keystore

    const { storage, statuses } = launch(backend, emptyVault);
    expect(await storage.getItem(SLOT)).toBeNull();
    expect(storage.status()).toMatchObject({ state: 'locked', lockReason: 'key-missing', locked: [SLOT] });
    expect(statuses.at(-1)?.state).toBe('locked');

    // The app, having hydrated empty, immediately tries to persist.
    await storage.setItem(SLOT, ledgerJson('EMPTY', false));
    await storage.flush();

    expect(backend.data.get(SLOT)).toBe(sealed);
    // And no replacement key was quietly minted.
    expect(emptyVault.key).toBeNull();
    expect(emptyVault.saves).toBe(0);
  });

  it('keeps the unreadable ledger under a backup key when the owner chooses to start fresh', async () => {
    const { backend, sealed } = await sealedInstall();
    const emptyVault = new MemoryVault();
    const { storage } = launch(backend, emptyVault);

    await storage.getItem(SLOT);
    await storage.setItem(SLOT, ledgerJson('EMPTY', false));
    await storage.startFresh();

    expect(backend.data.get(SLOT + LOCKED_SUFFIX)).toBe(sealed);
    expect(await storage.setAside([SLOT])).toEqual([SLOT]);
    // Saving has resumed, sealed under a new key.
    const now = backend.data.get(SLOT) as string;
    expect(isEnvelope(now)).toBe(true);
    expect(now).not.toBe(sealed);
    expect(emptyVault.key?.length).toBe(KEY_BYTES);
    expect(storage.status().state).toBe('encrypted');
    expect(await storage.getItem(SLOT)).toBe(ledgerJson('EMPTY', false));

    // A second incident never overwrites the first set-aside copy.
    const third = launch(backend, new MemoryVault());
    await third.storage.getItem(SLOT);
    await third.storage.startFresh();
    expect(backend.data.get(SLOT + LOCKED_SUFFIX)).toBe(sealed);
    expect(backend.data.get(`${SLOT}${LOCKED_SUFFIX}.2`)).toBe(now);
  });

  it('holds the ledger through a keystore that is only temporarily unreadable', async () => {
    const { backend, vault, sealed } = await sealedInstall();

    vault.failLoad = true;
    const bad = launch(backend, vault);
    expect(await bad.storage.getItem(SLOT)).toBeNull();
    expect(bad.storage.status()).toMatchObject({ state: 'locked', lockReason: 'vault-error' });
    await bad.storage.setItem(SLOT, ledgerJson('EMPTY', false));
    expect(backend.data.get(SLOT)).toBe(sealed);

    // Same session: the keystore comes back, "try again" works.
    vault.failLoad = false;
    expect(await bad.storage.retry()).toBe(true);
    expect(bad.storage.status().state).toBe('encrypted');
    expect(await bad.storage.getItem(SLOT)).toBe(ledgerJson('precious'));
    // The empty state the app tried to save while locked was dropped.
    await bad.storage.flush();
    expect(backend.data.get(SLOT)).toBe(sealed);

    // Or simply the next launch: as if nothing had happened.
    expect(await launch(backend, vault).storage.getItem(SLOT)).toBe(ledgerJson('precious'));
  });

  it('can bring back what was set aside once the key is available again', async () => {
    const { backend, vault } = await sealedInstall();

    vault.failLoad = true;
    const bad = launch(backend, vault);
    await bad.storage.getItem(SLOT);
    await bad.storage.setItem(SLOT, ledgerJson('EMPTY', false));
    await bad.storage.startFresh();
    // With the keystore unreadable, it carried on unencrypted rather than
    // minting a key over one that may still exist.
    expect(backend.data.get(SLOT)).toBe(ledgerJson('EMPTY', false));
    expect(vault.saves).toBe(1);

    vault.failLoad = false;
    const good = launch(backend, vault);
    expect(await good.storage.getItem(SLOT)).toBe(ledgerJson('EMPTY', false));
    expect(await good.storage.setAside([SLOT])).toEqual([SLOT]);
    expect(await good.storage.recoverSetAside(SLOT)).toBe(true);
    expect(await good.storage.getItem(SLOT)).toBe(ledgerJson('precious'));
    expect(backend.data.has(SLOT + LOCKED_SUFFIX)).toBe(false);
    expect(isEnvelope(backend.data.get(SLOT) as string)).toBe(true);
  });

  it('reports failure, and changes nothing, when the set-aside copy still cannot be opened', async () => {
    const { backend, sealed } = await sealedInstall();
    const emptyVault = new MemoryVault();
    const { storage } = launch(backend, emptyVault);
    await storage.getItem(SLOT);
    await storage.setItem(SLOT, ledgerJson('NEW', false));
    await storage.startFresh();
    const current = backend.data.get(SLOT);

    expect(await storage.recoverSetAside(SLOT)).toBe(false);
    expect(backend.data.get(SLOT)).toBe(current);
    expect(backend.data.get(SLOT + LOCKED_SUFFIX)).toBe(sealed);
  });
});

describe('sealed storage: damaged or foreign values', () => {
  it('locks instead of wiping when the stored value was tampered with', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    const first = launch(backend, vault);
    await first.storage.getItem(SLOT);
    await first.storage.setItem(SLOT, ledgerJson('intact'));

    const parts = (backend.data.get(SLOT) as string).split(':') as [string, string, string, string];
    const body = base64Decode(parts[3]) as Uint8Array;
    body[10] = (body[10] as number) ^ 0xff;
    const tampered = [parts[0], parts[1], parts[2], base64Encode(body)].join(':');
    backend.data.set(SLOT, tampered);

    const { storage } = launch(backend, vault);
    expect(await storage.getItem(SLOT)).toBeNull();
    expect(storage.status()).toMatchObject({ state: 'locked', lockReason: 'cannot-decrypt' });
    await storage.setItem(SLOT, ledgerJson('EMPTY', false));
    expect(backend.data.get(SLOT)).toBe(tampered);
  });

  it('locks on a value written by a newer format', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    vault.key = newKey();
    backend.data.set(SLOT, `${ENVELOPE_PREFIX}v9:AAAA:BBBB`);
    const { storage } = launch(backend, vault);
    expect(await storage.getItem(SLOT)).toBeNull();
    expect(storage.status().lockReason).toBe('unsupported-version');
  });

  it('locks on plaintext that is not valid JSON instead of letting it be overwritten', async () => {
    const backend = new MemoryBackend();
    backend.data.set(SLOT, '{"state": {"ledger": ');
    const { storage } = launch(backend, new MemoryVault());
    expect(await storage.getItem(SLOT)).toBeNull();
    expect(storage.status().lockReason).toBe('malformed');
    await storage.setItem(SLOT, ledgerJson('EMPTY', false));
    expect(backend.data.get(SLOT)).toBe('{"state": {"ledger": ');
  });

  it('does not destroy a locked value even when asked to remove the slot', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    const first = launch(backend, vault);
    await first.storage.getItem(SLOT);
    await first.storage.setItem(SLOT, ledgerJson('intact'));
    const sealed = backend.data.get(SLOT) as string;

    const { storage } = launch(backend, new MemoryVault());
    await storage.getItem(SLOT);
    await storage.removeItem(SLOT);
    expect(backend.data.has(SLOT)).toBe(false);
    expect(backend.data.get(SLOT + LOCKED_SUFFIX)).toBe(sealed);
  });

  it('with the discard policy, an unreadable value reads as absent and is simply replaced', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    const a = launch(backend, vault, 'discard');
    await a.storage.setItem('session', '{"token":"abc"}');

    const b = launch(backend, new MemoryVault(), 'discard');
    expect(await b.storage.getItem('session')).toBeNull();
    expect(b.storage.status().state).not.toBe('locked');
    await b.storage.setItem('session', '{"token":"new"}');
    expect(await b.storage.getItem('session')).toBe('{"token":"new"}');
  });
});

describe('sealed storage: one generation of undo', () => {
  it('keeps the session-start value, and can put it back', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    const a = launch(backend, vault);
    await a.storage.getItem(SLOT);
    await a.storage.setItem(SLOT, ledgerJson('monday'));

    const b = launch(backend, vault);
    await b.storage.getItem(SLOT);
    const mondayRaw = backend.data.get(SLOT);
    await b.storage.setItem(SLOT, ledgerJson('tuesday'));
    await b.storage.setItem(SLOT, ledgerJson('tuesday evening'));
    // Taken once per session, from the value the session started with.
    expect(backend.data.get(SLOT + PREVIOUS_SUFFIX)).toBe(mondayRaw);

    expect(await b.storage.restorePrevious(SLOT)).toBe(true);
    expect(await launch(backend, vault).storage.getItem(SLOT)).toBe(ledgerJson('monday'));
  });

  it('never replaces the kept copy with a blank (not onboarded) state', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    const a = launch(backend, vault);
    await a.storage.getItem(SLOT);
    await a.storage.setItem(SLOT, ledgerJson('real'));

    // A session that — through some later bug — saves a blank ledger.
    const b = launch(backend, vault);
    await b.storage.getItem(SLOT);
    const realRaw = backend.data.get(SLOT);
    await b.storage.setItem(SLOT, ledgerJson('BLANK', false));
    expect(backend.data.get(SLOT + PREVIOUS_SUFFIX)).toBe(realRaw);

    // The following launches start from the blank state and must not roll
    // the kept copy forward onto it.
    for (let i = 0; i < 3; i++) {
      const c = launch(backend, vault);
      await c.storage.getItem(SLOT);
      await c.storage.setItem(SLOT, ledgerJson('BLANK', false));
    }
    expect(backend.data.get(SLOT + PREVIOUS_SUFFIX)).toBe(realRaw);

    const d = launch(backend, vault);
    expect(await d.storage.restorePrevious(SLOT)).toBe(true);
    expect(await d.storage.getItem(SLOT)).toBe(ledgerJson('real'));
  });
});

describe('sealed storage: writing', () => {
  it('collapses a burst of saves and always ends on the latest', async () => {
    const backend = new MemoryBackend();
    const { storage } = launch(backend, new MemoryVault());
    await storage.getItem(SLOT);

    const all = [];
    for (let i = 0; i < 25; i++) all.push(storage.setItem(SLOT, ledgerJson(`v${i}`)));
    // Read-your-writes while the save is still queued.
    expect(await storage.getItem(SLOT)).toBe(ledgerJson('v24'));
    await Promise.all(all);
    await storage.flush();

    expect(backend.writes).toBeLessThan(25);
    expect(await storage.getItem(SLOT)).toBe(ledgerJson('v24'));
  });

  it('does not lose a save that arrives just as the previous one finishes', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    const { storage } = launch(backend, vault);
    await storage.getItem(SLOT);

    for (let i = 0; i < 40; i++) {
      const p = storage.setItem(SLOT, ledgerJson(`a${i}`));
      // Queue the next save from a continuation of the first — the timing
      // that used to be able to slip past a finished drain.
      const q = p.then(() => storage.setItem(SLOT, ledgerJson(`b${i}`)));
      await q;
      await storage.flush();
      const fresh = launch(backend, vault);
      expect(await fresh.storage.getItem(SLOT)).toBe(ledgerJson(`b${i}`));
    }
  });

  it('never rejects, reports a failed write, and saves it on the next attempt', async () => {
    const backend = new MemoryBackend();
    const vault = new MemoryVault();
    const { storage } = launch(backend, vault);
    await storage.getItem(SLOT);
    await storage.setItem(SLOT, ledgerJson('ok'));

    backend.failWrites = true;
    await expect(storage.setItem(SLOT, ledgerJson('during outage'))).resolves.toBeUndefined();
    expect(storage.status().writeFailed).toBe(true);
    // Still the current value as far as the app is concerned.
    expect(await storage.getItem(SLOT)).toBe(ledgerJson('during outage'));

    backend.failWrites = false;
    await storage.flush();
    expect(storage.status().writeFailed).toBe(false);
    expect(await launch(backend, vault).storage.getItem(SLOT)).toBe(ledgerJson('during outage'));
  });
});
