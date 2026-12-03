import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBaseStyleReader, inlineStyleImports } from '../lib/styles.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-styles-'));

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function write(file, content) {
  const target = path.join(root, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
  return target;
}

test('inlines absolute and relative imports in source order', async () => {
  await write('style.css', "@import url('/parts/a.css');\n@import 'parts/b.css';\n");
  const a = "@font-face {\n  content: 'a';\n}\n";
  const b = '.b {\n  color: red;\n}\n';
  await write('parts/a.css', a);
  await write('parts/b.css', b);
  const result = await inlineStyleImports(path.join(root, 'style.css'), root);
  assert.equal(result.css, a + b);
  assert.deepEqual(result.files.map(entry => path.relative(root, entry.file)), ['style.css', path.join('parts', 'a.css'), path.join('parts', 'b.css')]);
});

test('rejects circular and out of root imports', async () => {
  await write('cycle/style.css', "@import '/cycle/a.css';\n");
  await write('cycle/a.css', "@import '/cycle/b.css';\n");
  await write('cycle/b.css', "@import '/cycle/a.css';\n");
  await assert.rejects(
    () => inlineStyleImports(path.join(root, 'cycle/style.css'), root),
    /Circular style import/
  );

  await write('escape/style.css', "@import '/../outside.css';\n");
  await assert.rejects(
    () => inlineStyleImports(path.join(root, 'escape/style.css'), root),
    /outside the public directory/
  );
});

test('cached reader refreshes when a part changes', async () => {
  await write('cached/style.css', "@import '/a.css';\n@import '/b.css';\n");
  const first = await write('cached/a.css', '.a {\n  color: red;\n}\n');
  await write('cached/b.css', '.b {\n  color: blue;\n}\n');
  const read = createBaseStyleReader(path.join(root, 'cached'));
  assert.equal(await read(), '.a {\n  color: red;\n}\n.b {\n  color: blue;\n}\n');
  await fs.writeFile(first, '.a {\n  color: green;\n}\n');
  const future = new Date(Date.now() + 5000);
  await fs.utimes(first, future, future);
  assert.equal(await read(), '.a {\n  color: green;\n}\n.b {\n  color: blue;\n}\n');
});
