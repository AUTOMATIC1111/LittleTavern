import fs from 'node:fs/promises';
import zlib from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const DEFAULT_MAX_ENTRIES = 200000;
const DEFAULT_MAX_FILE_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024 * 1024;
const DEFAULT_MAX_CENTRAL_BYTES = 64 * 1024 * 1024;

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

function zip64Extra(directory, nameStart, nameLength, extraLength, values) {
  let cursor = nameStart + nameLength;
  const end = cursor + extraLength;
  while (cursor + 4 <= end) {
    const id = directory.readUInt16LE(cursor);
    const length = directory.readUInt16LE(cursor + 2);
    const dataStart = cursor + 4;
    const dataEnd = dataStart + length;
    if (dataEnd > end) break;
    if (id === 0x0001) {
      let position = dataStart;
      const read64 = () => {
        if (position + 8 > dataEnd) throw new Error('Invalid ZIP64 extra field');
        const value = Number(directory.readBigUInt64LE(position));
        position += 8;
        if (!Number.isSafeInteger(value)) throw new Error('ZIP64 value is too large');
        return value;
      };
      if (values.size === 0xffffffff) values.size = read64();
      if (values.compressedSize === 0xffffffff) values.compressedSize = read64();
      if (values.localOffset === 0xffffffff) values.localOffset = read64();
      return values;
    }
    cursor = dataEnd;
  }
  throw new Error('Invalid ZIP64 entry');
}

function readCentralEntry(directory, cursor, state, archiveSize, limits) {
  if (cursor + 46 > directory.length || directory.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
    throw new Error('Invalid zip central directory');
  }
  const flags = directory.readUInt16LE(cursor + 8);
  const method = directory.readUInt16LE(cursor + 10);
  const checksum = directory.readUInt32LE(cursor + 16);
  const nameLength = directory.readUInt16LE(cursor + 28);
  const extraLength = directory.readUInt16LE(cursor + 30);
  const commentLength = directory.readUInt16LE(cursor + 32);
  const nameStart = cursor + 46;
  const headerEnd = nameStart + nameLength + extraLength + commentLength;
  if (headerEnd > directory.length) throw new Error('Zip archive is truncated');
  if (flags & 0x1) throw new Error('Encrypted zip entries are not supported');
  if (method !== 0 && method !== 8) throw new Error('Unsupported zip compression method');
  const values = {
    compressedSize: directory.readUInt32LE(cursor + 20),
    size: directory.readUInt32LE(cursor + 24),
    localOffset: directory.readUInt32LE(cursor + 42)
  };
  if (values.size === 0xffffffff || values.compressedSize === 0xffffffff || values.localOffset === 0xffffffff) {
    zip64Extra(directory, nameStart, nameLength, extraLength, values);
  }
  if (values.size > limits.maxFileBytes || values.compressedSize > limits.maxFileBytes) {
    throw new Error('Zip entry is too large');
  }
  if (values.localOffset + 30 > archiveSize) throw new Error('Invalid zip local header');
  const name = directory.toString('utf8', nameStart, nameStart + nameLength);
  if (name && !name.endsWith('/')) {
    state.bytes += values.size;
    if (state.bytes > limits.maxTotalBytes) throw new Error('Zip archive is too large');
    state.entries.push({ name, method, checksum, ...values });
  }
  return headerEnd;
}

async function readZip64End(handle, eocdOffset, stats) {
  if (eocdOffset < 20) throw new Error('Invalid zip archive');
  const locator = Buffer.alloc(20);
  const locatorRead = await handle.read(locator, 0, 20, eocdOffset - 20);
  if (locatorRead.bytesRead !== 20 || locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE) {
    throw new Error('Invalid ZIP64 locator');
  }
  if (locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) > 1) {
    throw new Error('Multi-disk zip archives are not supported');
  }
  const recordOffset = Number(locator.readBigUInt64LE(8));
  if (!Number.isSafeInteger(recordOffset) || recordOffset > stats.size || stats.size - recordOffset < 56) {
    throw new Error('Invalid ZIP64 archive');
  }
  const record = Buffer.alloc(56);
  const recordRead = await handle.read(record, 0, 56, recordOffset);
  if (recordRead.bytesRead !== 56 || record.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
    throw new Error('Invalid ZIP64 end record');
  }
  const readCount = offset => {
    const value = Number(record.readBigUInt64LE(offset));
    if (!Number.isSafeInteger(value)) throw new Error('ZIP64 value is too large');
    return value;
  };
  return {
    disk: record.readUInt32LE(16),
    centralDisk: record.readUInt32LE(20),
    diskEntries: readCount(24),
    totalEntries: readCount(32),
    centralSize: readCount(40),
    centralOffset: readCount(48)
  };
}

export async function readZipEntries(file, options = {}) {
  const limits = {
    maxEntries: options.maxEntries ?? DEFAULT_MAX_ENTRIES,
    maxFileBytes: options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
    maxTotalBytes: options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES,
    maxCentralBytes: options.maxCentralBytes ?? DEFAULT_MAX_CENTRAL_BYTES
  };
  const handle = await fs.open(file, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size < 22) throw new Error('Invalid zip archive');
    const tailSize = Math.min(stats.size, 22 + 0xffff);
    const tail = Buffer.alloc(tailSize);
    const tailRead = await handle.read(tail, 0, tailSize, stats.size - tailSize);
    if (tailRead.bytesRead !== tailSize) throw new Error('Invalid zip archive');
    const end = findEnd(tail);
    let disk = tail.readUInt16LE(end + 4);
    let centralDisk = tail.readUInt16LE(end + 6);
    let diskEntries = tail.readUInt16LE(end + 8);
    let totalEntries = tail.readUInt16LE(end + 10);
    let centralSize = tail.readUInt32LE(end + 12);
    let centralOffset = tail.readUInt32LE(end + 16);
    if (diskEntries === 0xffff || totalEntries === 0xffff
      || centralOffset === 0xffffffff || centralSize === 0xffffffff) {
      const zip64 = await readZip64End(handle, stats.size - tailSize + end, stats);
      ({ disk, centralDisk, diskEntries, totalEntries, centralSize, centralOffset } = zip64);
    }
    if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries) {
      throw new Error('Multi-disk zip archives are not supported');
    }
    if (totalEntries > limits.maxEntries) throw new Error('Zip archive has too many entries');
    if (centralSize > limits.maxCentralBytes) throw new Error('Zip central directory is too large');
    if (centralOffset > stats.size || centralSize > stats.size - centralOffset) {
      throw new Error('Zip archive is truncated');
    }

    const directory = Buffer.alloc(centralSize);
    if (centralSize > 0) {
      const directoryRead = await handle.read(directory, 0, centralSize, centralOffset);
      if (directoryRead.bytesRead !== centralSize) throw new Error('Zip archive is truncated');
    }
    const state = { entries: [], bytes: 0 };
    let cursor = 0;
    for (let index = 0; index < totalEntries; index += 1) {
      cursor = readCentralEntry(directory, cursor, state, stats.size, limits);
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
      data = zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(entry.size, 1) });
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
