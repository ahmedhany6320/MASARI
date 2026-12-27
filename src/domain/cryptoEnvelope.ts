/**
 * Encryption at rest — the envelope, and the storage that uses it.
 *
 * Pure on purpose. Nothing here imports a cipher, a keystore, a random source
 * or a disk: all four arrive as arguments. That is what lets the part that
 * must never be wrong — "does an existing phone still open its ledger after
 * this update?" — run under plain Vitest, against the real cipher, on every
 * push, instead of being checked by hand on one handset.
 *
 * Two layers:
 *
 *   1. The ENVELOPE: how one string becomes one sealed string and back.
 *   2. The SEALED STORAGE: the rules for a key-value store whose values are
 *      envelopes — including every awkward state a real phone gets into
 *      (a save written before encryption existed, a keystore that lost its
 *      key, a value somebody tampered with).
 *
 * The rule the second layer is built around: IT NEVER DESTROYS WHAT IT CANNOT
 * READ. An unreadable ledger is held exactly where it is until a person
 * decides what to do, because "start empty and save over it" is how a
 * recoverable problem becomes a lost year of records.
 */

// ---------------------------------------------------------------------------
// Bytes <-> text. Written out rather than borrowed from the runtime: Hermes
// has shipped without TextDecoder and without a binary-safe btoa at various
// points, and a storage layer cannot be allowed to depend on which.
// ---------------------------------------------------------------------------

/** UTF-8 encodes a string. Lone surrogates become U+FFFD, as TextEncoder does. */
export function utf8Encode(text: string): Uint8Array {
  // Worst case is three bytes per UTF-16 unit.
  const out = new Uint8Array(text.length * 3);
  let o = 0;
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
        i++;
      } else {
        c = 0xfffd;
      }
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      c = 0xfffd;
    }

    if (c < 0x80) {
      out[o++] = c;
    } else if (c < 0x800) {
      out[o++] = 0xc0 | (c >> 6);
      out[o++] = 0x80 | (c & 0x3f);
    } else if (c < 0x10000) {
      out[o++] = 0xe0 | (c >> 12);
      out[o++] = 0x80 | ((c >> 6) & 0x3f);
      out[o++] = 0x80 | (c & 0x3f);
    } else {
      out[o++] = 0xf0 | (c >> 18);
      out[o++] = 0x80 | ((c >> 12) & 0x3f);
      out[o++] = 0x80 | ((c >> 6) & 0x3f);
      out[o++] = 0x80 | (c & 0x3f);
    }
  }
  return out.slice(0, o);
}

/** Decodes UTF-8. Malformed sequences become U+FFFD rather than throwing. */
export function utf8Decode(bytes: Uint8Array): string {
  const parts: string[] = [];
  let units: number[] = [];
  const flush = () => {
    if (units.length) {
      parts.push(String.fromCharCode.apply(null, units));
      units = [];
    }
  };

  const n = bytes.length;
  let i = 0;
  while (i < n) {
    const b0 = bytes[i++] as number;
    let cp: number;
    if (b0 < 0x80) {
      cp = b0;
    } else if (b0 >= 0xc2 && b0 <= 0xdf && i < n) {
      const b1 = bytes[i] as number;
      if ((b1 & 0xc0) === 0x80) {
        cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
        i += 1;
      } else {
        cp = 0xfffd;
      }
    } else if (b0 >= 0xe0 && b0 <= 0xef && i + 1 < n) {
      const b1 = bytes[i] as number;
      const b2 = bytes[i + 1] as number;
      const c = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80 && c >= 0x800 && !(c >= 0xd800 && c <= 0xdfff)) {
        cp = c;
        i += 2;
      } else {
        cp = 0xfffd;
      }
    } else if (b0 >= 0xf0 && b0 <= 0xf4 && i + 2 < n) {
      const b1 = bytes[i] as number;
      const b2 = bytes[i + 1] as number;
      const b3 = bytes[i + 2] as number;
      const c = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (
        (b1 & 0xc0) === 0x80 &&
        (b2 & 0xc0) === 0x80 &&
        (b3 & 0xc0) === 0x80 &&
        c >= 0x10000 &&
        c <= 0x10ffff
      ) {
        cp = c;
        i += 3;
      } else {
        cp = 0xfffd;
      }
    } else {
      cp = 0xfffd;
    }

    if (cp >= 0x10000) {
      const v = cp - 0x10000;
      units.push(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
    } else {
      units.push(cp);
    }
    // Chunked: one giant argument list overflows the call stack on a large
    // ledger, and string concatenation per character is quadratic.
    if (units.length >= 8192) flush();
  }
  flush();
  return parts.join('');
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard base64 with padding. */
export function base64Encode(bytes: Uint8Array): string {
  const parts: string[] = [];
  let chunk = '';
  const n = bytes.length;
  for (let i = 0; i < n; i += 3) {
    const b0 = bytes[i] as number;
    const b1 = i + 1 < n ? (bytes[i + 1] as number) : 0;
    const b2 = i + 2 < n ? (bytes[i + 2] as number) : 0;
    chunk += B64.charAt(b0 >> 2);
    chunk += B64.charAt(((b0 & 3) << 4) | (b1 >> 4));
    chunk += i + 1 < n ? B64.charAt(((b1 & 15) << 2) | (b2 >> 6)) : '=';
    chunk += i + 2 < n ? B64.charAt(b2 & 63) : '=';
    if (chunk.length >= 8192) {
      parts.push(chunk);
      chunk = '';
    }
  }
  parts.push(chunk);
  return parts.join('');
}

let b64Lookup: Int16Array | null = null;
function lookup(): Int16Array {
  if (!b64Lookup) {
    b64Lookup = new Int16Array(128).fill(-1);
    for (let i = 0; i < B64.length; i++) b64Lookup[B64.charCodeAt(i)] = i;
  }
  return b64Lookup;
}

/** Strict base64 decode. Returns null on anything that is not valid base64. */
export function base64Decode(text: string): Uint8Array | null {
  const len = text.length;
  if (len % 4 !== 0) return null;
  let pad = 0;
  if (len > 0 && text.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && text.charCodeAt(len - 2) === 61) pad++;

  const table = lookup();
  const out = new Uint8Array((len / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const last = i + 4 === len;
    const q = [0, 0, 0, 0];
    for (let j = 0; j < 4; j++) {
      const code = text.charCodeAt(i + j);
      const isPad = code === 61;
      if (isPad) {
        // Padding is only legal in the final one or two positions.
        if (!last || j < 4 - pad) return null;
        q[j] = 0;
        continue;
      }
      const v = code < 128 ? (table[code] as number) : -1;
      if (v < 0) return null;
      q[j] = v;
    }
    const triple = ((q[0] as number) << 18) | ((q[1] as number) << 12) | ((q[2] as number) << 6) | (q[3] as number);
    if (o < out.length) out[o++] = (triple >> 16) & 255;
    if (o < out.length) out[o++] = (triple >> 8) & 255;
    if (o < out.length) out[o++] = triple & 255;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The envelope.
//
//   masari-enc:v1:<base64 nonce>:<base64 ciphertext+tag>
//
// Inside the ciphertext, the first byte says how the rest is encoded:
//   0x00  UTF-8 text
//   0x01  UTF-8 text, DEFLATE-compressed (raw, RFC 1951)
// The byte is inside the authenticated part, so it cannot be flipped without
// the tag failing.
//
// WHY COMPRESS. Android's AsyncStorage reads each value through a 2 MB
// SQLite cursor window and caps the whole database at 6 MB by default. Base64
// makes a sealed value a third larger than the JSON it holds, and the storage
// below keeps up to three copies (live, previous session, set-aside). A ledger
// is highly repetitive JSON that deflates to a fraction of its size, so this
// is what keeps years of transactions comfortably inside both limits instead
// of hitting them sooner than the unencrypted save would have.
//
// A version in the clear, so a future build can change the cipher and still
// recognise — and refuse to destroy — what an older or newer build wrote. The
// prefix can never begin a JSON document, which is how a save written before
// encryption existed is told apart from a sealed one without guessing.
// ---------------------------------------------------------------------------

export const ENVELOPE_PREFIX = 'masari-enc:';
export const ENVELOPE_VERSION = 1;
/** 256-bit key. */
export const KEY_BYTES = 32;
/**
 * 192-bit nonce (XChaCha20). Large enough that a fresh random nonce per write
 * cannot realistically repeat, so no counter has to be persisted — and a
 * counter that could be lost or rolled back is exactly what breaks AEADs.
 */
export const NONCE_BYTES = 24;

/**
 * An authenticated cipher. `seal` returns ciphertext with the tag appended;
 * `open` must THROW if the tag does not verify.
 */
export interface AeadCipher {
  seal(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Uint8Array;
  open(key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array, aad: Uint8Array): Uint8Array;
}

/** Raw DEFLATE. `inflate` must throw on input that is not valid DEFLATE. */
export interface Compression {
  deflate(data: Uint8Array): Uint8Array;
  inflate(data: Uint8Array): Uint8Array;
}

export interface EnvelopeCrypto {
  cipher: AeadCipher;
  /** Cryptographically secure random bytes. Must throw if it cannot provide them. */
  randomBytes(length: number): Uint8Array;
  /**
   * Optional. When present, values longer than `COMPRESS_FROM` characters are
   * compressed before sealing (only if that actually makes them smaller).
   * Opening a compressed value without it fails as `unsupported-version`,
   * which the storage treats as "hold, never overwrite".
   */
  compression?: Compression;
}

/** Below this many characters compression is not worth the CPU. */
export const COMPRESS_FROM = 512;
const PAYLOAD_RAW = 0x00;
const PAYLOAD_DEFLATE = 0x01;

export type EnvelopeErrorCode =
  /** Not a well-formed envelope: truncated, bad base64, wrong field count. */
  | 'malformed'
  /** Well-formed, but written by a build that uses a format this one does not know. */
  | 'unsupported-version'
  /** The tag did not verify: wrong key, or the stored value was altered. */
  | 'auth-failed'
  /** The key handed in is not a 256-bit key. */
  | 'bad-key';

export class EnvelopeError extends Error {
  readonly code: EnvelopeErrorCode;
  constructor(code: EnvelopeErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'EnvelopeError';
    this.code = code;
  }
}

/** True when a stored value is an envelope (of any version) rather than plaintext. */
export function isEnvelope(value: string): boolean {
  return value.startsWith(ENVELOPE_PREFIX);
}

/**
 * Bound into the tag, never stored. Tying it to the version and to the slot
 * the value lives in means a sealed value copied into a different slot, or
 * relabelled as a different version, fails to open instead of being accepted.
 */
function associatedData(version: number, context: string): Uint8Array {
  return utf8Encode(`${ENVELOPE_PREFIX}v${version}|${context}`);
}

function withHeader(header: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 1);
  out[0] = header;
  out.set(body, 1);
  return out;
}

function encodePayload(text: string, compression: Compression | undefined): Uint8Array {
  const raw = utf8Encode(text);
  if (compression && text.length >= COMPRESS_FROM) {
    try {
      const packed = compression.deflate(raw);
      if (packed.length < raw.length) return withHeader(PAYLOAD_DEFLATE, packed);
    } catch {
      // Compression is an optimisation; a failure just stores it raw.
    }
  }
  return withHeader(PAYLOAD_RAW, raw);
}

function decodePayload(payload: Uint8Array, compression: Compression | undefined): string {
  if (payload.length === 0) throw new EnvelopeError('malformed');
  const header = payload[0];
  const body = payload.subarray(1);
  if (header === PAYLOAD_RAW) return utf8Decode(body);
  if (header === PAYLOAD_DEFLATE) {
    if (!compression) throw new EnvelopeError('unsupported-version');
    let inflated: Uint8Array;
    try {
      inflated = compression.inflate(body);
    } catch {
      throw new EnvelopeError('malformed');
    }
    return utf8Decode(inflated);
  }
  throw new EnvelopeError('unsupported-version');
}

/** Seals `text`. `context` names where the value will live (the storage key). */
export function sealText(text: string, key: Uint8Array, crypto: EnvelopeCrypto, context = ''): string {
  if (key.length !== KEY_BYTES) throw new EnvelopeError('bad-key');
  const nonce = crypto.randomBytes(NONCE_BYTES);
  if (!(nonce instanceof Uint8Array) || nonce.length !== NONCE_BYTES) {
    throw new Error('randomBytes returned the wrong number of bytes');
  }
  const sealed = crypto.cipher.seal(key, nonce, encodePayload(text, crypto.compression), associatedData(ENVELOPE_VERSION, context));
  return `${ENVELOPE_PREFIX}v${ENVELOPE_VERSION}:${base64Encode(nonce)}:${base64Encode(sealed)}`;
}

export type Opened =
  /** The value was never sealed — a save from before encryption. Returned untouched. */
  | { kind: 'plaintext'; text: string }
  | { kind: 'decrypted'; text: string };

/**
 * Opens a stored value.
 *
 * Plaintext passes straight through, needing no key: that is the migration
 * path for every phone that installed the app before encryption existed.
 *
 * @throws EnvelopeError — never returns garbage, and never returns an empty
 * string in place of a value it could not read.
 */
export function openText(
  value: string,
  key: Uint8Array | null,
  crypto: Pick<EnvelopeCrypto, 'cipher' | 'compression'>,
  context = '',
): Opened {
  if (!isEnvelope(value)) return { kind: 'plaintext', text: value };

  const fields = value.slice(ENVELOPE_PREFIX.length).split(':');
  const tag = fields[0] ?? '';
  if (!/^v\d+$/.test(tag)) throw new EnvelopeError('malformed');
  const version = Number(tag.slice(1));
  if (version !== ENVELOPE_VERSION) throw new EnvelopeError('unsupported-version');
  if (fields.length !== 3) throw new EnvelopeError('malformed');

  const nonce = base64Decode(fields[1] ?? '');
  const sealed = base64Decode(fields[2] ?? '');
  if (!nonce || !sealed || nonce.length !== NONCE_BYTES || sealed.length === 0) {
    throw new EnvelopeError('malformed');
  }
  if (!key || key.length !== KEY_BYTES) throw new EnvelopeError('bad-key');

  let plain: Uint8Array;
  try {
    plain = crypto.cipher.open(key, nonce, sealed, associatedData(version, context));
  } catch {
    throw new EnvelopeError('auth-failed');
  }
  return { kind: 'decrypted', text: decodePayload(plain, crypto.compression) };
}

/** Constant-time-ish comparison; used to confirm a key survived the keystore. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] as number) ^ (b[i] as number);
  return diff === 0;
}

// ---------------------------------------------------------------------------
// The key ring: one key, kept in the platform keystore.
// ---------------------------------------------------------------------------

/**
 * The platform keystore, reduced to what is needed.
 *
 * The distinction `load` draws is the whole design:
 *   - resolves `null`  → the keystore works and holds NO key. Definitive.
 *   - rejects          → the keystore could not be read RIGHT NOW. The key may
 *                        well still be there; nothing may be concluded.
 * Treating the second like the first would mint a new key over a perfectly
 * good one and orphan the ledger it protects.
 */
export interface KeyVault {
  load(): Promise<Uint8Array | null>;
  save(key: Uint8Array): Promise<void>;
}

export type KeyRead =
  | { status: 'present'; key: Uint8Array }
  | { status: 'absent' }
  | { status: 'error' }
  /** The platform has no keystore at all (web). */
  | { status: 'unsupported' };

export interface KeyRing {
  read(): Promise<KeyRead>;
  /**
   * Makes and stores a new key — only when the keystore definitively has none
   * and nothing has asked for creation to be held. Resolves `null` whenever a
   * key could not be made AND confirmed, in which case the caller must fall
   * back to storing plaintext rather than sealing with a key that may not
   * exist tomorrow.
   */
  create(): Promise<Uint8Array | null>;
  /** Forgets the cached read, so the next `read` asks the keystore again. */
  refresh(): void;
  /**
   * While held, `create` refuses. Set while a ledger sealed under a missing
   * key is waiting for its owner's decision, so that nothing else quietly
   * mints a replacement key in the meantime.
   */
  holdCreation(hold: boolean): void;
}

export function createKeyRing(
  vault: KeyVault | null,
  randomBytes: (length: number) => Uint8Array,
): KeyRing {
  let cached: Promise<KeyRead> | null = null;
  let held = false;

  async function readVault(): Promise<KeyRead> {
    if (!vault) return { status: 'unsupported' };
    try {
      const key = await vault.load();
      if (key == null) return { status: 'absent' };
      // A stored key of the wrong size is not a key. It is not "absent"
      // either — something is there — so it must not be overwritten.
      if (key.length !== KEY_BYTES) return { status: 'error' };
      return { status: 'present', key };
    } catch {
      return { status: 'error' };
    }
  }

  return {
    read() {
      if (!cached) cached = readVault();
      return cached;
    },
    async create() {
      if (!vault || held) return null;
      const now = await this.read();
      if (now.status === 'present') return now.key;
      if (now.status !== 'absent') return null;
      try {
        const key = randomBytes(KEY_BYTES);
        if (!(key instanceof Uint8Array) || key.length !== KEY_BYTES) return null;
        await vault.save(key);
        // Read it back before trusting it. Sealing the ledger with a key the
        // keystore silently failed to keep would be unrecoverable.
        const back = await vault.load();
        if (!back || !bytesEqual(back, key)) return null;
        cached = Promise.resolve({ status: 'present', key });
        return key;
      } catch {
        return null;
      }
    },
    refresh() {
      cached = null;
    },
    holdCreation(hold) {
      held = hold;
    },
  };
}

// ---------------------------------------------------------------------------
// The sealed storage.
// ---------------------------------------------------------------------------

/** The underlying key-value store (AsyncStorage on a phone, a Map in tests). */
export interface KeyValueBackend {
  getItem(name: string): Promise<string | null>;
  setItem(name: string, value: string): Promise<void>;
  removeItem(name: string): Promise<void>;
}

/** Why a stored value could not be read. */
export type LockReason =
  /** Sealed, and the keystore definitively holds no key (restored or new phone). */
  | 'key-missing'
  /** Sealed, and the keystore could not be read just now. Often temporary. */
  | 'vault-error'
  /** Sealed, but the key does not open it: wrong key, or the value was altered. */
  | 'cannot-decrypt'
  /** Sealed by a build using a newer format than this one understands. */
  | 'unsupported-version'
  /** Readable or not, the content is not the shape it must be (not valid JSON). */
  | 'malformed'
  /** The disk itself refused to hand the value over. Nothing was read. */
  | 'read-failed';

/** Why values are being stored unencrypted. */
export type PlainReason =
  /** The platform has no keystore (web). */
  | 'no-vault'
  /** The keystore is present but would not keep a key. */
  | 'vault-unusable'
  /** The cipher did not survive its own round-trip check on this device. */
  | 'self-test-failed'
  /** A save from before encryption, read this session and not yet rewritten. */
  | 'legacy-pending';

export interface SealedStatus {
  /**
   * `idle`      nothing read or written yet
   * `encrypted` values are sealed at rest
   * `plain`     values are stored unencrypted — see `plainReason`
   * `locked`    a stored value exists and cannot be read — see `lockReason`
   */
  state: 'idle' | 'encrypted' | 'plain' | 'locked';
  lockReason: LockReason | null;
  plainReason: PlainReason | null;
  /** The slots currently locked. */
  locked: string[];
  /** Set when the last write to disk failed; the value is retried on the next write. */
  writeFailed: boolean;
}

export interface SealedStorageOptions {
  backend: KeyValueBackend;
  keys: KeyRing;
  crypto: EnvelopeCrypto;
  /**
   * What to do with a stored value that cannot be read.
   *   `hold`    — keep it, report `locked`, and refuse to save over it until
   *               `startFresh` is called. For the ledger.
   *   `discard` — report it as absent and let the next write replace it. For
   *               values that are cheap to lose, like a sign-in session.
   */
  onUnreadable: 'hold' | 'discard';
  /** Rejects content of the wrong shape. Runs on every successful read. */
  validate?: (plaintext: string) => boolean;
  /**
   * When given, the value a slot held at the start of the session is kept —
   * sealed — under `<slot>.prev` before the first write replaces it, but only
   * if this returns true for it. One generation of undo for the failure that
   * encryption cannot prevent: a later bug saving an empty or broken state
   * over a good one.
   */
  keepPrevious?: (plaintext: string) => boolean;
  /** Called whenever the status changes. */
  onStatus?: (status: SealedStatus) => void;
  /**
   * Yields before each batch of writes. On a phone this lets the frame that
   * caused the write paint before the cipher runs.
   */
  defer?: () => Promise<void>;
}

export interface SealedStorage {
  getItem(name: string): Promise<string | null>;
  /** Never rejects. A failed write is reported through the status instead. */
  setItem(name: string, value: string): Promise<void>;
  removeItem(name: string): Promise<void>;
  /** Resolves when every queued write has reached the backend. */
  flush(): Promise<void>;
  status(): SealedStatus;
  /**
   * Asks the keystore again and re-reads every locked slot. Returns true when
   * at least one became readable — the caller should then rehydrate from it.
   * Anything the app tried to save while locked is dropped in that case: the
   * recovered value wins.
   */
  retry(): Promise<boolean>;
  /**
   * The owner's decision to carry on without the unreadable value. It is
   * moved aside to `<slot>.locked` — never deleted — and saving resumes.
   */
  startFresh(): Promise<void>;
  /** The slots that have an unreadable value set aside by `startFresh`. */
  setAside(names: string[]): Promise<string[]>;
  /**
   * Tries to open what `startFresh` set aside for `name` and, if it opens,
   * puts it back as the slot's value. Returns true on success.
   */
  recoverSetAside(name: string): Promise<boolean>;
  /** Permanently deletes what `startFresh` set aside for `name`. */
  discardSetAside(name: string): Promise<void>;
  /**
   * Puts the previous session's value (see `keepPrevious`) back as the slot's
   * value. Returns true on success.
   */
  restorePrevious(name: string): Promise<boolean>;
}

export const LOCKED_SUFFIX = '.locked';
export const PREVIOUS_SUFFIX = '.prev';

export function createSealedStorage(options: SealedStorageOptions): SealedStorage {
  const { backend, keys, crypto, onUnreadable, validate, keepPrevious, onStatus } = options;
  const defer = options.defer ?? (() => Promise.resolve());

  /** Slots holding a value that cannot be read, and why. */
  const locked = new Map<string, LockReason>();
  /** What the app tried to save to a locked slot. Memory only. */
  const heldWrites = new Map<string, string>();
  /** Values waiting to be written. Latest wins. */
  const pending = new Map<string, string>();
  /**
   * The raw stored value each slot had when first read this session, kept
   * only until the first write so it can be preserved as `<slot>.prev`.
   */
  const firstRead = new Map<string, string>();
  const previousHandled = new Set<string>();

  let draining: Promise<void> | null = null;
  let lastMode: 'encrypted' | 'plain' | null = null;
  let plainReason: PlainReason | null = null;
  let writeFailed = false;
  let selfTested = false;
  let selfTestOk = false;
  let lastEmitted = '';

  function status(): SealedStatus {
    const lockReason = locked.size ? ([...locked.values()][0] ?? null) : null;
    const state: SealedStatus['state'] = locked.size
      ? 'locked'
      : lastMode === 'encrypted'
        ? 'encrypted'
        : lastMode === 'plain'
          ? 'plain'
          : 'idle';
    return {
      state,
      lockReason,
      plainReason: state === 'plain' ? plainReason : null,
      locked: [...locked.keys()],
      writeFailed,
    };
  }

  function emit() {
    if (!onStatus) return;
    const s = status();
    const fingerprint = JSON.stringify(s);
    if (fingerprint === lastEmitted) return;
    lastEmitted = fingerprint;
    try {
      onStatus(s);
    } catch {
      // A listener must not be able to break storage.
    }
  }

  function setLocked(name: string, reason: LockReason) {
    locked.set(name, reason);
    if (reason === 'key-missing') keys.holdCreation(true);
    emit();
  }

  function clearLocked(name: string) {
    locked.delete(name);
    heldWrites.delete(name);
    if (![...locked.values()].includes('key-missing')) keys.holdCreation(false);
  }

  type ReadOutcome =
    | { ok: true; text: string; sealed: boolean }
    | { ok: false; reason: LockReason };

  /** Reads and opens one raw stored value. Never throws. */
  async function open(name: string, raw: string): Promise<ReadOutcome> {
    if (!isEnvelope(raw)) {
      if (validate && !validate(raw)) return { ok: false, reason: 'malformed' };
      return { ok: true, text: raw, sealed: false };
    }
    const k = await keys.read();
    if (k.status === 'absent' || k.status === 'unsupported') return { ok: false, reason: 'key-missing' };
    if (k.status === 'error') return { ok: false, reason: 'vault-error' };
    try {
      const opened = openText(raw, k.key, crypto, name);
      if (validate && !validate(opened.text)) return { ok: false, reason: 'malformed' };
      return { ok: true, text: opened.text, sealed: true };
    } catch (e) {
      const code = e instanceof EnvelopeError ? e.code : 'auth-failed';
      if (code === 'unsupported-version') return { ok: false, reason: 'unsupported-version' };
      if (code === 'malformed') return { ok: false, reason: 'malformed' };
      return { ok: false, reason: 'cannot-decrypt' };
    }
  }

  /**
   * Seals `text` for `name`, or returns null when it must be stored as
   * plaintext instead (setting `plainReason`). Creates the key on first use.
   */
  async function trySeal(name: string, text: string): Promise<string | null> {
    let k = await keys.read();
    if (k.status === 'unsupported') {
      plainReason = 'no-vault';
      return null;
    }
    if (k.status === 'absent') {
      const made = await keys.create();
      if (!made) {
        plainReason = 'vault-unusable';
        return null;
      }
      k = { status: 'present', key: made };
    }
    if (k.status !== 'present') {
      plainReason = 'vault-unusable';
      return null;
    }

    try {
      const sealed = sealText(text, k.key, crypto, name);
      if (!selfTested) {
        // Once per session, prove on this device that what is about to be
        // written can be read back. A cipher that fails this must never be
        // allowed to replace a readable save.
        selfTested = true;
        const back = openText(sealed, k.key, crypto, name);
        selfTestOk = back.kind === 'decrypted' && back.text === text;
      }
      if (!selfTestOk) {
        plainReason = 'self-test-failed';
        return null;
      }
      return sealed;
    } catch {
      selfTested = true;
      selfTestOk = false;
      plainReason = 'self-test-failed';
      return null;
    }
  }

  /** Keeps the session-start value as `<slot>.prev`, once, before it is replaced. */
  async function preservePrevious(name: string): Promise<void> {
    if (previousHandled.has(name)) return;
    previousHandled.add(name);
    const raw = firstRead.get(name);
    firstRead.delete(name);
    if (raw == null || !keepPrevious) return;
    try {
      let stored: string | null;
      if (isEnvelope(raw)) {
        // Already sealed for this slot: keep the exact bytes. Its tag is
        // bound to `name`, which is how `restorePrevious` opens it.
        stored = raw;
      } else {
        // A pre-encryption save. Keep it — but sealed, not as a second
        // plaintext copy lying next to the newly encrypted one.
        stored = await trySeal(name, raw);
      }
      if (stored != null) await backend.setItem(name + PREVIOUS_SUFFIX, stored);
    } catch {
      // The safety net failing is not a reason to stop the save it guards.
    }
  }

  async function writeNow(name: string, value: string): Promise<void> {
    await preservePrevious(name);
    const sealed = await trySeal(name, value);
    await backend.setItem(name, sealed ?? value);
    lastMode = sealed != null ? 'encrypted' : 'plain';
  }

  function drain(): Promise<void> {
    if (draining) return draining;
    draining = (async () => {
      // Always yield once before touching anything, so `draining` is assigned
      // before this body can reach its `finally`.
      await Promise.resolve();
      try {
        try {
          await defer();
        } catch {
          // A broken scheduler must not stop the save.
        }
        while (pending.size > 0) {
          const next = pending.entries().next().value as [string, string];
          const [name, value] = next;
          pending.delete(name);
          try {
            await writeNow(name, value);
            writeFailed = false;
          } catch {
            // Disk full, or the backend refused. Keep the value so the next
            // write (or flush) tries again, and stop rather than spin.
            if (!pending.has(name)) pending.set(name, value);
            writeFailed = true;
            break;
          }
        }
      } finally {
        // Cleared here, in the same turn the loop ends, and not in a later
        // `.then`: a write arriving in between would otherwise be handed a
        // drain that has already finished and sit unsaved until the next one.
        draining = null;
        emit();
      }
    })();
    return draining;
  }

  async function getItem(name: string): Promise<string | null> {
    // Read-your-writes: a value still queued is the current value.
    const queued = pending.get(name);
    if (queued !== undefined) return queued;
    if (locked.has(name)) return null;

    let raw: string | null;
    try {
      raw = await backend.getItem(name);
    } catch {
      // "Could not read" is not "nothing there". Under `hold`, the slot is
      // treated exactly like an unreadable value: nothing is saved over it.
      if (onUnreadable === 'hold') setLocked(name, 'read-failed');
      return null;
    }
    if (raw == null) return null;

    const outcome = await open(name, raw);
    if (!outcome.ok) {
      if (onUnreadable === 'hold') {
        setLocked(name, outcome.reason);
        // A sealed value whose key is gone, or that no key opens, is copied
        // aside at once — before any button is pressed — so a second copy
        // exists even if something later goes wrong with the first.
        if (outcome.reason === 'key-missing' || outcome.reason === 'cannot-decrypt') {
          try {
            await moveAside(name);
          } catch {
            // The original is still in place and still protected.
          }
        }
      }
      return null;
    }

    if (keepPrevious && !previousHandled.has(name) && !firstRead.has(name)) {
      let keep = false;
      try {
        keep = keepPrevious(outcome.text);
      } catch {
        keep = false;
      }
      if (keep) firstRead.set(name, raw);
      else previousHandled.add(name);
    }

    if (lastMode == null) {
      lastMode = outcome.sealed ? 'encrypted' : 'plain';
      if (!outcome.sealed) plainReason = 'legacy-pending';
    }
    emit();
    return outcome.text;
  }

  async function setItem(name: string, value: string): Promise<void> {
    if (locked.has(name)) {
      // Not written. The unreadable value underneath is still the only copy
      // of whatever it holds, and it stays that way until the owner decides.
      heldWrites.set(name, value);
      return;
    }
    pending.set(name, value);
    await drain();
  }

  async function removeItem(name: string): Promise<void> {
    pending.delete(name);
    if (locked.has(name)) {
      // Even an explicit removal does not get to destroy what cannot be read:
      // it is set aside first, and if that fails nothing is removed at all.
      try {
        await moveAside(name);
      } catch {
        return;
      }
      clearLocked(name);
    }
    try {
      await backend.removeItem(name);
    } catch {
      // Nothing useful to do; the next write replaces it anyway.
    }
    emit();
  }

  async function flush(): Promise<void> {
    // A drain that stopped on a failed write leaves its value queued.
    await drain();
    if (pending.size > 0 && !draining) await drain();
  }

  /** Copies an unreadable value to `<slot>.locked`, confirming the copy landed. */
  async function moveAside(name: string): Promise<void> {
    const raw = await backend.getItem(name);
    if (raw == null) return;
    const base = name + LOCKED_SUFFIX;
    let target = base;
    const existing = await backend.getItem(base);
    if (existing === raw) return; // Already set aside.
    if (existing != null) {
      // An earlier set-aside value is already there. It may be the one that
      // matters, so it is never overwritten.
      let n = 2;
      for (;;) {
        const at = await backend.getItem(`${base}.${n}`);
        if (at == null) break;
        if (at === raw) return; // Already set aside under this number.
        n++;
      }
      target = `${base}.${n}`;
    }
    await backend.setItem(target, raw);
    const back = await backend.getItem(target);
    if (back !== raw) throw new Error('could not set the unreadable value aside');
  }

  async function retry(): Promise<boolean> {
    if (locked.size === 0) return false;
    keys.refresh();
    let recovered = false;
    for (const name of [...locked.keys()]) {
      let raw: string | null;
      try {
        raw = await backend.getItem(name);
      } catch {
        locked.set(name, 'read-failed');
        continue;
      }
      if (raw == null) {
        clearLocked(name);
        continue;
      }
      const outcome = await open(name, raw);
      if (outcome.ok) {
        clearLocked(name);
        if (lastMode == null) lastMode = outcome.sealed ? 'encrypted' : 'plain';
        recovered = true;
        // The copy made when it locked is now just a duplicate of a value
        // that opens; leaving it would report a "kept unreadable copy" that
        // does not exist.
        try {
          if ((await backend.getItem(name + LOCKED_SUFFIX)) === raw) {
            await backend.removeItem(name + LOCKED_SUFFIX);
          }
        } catch {
          // Harmless if it stays.
        }
      } else {
        locked.set(name, outcome.reason);
      }
    }
    emit();
    return recovered;
  }

  async function startFresh(): Promise<void> {
    const writes: [string, string][] = [];
    for (const name of [...locked.keys()]) {
      // If the copy cannot be made, this throws and the slot stays locked.
      await moveAside(name);
      const held = heldWrites.get(name);
      clearLocked(name);
      if (held !== undefined) writes.push([name, held]);
    }
    for (const [name, value] of writes) pending.set(name, value);
    emit();
    if (writes.length) await drain();
  }

  async function setAside(names: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const name of names) {
      try {
        if ((await backend.getItem(name + LOCKED_SUFFIX)) != null) out.push(name);
      } catch {
        // Unknown is reported as "none".
      }
    }
    return out;
  }

  /** Opens `raw` (sealed for `name`) and makes it the slot's current value. */
  async function reinstate(name: string, raw: string): Promise<boolean> {
    const outcome = await open(name, raw);
    if (!outcome.ok) return false;
    pending.delete(name);
    // Re-seal under the current key rather than copying the bytes back, so a
    // pre-encryption plaintext copy does not return to disk as plaintext.
    const sealed = await trySeal(name, outcome.text);
    await backend.setItem(name, sealed ?? outcome.text);
    lastMode = sealed != null ? 'encrypted' : 'plain';
    return true;
  }

  async function recoverSetAside(name: string): Promise<boolean> {
    try {
      keys.refresh();
      const raw = await backend.getItem(name + LOCKED_SUFFIX);
      if (raw == null) return false;
      if (!(await reinstate(name, raw))) return false;
      clearLocked(name);
      await backend.removeItem(name + LOCKED_SUFFIX);
      emit();
      return true;
    } catch {
      return false;
    }
  }

  async function discardSetAside(name: string): Promise<void> {
    try {
      await backend.removeItem(name + LOCKED_SUFFIX);
    } catch {
      // Left in place; harmless.
    }
  }

  async function restorePrevious(name: string): Promise<boolean> {
    try {
      const raw = await backend.getItem(name + PREVIOUS_SUFFIX);
      if (raw == null) return false;
      const ok = await reinstate(name, raw);
      emit();
      return ok;
    } catch {
      return false;
    }
  }

  return {
    getItem,
    setItem,
    removeItem,
    flush,
    status,
    retry,
    startFresh,
    setAside,
    recoverSetAside,
    discardSetAside,
    restorePrevious,
  };
}
