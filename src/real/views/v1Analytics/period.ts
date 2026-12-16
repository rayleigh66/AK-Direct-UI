/**
 * Shared formatting and period helpers for the analytics / ops views.
 *
 * The analytics API resolves periods as UTC half-open ranges `[from, to)` on
 * `YYYY-MM-DD` dates (default: current UTC month); the UI computes preset
 * ranges in UTC to match exactly and labels them "UTC". Amounts are integer
 * USD cents; `null` (N/A) is never shown as 0.
 */

export type PeriodPreset = 'this_month' | 'last_month' | 'this_quarter' | 'this_year' | 'last_30_days' | 'custom';

export interface DateRange {
  from: string;
  to: string;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function utcStartOfMonth(year: number, monthIndex: number): Date {
  return new Date(Date.UTC(year, monthIndex, 1));
}

/** Computes a UTC `[from, to)` date range for a preset. */
export function periodPresetRange(preset: Exclude<PeriodPreset, 'custom'>, now: Date = new Date()): DateRange {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  switch (preset) {
    case 'this_month':
      return { from: isoDate(utcStartOfMonth(year, month)), to: isoDate(utcStartOfMonth(year, month + 1)) };
    case 'last_month':
      return { from: isoDate(utcStartOfMonth(year, month - 1)), to: isoDate(utcStartOfMonth(year, month)) };
    case 'this_quarter': {
      const quarterStart = Math.floor(month / 3) * 3;
      return {
        from: isoDate(utcStartOfMonth(year, quarterStart)),
        to: isoDate(utcStartOfMonth(year, quarterStart + 3)),
      };
    }
    case 'this_year':
      return { from: `${year}-01-01`, to: `${year + 1}-01-01` };
    case 'last_30_days':
    default: {
      const start = new Date(Date.UTC(year, month, now.getUTCDate() - 29));
      const end = new Date(Date.UTC(year, month, now.getUTCDate() + 1));
      return { from: isoDate(start), to: isoDate(end) };
    }
  }
}

/** Validates a `YYYY-MM-DD` custom range (to must be after from). */
export function validateCustomRange(from: string, to: string): string | null {
  const pattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!pattern.test(from) || !pattern.test(to)) return 'invalid_format';
  const start = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return 'invalid_format';
  if (end.getTime() <= start.getTime()) return 'to_before_from';
  if (end.getTime() - start.getTime() > 366 * 24 * 3600 * 1000 * 3) return 'too_large';
  return null;
}

/** Current UTC month range (matches the API default). */
export function defaultMonthRange(now: Date = new Date()): DateRange {
  return periodPresetRange('this_month', now);
}

/** Current UTC quarter range (used for quarterly targets/performance). */
export function currentQuarterRange(now: Date = new Date()): DateRange {
  return periodPresetRange('this_quarter', now);
}

const USD_FORMAT = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Formats integer USD cents; `null`/`undefined` → `N/A` (never 0). */
export function formatCents(cents: number | null | undefined, options: { signed?: boolean } = {}): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return 'N/A';
  const formatted = USD_FORMAT.format(Math.abs(cents) / 100);
  if (options.signed) {
    if (cents > 0) return `+${formatted}`;
    if (cents < 0) return `−${formatted}`;
    return formatted;
  }
  return cents < 0 ? `−${formatted}` : formatted;
}

export function formatInt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A';
  return new Intl.NumberFormat('en-US').format(value);
}

export function formatPercent(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A';
  return `${value.toFixed(digits)}%`;
}

export function formatCount(value: number | null | undefined, unit?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A';
  return unit ? `${formatInt(value)} ${unit}` : formatInt(value);
}

/** Formats an ISO timestamp in UTC; empty → em dash. */
export function formatUtcDateTime(value: string | null | undefined, zh = false): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    const formatted = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-GB', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    }).format(date);
    return `${formatted} UTC`;
  } catch {
    return value;
  }
}

/** Formats a date-only value (`YYYY-MM-DD` or ISO) without timezone shifts. */
export function formatDateOnly(value: string | null | undefined): string {
  if (!value) return '—';
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().slice(0, 10);
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return 'N/A';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatHours(hours: number | null | undefined): string {
  if (hours === null || hours === undefined || !Number.isFinite(hours)) return 'N/A';
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours < 48) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} d`;
}

export function formatNumberValue(value: unknown): string {
  if (value === null || value === undefined) return 'N/A';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return formatInt(value);
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Converts a user-entered USD amount (e.g. "1200.50") to integer cents; null when invalid. */
export function parseUsdToCents(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, fraction = ''] = trimmed.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

/** Converts integer cents to an editable USD string (no grouping). */
export function centsToUsdInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '';
  return (cents / 100).toFixed(2);
}

/** First day of the period containing `date` for a target period type (UTC). */
export function periodStartFor(type: 'MONTH' | 'QUARTER' | 'YEAR', date: string): string {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00.000Z`) : new Date();
  const year = parsed.getUTCFullYear();
  const month = parsed.getUTCMonth();
  if (type === 'YEAR') return `${year}-01-01`;
  if (type === 'QUARTER') return isoDate(utcStartOfMonth(year, Math.floor(month / 3) * 3));
  return isoDate(utcStartOfMonth(year, month));
}

/** UTC month `YYYY-MM` for `<input type="month">` defaults. */
export function monthInputValue(date: Date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Converts `<input type="month">` value to the first UTC day; invalid → null. */
export function monthInputToStart(value: string): string | null {
  if (!/^\d{4}-\d{2}$/.test(value)) return null;
  return `${value}-01`;
}
