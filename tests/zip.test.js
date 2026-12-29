import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createZip, openZipArchive, readZipEntries, readZipEntry } from '../lib/zip.js';
import { makeZip } from './support/zip.js';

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
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function makeZip64(name, content, prefix, extensible) {
  const nameBytes = Buffer.from(name, 'utf8');
  const data = Buffer.from(content);
  const checksum = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(45, 4);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const localPart = Buffer.concat([local, nameBytes, data]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(45, 4);
  central.writeUInt16LE(45, 6);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  const centralPart = Buffer.concat([central, nameBytes]);
  const recordOffset = localPart.length + centralPart.length;
  const record = Buffer.alloc(56 + extensible.length);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(BigInt(44 + extensible.length), 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(1n, 24);
  record.writeBigUInt64LE(1n, 32);
  record.writeBigUInt64LE(BigInt(centralPart.length), 40);
  record.writeBigUInt64LE(BigInt(localPart.length), 48);
  extensible.copy(record, 56);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(recordOffset), 8);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0xffff, 8);
  end.writeUInt16LE(0xffff, 10);
  end.writeUInt32LE(0xffffffff, 12);
  end.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([prefix, localPart, centralPart, record, locator, end]);
}

test('reads plain and prefixed archives with zip64 extensible records', async () => {
  for (const prefix of [Buffer.alloc(0), Buffer.alloc(137, 0x41)]) {
    const archive = makeZip64('card.json', '{"spec":"chara_card_v3"}', prefix, Buffer.from('extensible-data', 'utf8'));
    const entries = await readZipEntries(archive);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].name, 'card.json');
    assert.equal((await readZipEntry(archive, entries[0])).toString('utf8'), '{"spec":"chara_card_v3"}');
  }
});

test('writes spec-compliant offsets for prefixed zip archives and rejects sentinel entry counts', async () => {
  const archive = createZip([{ name: 'card.json', data: '{"ok":true}' }], { baseOffset: 123 });
  const prefixed = Buffer.concat([Buffer.alloc(123, 0x41), archive]);
  const eocdOffset = archive.length - 22;
  const centralOffset = archive.readUInt32LE(eocdOffset + 16);
  assert.equal(prefixed.readUInt32LE(centralOffset), 0x02014b50);
  const entries = await readZipEntries(prefixed);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].localOffset, 123);
  assert.equal(prefixed.readUInt32LE(entries[0].localOffset), 0x04034b50);
  assert.equal((await readZipEntry(prefixed, entries[0])).toString('utf8'), '{"ok":true}');
  const tooMany = Array.from({ length: 0xffff }, (_, index) => ({ name: `f${index}`, data: '' }));
  assert.throws(() => createZip(tooMany), /Zip archive has too many entries/);
});

test('does not treat post-directory records as a prefixed archive offset', async () => {
  const archive = makeZip([{ name: 'card.json', data: '{"ok":true}' }]);
  const eocdOffset = archive.length - 22;
  const extra = Buffer.from('junk');
  const withRecord = Buffer.concat([archive.subarray(0, eocdOffset), extra, archive.subarray(eocdOffset)]);
  const entries = await readZipEntries(withRecord);
  assert.equal(entries.length, 1);
  assert.equal((await readZipEntry(withRecord, entries[0])).toString('utf8'), '{"ok":true}');
});

test('creates stored and deflated zip archives readable by the shared reader', async () => {
  const card = JSON.stringify({
    spec: 'chara_card_v3',
    data: { name: 'Archive', description: 'A character card body repeated for compression. '.repeat(20) }
  });
  const image = Buffer.from([1, 2, 3, 4, 255]);
  const archive = createZip([
    { name: 'card.json', data: Buffer.from(card), deflate: true },
    { name: 'assets/other/image/Café Art.png', data: image }
  ], { date: new Date(2026, 0, 1, 12, 34, 56) });
  const entries = await readZipEntries(archive);
  assert.deepEqual(entries.map(entry => entry.name), ['card.json', 'assets/other/image/Café Art.png']);
  assert.equal(entries[0].method, 8);
  assert.equal(entries[1].method, 0);
  assert.equal((await readZipEntry(archive, entries[0])).toString('utf8'), card);
  assert.deepEqual(await readZipEntry(archive, entries[1]), image);
  assert.throws(() => createZip([{ name: 'same', data: 'a' }, { name: 'same', data: 'b' }]), /Duplicate zip entry/);
  assert.throws(() => createZip([{ name: '', data: 'a' }]), /Zip entry name is required/);
});

test('reads multiple entries through one open archive handle', async () => {
  const archive = makeZip([
    { name: 'card.json', data: '{"card":true}', deflate: true },
    { name: 'assets/other/image/art.png', data: 'image-bytes' }
  ]);
  const opened = await openZipArchive(archive);
  try {
    assert.deepEqual(opened.entries.map(entry => entry.name), ['card.json', 'assets/other/image/art.png']);
    const card = opened.entries.find(entry => entry.name === 'card.json');
    const art = opened.entries.find(entry => entry.name === 'assets/other/image/art.png');
    assert.equal((await opened.readEntry(card)).toString('utf8'), '{"card":true}');
    assert.equal((await opened.readEntry(art)).toString('utf8'), 'image-bytes');
  } finally {
    await opened.close();
  }
});
