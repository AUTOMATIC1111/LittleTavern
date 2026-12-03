import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createIndexReader, inlineViewIncludes } from '../lib/views.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-views-'));

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function write(file, content) {
  const target = path.join(root, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
  return target;
}

test('inlines absolute and relative includes in source order', async () => {
  await write('index.html', '<body>\n<!-- @include /views/a.html -->\n</body>\n');
  await write('views/a.html', '<p>a</p>\n<!-- @include b.html -->\n');
  await write('views/b.html', '<p>b</p>\n');
  const result = await inlineViewIncludes(path.join(root, 'index.html'), root);
  assert.equal(result.html, '<body>\n<p>a</p>\n<p>b</p>\n</body>\n');
  assert.deepEqual(
    result.files.map(entry => path.relative(root, entry.file)),
    ['index.html', path.join('views', 'a.html'), path.join('views', 'b.html')]
  );
});

test('applies the include indentation to every non-empty line', async () => {
  await write('indent/index.html', '<div>\n  <!-- @include part.html -->\n</div>\n');
  await write('indent/part.html', '<p>\n  text\n\n</p>\n');
  const result = await inlineViewIncludes(path.join(root, 'indent', 'index.html'), path.join(root, 'indent'));
  assert.equal(result.html, '<div>\n  <p>\n    text\n\n  </p>\n</div>\n');
});

test('rejects circular and out of root includes', async () => {
  await write('cycle/index.html', '<!-- @include a.html -->\n');
  await write('cycle/a.html', '<!-- @include b.html -->\n');
  await write('cycle/b.html', '<!-- @include a.html -->\n');
  await assert.rejects(
    () => inlineViewIncludes(path.join(root, 'cycle', 'index.html'), path.join(root, 'cycle')),
    /Circular view include/
  );

  await write('escape/index.html', '<!-- @include /../outside.html -->\n');
  await assert.rejects(
    () => inlineViewIncludes(path.join(root, 'escape', 'index.html'), path.join(root, 'escape')),
    /outside the public directory/
  );
});

test('cached reader refreshes when a part changes', async () => {
  await write('cached/index.html', '<div>\n<!-- @include a.html -->\n<!-- @include b.html -->\n</div>\n');
  const first = await write('cached/a.html', '<p>a</p>\n');
  await write('cached/b.html', '<p>b</p>\n');
  const read = createIndexReader(path.join(root, 'cached'));
  const initial = await read();
  assert.equal(initial.html, '<div>\n<p>a</p>\n<p>b</p>\n</div>\n');
  assert.equal(initial.files.length, 3);

  await fs.writeFile(first, '<p>changed</p>\n');
  const future = new Date(Date.now() + 5000);
  await fs.utimes(first, future, future);
  const changed = await read();
  assert.equal(changed.html, '<div>\n<p>changed</p>\n<p>b</p>\n</div>\n');
  assert.notEqual(changed.etag, initial.etag);
});
