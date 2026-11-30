import zlib from 'node:zlib';
import fs from 'node:fs/promises';
import path from 'node:path';

const BLOCK = 512;
const MAX_FILES = 5000;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_BYTES = 96 * 1024 * 1024;
const MAX_UNPACKED_BYTES = MAX_TOTAL_BYTES + 2 * 1024 * 1024;

function text(buffer, start, length) {
  const slice = buffer.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.toString('utf8', 0, end === -1 ? slice.length : end);
}

function octal(buffer, start, length) {
  const value = text(buffer, start, length).trim();
  if (!value) return 0;
  if (!/^[0-7]+$/.test(value)) throw new Error('Invalid tar header number');
  return Number.parseInt(value, 8);
}

function checksumMatches(header) {
  const expected = octal(header, 148, 8);
  let unsigned = 0;
  let signed = 0;
  for (let index = 0; index < BLOCK; index += 1) {
    const byte = index >= 148 && index < 156 ? 32 : header[index];
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  return expected === unsigned || expected === signed;
}

function archivePath(root, name) {
  if (!name || name.includes('\0') || name.includes('\\')) return null;
  const normalized = path.posix.normalize(name);
  if (normalized === '.' || normalized.startsWith('../') || normalized.startsWith('/')) return null;
  if (normalized.split('/').some(part => part === '..')) return null;
  const target = path.resolve(root, ...normalized.split('/'));
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return { target, relative };
}

export async function extractPackage(buffer, destination) {
  const tar = zlib.gunzipSync(buffer, { maxOutputLength: MAX_UNPACKED_BYTES });
  const root = path.resolve(destination);
  await fs.mkdir(root, { recursive: true });

  let offset = 0;
  let files = 0;
  let bytes = 0;
  let longName = '';

  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every(byte => byte === 0)) break;
    if (!checksumMatches(header)) throw new Error('Invalid tar header checksum');

    const name = longName || text(header, 0, 100);
    longName = '';
    const prefix = text(header, 345, 155);
    const fullName = prefix ? `${prefix}/${name}` : name;
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 48);

    if (size < 0 || size > MAX_FILE_BYTES) throw new Error('Tar entry is too large');
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new Error('Tar entry is truncated');

    if (type === 'L') {
      longName = tar.toString('utf8', dataStart, dataEnd).replace(/\0+$/, '');
    } else if (type === '0') {
      if (!fullName.startsWith('package/')) throw new Error('Tar entry is outside the package');
      const relative = fullName.slice('package/'.length);
      const entry = archivePath(root, relative);
      if (!entry) throw new Error('Tar entry has an unsafe path');
      bytes += size;
      if (bytes > MAX_TOTAL_BYTES) throw new Error('Tar archive is too large');
      files += 1;
      if (files > MAX_FILES) throw new Error('Tar archive has too many files');
      await fs.mkdir(path.dirname(entry.target), { recursive: true });
      await fs.writeFile(entry.target, tar.subarray(dataStart, dataEnd));
    } else if (type === '5') {
      if (!fullName.startsWith('package/')) throw new Error('Tar entry is outside the package');
      const relative = fullName.slice('package/'.length);
      if (relative) {
        const entry = archivePath(root, relative);
        if (!entry) throw new Error('Tar entry has an unsafe path');
        await fs.mkdir(entry.target, { recursive: true });
      }
    }

    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
  }

  if (files === 0) throw new Error('Tar archive is empty');
  return { files, bytes };
}
