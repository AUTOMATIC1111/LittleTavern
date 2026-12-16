import fs from 'node:fs/promises';
import zlib from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_ENTRIES = 500;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_CENTRAL_BYTES = 16 * 1024 * 1024;

const CRC_TABLE = new Uint32Array(256);
for (let index = 0; index < 256; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  CRC_TABLE[index] = value >>> 0;
}

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) {
    value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function findEnd(tail) {
  if (!Buffer.isBuffer(tail) || tail.length < 22) throw new Error('Invalid zip archive');
  const stop = Math.max(0, tail.length - 22 - 0xffff);
  for (let offset = tail.length - 22; offset >= stop; offset -= 1) {
    if (tail.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  throw new Error('Invalid zip archive');
}

function readCentralEntry(directory, cursor, state, archiveSize) {
  if (cursor + 46 > directory.length || directory.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
    throw new Error('Invalid zip central directory');
  }
  const flags = directory.readUInt16LE(cursor + 8);
  const method = directory.readUInt16LE(cursor + 10);
  const checksum = directory.readUInt32LE(cursor + 16);
  const compressedSize = directory.readUInt32LE(cursor + 20);
  const size = directory.readUInt32LE(cursor + 24);
  const nameLength = directory.readUInt16LE(cursor + 28);
  const extraLength = directory.readUInt16LE(cursor + 30);
  const commentLength = directory.readUInt16LE(cursor + 32);
  const localOffset = directory.readUInt32LE(cursor + 42);
  const nameStart = cursor + 46;
  const headerEnd = nameStart + nameLength + extraLength + commentLength;
  if (headerEnd > directory.length) throw new Error('Zip archive is truncated');
  if (flags & 0x1) throw new Error('Encrypted zip entries are not supported');
  if (method !== 0 && method !== 8) throw new Error('Unsupported zip compression method');
  if (size > MAX_FILE_BYTES || compressedSize > MAX_FILE_BYTES) throw new Error('Zip entry is too large');
  if (localOffset + 30 > archiveSize) throw new Error('Invalid zip local header');
  const name = directory.toString('utf8', nameStart, nameStart + nameLength);
  if (name && !name.endsWith('/')) {
    state.bytes += size;
    if (state.bytes > MAX_TOTAL_BYTES) throw new Error('Zip archive is too large');
    state.entries.push({ name, method, checksum, compressedSize, size, localOffset });
  }
  return headerEnd;
}

export async function readZipEntries(file) {
  const handle = await fs.open(file, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size < 22) throw new Error('Invalid zip archive');
    const tailSize = Math.min(stats.size, 22 + 0xffff);
    const tail = Buffer.alloc(tailSize);
    const tailRead = await handle.read(tail, 0, tailSize, stats.size - tailSize);
    if (tailRead.bytesRead !== tailSize) throw new Error('Invalid zip archive');
    const end = findEnd(tail);
    const disk = tail.readUInt16LE(end + 4);
    const centralDisk = tail.readUInt16LE(end + 6);
    const diskEntries = tail.readUInt16LE(end + 8);
    const totalEntries = tail.readUInt16LE(end + 10);
    const centralSize = tail.readUInt32LE(end + 12);
    const centralOffset = tail.readUInt32LE(end + 16);
    if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries) {
      throw new Error('Multi-disk zip archives are not supported');
    }
    if (totalEntries === 0xffff || centralOffset === 0xffffffff || centralSize === 0xffffffff) {
      throw new Error('ZIP64 archives are not supported');
    }
    if (totalEntries > MAX_ENTRIES) throw new Error('Zip archive has too many entries');
    if (centralSize > MAX_CENTRAL_BYTES) throw new Error('Zip central directory is too large');
    if (centralOffset + centralSize > stats.size) throw new Error('Zip archive is truncated');

    const directory = Buffer.alloc(centralSize);
    if (centralSize > 0) {
      const directoryRead = await handle.read(directory, 0, centralSize, centralOffset);
      if (directoryRead.bytesRead !== centralSize) throw new Error('Zip archive is truncated');
    }
    const state = { entries: [], bytes: 0 };
    let cursor = 0;
    for (let index = 0; index < totalEntries; index += 1) {
      cursor = readCentralEntry(directory, cursor, state, stats.size);
    }
    if (!state.entries.length) throw new Error('Zip archive is empty');
    return state.entries;
  } finally {
    await handle.close();
  }
}

export async function readZipEntry(file, entry) {
  const handle = await fs.open(file, 'r');
  try {
    const header = Buffer.alloc(30);
    const headerRead = await handle.read(header, 0, 30, entry.localOffset);
    if (headerRead.bytesRead !== 30 || header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
      throw new Error('Invalid zip local header');
    }
    const dataStart = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    const compressed = Buffer.alloc(entry.compressedSize);
    if (entry.compressedSize > 0) {
      const compressedRead = await handle.read(compressed, 0, entry.compressedSize, dataStart);
      if (compressedRead.bytesRead !== entry.compressedSize) throw new Error('Zip entry is truncated');
    }
    let data;
    if (entry.method === 0) {
      if (entry.compressedSize !== entry.size) throw new Error('Zip entry size mismatch');
      data = compressed;
    } else if (entry.method === 8) {
      data = zlib.inflateRawSync(compressed, { maxOutputLength: MAX_FILE_BYTES });
    } else {
      throw new Error('Unsupported zip compression method');
    }
    if (data.length !== entry.size) throw new Error('Zip entry size mismatch');
    if (crc32(data) !== entry.checksum) throw new Error('Zip entry checksum mismatch');
    return data;
  } finally {
    await handle.close();
  }
}
