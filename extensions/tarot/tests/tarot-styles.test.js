import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STYLES } from '../deck.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('keeps each selectable card style in its own isolated stylesheet', async () => {
  const stylesDir = path.join(root, 'styles');
  const files = (await fs.readdir(stylesDir)).filter(name => name.endsWith('.css')).sort();
  assert.deepEqual(files, STYLES.map(style => `${style.id}.css`).sort());

  const base = await fs.readFile(path.join(root, 'style.css'), 'utf8');
  assert.equal(/\.tarot-sheet\.tarot-style-[a-z0-9-]+/.test(base), false);

  for (const style of STYLES) {
    const css = await fs.readFile(path.join(stylesDir, `${style.id}.css`), 'utf8');
    const scopes = new Set(css.match(/\.tarot-sheet\.tarot-style-[a-z0-9-]+/g) || []);
    assert.deepEqual([...scopes], [`.tarot-sheet.tarot-style-${style.id}`]);
    assert.equal(css.includes('data-src'), false);
    assert.equal(css.includes('data-style'), false);
  }
});
