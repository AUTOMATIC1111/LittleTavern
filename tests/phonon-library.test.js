import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  clearLibrary,
  installLibrary,
  libraryStatus,
  readLibraryFile,
  resetLibraryState
} from '../extensions/phonon-voice/library.js';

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

function makeRuntime(files) {
  const blocks = [];
  for (const file of files) {
    blocks.push(header(file.name, file.data.length, file.type || '0'));
    blocks.push(file.data);
    const padding = (512 - (file.data.length % 512)) % 512;
    if (padding) blocks.push(Buffer.alloc(padding));
  }
  blocks.push(Buffer.alloc(1024));
  const archive = zlib.gzipSync(Buffer.concat(blocks));
  return {
    archive,
    runtime: {
      package: 'phonon-tts',
      version: '1.2.3',
      bytes: archive.length,
      integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`
    }
  };
}

function tempRoot() {
  return path.join(os.tmpdir(), `phonon-library-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
}

test('installs, serves, and clears a package from a verified tarball', async () => {
  resetLibraryState();
  const cacheRoot = tempRoot();
  const { archive, runtime } = makeRuntime([
    { name: 'package/package.json', data: Buffer.from('{"version":"1.2.3"}') },
    { name: 'package/index.js', data: Buffer.from('export const value = 1;') }
  ]);
  let requests = 0;
  const fetchImpl = async () => {
    requests += 1;
    return new Response(archive, { headers: { 'content-length': String(archive.length) } });
  };

  try {
    assert.equal((await libraryStatus({ cacheRoot })).installed, false);
    const installed = await installLibrary({ cacheRoot, fetch: fetchImpl, runtime });
    assert.equal(installed.installed, true);
    assert.equal(installed.version, '1.2.3');

    const file = await readLibraryFile('index.js', { cacheRoot });
    assert.equal(file.data.toString(), 'export const value = 1;');
    assert.equal(file.contentType, 'text/javascript; charset=utf-8');
    assert.ok(file.etag);

    const again = await installLibrary({ cacheRoot, fetch: fetchImpl, runtime });
    assert.equal(again.installed, true);
    assert.equal(requests, 1);

    await assert.rejects(readLibraryFile('../package.json', { cacheRoot }), /Not found/);

    const cleared = await clearLibrary({ cacheRoot });
    assert.equal(cleared.installed, false);
    await assert.rejects(readLibraryFile('index.js', { cacheRoot }), /Not found/);
  } finally {
    resetLibraryState();
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('reports a failed integrity check and leaves nothing installed', async () => {
  resetLibraryState();
  const cacheRoot = tempRoot();
  const { archive, runtime } = makeRuntime([
    { name: 'package/index.js', data: Buffer.from('export const value = 1;') }
  ]);
  const fetchImpl = async () => new Response(archive, { headers: { 'content-length': String(archive.length) } });

  try {
    await assert.rejects(
      installLibrary({ cacheRoot, fetch: fetchImpl, runtime: { ...runtime, integrity: `sha512-${Buffer.alloc(64).toString('base64')}` } }),
      /integrity/
    );
    const status = await libraryStatus({ cacheRoot });
    assert.equal(status.installed, false);
    assert.equal(status.failed, true);
    assert.match(status.error, /integrity/);
  } finally {
    resetLibraryState();
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});
