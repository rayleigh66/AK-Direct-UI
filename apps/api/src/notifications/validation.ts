/**
 * Shared small validation/cursor helpers for the notification and workbench
 * modules. No DB access.
 */

import { HttpError } from '../http/errors.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value.trim());
}

/** Validate a UUID and return its lower-case canonical form. */
export function requireUuidValue(value: unknown, field: string, status = 400): string {
  if (!isUuid(value)) {
    throw new HttpError(status, 'invalid_request', `${field} must be a valid UUID.`);
  }
  return (value as string).trim().toLowerCase();
}

/** Validate an optional UUID query/path value: undefined stays undefined, bad values throw 404. */
export function parseUuidParam(value: unknown, field: string): string {
  if (!isUuid(value)) {
    throw new HttpError(404, 'notification_not_found', 'Notification not found.');
  }
  return (value as string).trim().toLowerCase();
}

export function parseLimit(
  raw: unknown,
  options: { fallback: number; max: number; code?: string; field?: string }
): number {
  if (raw === undefined || raw === null || raw === '') return options.fallback;
  const rawText = Array.isArray(raw) ? raw[0] : raw;
  if (typeof rawText !== 'string' && typeof rawText !== 'number') {
    throw new HttpError(400, options.code ?? 'invalid_limit', `${options.field ?? 'limit'} is invalid.`);
  }
  const text = String(rawText).trim();
  if (!/^\d+$/.test(text)) {
    throw new HttpError(400, options.code ?? 'invalid_limit', `${options.field ?? 'limit'} is invalid.`);
  }
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1 || value > options.max) {
    throw new HttpError(
      400,
      options.code ?? 'invalid_limit',
      `${options.field ?? 'limit'} must be between 1 and ${options.max}.`
    );
  }
  return value;
}

export function singleQueryValue(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    const trimmed = value[0].trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Opaque keyset-pagination cursors (created_at DESC, id DESC)
// ---------------------------------------------------------------------------

export interface NotificationCursor {
  createdAt: string;
  id: string;
}

export function encodeCursor(cursor: NotificationCursor): string {
  return Buffer.from(JSON.stringify({ c: cursor.createdAt, i: cursor.id }), 'utf8').toString(
    'base64url'
  );
}

export function decodeCursor(raw: unknown): NotificationCursor | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const text = singleQueryValue(raw);
  if (!text || text.length > 512 || !/^[A-Za-z0-9_-]+$/.test(text)) {
    throw new HttpError(400, 'invalid_cursor', 'cursor is invalid.');
  }
  try {
    const parsed = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as {
      c?: unknown;
      i?: unknown;
    };
    if (typeof parsed.c !== 'string' || typeof parsed.i !== 'string' || !isUuid(parsed.i)) {
      throw new Error('bad cursor shape');
    }
    // Keep microsecond precision: PostgreSQL timestamptz has µs, while JS Date
    // only has ms; truncating would skip rows that share the same millisecond.
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(parsed.c)) {
      throw new Error('bad cursor date');
    }
    const parsedDate = new Date(parsed.c);
    if (!Number.isFinite(parsedDate.getTime())) throw new Error('bad cursor date');
    return { createdAt: parsed.c, id: parsed.i.toLowerCase() };
  } catch {
    throw new HttpError(400, 'invalid_cursor', 'cursor is invalid.');
  }
}

export function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString();
}
