import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { extractPackage } from '../extensions/phonon-voice/archive.js';

function header(name, size, type = '0') {
  const block = Buffer.alloc(512);
  block.write(name, 0, 'utf8');
  block.write('0000644\0', 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  block.write('00000000000\0', 136);
  block.write('        ', 148);
  block.write(type, 156);
  block.write('ustar\0', 257);
  block.write('00', 263);
  let sum = 0;
  for (let index = 0; index < 512; index += 1) sum += block[index];
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

function makeTar(files) {
  const blocks = [];
  for (const file of files) {
    blocks.push(header(file.name, file.data.length, file.type || '0'));
    blocks.push(file.data);
    const padding = (512 - (file.data.length % 512)) % 512;
    if (padding) blocks.push(Buffer.alloc(padding));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

test('extracts package files and strips the tarball prefix', async () => {
  const archive = makeTar([
    { name: 'package/package.json', data: Buffer.from('{"version":"1.2.3"}') },
    { name: 'package/wasm/model.wasm', data: Buffer.from([0, 97, 115, 109]) },
    { name: 'package/wasm/', data: Buffer.alloc(0), type: '5' }
  ]);
  const target = path.join(os.tmpdir(), `phonon-archive-${Date.now()}`);
  try {
    const result = await extractPackage(archive, target);
    assert.equal(result.files, 2);
    assert.equal(await fs.readFile(path.join(target, 'package.json'), 'utf8'), '{"version":"1.2.3"}');
    assert.deepEqual([...await fs.readFile(path.join(target, 'wasm/model.wasm'))], [0, 97, 115, 109]);
  } finally {
    await fs.rm(target, { recursive: true, force: true });
  }
});

test('rejects entries that escape the package directory', async () => {
  const archive = makeTar([
    { name: 'package/../escape.txt', data: Buffer.from('no') }
  ]);
  const target = path.join(os.tmpdir(), `phonon-archive-${Date.now()}`);
  try {
    await assert.rejects(extractPackage(archive, target), /unsafe path|outside the package/);
  } finally {
    await fs.rm(target, { recursive: true, force: true });
  }
});

test('rejects an empty tar archive', async () => {
  const archive = makeTar([]);
  const target = path.join(os.tmpdir(), `phonon-archive-${Date.now()}`);
  try {
    await assert.rejects(extractPackage(archive, target), /empty/);
  } finally {
    await fs.rm(target, { recursive: true, force: true });
  }
});
