import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeZip } from '../../../tests/support/zip.js';
import { getArtifactCatalog, readArtifactLibrary } from '../library.js';
import handle, { matchesEtag } from '../server.js';

async function write(root, name, text) {
  const target = path.join(root, name);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, text, 'utf8');
}

async function fixture(root) {
  await write(root, 'default/receipt.txt', [
    '/* Object: receipt; family=Print & paper ephemera; desc=Purchase slip; alias=thermal receipt, till slip */',
    '',
    '/* .receipt-a: receipt; thermal, white */',
    '.artifact.receipt-a { color: red; }',
    '',
    '/* .receipt-a: receipt; white */',
    '.artifact.receipt-a { color: blue; }',
    '',
    '/* .receipt-bad: receipt; thermal */',
    '.artifact.receipt-bad { color: red;',
    '',
    '/* .receipt-foreign: receipt; white */',
    '.artifact.receipt-foreign { color: green; }',
    '.artifact.receipt-a { color: black; }',
    '.artifact.receipt-other { color: pink; }',
    '',
    '/* .no-type: BadType; thermal */',
    '.artifact.no-type { color: red; }'
  ].join('\n'));

  await write(root, 'default/note.txt', [
    '/* Object: note; family=Print & paper ephemera; fallback=1 */',
    '',
    '/* .note-a: note; white */',
    '.artifact.note-a { color: black; }'
  ].join('\n'));

  await write(root, 'default/gone.txt', [
    '/* Object: gone; family=Print & paper ephemera */'
  ].join('\n'));

  await write(root, 'default/badge.txt', [
    '/* .badge-a: badge; gold */',
    '.artifact.badge-a { color: gold; }'
  ].join('\n'));

  await write(root, 'default/tags.txt', [
    '/* Tag synonyms: worn, weathered, faded, damaged */',
    '/* Tag synonyms: worn, tattered */',
    '/* Tag synonyms: blood, stained, red */',
    '/* Tag synonyms: only-one */'
  ].join('\n'));
}

test('loads objects, skins, tags, and synthesizes undefined objects', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-library-'));
  try {
    await fixture(root);
    const library = await readArtifactLibrary(root);

    assert.deepEqual(library.objects.map(object => object.id), ['note', 'receipt', 'badge']);
    assert.deepEqual(library.objects.find(object => object.id === 'receipt'), {
      id: 'receipt',
      family: 'Print & paper ephemera',
      desc: 'Purchase slip',
      aliases: ['thermal receipt', 'till slip'],
      fallback: false
    });
    assert.equal(library.objects.find(object => object.id === 'note').fallback, true);
    assert.deepEqual(library.objects.find(object => object.id === 'badge'), {
      id: 'badge',
      family: 'object',
      desc: '',
      aliases: [],
      fallback: false
    });
    assert.deepEqual(library.skins.map(skin => skin.className), ['badge-a', 'note-a', 'receipt-a', 'receipt-foreign']);
    assert.deepEqual(library.skins.find(skin => skin.className === 'receipt-a').tags, ['white']);
    assert.match(library.skins.find(skin => skin.className === 'receipt-a').css, /blue/);
    assert.deepEqual(library.tagSynonyms.worn, ['weathered', 'faded', 'damaged', 'tattered']);
    assert.deepEqual(library.tagSynonyms.blood, ['stained', 'red']);
    assert.equal(library.tagSynonyms['only-one'], undefined);
    assert.ok(library.warnings.some(warning => /tag synonyms need a key and at least one synonym/.test(warning)));
    assert.ok(library.warnings.some(warning => /receipt-bad: unbalanced braces, entry skipped/.test(warning)));
    assert.ok(library.warnings.some(warning => /receipt-foreign: also styles \.artifact\.receipt-a/.test(warning)));
    assert.ok(library.warnings.some(warning => /receipt-foreign: also styles \.artifact\.receipt-other/.test(warning)));
    assert.ok(library.warnings.some(warning => /malformed skin marker, kept as CSS/.test(warning)));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('drops entries without their own selector and keeps the rest', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-library-'));
  try {
    await write(root, 'default/receipt.txt', [
      '/* .receipt-missing: receipt; white */',
      '.artifact.receipt-other { color: red; }',
      '',
      '/* .receipt-ok: receipt; white */',
      '.artifact.receipt-ok { color: blue; }'
    ].join('\n'));
    const library = await readArtifactLibrary(root);
    assert.deepEqual(library.skins.map(skin => skin.className), ['receipt-ok']);
    assert.ok(library.warnings.some(warning => /no rule for \.artifact\.receipt-missing, entry skipped/.test(warning)));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('ignores identical duplicate keyframes and warns on conflicting ones', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-library-'));
  try {
    await write(root, 'default/a.txt', [
      '/* .a-one: a; white */',
      '@keyframes pulse { from { opacity: 0.5; } to { opacity: 1; } }',
      '.artifact.a-one { animation: pulse 1s; }'
    ].join('\n'));
    await write(root, 'default/b.txt', [
      '/* .b-one: b; white */',
      '@keyframes pulse { from { opacity: 0.5; } to { opacity: 1; } }',
      '.artifact.b-one { animation: pulse 1s; }'
    ].join('\n'));

    const clean = await readArtifactLibrary(root);
    assert.equal(clean.warnings.length, 0);

    await write(root, 'default/c.txt', [
      '/* .c-one: c; white */',
      '@keyframes pulse { from { opacity: 0; } to { opacity: 1; } }',
      '.artifact.c-one { animation: pulse 1s; }'
    ].join('\n'));

    const conflicted = await readArtifactLibrary(root);
    assert.ok(conflicted.warnings.some(warning => /keyframe pulse has conflicting definitions in a-one, b-one, c-one/.test(warning)));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('keeps CSS comments that start with a class name inside the entry', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-library-'));
  try {
    await write(root, 'default/receipt.txt', [
      '/* .receipt-one: receipt; white */',
      '.artifact.receipt-one { color: red; }',
      '/* .artifact__header spacing */',
      '.artifact.receipt-one .artifact__header { padding: 4px; }'
    ].join('\n'));

    const library = await readArtifactLibrary(root);
    assert.deepEqual(library.skins.map(skin => skin.className), ['receipt-one']);
    assert.match(library.skins[0].css, /\.artifact__header spacing/);
    assert.match(library.skins[0].css, /padding: 4px/);
    assert.equal(library.warnings.length, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('loads artifact sources from zip archives', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-library-'));
  try {
    await write(root, 'default/note.txt', [
      '/* Object: note; family=Print & paper ephemera; fallback=1 */',
      '/* .note-a: note; white */',
      '.artifact.note-a { color: black; }'
    ].join('\n'));
    await fs.writeFile(path.join(root, 'extra.zip'), makeZip([
      {
        name: 'default/receipt.txt',
        data: [
          '/* Object: receipt; family=Print & paper ephemera; desc=Purchase slip */',
          '/* .receipt-a: receipt; thermal */',
          '.artifact.receipt-a { color: red; }'
        ].join('\n'),
        deflate: true
      },
      {
        name: 'default/tags.txt',
        data: '/* Tag synonyms: worn, faded */'
      },
      { name: 'readme.md', data: 'ignored' }
    ]));
    const library = await readArtifactLibrary(root);
    assert.deepEqual(library.objects.map(object => object.id), ['note', 'receipt']);
    assert.deepEqual(library.skins.map(skin => skin.className), ['note-a', 'receipt-a']);
    assert.deepEqual(library.tagSynonyms.worn, ['faded']);
    assert.equal(library.warnings.length, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('reads the downloaded archive asset with the local source folder', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-asset-'));
  const root = path.join(base, 'objects');
  const archive = path.join(base, 'artifacts.zip');
  try {
    await write(root, 'default/receipt.txt', [
      '/* .receipt-a: receipt; thermal */',
      '.artifact.receipt-a { color: blue; }'
    ].join('\n'));
    await fs.writeFile(archive, makeZip([
      {
        name: 'default/receipt.txt',
        data: [
          '/* Object: receipt; family=Print & paper ephemera; desc=Purchase slip; alias=thermal receipt */',
          '/* .receipt-a: receipt; thermal */',
          '.artifact.receipt-a { color: red; }'
        ].join('\n'),
        deflate: true
      },
      {
        name: 'default/note.txt',
        data: [
          '/* Object: note; family=Print & paper ephemera; fallback=1 */',
          '/* .note-a: note; white */',
          '.artifact.note-a { color: black; }'
        ].join('\n')
      }
    ]));

    const library = await readArtifactLibrary({ root, archive });
    assert.deepEqual(library.objects.map(object => object.id), ['note', 'receipt']);
    assert.deepEqual(library.objects.find(object => object.id === 'receipt').aliases, ['thermal receipt']);
    assert.equal(library.objects.find(object => object.id === 'note').fallback, true);
    assert.deepEqual(library.skins.map(skin => skin.className), ['note-a', 'receipt-a']);
    assert.match(library.skins.find(skin => skin.className === 'receipt-a').css, /blue/);
    assert.equal(library.warnings.length, 0);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('serves the catalog and skins from the downloaded archive asset', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-server-asset-'));
  const root = path.join(base, 'objects');
  const archive = path.join(base, 'artifacts.zip');
  try {
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(archive, makeZip([
      {
        name: 'default/receipt.txt',
        data: [
          '/* Object: receipt; family=Print & paper ephemera; desc=Purchase slip */',
          '/* .receipt-a: receipt; thermal */',
          '.artifact.receipt-a { color: red; }'
        ].join('\n')
      }
    ]));

    const asset = async name => {
      assert.equal(name, 'artifacts.zip');
      return archive;
    };
    const request = { headers: {} };
    const listed = await handle({
      method: 'GET',
      path: '/catalog',
      request,
      asset,
      catalogOptions: { root }
    });
    const summary = JSON.parse(listed.body.toString('utf8'));
    assert.deepEqual(summary.objects.map(object => object.id), ['receipt']);
    assert.deepEqual(summary.tags, ['thermal']);

    const skins = await handle({
      method: 'GET',
      path: '/skins',
      request,
      asset,
      catalogOptions: { root }
    });
    const payload = JSON.parse(skins.body.toString('utf8'));
    assert.deepEqual(payload.skins.map(skin => skin.className), ['receipt-a']);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('returns an empty library when the source directory is missing', async () => {
  const root = path.join(os.tmpdir(), `artifact-missing-${process.pid}`);
  const library = await readArtifactLibrary(root);
  assert.deepEqual(library.objects, []);
  assert.deepEqual(library.skins, []);
  assert.ok(library.warnings.some(warning => warning.includes('no artifact sources')));
});

test('matches strong, weak, listed, and wildcard ETags', () => {
  assert.equal(matchesEtag('W/"abc"', '"abc"'), true);
  assert.equal(matchesEtag('"abc"', '"abc"'), true);
  assert.equal(matchesEtag('W/"xyz", "abc"', '"abc"'), true);
  assert.equal(matchesEtag('*', '"abc"'), true);
  assert.equal(matchesEtag('W/"xyz"', '"abc"'), false);
  assert.equal(matchesEtag('', '"abc"'), false);
  assert.equal(matchesEtag('W/"abc"', 'W/"abc"'), true);
});

test('ignores keyframes from skipped and replaced entries when checking conflicts', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-library-'));
  try {
    await write(root, 'default/a.txt', [
      '/* .a-one: a; white */',
      '@keyframes pulse { from { opacity: 0.5; } to { opacity: 1; } }',
      '.artifact.a-one { animation: pulse 1s; }',
      '',
      '/* .bad: a; white */',
      '@keyframes pulse { from { opacity: 0; } to { opacity: 1; } }',
      '.artifact.bad { color: red;'
    ].join('\n'));
    const skipped = await readArtifactLibrary(root);
    assert.equal(skipped.warnings.some(warning => /conflicting definitions/.test(warning)), false);

    await write(root, 'default/a.txt', [
      '/* .a-one: a; white */',
      '@keyframes pulse { from { opacity: 0.5; } to { opacity: 1; } }',
      '.artifact.a-one { animation: pulse 1s; }',
      '',
      '/* .a-one: a; white */',
      '@keyframes pulse { from { opacity: 0; } to { opacity: 1; } }',
      '.artifact.a-one { animation: pulse 1s; }'
    ].join('\n'));
    const replaced = await readArtifactLibrary(root);
    assert.equal(replaced.warnings.some(warning => /conflicting definitions/.test(warning)), false);
    assert.equal(replaced.skins.length, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('checks references only on entries that survive replacement', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-library-'));
  try {
    await write(root, 'default/a.txt', [
      '/* .a-one: a; white */',
      '@keyframes pulse-anim { from { opacity: 0.5; } to { opacity: 1; } }',
      '.artifact.a-one { animation: pulse-anim 1s; }',
      '.artifact.a-foreign { color: red; }',
      '',
      '/* .a-one: a; white */',
      '.artifact.a-one { animation: pulse-anim 1s; }'
    ].join('\n'));

    const library = await readArtifactLibrary(root);
    assert.equal(library.warnings.some(warning => /also styles \.artifact\.a-foreign/.test(warning)), false);
    assert.ok(library.warnings.some(warning => /a-one: animation pulse-anim has no keyframes/.test(warning)));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('tag synonyms close the current skin entry', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-library-'));
  try {
    await write(root, 'default/a.txt', [
      '/* .a-one: a; white */',
      '.artifact.a-one { color: red; }',
      '/* Tag synonyms: worn, weathered */',
      '.artifact.stray { color: blue; }'
    ].join('\n'));
    const library = await readArtifactLibrary(root);
    assert.equal(library.skins.length, 1);
    assert.doesNotMatch(library.skins[0].css, /stray/);
    assert.deepEqual(library.tagSynonyms.worn, ['weathered']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('caches the catalog and rebuilds when the source changes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-catalog-'));
  try {
    await write(root, 'default/note.txt', [
      '/* .note-a: note; white */',
      '.artifact.note-a { color: black; }'
    ].join('\n'));

    const first = await getArtifactCatalog(root);
    assert.equal(first.skins, 1);
    assert.equal(JSON.parse(first.json).skins[0].className, 'note-a');
    assert.match(first.etag, /^"[0-9a-f]{16}"$/);
    assert.equal(JSON.parse(first.summaryJson).skins, undefined);
    assert.deepEqual(JSON.parse(first.summaryJson).tags, ['white']);
    assert.equal(JSON.parse(first.skinsJson).skins[0].className, 'note-a');
    assert.notEqual(first.summaryEtag, first.skinsEtag);

    const cached = await getArtifactCatalog(root);
    assert.equal(cached, first);

    await write(root, 'default/note.txt', [
      '/* .note-a: note; white */',
      '.artifact.note-a { color: black; }',
      '',
      '/* .note-b: note; white */',
      '.artifact.note-b { color: white; }'
    ].join('\n'));

    const second = await getArtifactCatalog(root);
    assert.notEqual(second, first);
    assert.equal(second.skins, 2);
    assert.notEqual(second.etag, first.etag);
    assert.notEqual(second.skinsEtag, first.skinsEtag);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
