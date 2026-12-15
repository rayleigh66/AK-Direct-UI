import { describe, expect, it } from 'vitest';
import {
  buildCsv,
  buildXlsx,
  sanitizeCsvText,
} from '../../src/finance/exports.js';
import { canonicalJson, payloadDigest } from '../../src/finance/idempotency.js';

const COLUMNS = [
  { key: 'recordType', kind: 'text' as const },
  { key: 'amountCents', kind: 'number' as const },
  { key: 'note', kind: 'text' as const },
];

describe('finance CSV/XLSX export safety (P23)', () => {
  it('neutralises spreadsheet formula prefixes in text cells', () => {
    expect(sanitizeCsvText('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(sanitizeCsvText('+1+1')).toBe("'+1+1");
    expect(sanitizeCsvText('-cmd|calc')).toBe("'-cmd|calc");
    expect(sanitizeCsvText('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(sanitizeCsvText('\t=1+1')).toBe("'\t=1+1");
    expect(sanitizeCsvText('  =1+1')).toBe("'  =1+1");
    // Ordinary text is untouched; apostrophes are only added for formula-like starts.
    expect(sanitizeCsvText('Finance Company A')).toBe('Finance Company A');
    expect(sanitizeCsvText('OD-261215-0001')).toBe('OD-261215-0001');
    expect(sanitizeCsvText('')).toBe('');
  });

  it('writes numbers raw, quotes text safely and prefixes the UTF-8 BOM', () => {
    const csv = buildCsv(COLUMNS, [
      { recordType: 'RECEIPT', amountCents: 997500, note: '=HYPERLINK("http://evil.example")' },
      { recordType: 'ADJUSTMENT', amountCents: -2500, note: 'quote " and, comma' },
    ]);
    const text = csv.toString('utf8');
    expect(csv.subarray(0, 3).toString('hex')).toBe('efbbbf');
    const lines = text.replace(/^\uFEFF/, '').split('\r\n');
    expect(lines[0]).toBe('recordType,amountCents,note');
    // Negative numbers stay numeric (not apostrophe-wrapped).
    expect(lines[1]).toBe('RECEIPT,997500,"\'=HYPERLINK(""http://evil.example"")"');
    expect(lines[2]).toBe('ADJUSTMENT,-2500,"quote "" and, comma"');
  });

  it('builds a real ZIP-based XLSX with inline strings (never formula cells)', () => {
    const xlsx = buildXlsx(COLUMNS, [
      { recordType: 'RECEIPT', amountCents: 1000, note: '=1+1' },
    ]);
    // ZIP local file header signature.
    expect(xlsx.subarray(0, 4).toString('hex')).toBe('504b0304');
    expect(xlsx.length).toBeGreaterThan(400);
    // The workbook is a ZIP: end-of-central-directory record is present.
    const eocd = xlsx.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    expect(eocd).toBeGreaterThan(0);
    expect(xlsx.readUInt16LE(eocd + 10)).toBe(6); // [Content_Types], rels, workbook, rels, styles, sheet
    // Entry names are stored UTF-8; sheet1.xml is referenced in the central directory.
    expect(xlsx.includes(Buffer.from('xl/worksheets/sheet1.xml', 'utf8'))).toBe(true);
    expect(xlsx.includes(Buffer.from('xl/workbook.xml', 'utf8'))).toBe(true);
    // No XML cell is emitted as a formula (<f>), even for text starting with "=".
    expect(xlsx.includes(Buffer.from('<f>', 'utf8'))).toBe(false);
  });

  it('canonical JSON/payload digests are order-independent and stable', () => {
    const a = { orderId: 'x', amountCents: 100, nested: { b: 2, a: 1 } };
    const b = { nested: { a: 1, b: 2 }, amountCents: 100, orderId: 'x' };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(payloadDigest(a)).toBe(payloadDigest(b));
    expect(payloadDigest(a)).toMatch(/^[a-f0-9]{64}$/);
    expect(payloadDigest({ ...a, amountCents: 101 })).not.toBe(payloadDigest(a));
  });
});
