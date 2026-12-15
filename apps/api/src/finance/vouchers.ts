/**
 * Private finance file storage (receipt / refund / offline-purchase vouchers
 * and generated export files).
 *
 * Files live under `<mediaRoot>/private/finance/{vouchers,exports}` and are
 * never statically served. DB rows store only the storage key, MIME, byte size
 * and SHA-256. Downloads go through dedicated authenticated endpoints that
 * re-check permission + data scope and write a sensitive download audit row.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from '../http/errors.js';

export const MAX_VOUCHER_BYTES = 10 * 1024 * 1024;
export const VOUCHER_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;
export type VoucherMime = (typeof VOUCHER_MIME_TYPES)[number];

const EXTENSIONS: Record<VoucherMime, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const MIME_BY_EXTENSION: Record<string, VoucherMime> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const PRIVATE_ROOT = 'private/finance';
const VOUCHER_KEY = /^private\/finance\/vouchers\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg|png|webp)$/;
const EXPORT_KEY = /^private\/finance\/exports\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(csv|xlsx)$/;

export interface StoredVoucher {
  storageKey: string;
  mimeType: VoucherMime;
  byteSize: number;
  sha256: string;
}

export interface VoucherInput {
  storageKey: string;
  mimeType: VoucherMime;
  byteSize: number;
  sha256: string;
}

/** Detect the real file type from its signature; never trust the declared MIME. */
export function sniffVoucherMime(buffer: Buffer): VoucherMime | null {
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-') {
    return 'application/pdf';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buffer.length >= 8 && png.every((value, index) => buffer[index] === value)) {
    return 'image/png';
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/** Private root under the configured media root. */
export function financePrivateRoot(mediaRoot: string): string {
  return path.join(path.resolve(mediaRoot), 'private', 'finance');
}

/**
 * Resolve a stored key to an absolute path, rejecting traversal and any key
 * outside the private finance namespace.
 */
export function resolvePrivatePath(mediaRoot: string, storageKey: string, kind: 'voucher' | 'export'): string {
  const pattern = kind === 'voucher' ? VOUCHER_KEY : EXPORT_KEY;
  if (typeof storageKey !== 'string' || !pattern.test(storageKey)) {
    throw new HttpError(400, 'invalid_voucher', 'The voucher storage key is invalid.');
  }
  const relative = storageKey.slice(PRIVATE_ROOT.length + 1); // e.g. vouchers/<uuid>.pdf
  const resolved = path.resolve(financePrivateRoot(mediaRoot), relative);
  const rootWithSep = financePrivateRoot(mediaRoot) + path.sep;
  if (!resolved.startsWith(rootWithSep)) {
    throw new HttpError(400, 'invalid_voucher', 'The voucher storage key is invalid.');
  }
  return resolved;
}

async function writePrivate(
  mediaRoot: string,
  storageKey: string,
  buffer: Buffer
): Promise<void> {
  const target = resolvePrivatePath(mediaRoot, storageKey, 'voucher');
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.tmp`);
  await writeFile(temporary, buffer, { mode: 0o600 });
  await rename(temporary, target);
}

/** Validates and stores an uploaded voucher; returns server-computed metadata. */
export async function storeVoucher(
  buffer: Buffer,
  declaredMime: string | undefined,
  mediaRoot: string
): Promise<StoredVoucher> {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new HttpError(400, 'invalid_voucher', 'The voucher file is empty.');
  }
  if (buffer.length > MAX_VOUCHER_BYTES) {
    throw new HttpError(413, 'voucher_too_large', 'Voucher files must be 10 MB or smaller.');
  }
  const actual = sniffVoucherMime(buffer);
  if (!actual) {
    throw new HttpError(
      415,
      'unsupported_voucher_type',
      'Vouchers must be PDF, JPEG, PNG or WebP.'
    );
  }
  const declared = (declaredMime ?? '').split(';')[0].trim().toLowerCase();
  if (declared && declared !== 'application/octet-stream' && declared !== actual) {
    throw new HttpError(415, 'voucher_type_mismatch', 'The file content does not match its declared type.');
  }
  const storageKey = `${PRIVATE_ROOT}/vouchers/${randomUUID()}.${EXTENSIONS[actual]}`;
  await writePrivate(mediaRoot, storageKey, buffer);
  return {
    storageKey,
    mimeType: actual,
    byteSize: buffer.length,
    sha256: sha256Hex(buffer),
  };
}

/**
 * Parses a client-supplied voucher reference `{ storageKey, mimeType, byteSize,
 * sha256 }`, loads the already-stored private file and re-verifies size, type
 * and SHA-256. Returns server-derived metadata (never trusts client numbers).
 */
export async function verifyVoucherInput(
  raw: unknown,
  mediaRoot: string
): Promise<StoredVoucher> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'invalid_voucher', 'A voucher object is required.');
  }
  const source = raw as Record<string, unknown>;
  const storageKey = source.storageKey;
  if (typeof storageKey !== 'string' || !VOUCHER_KEY.test(storageKey)) {
    throw new HttpError(400, 'invalid_voucher', 'voucher.storageKey is invalid.');
  }
  const declaredSha = typeof source.sha256 === 'string' ? source.sha256.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{64}$/.test(declaredSha)) {
    throw new HttpError(400, 'invalid_voucher', 'voucher.sha256 must be a 64-character hex digest.');
  }
  let buffer: Buffer;
  try {
    buffer = await readFile(resolvePrivatePath(mediaRoot, storageKey, 'voucher'));
  } catch {
    throw new HttpError(400, 'voucher_not_found', 'The uploaded voucher file was not found.');
  }
  const actualSha = sha256Hex(buffer);
  if (actualSha !== declaredSha) {
    throw new HttpError(400, 'voucher_sha_mismatch', 'The voucher checksum does not match the uploaded file.');
  }
  const actualMime = sniffVoucherMime(buffer);
  if (!actualMime) {
    throw new HttpError(400, 'invalid_voucher', 'The stored voucher is not a supported file type.');
  }
  const extension = storageKey.slice(storageKey.lastIndexOf('.') + 1);
  if (MIME_BY_EXTENSION[extension] !== actualMime) {
    throw new HttpError(400, 'invalid_voucher', 'The voucher extension does not match its content.');
  }
  const declaredMime = typeof source.mimeType === 'string' ? source.mimeType.trim().toLowerCase() : '';
  if (declaredMime && declaredMime !== actualMime) {
    throw new HttpError(400, 'voucher_type_mismatch', 'The voucher type does not match the stored file.');
  }
  return {
    storageKey,
    mimeType: actualMime,
    byteSize: buffer.length,
    sha256: actualSha,
  };
}

/** Reads a private voucher for an authenticated download endpoint. */
export async function readVoucherFile(
  mediaRoot: string,
  storageKey: string
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  const target = resolvePrivatePath(mediaRoot, storageKey, 'voucher');
  let buffer: Buffer;
  try {
    buffer = await readFile(target);
  } catch {
    throw new HttpError(404, 'not_found', 'Voucher file not found.');
  }
  const extension = storageKey.slice(storageKey.lastIndexOf('.') + 1);
  const mimeType = MIME_BY_EXTENSION[extension] ?? 'application/octet-stream';
  return { buffer, mimeType, fileName: `voucher-${storageKey.slice(storageKey.lastIndexOf('/') + 1)}` };
}

/** Writes an export artifact into the private namespace (returns key + sha). */
export async function writeExportFile(
  mediaRoot: string,
  extension: 'csv' | 'xlsx',
  content: Buffer
): Promise<{ storageKey: string; sha256: string; byteSize: number; fileName: string }> {
  const storageKey = `${PRIVATE_ROOT}/exports/${randomUUID()}.${extension}`;
  const target = resolvePrivatePath(mediaRoot, storageKey, 'export');
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.tmp`);
  await writeFile(temporary, content, { mode: 0o600 });
  await rename(temporary, target);
  return {
    storageKey,
    sha256: sha256Hex(content),
    byteSize: content.length,
    fileName: `finance-export-${randomUUID().slice(0, 8)}.${extension}`,
  };
}

export async function readExportFile(
  mediaRoot: string,
  storageKey: string
): Promise<Buffer> {
  const target = resolvePrivatePath(mediaRoot, storageKey, 'export');
  try {
    return await readFile(target);
  } catch {
    throw new HttpError(404, 'not_found', 'Export file not found.');
  }
}

/** Content-Disposition attachment header with a safe ASCII filename. */
export function attachmentDisposition(fileName: string): string {
  const safe = fileName.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'download.bin';
  return `attachment; filename="${safe}"`;
}
