import { describe, expect, it } from 'vitest';
import { buildCsv, exportExtension, sanitizeSpreadsheetText } from '../../src/analytics/exportFiles.js';
import { canDownloadReport, exportParamsDigest } from '../../src/analytics/exports.js';

describe('P30/P35 export formula-injection and permission boundaries', () => {
  it('neutralises spreadsheet formula prefixes and strips control characters', () => {
    const dangerous = [
      '=cmd|\' /C calc\'!A0',
      '+1+1',
      '-2+3',
      '@SUM(A1:A2)',
      '\t=1+1',
      '\r=1+1',
      '   =HYPERLINK("https://evil.example")',
    ];
    for (const value of dangerous) {
      const safe = sanitizeSpreadsheetText(value);
      expect(safe.startsWith("'"), `not neutralised: ${JSON.stringify(value)} -> ${JSON.stringify(safe)}`).toBe(true);
    }
    expect(sanitizeSpreadsheetText('1+1')).toBe('1+1');
    expect(sanitizeSpreadsheetText('plain text')).toBe('plain text');
    expect(sanitizeSpreadsheetText('a\u0000b\u001fc')).toBe('abc');
    expect(sanitizeSpreadsheetText(null)).toBe('');
    expect(sanitizeSpreadsheetText(undefined)).toBe('');
    const long = sanitizeSpreadsheetText('x'.repeat(40_000));
    expect(long.length).toBe(32_000);
    expect(long.endsWith('…')).toBe(true);
  });

  it('writes CSV cells so formulas remain inert text and quoting is intact', () => {
    const csv = buildCsv(
      [
        { key: 'name', header: 'Customer', kind: 'text' },
        { key: 'amount', header: 'Amount', kind: 'number' },
      ],
      [
        { name: '=HYPERLINK("https://evil.example","click")', amount: 12 },
        { name: 'a,b"c', amount: 3 },
      ]
    ).toString('utf8');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('Customer,Amount');
    // The formula cell is prefixed with an apostrophe and CSV-quoted.
    expect(csv).toContain(`"'=HYPERLINK(""https://evil.example"",""click"")"`);
    expect(csv).not.toMatch(/(^|\r\n)=HYPERLINK/);
    expect(csv).toContain('"a,b""c"');
    expect(csv).toContain('12');
  });

  it('re-checks report-type export permissions (audit export is not reachable with analytics.export)', () => {
    expect(canDownloadReport(['audit.export'], 'AUDIT_LOGS')).toBe(true);
    expect(canDownloadReport(['analytics.export'], 'AUDIT_LOGS')).toBe(false);
    expect(canDownloadReport(['analytics.export'], 'ANALYTICS_ORDERS')).toBe(true);
    expect(canDownloadReport(['audit.export'], 'ANALYTICS_ORDERS')).toBe(false);
    expect(canDownloadReport([], 'AUDIT_LOGS')).toBe(false);
    expect(canDownloadReport([], 'ANALYTICS_ORDERS')).toBe(false);
  });

  it('binds export idempotency digests to report, format, scope and parameter content', () => {
    const base = { reportType: 'ANALYTICS_ORDERS', format: 'CSV', scope: 'SELF', params: { a: 1, b: [2, 3] } };
    const reordered = { ...base, params: { b: [2, 3], a: 1 } };
    expect(exportParamsDigest(base)).toBe(exportParamsDigest(reordered));
    expect(exportParamsDigest(base)).not.toBe(exportParamsDigest({ ...base, scope: 'ALL' }));
    expect(exportParamsDigest(base)).not.toBe(exportParamsDigest({ ...base, reportType: 'AUDIT_LOGS' }));
    expect(exportParamsDigest(base)).not.toBe(exportParamsDigest({ ...base, format: 'XLSX' }));
    expect(exportParamsDigest(base)).not.toBe(exportParamsDigest({ ...base, params: { a: 1, b: [2, 4] } }));
    expect(exportExtension('CSV')).toBe('csv');
    expect(exportExtension('XLSX')).toBe('xlsx');
  });
});
