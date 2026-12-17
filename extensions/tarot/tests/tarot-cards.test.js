import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeZip } from '../../../tests/support/zip.js';
import { listCardSources, readCardImage } from '../cards.js';

test('lists directory and zip card sources and reads their cards', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tarot-cards-'));
  try {
    await fs.mkdir(path.join(root, 'default'), { recursive: true });
    await fs.writeFile(path.join(root, 'default', '00-the-fool.png'), 'default-fool');
    await fs.mkdir(path.join(root, 'custom'), { recursive: true });
    await fs.writeFile(path.join(root, 'custom', '01-the-magician.png'), 'custom-magician');
    await fs.mkdir(path.join(root, 'empty'), { recursive: true });
    await fs.writeFile(path.join(root, 'packed.zip'), makeZip([
      { name: '00-the-fool.png', data: 'packed-fool', deflate: true },
      { name: 'deck/01-the-magician.png', data: 'packed-magician' },
      { name: 'readme.txt', data: 'ignored' }
    ]));

    const sources = await listCardSources({ root });
    assert.deepEqual(sources, [
      { id: 'default', name: 'Default' },
      { id: 'custom', name: 'custom' },
      { id: 'packed.zip', name: 'packed' }
    ]);
    assert.equal((await readCardImage('default', '00-the-fool.png', { root })).toString('utf8'), 'default-fool');
    assert.equal((await readCardImage('custom', '01-the-magician.png', { root })).toString('utf8'), 'custom-magician');
    assert.equal((await readCardImage('packed.zip', '00-the-fool.png', { root })).toString('utf8'), 'packed-fool');
    assert.equal((await readCardImage('packed.zip', '01-the-magician.png', { root })).toString('utf8'), 'packed-magician');
    assert.equal(await readCardImage('default', '01-the-magician.png', { root }), null);
    assert.equal(await readCardImage('../default', '00-the-fool.png', { root }), null);
    assert.equal(await readCardImage('default', '../00-the-fool.png', { root }), null);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
