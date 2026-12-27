/**
 * Reading a card statement exported from the bank, and working out what it
 * means for the card today.
 *
 * Built for the Emirates NBD export (an old-style `.xls`: Date, Details,
 * Amount, Currency, Debit/Credit, Status), with CSV and separate Debit/Credit
 * columns accepted too. Pure: bytes in, numbers out, no clock but the one
 * passed in, and nothing here touches the network — a statement never leaves
 * the phone.
 *
 * The file format is parsed by hand rather than with a spreadsheet library:
 * only a handful of record types are needed, and a small reader is far easier
 * to trust with a file full of someone's spending than a large one.
 */

import { posts } from './balances';
import { utf8Decode } from './cryptoEnvelope';
import type { CardConfig, CardSetup, Ledger } from './types';

// ---------------------------------------------------------------------------
// Compound File (the container an .xls lives in)
// ---------------------------------------------------------------------------

const FREE = 0xffffffff;
const END_OF_CHAIN = 0xfffffffe;
const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

export function isCompoundFile(bytes: Uint8Array): boolean {
  return bytes.length >= 512 && CFB_MAGIC.every((b, i) => bytes[i] === b);
}

function u16(b: Uint8Array, o: number): number {
  return (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8);
}
function u32(b: Uint8Array, o: number): number {
  return ((b[o] ?? 0) | ((b[o + 1] ?? 0) << 8) | ((b[o + 2] ?? 0) << 16)) + (b[o + 3] ?? 0) * 0x1000000;
}

/** The named stream's bytes, or null. Throws only on a malformed container. */
export function readCompoundStream(bytes: Uint8Array, names: string[]): Uint8Array | null {
  if (!isCompoundFile(bytes)) throw new Error('not a compound file');
  const shift = u16(bytes, 0x1e);
  const miniShift = u16(bytes, 0x20);
  if (shift < 7 || shift > 16 || miniShift > shift) throw new Error('bad sector size');
  const size = 1 << shift;
  const miniSize = 1 << miniShift;
  const sectorCount = Math.floor((bytes.length - size) / size);
  const at = (id: number) => (id + 1) * size;

  // The FAT's own sectors, listed in the header and then in DIFAT sectors.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = u32(bytes, 0x4c + i * 4);
    if (s !== FREE && s !== END_OF_CHAIN) fatSectors.push(s);
  }
  let difat = u32(bytes, 0x44);
  for (let guard = 0; difat !== END_OF_CHAIN && difat !== FREE && guard < sectorCount; guard++) {
    const base = at(difat);
    for (let i = 0; i < size / 4 - 1; i++) {
      const s = u32(bytes, base + i * 4);
      if (s !== FREE && s !== END_OF_CHAIN) fatSectors.push(s);
    }
    difat = u32(bytes, base + size - 4);
  }
  const fat: number[] = [];
  for (const s of fatSectors) {
    const base = at(s);
    for (let i = 0; i < size / 4; i++) fat.push(u32(bytes, base + i * 4));
  }

  const chain = (start: number, table: number[], limit: number): number[] => {
    const out: number[] = [];
    let s = start;
    while (s !== END_OF_CHAIN && s !== FREE && out.length <= limit) {
      if (s >= table.length) throw new Error('broken chain');
      out.push(s);
      s = table[s] ?? END_OF_CHAIN;
    }
    if (out.length > limit) throw new Error('looping chain');
    return out;
  };
  const readChain = (start: number, length: number): Uint8Array => {
    const out = new Uint8Array(length);
    let off = 0;
    for (const s of chain(start, fat, sectorCount)) {
      const take = Math.min(size, length - off);
      if (take <= 0) break;
      out.set(bytes.subarray(at(s), at(s) + take), off);
      off += take;
    }
    return out;
  };

  // Directory entries, 128 bytes each.
  const dirSectors = chain(u32(bytes, 0x30), fat, sectorCount);
  const dir = new Uint8Array(dirSectors.length * size);
  dirSectors.forEach((s, i) => dir.set(bytes.subarray(at(s), at(s) + size), i * size));
  const entries: { name: string; type: number; start: number; size: number }[] = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const nameLen = u16(dir, o + 0x40);
    let name = '';
    for (let i = 0; i + 2 < nameLen && i < 64; i += 2) name += String.fromCharCode(u16(dir, o + i));
    entries.push({ name, type: dir[o + 0x42] ?? 0, start: u32(dir, o + 0x74), size: u32(dir, o + 0x78) });
  }
  const root = entries.find((e) => e.type === 5);
  const entry = entries.find((e) => e.type === 2 && names.includes(e.name));
  if (!root || !entry) return null;

  const cutoff = u32(bytes, 0x38) || 4096;
  if (entry.size >= cutoff) return readChain(entry.start, entry.size);

  // Small streams live in the mini stream, addressed through the mini FAT.
  const miniStream = readChain(root.start, root.size);
  const miniFatSectors = chain(u32(bytes, 0x3c), fat, sectorCount);
  const miniFat: number[] = [];
  for (const s of miniFatSectors) {
    for (let i = 0; i < size / 4; i++) miniFat.push(u32(bytes, at(s) + i * 4));
  }
  const out = new Uint8Array(entry.size);
  let off = 0;
  for (const s of chain(entry.start, miniFat, miniFat.length)) {
    const take = Math.min(miniSize, entry.size - off);
    if (take <= 0) break;
    out.set(miniStream.subarray(s * miniSize, s * miniSize + take), off);
    off += take;
  }
  return out;
}

// ---------------------------------------------------------------------------
// BIFF8 workbook → the first sheet's cells
// ---------------------------------------------------------------------------

type Cell = string | number;

function decodeRk(rk: number): number {
  let v: number;
  if (rk & 2) {
    v = rk >> 2; // signed 30-bit integer
  } else {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setUint32(0, (rk & 0xfffffffc) >>> 0, false);
    buf.setUint32(4, 0, false);
    v = buf.getFloat64(0, false);
  }
  return rk & 1 ? v / 100 : v;
}

/** Reads the shared-string table, which may run on across CONTINUE records. */
function readSst(parts: Uint8Array[]): string[] {
  let p = 0;
  let o = 0;
  const cur = () => parts[p] as Uint8Array;
  const need = () => {
    while (p < parts.length && o >= cur().length) {
      p++;
      o = 0;
    }
    return p < parts.length;
  };
  const byte = (): number => {
    if (!need()) throw new Error('sst truncated');
    return cur()[o++] ?? 0;
  };
  const word = () => byte() | (byte() << 8);
  const dword = () => word() + word() * 0x10000;
  const skip = (n: number) => {
    for (let i = 0; i < n; i++) byte();
  };

  dword(); // total references
  const count = dword();
  const out: string[] = [];
  for (let n = 0; n < count; n++) {
    if (!need()) break;
    const cch = word();
    let flags = byte();
    const runs = flags & 0x08 ? word() : 0;
    const ext = flags & 0x04 ? dword() : 0;
    let s = '';
    for (let i = 0; i < cch; i++) {
      // A string split across records restarts with a fresh flags byte.
      if (o >= cur().length) {
        p++;
        o = 0;
        if (p >= parts.length) break;
        flags = (flags & ~1) | (byte() & 1);
      }
      s += String.fromCharCode(flags & 1 ? word() : byte());
    }
    skip(runs * 4 + ext);
    out.push(s);
  }
  return out;
}

/** Rows of the first worksheet, as strings and numbers. */
export function readXlsRows(bytes: Uint8Array): Cell[][] {
  const wb = readCompoundStream(bytes, ['Workbook', 'Book']);
  if (!wb) throw new Error('no workbook stream');

  const sstParts: Uint8Array[] = [];
  let inSst = false;
  let sst: string[] | null = null;
  let sheet = -1; // -1: workbook globals, 0: first worksheet
  const rows: Cell[][] = [];
  const put = (r: number, c: number, v: Cell) => {
    if (sheet !== 0 || r > 20000 || c > 200) return;
    (rows[r] ??= [])[c] = v;
  };

  for (let i = 0; i + 4 <= wb.length; ) {
    const type = u16(wb, i);
    const len = u16(wb, i + 2);
    const d = wb.subarray(i + 4, i + 4 + len);
    i += 4 + len;

    if (type === 0x3c && inSst) {
      sstParts.push(d);
      continue;
    }
    if (inSst) {
      sst = readSst(sstParts);
      inSst = false;
    }

    switch (type) {
      case 0x0809: // BOF
        if (u16(d, 2) === 0x0010) sheet++;
        break;
      case 0x00fc: // SST
        sstParts.length = 0;
        sstParts.push(d);
        inSst = true;
        break;
      case 0x00fd: // LABELSST
        put(u16(d, 0), u16(d, 2), sst?.[u32(d, 6)] ?? '');
        break;
      case 0x0203: // NUMBER
        put(u16(d, 0), u16(d, 2), new DataView(d.buffer, d.byteOffset + 6, 8).getFloat64(0, true));
        break;
      case 0x027e: // RK
        put(u16(d, 0), u16(d, 2), decodeRk(u32(d, 6)));
        break;
      case 0x00bd: {
        // MULRK
        const r = u16(d, 0);
        const first = u16(d, 2);
        const n = (len - 6) / 6;
        for (let k = 0; k < n; k++) put(r, first + k, decodeRk(u32(d, 4 + k * 6 + 2)));
        break;
      }
      case 0x0204: {
        // LABEL
        const cch = u16(d, 6);
        const wide = (d[8] ?? 0) & 1;
        let s = '';
        for (let k = 0; k < cch; k++) s += String.fromCharCode(wide ? u16(d, 9 + k * 2) : d[9 + k] ?? 0);
        put(u16(d, 0), u16(d, 2), s);
        break;
      }
      default:
        break;
    }
    if (sheet > 0) break;
  }
  return rows.map((r) => (r ? Array.from(r, (c) => c ?? '') : []));
}

/** Minimal CSV: quotes, doubled quotes, commas or semicolons. */
export function readCsvRows(text: string): Cell[][] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const sep = (lines[0] ?? '').split(';').length > (lines[0] ?? '').split(',').length ? ';' : ',';
  return lines.map((line) => {
    const out: string[] = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === sep) {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    out.push(cur);
    return out;
  });
}

// ---------------------------------------------------------------------------
// Rows → card transactions
// ---------------------------------------------------------------------------

export interface StatementTx {
  /** Local day, 'YYYY-MM-DD'. */
  date: string;
  details: string;
  /** Always positive. */
  amount: number;
  /** Money back onto the card: a payment or a refund. */
  credit: boolean;
  /** A payment towards the card (not a refund). */
  payment: boolean;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const pad = (n: number) => String(n).padStart(2, '0');

export function parseStatementDate(v: Cell): string | null {
  if (typeof v === 'number') {
    // Spreadsheet serial day (1900 system).
    if (v < 20000 || v > 80000) return null;
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const s = v.trim();
  let m = /^(\d{1,2})[\s-]([A-Za-z]{3})[A-Za-z]*[\s-](\d{4})/.exec(s);
  if (m) {
    const mo = MONTHS[(m[2] ?? '').toLowerCase()];
    if (!mo) return null;
    return `${m[3]}-${pad(mo)}-${pad(Number(m[1]))}`;
  }
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (m) return `${m[3]}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`; // day first, as UAE banks write it
  return null;
}

function toAmount(v: Cell | undefined): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = Number(v.replace(/[^\d.-]/g, ''));
  return v.trim() && Number.isFinite(n) ? n : null;
}

const SKIP_STATUS = /dropped|declined|reversed|failed|cancel|void/i;
const PAYMENT = /payment|repayment|سداد|دفعة/i;

export interface ParsedStatement {
  txs: StatementTx[];
  /** Rows that looked like transactions but could not be read. */
  skipped: number;
}

export function parseCardStatement(rows: Cell[][]): ParsedStatement {
  const norm = (c: Cell | undefined) => String(c ?? '').trim().toLowerCase();
  const headerAt = rows.findIndex((r) => {
    const cells = r.map(norm);
    return cells.some((c) => c === 'date' || c.includes('transaction date')) && cells.some((c) => c.includes('amount') || c === 'debit');
  });
  if (headerAt < 0) throw new Error('no header row');
  const header = (rows[headerAt] ?? []).map(norm);
  const col = (...keys: string[]) => header.findIndex((h) => keys.some((k) => h === k || h.includes(k)));
  const cDate = col('transaction date', 'date');
  const cDetails = col('details', 'description', 'narration', 'merchant');
  const cAmount = col('amount');
  const cDc = col('debit/credit', 'dr/cr', 'type');
  const cDebit = header.findIndex((h) => h === 'debit' || h === 'debit amount');
  const cCredit = header.findIndex((h) => h === 'credit' || h === 'credit amount');
  const cStatus = col('status');

  const txs: StatementTx[] = [];
  let skipped = 0;
  for (const r of rows.slice(headerAt + 1)) {
    if (!r.some((c) => String(c).trim())) continue;
    if (cStatus >= 0 && SKIP_STATUS.test(String(r[cStatus] ?? ''))) continue;
    const date = cDate >= 0 ? parseStatementDate(r[cDate] ?? '') : null;
    const details = cDetails >= 0 ? String(r[cDetails] ?? '').trim() : '';
    let amount: number | null = null;
    let credit = false;
    if (cAmount >= 0) {
      amount = toAmount(r[cAmount]);
      if (amount != null && amount < 0) {
        credit = true;
        amount = -amount;
      }
      if (cDc >= 0 && /credit|cr\b/i.test(String(r[cDc] ?? ''))) credit = true;
    } else if (cDebit >= 0 || cCredit >= 0) {
      const dr = toAmount(r[cDebit]);
      const cr = toAmount(r[cCredit]);
      if (cr != null && cr !== 0) {
        amount = Math.abs(cr);
        credit = true;
      } else amount = dr != null ? Math.abs(dr) : null;
    }
    if (!date || amount == null || amount === 0) {
      skipped++;
      continue;
    }
    txs.push({ date, details, amount, credit, payment: credit && PAYMENT.test(details) });
  }
  txs.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { txs, skipped };
}

/** Rows from either kind of file. */
export function readStatementFile(bytes: Uint8Array): ParsedStatement {
  if (isCompoundFile(bytes)) return parseCardStatement(readXlsRows(bytes));
  const text = utf8Decode(bytes);
  return parseCardStatement(readCsvRows(text));
}

// ---------------------------------------------------------------------------
// Transactions → today's card position
// ---------------------------------------------------------------------------

function dayOf(y: number, m: number, d: number): string {
  const last = new Date(y, m, 0).getDate(); // m is 1-based here
  return `${y}-${pad(m)}-${pad(Math.min(d, last))}`;
}
function parts(ymd: string): [number, number, number] {
  const [y, m, d] = ymd.split('-').map(Number);
  return [y ?? 1970, m ?? 1, d ?? 1];
}
function plusDays(ymd: string, n: number): string {
  const [y, m, d] = parts(ymd);
  const t = new Date(y, m - 1, d + n);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}
/** The statement close on `closeDay` in the month `offset` months from (y, m). */
function closeIn(y: number, m: number, offset: number, closeDay: number): string {
  const t = new Date(y, m - 1 + offset, 1);
  return dayOf(t.getFullYear(), t.getMonth() + 1, closeDay);
}
/** The latest close on or before `ymd` (or strictly before, when `strict`). */
function closeOnOrBefore(ymd: string, closeDay: number, strict = false): string {
  const [y, m] = parts(ymd);
  const same = closeIn(y, m, 0, closeDay);
  if (strict ? same < ymd : same <= ymd) return same;
  return closeIn(y, m, -1, closeDay);
}
function prevClose(close: string, closeDay: number): string {
  const [y, m] = parts(close);
  return closeIn(y, m, -1, closeDay);
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Purchases less refunds, for days in (after, through]. Payments excluded. */
function netSpend(txs: StatementTx[], after: string, through: string): number {
  let sum = 0;
  for (const t of txs) {
    if (t.date <= after || t.date > through || t.payment) continue;
    sum += t.credit ? -t.amount : t.amount;
  }
  return sum;
}

export interface StatementAnalysis {
  /** First and last day the file covers. */
  from: string;
  to: string;
  count: number;
  /** Inferred from which close day makes each payment match its statement. */
  closeDay: number | null;
  /** Average mismatch between statements and the payments that settled them. */
  closeFit: number | null;
  /** Day of month the bank takes the payment. */
  dueDay: number | null;
  lastPayment: { date: string; amount: number } | null;
  /** Last statement close on or before today, when closeDay is known. */
  lastClose: string | null;
  /** What that statement still asks for (after any payment since it closed). */
  statement: number | null;
  /** Spent on the card since that close, not billed yet. */
  unbilled: number | null;
  /** The statement window starts before the file does: the figure is partial. */
  statementPartial: boolean;
}

/**
 * Works out the close day by testing every candidate against the payments in
 * the file: a full-balance auto-debit should equal the statement it settles.
 * Only statements the file covers completely are used as evidence.
 */
export function inferCloseDay(txs: StatementTx[]): { closeDay: number; fit: number } | null {
  if (txs.length === 0) return null;
  const first = txs[0]!.date;
  const payments = txs.filter((t) => t.payment);
  // Each candidate is scored by how many full-balance payments it explains,
  // among the statements the file fully covers. A day that explains more
  // payments beats one that happens to explain a single one.
  let best: { closeDay: number; fit: number; evidence: number } | null = null;
  for (let k = 1; k <= 28; k++) {
    const errs: number[] = [];
    for (const p of payments) {
      const close = closeOnOrBefore(p.date, k, true);
      const open = prevClose(close, k);
      if (plusDays(open, 1) < first) continue; // not fully covered
      const due = netSpend(txs, open, close);
      if (due <= 0) continue;
      const err = Math.abs(due - p.amount) / p.amount;
      // A part payment settles no whole statement: it is no evidence either way.
      if (err <= 0.03) errs.push(err);
    }
    if (errs.length === 0) continue;
    const fit = errs.reduce((a, b) => a + b, 0) / errs.length;
    if (!best || errs.length > best.evidence || (errs.length === best.evidence && fit < best.fit)) {
      best = { closeDay: k, fit, evidence: errs.length };
    }
  }
  return best ? { closeDay: best.closeDay, fit: best.fit } : null;
}

export function analyzeCardStatement(
  txs: StatementTx[],
  now: Date,
  closeDayOverride: number | null = null,
): StatementAnalysis {
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const from = txs[0]?.date ?? today;
  const to = txs[txs.length - 1]?.date ?? today;
  const payments = txs.filter((t) => t.payment);
  const last = payments[payments.length - 1] ?? null;

  const inferred = closeDayOverride == null ? inferCloseDay(txs) : null;
  const closeDay = closeDayOverride ?? inferred?.closeDay ?? null;

  let lastClose: string | null = null;
  let statement: number | null = null;
  let unbilled: number | null = null;
  let statementPartial = false;
  if (closeDay != null) {
    lastClose = closeOnOrBefore(today, closeDay);
    const open = prevClose(lastClose, closeDay);
    statementPartial = plusDays(open, 1) < from;
    const billed = netSpend(txs, open, lastClose);
    const paidSince = payments.filter((p) => p.date > lastClose!).reduce((a, p) => a + p.amount, 0);
    statement = round2(Math.max(0, billed - paidSince));
    const spentSince = netSpend(txs, lastClose, today);
    // Paying more than the statement asked for comes off unbilled spending.
    unbilled = round2(Math.max(0, spentSince - Math.max(0, paidSince - billed)));
  }

  return {
    from,
    to,
    count: txs.length,
    closeDay,
    closeFit: inferred ? Math.round(inferred.fit * 10000) / 10000 : null,
    dueDay: last ? parts(last.date)[2] : null,
    lastPayment: last ? { date: last.date, amount: last.amount } : null,
    lastClose,
    statement,
    unbilled,
    statementPartial,
  };
}

// ---------------------------------------------------------------------------
// Figures → the ledger's card fields
// ---------------------------------------------------------------------------

export interface StatementFigures {
  closeDay: number;
  dueDay: number | null;
  statement: number;
  unbilled: number;
  instBal?: number;
  instMo?: number;
}

/**
 * The card configuration and opening figures that make the derived card
 * position equal the bank's figures today.
 *
 * The position is the opening figures PLUS every card purchase and payment
 * already in the ledger, so the opening figures absorb what the ledger holds:
 * payments are added back to the statement (so they do not retire it twice)
 * and recorded purchases come off unbilled. Any manual correction is
 * superseded, which is why the result carries `cardAdj: 0`.
 */
export function cardFromStatement(
  l: Pick<Ledger, 'tx' | 'cardCfg' | 'cardSetup'>,
  f: StatementFigures,
  nowMs: number,
): { cardCfg: CardConfig; cardSetup: CardSetup; cardAdj: 0 } {
  let purch = 0;
  let paid = 0;
  for (const x of l.tx) {
    if (!posts(x)) continue;
    if (x.type === 'expense' && x.acct === 'card') purch += x.amt;
    else if (x.type === 'ccpay') paid += x.amt;
  }
  const prev = l.cardSetup ?? {};
  return {
    cardCfg: { ...l.cardCfg, closeDay: f.closeDay, dueDay: f.dueDay ?? l.cardCfg.dueDay },
    cardSetup: {
      stmt0: round2(f.statement + paid),
      unbilled0: round2(f.unbilled - purch),
      instBal: f.instBal ?? prev.instBal ?? 0,
      instMo: f.instMo ?? prev.instMo ?? 0,
      setupAt: nowMs,
    },
    cardAdj: 0,
  };
}
