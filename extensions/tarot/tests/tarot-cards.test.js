import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeZip } from '../../../tests/support/zip.js';
import { listCardSources, readCardImage } from '../cards.js';
import handle from '../server.js';

test('lists directory and zip card sources and reads their cards', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tarot-cards-'));
  try {
    await fs.mkdir(path.join(root, 'default'), { recursive: true });
    await fs.writeFile(path.join(root, 'default', '00-the-fool.png'), 'default-fool');
    await fs.mkdir(path.join(root, 'custom'), { recursive: true });
    await fs.writeFile(path.join(root, 'custom', '01-the-magician.png'), 'custom-magician');
    await fs.mkdir(path.join(root, 'photos'), { recursive: true });
    await fs.writeFile(path.join(root, 'photos', '02-the-high-priestess.jpg'), 'photos-priestess');
    await fs.mkdir(path.join(root, 'mixed'), { recursive: true });
    await fs.writeFile(path.join(root, 'mixed', '00-the-fool.jpg'), 'mixed-fool-jpg');
    await fs.writeFile(path.join(root, 'mixed', '00-the-fool.webp'), 'mixed-fool-webp');
    await fs.writeFile(path.join(root, 'mixed', '00-the-fool.png'), 'mixed-fool-png');
    await fs.mkdir(path.join(root, 'webp'), { recursive: true });
    await fs.writeFile(path.join(root, 'webp', '04-the-emperor.webp'), 'webp-emperor');
    await fs.mkdir(path.join(root, 'empty'), { recursive: true });
    await fs.writeFile(path.join(root, 'packed.zip'), makeZip([
      { name: '00-the-fool.png', data: 'packed-fool', deflate: true },
      { name: 'deck/01-the-magician.png', data: 'packed-magician' },
      { name: 'deck/03-the-empress.jpeg', data: 'packed-empress' },
      { name: 'deck/05-the-hierophant.webp', data: 'packed-hierophant' },
      { name: 'readme.txt', data: 'ignored' },
      { name: 'poster.gif', data: 'ignored' }
    ]));

    const sources = await listCardSources({ root });
    assert.deepEqual(sources, [
      { id: 'default', name: 'Default' },
      { id: 'custom', name: 'custom' },
      { id: 'mixed', name: 'mixed' },
      { id: 'packed.zip', name: 'packed' },
      { id: 'photos', name: 'photos' },
      { id: 'webp', name: 'webp' }
    ]);
    assert.equal((await readCardImage('default', '00-the-fool.png', { root })).toString('utf8'), 'default-fool');
    assert.equal((await readCardImage('custom', '01-the-magician.png', { root })).toString('utf8'), 'custom-magician');
    assert.equal((await readCardImage('photos', '02-the-high-priestess.png', { root })).toString('utf8'), 'photos-priestess');
    assert.equal((await readCardImage('photos', '02-the-high-priestess.jpg', { root })).toString('utf8'), 'photos-priestess');
    assert.equal((await readCardImage('webp', '04-the-emperor.png', { root })).toString('utf8'), 'webp-emperor');
    assert.equal((await readCardImage('webp', '04-the-emperor.webp', { root })).toString('utf8'), 'webp-emperor');
    assert.equal((await readCardImage('mixed', '00-the-fool.png', { root })).toString('utf8'), 'mixed-fool-png');
    assert.equal((await readCardImage('packed.zip', '00-the-fool.png', { root })).toString('utf8'), 'packed-fool');
    assert.equal((await readCardImage('packed.zip', '01-the-magician.png', { root })).toString('utf8'), 'packed-magician');
    assert.equal((await readCardImage('packed.zip', '03-the-empress.png', { root })).toString('utf8'), 'packed-empress');
    assert.equal((await readCardImage('packed.zip', '05-the-hierophant.png', { root })).toString('utf8'), 'packed-hierophant');
    assert.equal(await readCardImage('default', '01-the-magician.png', { root }), null);
    assert.equal(await readCardImage('default', '00-the-fool.gif', { root }), null);
    assert.equal(await readCardImage('../default', '00-the-fool.png', { root }), null);
    assert.equal(await readCardImage('default', '../00-the-fool.png', { root }), null);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('serves the downloaded default.zip archive as the Default card set', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tarot-asset-'));
  const root = path.join(base, 'cards');
  const archive = path.join(base, 'default.zip');
  try {
    await fs.mkdir(path.join(root, 'default'), { recursive: true });
    await fs.writeFile(path.join(root, 'default', '00-the-fool.png'), 'local-fool');
    await fs.writeFile(archive, makeZip([
      { name: '00-the-fool.webp', data: 'archive-fool' },
      { name: 'deck/01-the-magician.jpg', data: 'archive-magician' }
    ]));

    const options = { root, archive };
    assert.deepEqual(await listCardSources(options), [
      { id: 'default.zip', name: 'Default' }
    ]);
    assert.equal((await readCardImage('default.zip', '00-the-fool.png', options)).toString('utf8'), 'archive-fool');
    assert.equal((await readCardImage('default.zip', '01-the-magician.png', options)).toString('utf8'), 'archive-magician');
    assert.equal(await readCardImage('default.zip', '02-the-high-priestess.png', options), null);

    const asset = async name => {
      assert.equal(name, 'default.zip');
      return archive;
    };
    const listed = await handle({ method: 'GET', path: '/sources', asset, cardOptions: { root } });
    assert.deepEqual(listed.json.sources, [{ id: 'default.zip', name: 'Default' }]);
    const served = await handle({ method: 'GET', path: '/cards/default.zip/00-the-fool.png', asset, cardOptions: { root } });
    assert.equal(served.status, 200);
    assert.equal(served.headers['Content-Type'], 'image/png');
    assert.equal(served.body.toString('utf8'), 'archive-fool');
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
