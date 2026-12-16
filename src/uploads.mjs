import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_UPLOAD_FILES = 64;
const MAX_UPLOAD_TOTAL_BYTES = 128 * 1024 * 1024;

const TYPES = new Map([
  ['image/png', { ext: 'png', matches: (b) => b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) }],
  ['image/jpeg', { ext: 'jpg', matches: (b) => b.length >= 3 && b.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) }],
  ['image/gif', { ext: 'gif', matches: (b) => b.subarray(0, 6).toString('ascii') === 'GIF87a' || b.subarray(0, 6).toString('ascii') === 'GIF89a' }],
  ['image/webp', { ext: 'webp', matches: (b) => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' }],
]);

export function uploadType(raw) {
  const type = String(raw ?? '').toLowerCase();
  return TYPES.has(type) ? TYPES.get(type) : null;
}

export async function readImageBody(req) {
  const expected = uploadType(req.headers['content-type']);
  if (!expected) throw Object.assign(new Error('unsupported_image_type'), { status: 415 });
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
    req.resume();
    throw Object.assign(new Error('image_too_large'), { status: 413 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_IMAGE_BYTES) {
      req.resume();
      throw Object.assign(new Error('image_too_large'), { status: 413 });
    }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  if (!bytes.length || !expected.matches(bytes)) {
    throw Object.assign(new Error('invalid_image_data'), { status: 415 });
  }
  return { bytes, ext: expected.ext };
}

export async function saveImage(uploadDir, image) {
  await fs.mkdir(uploadDir, { recursive: true, mode: 0o700 });
  const dir = await fs.lstat(uploadDir);
  if (!dir.isDirectory() || dir.isSymbolicLink()) {
    throw Object.assign(new Error('upload_dir_unavailable'), { status: 503 });
  }
  const entries = await fs.readdir(uploadDir, { withFileTypes: true });
  let total = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    total += (await fs.stat(path.join(uploadDir, entry.name))).size;
  }
  if (entries.length >= MAX_UPLOAD_FILES || total + image.bytes.length > MAX_UPLOAD_TOTAL_BYTES) {
    throw Object.assign(new Error('upload_storage_full'), { status: 507 });
  }
  const destination = path.join(uploadDir, `${crypto.randomUUID()}.${image.ext}`);
  await fs.writeFile(destination, image.bytes, { flag: 'wx', mode: 0o600 });
  return destination;
}
