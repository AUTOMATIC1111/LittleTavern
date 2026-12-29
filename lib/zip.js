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

async function openZipSource(input) {
  if (Buffer.isBuffer(input)) {
    return {
      size: input.length,
      async read(target, offset, length, position) {
        if (!Number.isInteger(position) || position < 0) return { bytesRead: 0 };
        const start = Math.min(position, input.length);
        const toRead = Math.min(length, input.length - start);
        if (toRead > 0) input.copy(target, offset, start, start + toRead);
        return { bytesRead: toRead };
      },
      async close() {}
    };
  }

  const handle = await fs.open(input, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error('Invalid zip archive');
    return {
      size: stats.size,
      read: (target, offset, length, position) => handle.read(target, offset, length, position),
      close: () => handle.close()
    };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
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

function readCentralEntry(directory, cursor, state, archiveSize, limits, base) {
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
  values.localOffset += base;
  if (values.localOffset < 0 || values.localOffset + 30 > archiveSize) throw new Error('Invalid zip local header');
  const name = directory.toString('utf8', nameStart, nameStart + nameLength);
  if (name && !name.endsWith('/')) {
    state.bytes += values.size;
    if (state.bytes > limits.maxTotalBytes) throw new Error('Zip archive is too large');
    state.entries.push({ name, method, checksum, ...values });
  }
  return headerEnd;
}

const ZIP64_RECORD_MIN_SIZE = 56;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

async function zip64RecordAt(source, position, locatorOffset) {
  if (!Number.isSafeInteger(position) || position < 0 || position + ZIP64_RECORD_MIN_SIZE > locatorOffset) return null;
  const header = Buffer.alloc(12);
  const headerRead = await source.read(header, 0, 12, position);
  if (headerRead.bytesRead !== 12 || header.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) return null;
  const sizeValue = header.readBigUInt64LE(4);
  if (sizeValue < 44n || sizeValue > MAX_SAFE_BIGINT) return null;
  const length = Number(sizeValue) + 12;
  if (!Number.isSafeInteger(length) || position + length !== locatorOffset) return null;
  return length;
}

async function findZip64Record(source, minStart, locatorOffset) {
  const maxStart = locatorOffset - ZIP64_RECORD_MIN_SIZE;
  if (maxStart < minStart) return null;
  const chunkSize = 64 * 1024;
  let chunkEnd = maxStart + 1;
  while (chunkEnd > minStart) {
    const chunkStart = Math.max(minStart, chunkEnd - chunkSize);
    const readEnd = Math.min(locatorOffset, chunkEnd + 12);
    const buffer = Buffer.alloc(readEnd - chunkStart);
    const chunkRead = await source.read(buffer, 0, buffer.length, chunkStart);
    if (chunkRead.bytesRead !== buffer.length) return null;
    for (let offset = chunkEnd - chunkStart - 1; offset >= 0; offset -= 1) {
      if (buffer.readUInt32LE(offset) !== ZIP64_EOCD_SIGNATURE) continue;
      const sizeValue = buffer.readBigUInt64LE(offset + 4);
      if (sizeValue < 44n || sizeValue > MAX_SAFE_BIGINT) continue;
      const length = Number(sizeValue) + 12;
      const position = chunkStart + offset;
      if (!Number.isSafeInteger(length) || position + length !== locatorOffset) continue;
      return position;
    }
    chunkEnd = chunkStart;
  }
  return null;
}

async function readZip64End(source, eocdOffset) {
  if (eocdOffset < 20) throw new Error('Invalid zip archive');
  const locatorOffset = eocdOffset - 20;
  const locator = Buffer.alloc(20);
  const locatorRead = await source.read(locator, 0, 20, locatorOffset);
  if (locatorRead.bytesRead !== 20 || locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE) {
    throw new Error('Invalid ZIP64 locator');
  }
  if (locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) > 1) {
    throw new Error('Multi-disk zip archives are not supported');
  }
  const recordOffset = Number(locator.readBigUInt64LE(8));
  if (!Number.isSafeInteger(recordOffset) || recordOffset < 0) throw new Error('Invalid ZIP64 archive');
  let recordStart = null;
  if (await zip64RecordAt(source, recordOffset, locatorOffset) !== null) {
    recordStart = recordOffset;
  } else if (recordOffset <= locatorOffset - ZIP64_RECORD_MIN_SIZE
    && await zip64RecordAt(source, locatorOffset - ZIP64_RECORD_MIN_SIZE, locatorOffset) !== null) {
    recordStart = locatorOffset - ZIP64_RECORD_MIN_SIZE;
  } else {
    recordStart = await findZip64Record(source, recordOffset, locatorOffset);
  }
  if (recordStart === null) throw new Error('Invalid ZIP64 end record');
  const base = recordStart - recordOffset;
  if (!Number.isSafeInteger(base) || base < 0) throw new Error('Invalid ZIP64 archive');
  const record = Buffer.alloc(56);
  const recordRead = await source.read(record, 0, 56, recordStart);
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
    centralOffset: readCount(48),
    base
  };
}

function zipLimits(options) {
  return {
    maxEntries: options.maxEntries ?? DEFAULT_MAX_ENTRIES,
    maxFileBytes: options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
    maxTotalBytes: options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES,
    maxCentralBytes: options.maxCentralBytes ?? DEFAULT_MAX_CENTRAL_BYTES
  };
}

async function readZipEntriesFromSource(source, limits) {
  if (source.size < 22) throw new Error('Invalid zip archive');
  const tailSize = Math.min(source.size, 22 + 0xffff);
  const tail = Buffer.alloc(tailSize);
  const tailRead = await source.read(tail, 0, tailSize, source.size - tailSize);
  if (tailRead.bytesRead !== tailSize) throw new Error('Invalid zip archive');
  const end = findEnd(tail);
  const eocdOffset = source.size - tailSize + end;
  let disk = tail.readUInt16LE(end + 4);
  let centralDisk = tail.readUInt16LE(end + 6);
  let diskEntries = tail.readUInt16LE(end + 8);
  let totalEntries = tail.readUInt16LE(end + 10);
  let centralSize = tail.readUInt32LE(end + 12);
  let centralOffset = tail.readUInt32LE(end + 16);
  let base = 0;
  if (diskEntries === 0xffff || totalEntries === 0xffff
    || centralOffset === 0xffffffff || centralSize === 0xffffffff) {
    const zip64 = await readZip64End(source, eocdOffset);
    ({ disk, centralDisk, diskEntries, totalEntries, centralSize, centralOffset, base } = zip64);
  } else if (centralOffset + centralSize < eocdOffset) {
    const candidateStart = eocdOffset - centralSize;
    const signature = Buffer.alloc(4);
    const signatureRead = await source.read(signature, 0, 4, candidateStart);
    if (signatureRead.bytesRead === 4 && signature.readUInt32LE(0) === CENTRAL_SIGNATURE) {
      base = candidateStart - centralOffset;
    }
  }
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries) {
    throw new Error('Multi-disk zip archives are not supported');
  }
  if (totalEntries > limits.maxEntries) throw new Error('Zip archive has too many entries');
  if (centralSize > limits.maxCentralBytes) throw new Error('Zip central directory is too large');
  const centralStart = centralOffset + base;
  if (centralStart < 0 || centralStart > source.size || centralSize > source.size - centralStart) {
    throw new Error('Zip archive is truncated');
  }

  const directory = Buffer.alloc(centralSize);
  if (centralSize > 0) {
    const directoryRead = await source.read(directory, 0, centralSize, centralStart);
    if (directoryRead.bytesRead !== centralSize) throw new Error('Zip archive is truncated');
  }
  const state = { entries: [], bytes: 0 };
  let cursor = 0;
  for (let index = 0; index < totalEntries; index += 1) {
    cursor = readCentralEntry(directory, cursor, state, source.size, limits, base);
  }
  if (!state.entries.length) throw new Error('Zip archive is empty');
  return state.entries;
}

async function readZipEntryFromSource(source, entry) {
  const header = Buffer.alloc(30);
  const headerRead = await source.read(header, 0, 30, entry.localOffset);
  if (headerRead.bytesRead !== 30 || header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    throw new Error('Invalid zip local header');
  }
  const dataStart = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  const compressed = Buffer.alloc(entry.compressedSize);
  if (entry.compressedSize > 0) {
    const compressedRead = await source.read(compressed, 0, entry.compressedSize, dataStart);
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
}

export async function openZipArchive(input, options = {}) {
  const limits = zipLimits(options);
  const source = await openZipSource(input);
  try {
    const entries = await readZipEntriesFromSource(source, limits);
    return {
      entries,
      readEntry: entry => readZipEntryFromSource(source, entry),
      close: () => source.close()
    };
  } catch (error) {
    await source.close().catch(() => {});
    throw error;
  }
}

export async function readZipEntries(input, options = {}) {
  const archive = await openZipArchive(input, options);
  await archive.close();
  return archive.entries;
}

export async function readZipEntry(input, entry) {
  const source = await openZipSource(input);
  try {
    return await readZipEntryFromSource(source, entry);
  } finally {
    await source.close();
  }
}
