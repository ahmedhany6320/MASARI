import { describe, expect, it } from 'vitest';
import {
  analyzeCardStatement,
  inferCloseDay,
  isCompoundFile,
  parseCardStatement,
  parseStatementDate,
  readCsvRows,
  readStatementFile,
  readXlsRows,
  type StatementTx,
} from './bankStatement';

// ---------------------------------------------------------------------------
// A tiny .xls writer, just enough to exercise the reader: one compound file
// with a Workbook stream holding an SST and LABELSST/NUMBER cells.
// ---------------------------------------------------------------------------

function rec(type: number, data: number[]): number[] {
  return [type & 0xff, type >> 8, data.length & 0xff, data.length >> 8, ...data];
}
const w16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
const w32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
function f64(n: number): number[] {
  const b = new DataView(new ArrayBuffer(8));
  b.setFloat64(0, n, true);
  return Array.from(new Uint8Array(b.buffer));
}

function buildXls(rows: (string | number)[][], opts: { splitSst?: boolean } = {}): Uint8Array {
  const strings: string[] = [];
  const idx = (s: string) => {
    let i = strings.indexOf(s);
    if (i < 0) i = strings.push(s) - 1;
    return i;
  };
  const cells: number[] = [];
  rows.forEach((r, ri) =>
    r.forEach((v, ci) => {
      if (typeof v === 'number') cells.push(...rec(0x203, [...w16(ri), ...w16(ci), ...w16(0), ...f64(v)]));
      else cells.push(...rec(0xfd, [...w16(ri), ...w16(ci), ...w16(0), ...w32(idx(v))]));
    }),
  );
  const head = [...w32(strings.length), ...w32(strings.length)];
  const encoded = strings.map((s) => {
    const wide = [...s].some((c) => c.charCodeAt(0) > 0xff);
    const chars: number[] = [];
    for (const c of s) chars.push(...(wide ? w16(c.charCodeAt(0)) : [c.charCodeAt(0)]));
    return { pre: [...w16(s.length), wide ? 1 : 0], chars, wide };
  });
  let sst: number[];
  const last = encoded[encoded.length - 1];
  if (opts.splitSst && last && last.chars.length > 4) {
    // Split inside the last string's characters: the continuation restarts
    // with a fresh flags byte, exactly as Excel writes it.
    const body = [...head, ...encoded.slice(0, -1).flatMap((e) => [...e.pre, ...e.chars])];
    const half = last.wide ? 4 : 3;
    const first = [...body, ...last.pre, ...last.chars.slice(0, half)];
    const rest = [last.wide ? 1 : 0, ...last.chars.slice(half)];
    sst = [...rec(0xfc, first), ...rec(0x3c, rest)];
  } else sst = rec(0xfc, [...head, ...encoded.flatMap((e) => [...e.pre, ...e.chars])]);
  const filler: number[] = [];
  while (filler.length < 5000) filler.push(...rec(0x00e1, [0, 0])); // INTERFACEHDR: ignored
  const wb = [
    ...rec(0x809, [...w16(0x600), ...w16(0x0005), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ...filler,
    ...sst,
    ...rec(0x0a, []),
    ...rec(0x809, [...w16(0x600), ...w16(0x0010), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ...cells,
    ...rec(0x0a, []),
  ];

  // Compound file: header, then [FAT sector][directory sector][stream sectors].
  const S = 512;
  const streamSectors = Math.ceil(wb.length / S);
  const total = 2 + streamSectors;
  const out = new Uint8Array(S * (total + 1));
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  out.set(w16(9), 0x1e); // 512-byte sectors
  out.set(w16(6), 0x20); // 64-byte mini sectors
  out.set(w32(1), 0x2c); // one FAT sector
  out.set(w32(1), 0x30); // directory at sector 1
  out.set(w32(4096), 0x38);
  out.set(w32(0xfffffffe), 0x3c);
  out.set(w32(0xfffffffe), 0x44);
  for (let i = 0; i < 109; i++) out.set(w32(i === 0 ? 0 : 0xffffffff), 0x4c + i * 4);
  const at = (id: number) => (id + 1) * S;
  // FAT
  const fat: number[] = [0xfffffffd, 0xfffffffe];
  for (let i = 0; i < streamSectors; i++) fat.push(i === streamSectors - 1 ? 0xfffffffe : 3 + i);
  while (fat.length < S / 4) fat.push(0xffffffff);
  fat.forEach((v, i) => out.set(w32(v), at(0) + i * 4));
  // Directory: root + Workbook
  const entry = (o: number, name: string, type: number, start: number, size: number) => {
    for (let i = 0; i < name.length; i++) out.set(w16(name.charCodeAt(i)), o + i * 2);
    out.set(w16((name.length + 1) * 2), o + 0x40);
    out[o + 0x42] = type;
    out.set(w32(start), o + 0x74);
    out.set(w32(size), o + 0x78);
  };
  entry(at(1), 'Root Entry', 5, 0xfffffffe, 0);
  entry(at(1) + 128, 'Workbook', 2, 2, wb.length);
  out.set(wb, at(2));
  return out;
}

const HEADER = ['Date', 'Details', 'Amount', 'Currency', 'Debit/Credit', 'Status'];

describe('reading the file', () => {
  it('reads cells from an .xls workbook', () => {
    const bytes = buildXls([['Card No: 1234'], HEADER, ['27 Dec 2026', 'Corner Shop', 6.98, 'AED', 'Debit', 'AUTHORIZED']]);
    expect(isCompoundFile(bytes)).toBe(true);
    const rows = readXlsRows(bytes);
    expect(rows[1]).toEqual(HEADER);
    expect(rows[2]).toEqual(['27 Dec 2026', 'Corner Shop', 6.98, 'AED', 'Debit', 'AUTHORIZED']);
  });

  it('reads a shared-string table split across a CONTINUE record', () => {
    const bytes = buildXls([HEADER, ['01 Dec 2026', 'Some Long Merchant Name LLC', 10, 'AED', 'Debit', 'SETTLED']], { splitSst: true });
    expect(readXlsRows(bytes)[1]?.[1]).toBe('Some Long Merchant Name LLC');
  });

  it('reads CSV with quotes', () => {
    expect(readCsvRows('a,"b, c","d ""e"""\n1,2,3')).toEqual([
      ['a', 'b, c', 'd "e"'],
      ['1', '2', '3'],
    ]);
  });

  it('rejects a file with no header row', () => {
    expect(() => parseCardStatement([['hello'], ['world']])).toThrow();
  });
});

describe('dates', () => {
  it('reads the formats banks use', () => {
    expect(parseStatementDate('27 Dec 2026')).toBe('2026-12-27');
    expect(parseStatementDate('05 Jan 2027')).toBe('2027-01-05');
    expect(parseStatementDate('2026-12-01')).toBe('2026-12-01');
    expect(parseStatementDate('02/12/2026')).toBe('2026-12-02'); // day first
    expect(parseStatementDate(46383)).toBe('2026-12-27'); // spreadsheet serial
    expect(parseStatementDate('soon')).toBeNull();
  });
});

describe('rows to transactions', () => {
  it('skips dropped rows, marks payments and refunds', () => {
    const { txs } = parseCardStatement([
      HEADER,
      ['04 Nov 2026', 'Car Rental', 5, 'AED', 'Debit', 'DROPPED'],
      ['02 Nov 2026', 'Card Payment Received', 100, 'AED', 'Credit', 'SETTLED'],
      ['03 Nov 2026', 'Shop refund', 7, 'AED', 'Credit', 'SETTLED'],
      ['01 Nov 2026', 'Shop', 20, 'AED', 'Debit', 'SETTLED'],
    ]);
    expect(txs.map((t) => [t.date, t.amount, t.credit, t.payment])).toEqual([
      ['2026-11-01', 20, false, false],
      ['2026-11-02', 100, true, true],
      ['2026-11-03', 7, true, false],
    ]);
  });

  it('accepts separate Debit and Credit columns', () => {
    const { txs } = parseCardStatement([
      ['Transaction Date', 'Description', 'Debit', 'Credit'],
      ['01/11/2026', 'Shop', '20.00', ''],
      ['02/11/2026', 'Payment - thank you', '', '20.00'],
    ]);
    expect(txs.map((t) => [t.amount, t.credit, t.payment])).toEqual([
      [20, false, false],
      [20, true, true],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

function spend(date: string, amount: number): StatementTx {
  return { date, details: 'Shop', amount, credit: false, payment: false };
}
function pay(date: string, amount: number): StatementTx {
  return { date, details: 'Card Payment Received', amount, credit: true, payment: true };
}

/** Three months of spending, closing on the 21st, paid in full on the 2nd. */
function history(): StatementTx[] {
  const txs: StatementTx[] = [];
  // Cycle Sep 22 – Oct 21
  txs.push(spend('2026-09-22', 100), spend('2026-10-05', 200), spend('2026-10-21', 50));
  // Cycle Oct 22 – Nov 21: 400
  txs.push(spend('2026-10-22', 150), spend('2026-11-10', 250));
  txs.push(pay('2026-11-02', 350));
  // Cycle Nov 22 – Dec 21: 600
  txs.push(spend('2026-11-22', 100), spend('2026-12-21', 500));
  txs.push(pay('2026-12-02', 400));
  // Since the close
  txs.push(spend('2026-12-22', 30), spend('2026-12-27', 12.5));
  return txs.sort((a, b) => (a.date < b.date ? -1 : 1));
}

describe('close day', () => {
  it('is the day that makes every payment equal its statement', () => {
    expect(inferCloseDay(history())?.closeDay).toBe(21);
  });

  it('is unknown when no payment matches any statement', () => {
    expect(inferCloseDay([spend('2026-10-01', 10), pay('2026-11-02', 999)])).toBeNull();
  });
});

describe('today\'s position', () => {
  const now = new Date(2026, 11, 27, 20, 0);

  it('splits what the closed statement asks for from what came after', () => {
    const a = analyzeCardStatement(history(), now);
    expect(a.closeDay).toBe(21);
    expect(a.dueDay).toBe(2);
    expect(a.lastClose).toBe('2026-12-21');
    expect(a.statement).toBe(600);
    expect(a.unbilled).toBe(42.5);
    expect(a.lastPayment).toEqual({ date: '2026-12-02', amount: 400 });
    expect(a.statementPartial).toBe(false);
  });

  it('takes a payment made after the close off the statement', () => {
    const a = analyzeCardStatement([...history(), pay('2026-12-24', 250)], now);
    expect(a.statement).toBe(350);
    expect(a.unbilled).toBe(42.5);
  });

  it('takes an overpayment off unbilled spending', () => {
    const a = analyzeCardStatement([...history(), pay('2026-12-24', 620)], now);
    expect(a.statement).toBe(0);
    expect(a.unbilled).toBe(22.5);
  });

  it('nets refunds out of spending', () => {
    const refund: StatementTx = { date: '2026-12-23', details: 'Shop refund', amount: 10, credit: true, payment: false };
    expect(analyzeCardStatement([...history(), refund], now).unbilled).toBe(32.5);
  });

  it('flags a statement that starts before the file does', () => {
    const late = history().filter((t) => t.date >= '2026-12-01');
    const a = analyzeCardStatement(late, now, 21);
    expect(a.statementPartial).toBe(true);
  });

  it('uses a close day the user chose', () => {
    const a = analyzeCardStatement(history(), now, 25);
    expect(a.closeDay).toBe(25);
    expect(a.lastClose).toBe('2026-12-25');
  });

  it('clamps a close day past the end of a short month', () => {
    const a = analyzeCardStatement([spend('2027-02-10', 5)], new Date(2027, 1, 28, 12), 28);
    expect(a.lastClose).toBe('2027-02-28');
  });
});

describe('end to end', () => {
  it('goes from .xls bytes to the card position', () => {
    const rows: (string | number)[][] = [['Card No: 1234'], HEADER];
    for (const t of history()) {
      const [y, m, d] = t.date.split('-');
      const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1];
      rows.push([`${d} ${mon} ${y}`, t.details, t.amount, 'AED', t.credit ? 'Credit' : 'Debit', 'SETTLED']);
    }
    const { txs } = readStatementFile(buildXls(rows));
    const a = analyzeCardStatement(txs, new Date(2026, 11, 27, 20));
    expect([a.closeDay, a.statement, a.unbilled]).toEqual([21, 600, 42.5]);
  });
});

describe('setting the card from the figures', () => {
  // Imported lazily to keep the reader tests free of the ledger.
  it('makes the derived position equal the bank today, whatever the ledger already holds', async () => {
    const { cardFromStatement } = await import('./bankStatement');
    const { cardPosition } = await import('./card');
    const { emptyLedger } = await import('./defaults');
    const base = emptyLedger();
    const ledger = {
      ...base,
      cardAdj: 75,
      tx: [
        { id: 'a', ts: 1, type: 'expense' as const, acct: 'card' as const, amt: 120 },
        { id: 'b', ts: 2, type: 'ccpay' as const, acct: 'bank' as const, amt: 300 },
        { id: 'c', ts: 3, type: 'expense' as const, acct: 'card' as const, amt: 9, post: false },
      ],
    };
    const now = new Date(2026, 11, 27, 20);
    const next = { ...ledger, ...cardFromStatement(ledger, { closeDay: 21, dueDay: 2, statement: 4712.38, unbilled: 639.17, instBal: 958, instMo: 239.5 }, now.getTime()) };
    const pos = cardPosition(next, now);
    expect(pos.stmtRem).toBeCloseTo(4712.38, 2);
    expect(pos.unbilled).toBeCloseTo(639.17, 2);
    expect(pos.instBal).toBe(958);
    expect(next.cardCfg.closeDay).toBe(21);
    expect(next.cardCfg.dueDay).toBe(2);
    expect(next.cardAdj).toBe(0);
  });
});
