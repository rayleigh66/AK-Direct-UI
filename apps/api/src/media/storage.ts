import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from '../http/errors.js';

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ImageMime = (typeof ALLOWED_IMAGE_TYPES)[number];

const EXTENSIONS: Record<ImageMime, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const STORAGE_KEY = /^[0-9a-f-]{36}\.(jpg|png|webp)$/;

export interface StoredImage {
  storageKey: string;
  mimeType: ImageMime;
  byteSize: number;
  sha256: string;
}

/** Detect the real image type from its signature; the declared type must match. */
export function sniffImageMime(buffer: Buffer): ImageMime | null {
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

export function validateImageBuffer(
  buffer: Buffer,
  declaredMime: string | undefined
): ImageMime {
  if (!buffer.length) {
    throw new HttpError(400, 'empty_image', 'The uploaded file is empty.');
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new HttpError(413, 'image_too_large', 'Images must be 4 MB or smaller.');
  }
  const actual = sniffImageMime(buffer);
  if (!actual) {
    throw new HttpError(415, 'unsupported_image', 'Only JPEG, PNG or WebP images are accepted.');
  }
  const declared = (declaredMime ?? '').split(';')[0].trim().toLowerCase();
  if (declared && declared !== 'application/octet-stream' && declared !== actual) {
    throw new HttpError(415, 'image_type_mismatch', 'The file content does not match its declared type.');
  }
  return actual;
}

export async function storeImage(
  buffer: Buffer,
  declaredMime: string | undefined,
  root: string
): Promise<StoredImage> {
  const mimeType = validateImageBuffer(buffer, declaredMime);
  const storageKey = `${randomUUID()}.${EXTENSIONS[mimeType]}`;
  await mkdir(root, { recursive: true });
  const temporaryPath = path.join(root, `.${storageKey}.tmp`);
  const finalPath = path.join(root, storageKey);
  await writeFile(temporaryPath, buffer, { mode: 0o600 });
  await rename(temporaryPath, finalPath);
  return {
    storageKey,
    mimeType,
    byteSize: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
  };
}

export interface ImageDimensions {
  width: number;
  height: number;
}

function validDimensions(width: number, height: number): ImageDimensions | null {
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  if (width < 1 || height < 1 || width > 20_000 || height > 20_000) return null;
  return { width, height };
}

/**
 * Reads pixel dimensions from PNG/JPEG/WebP headers without decoding pixel
 * data (metadata only, bounded work; never trusts the declared MIME type
 * alone). Returns null when the header is not recognised or out of the
 * 1..20000 px metadata bounds.
 */
export function readImageDimensions(buffer: Buffer): ImageDimensions | null {
  if (buffer.length >= 24 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return validDimensions(buffer.readUInt32BE(16), buffer.readUInt32BE(20));
  }
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 <= buffer.length) {
      if (buffer[offset] !== 0xff) return null;
      let marker = buffer[offset + 1];
      // Skip fill bytes.
      while (marker === 0xff && offset + 2 < buffer.length) {
        offset += 1;
        marker = buffer[offset + 1];
      }
      offset += 2;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (marker === 0xd9 || marker === 0xda) return null;
      if (offset + 2 > buffer.length) return null;
      const length = buffer.readUInt16BE(offset);
      if (length < 2 || offset + length > buffer.length) return null;
      const isSof =
        marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        if (length < 7) return null;
        return validDimensions(buffer.readUInt16BE(offset + 5), buffer.readUInt16BE(offset + 3));
      }
      offset += length;
    }
    return null;
  }
  if (
    buffer.length >= 30 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunk = buffer.toString('ascii', 12, 16);
    if (chunk === 'VP8 ' && buffer.length >= 30) {
      const width = buffer.readUInt16LE(26) & 0x3fff;
      const height = buffer.readUInt16LE(28) & 0x3fff;
      return validDimensions(width, height);
    }
    if (chunk === 'VP8L' && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return validDimensions(width, height);
    }
    if (chunk === 'VP8X' && buffer.length >= 30) {
      const width = 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16));
      const height = 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16));
      return validDimensions(width, height);
    }
    return null;
  }
  return null;
}

export async function removeStoredImage(root: string, storageKey: string): Promise<void> {
  if (!STORAGE_KEY.test(storageKey)) return;
  await unlink(path.join(root, storageKey)).catch(() => {});
}

export async function readStoredImage(root: string, storageKey: string): Promise<Buffer> {
  if (!STORAGE_KEY.test(storageKey)) {
    throw new HttpError(404, 'image_not_found', 'Image not found.');
  }
  try {
    return await readFile(path.join(root, storageKey));
  } catch {
    throw new HttpError(404, 'image_not_found', 'Image not found.');
  }
}
