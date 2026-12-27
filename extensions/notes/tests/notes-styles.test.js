import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { NOTE_STYLES, ensureNoteStyle, noteStyleId } from '../client.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('keeps each selectable note style in its own isolated stylesheet', async () => {
  const stylesDir = path.join(root, 'styles');
  const files = (await fs.readdir(stylesDir)).filter(name => name.endsWith('.css')).sort();
  assert.deepEqual(files, NOTE_STYLES.map(style => `${noteStyleId(style)}.css`).sort());

  const base = await fs.readFile(path.join(root, 'style.css'), 'utf8');
  assert.equal(/\.message-note\.note-style-/.test(base), false);

  for (const style of NOTE_STYLES) {
    const css = await fs.readFile(path.join(stylesDir, `${noteStyleId(style)}.css`), 'utf8');
    const scopes = new Set(css.match(/\.message-note\.note-style-[a-z0-9-]+/g) || []);
    assert.deepEqual([...scopes], [`.message-note.${style.cls}`]);
  }
});

test('loads style stylesheets on demand and reuses loaded links', async () => {
  const env = createBrowserEnvironment();
  try {
    const loading = ensureNoteStyle('Thermal Paper Receipt');
    assert.equal(ensureNoteStyle('Thermal Paper Receipt'), loading);
    const links = env.document.head.children;
    assert.equal(links.length, 1);
    assert.equal(links[0].rel, 'stylesheet');
    assert.equal(links[0].href, new URL('../styles/thermal-paper-receipt.css', import.meta.url).href);
    links[0].onload();
    await loading;
  } finally {
    env.restore();
  }
});
