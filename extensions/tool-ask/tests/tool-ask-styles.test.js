import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computed } from 'vue';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { ensureAskStyle, resolveStyle, setup } from '../client.js';
import handle, { buildStyleIndex } from '../server.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const CLASSES_COMMENT = /\/\*\s*@ask-classes\s+([^*]*?)\s*\*\//;

function settle() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

function listedClasses(css) {
  const match = css.match(CLASSES_COMMENT);
  if (!match) return [];
  return match[1].split(/[,\s]+/).map(value => value.trim()).filter(Boolean);
}

test('keeps each selectable ask style in its own isolated stylesheet with shared group bases', async () => {
  const stylesDir = path.join(root, 'styles');
  const files = (await fs.readdir(stylesDir)).filter(name => name.endsWith('.css')).sort();
  const contents = new Map();
  for (const file of files) {
    contents.set(file, await fs.readFile(path.join(stylesDir, file), 'utf8'));
  }
  const baseFiles = files.filter(file => /\/\*\s*@ask-base\b/.test(contents.get(file)));
  const styleFiles = files.filter(file => !baseFiles.includes(file));
  const index = await buildStyleIndex();

  assert.deepEqual(index.styles.map(style => `${style.id}.css`).sort(), styleFiles);
  assert.ok(index.styles.length > 0);
  assert.ok(baseFiles.length > 0);

  const base = await fs.readFile(path.join(root, 'style.css'), 'utf8');
  const baseStyles = new Set((base.match(/\.ask-style-[a-z0-9-]+/g) || []).filter(scope => scope !== '.ask-style-wrap'));
  assert.equal(baseStyles.size, 0);

  const usedClasses = new Set();
  for (const entry of index.styles) {
    const css = contents.get(`${entry.id}.css`);
    const expectedClasses = listedClasses(css);
    assert.deepEqual(entry.classes, expectedClasses);
    const expectedSheets = expectedClasses.map(className => `styles/${className}.css`);
    expectedSheets.push(`styles/${entry.id}.css`);
    assert.deepEqual(entry.sheets, expectedSheets);

    const scopes = new Set(css.match(/\.ask-style-[a-z0-9-]+/g) || []);
    assert.deepEqual([...scopes], [`.ask-style-${entry.id}`]);
    assert.equal(/\.ask-group-[a-z0-9-]+/.test(css), false);

    for (const className of entry.classes) {
      usedClasses.add(className);
      assert.ok(files.includes(`${className}.css`));
    }
  }

  for (const baseFile of baseFiles) {
    const group = baseFile.slice(0, -'.css'.length);
    const css = contents.get(baseFile);
    assert.match(css, new RegExp(`/\\*\\s*@ask-base\\s+${group}\\s*\\*/`));
    assert.ok(usedClasses.has(group));
    const scopes = new Set(css.match(/\.ask-group-[a-z0-9-]+/g) || []);
    assert.deepEqual([...scopes], [`.${group}`]);
    assert.equal(/\.ask-style-[a-z0-9-]+/.test(css), false);
  }
});

test('serves the style index from the extension route', async () => {
  const index = await buildStyleIndex();
  assert.deepEqual(await handle({ method: 'GET', path: '/styles' }), { json: index });
  assert.equal(await handle({ method: 'POST', path: '/styles' }), null);
});

test('registers immediately and updates the style catalog when the index arrives', async () => {
  const index = await buildStyleIndex();
  const env = createBrowserEnvironment();
  try {
    let release = () => {};
    const gate = new Promise(resolve => {
      release = resolve;
    });
    env.route('GET', '/api/extensions/tool-ask/styles', async () => {
      await gate;
      return env.json(index);
    });
    let tool = null;
    const dispose = setup({
      tools: {
        register(value) {
          tool = value;
          return () => {};
        }
      }
    });
    try {
      assert.equal(typeof dispose, 'function');
      assert.equal(tool.parameters.properties.style.description, 'default');
      assert.equal(resolveStyle('default'), 'default');
      assert.equal(resolveStyle('editorial'), null);
      const editorial = computed(() => resolveStyle('editorial'));
      assert.equal(editorial.value, null);

      release();
      await settle();

      assert.equal(resolveStyle('Testpapre'), 'testpaper');
      assert.equal(editorial.value, 'editorial');
      assert.match(tool.parameters.properties.style.description, /editorial/);
      assert.match(tool.parameters.properties.style.description, /digitalform/);
    } finally {
      dispose();
    }
  } finally {
    env.restore();
  }
});

test('uses the built-in default style when enumerating styles fails', async () => {
  const env = createBrowserEnvironment();
  const originalError = console.error;
  console.error = () => {};
  try {
    env.route('GET', '/api/extensions/tool-ask/styles', () => env.json({ error: 'Unavailable' }, { status: 500 }));
    let tool = null;
    const dispose = setup({
      tools: {
        register(value) {
          tool = value;
          return () => {};
        }
      }
    });
    try {
      await settle();
      assert.equal(tool.parameters.properties.style.description, 'default');
      assert.equal(resolveStyle('default'), 'default');
      assert.equal(resolveStyle('Testpapre'), null);
    } finally {
      dispose();
    }
  } finally {
    console.error = originalError;
    env.restore();
  }
});

test('loads card classes and stylesheets from the server index on demand', async () => {
  const index = await buildStyleIndex();
  const env = createBrowserEnvironment();
  try {
    env.route('GET', '/api/extensions/tool-ask/styles', () => env.json(index));
    let tool = null;
    const dispose = setup({
      tools: {
        register(value) {
          tool = value;
          return () => {};
        }
      }
    });
    try {
      await settle();
      assert.equal(resolveStyle('Testpapre'), 'testpaper');

      const loading = ensureAskStyle('default');
      assert.equal(ensureAskStyle('default'), loading);
      let links = env.document.head.children;
      assert.equal(links.length, 1);
      assert.equal(links[0].rel, 'stylesheet');
      assert.equal(links[0].href, new URL('../styles/default.css', import.meta.url).href);
      links[0].onload();
      await loading;

      const editorialLoading = ensureAskStyle('editorial');
      links = env.document.head.children;
      assert.equal(links.length, 3);
      assert.equal(links[1].rel, 'stylesheet');
      assert.equal(links[1].href, new URL('../styles/ask-group-krisa.css', import.meta.url).href);
      assert.equal(links[2].href, new URL('../styles/editorial.css', import.meta.url).href);
      links[1].onload();
      links[2].onload();
      await editorialLoading;

      assert.deepEqual(tool.component.computed.styleClass.call({ styleName: 'default' }), ['ask-style-default']);
      assert.deepEqual(tool.component.computed.styleClass.call({ styleName: 'editorial' }), ['ask-style-editorial', 'ask-group-krisa']);
    } finally {
      dispose();
    }
  } finally {
    env.restore();
  }
});
