import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { clearFontAssetState, ensureFontAsset, fontAssetPath, holdFontDownloads } from '../lib/asset-cache.js';
import { buildGoogleCssUrl, googleFontFileName, matchesFontSubset, parseGoogleFontCss, rangesIntersect } from '../lib/font-catalog.js';
import { dedupeFonts, fontFaceCss, fontFileName, normalizeFontDeclarations } from '../lib/fonts.js';

function responseFor(bytes) {
  return { ok: true, status: 200, url: 'https://example.com/caveat.woff2', body: new Response(bytes).body };
}

test('normalizes font declarations with optional subsets and ranges', () => {
  const fonts = normalizeFontDeclarations([
    { family: 'Caveat', weight: 500 },
    { family: 'Noto Sans Runic', weight: 400, subsets: ['runic', 'runic'], unicodeRanges: ['U+16A0-16F8'] },
    { family: 'Bad "Font"' },
    { family: 'Plain', url: 'http://example.com/plain.woff2' },
    { family: 'Format', url: 'https://example.com/font.exe' }
  ]);

  assert.equal(fonts.length, 2);
  assert.deepEqual(fonts[0], {
    family: 'Caveat',
    name: '',
    style: 'normal',
    weight: '500',
    display: 'swap',
    subsets: [],
    unicodeRanges: [],
    url: '',
    extension: ''
  });
  assert.deepEqual(fonts[1].subsets, ['runic']);
  assert.deepEqual(fonts[1].unicodeRanges, ['U+16A0-16F8']);
});

test('requires a safe local name for direct URL fonts and rejects collisions', () => {
  const fonts = normalizeFontDeclarations([
    { family: 'No Name', url: 'https://example.com/noname.woff2' },
    { family: 'Unsafe Name', name: '../evil', url: 'https://example.com/evil.woff2' },
    {
      family: 'Good Font',
      name: 'good-font',
      url: 'https://example.com/good.woff2',
      unicodeRanges: ['U+0000-00FF', 'U+0100-017F']
    },
    { family: 'Collision', name: 'good-font', url: 'https://example.com/other.woff2' }
  ]);

  assert.deepEqual(fonts.map(font => font.family), ['Good Font']);
  assert.equal(fonts[0].name, 'good-font');
  assert.deepEqual(fonts[0].unicodeRanges, ['U+0000-00FF', 'U+0100-017F']);
  assert.equal(fontFileName('demo', fonts[0]), 'demo-good-font.woff2');
  assert.equal(fontFileName('demo', { url: '', name: '', extension: '' }), '');
});

test('keeps the same direct font name when the URL matches', () => {
  const fonts = normalizeFontDeclarations([
    { family: 'Variable', name: 'variable', url: 'https://example.com/variable.woff2', weight: '100 900' },
    { family: 'Variable Italic', name: 'variable', url: 'https://example.com/variable.woff2', weight: '100 900', style: 'italic' }
  ]);
  assert.deepEqual(fonts.map(font => font.family), ['Variable', 'Variable Italic']);
  assert.equal(fontFileName('demo', fonts[0]), 'demo-variable.woff2');
  assert.equal(fontFileName('demo', fonts[1]), 'demo-variable.woff2');
});

test('sorts reversed weight ranges', () => {
  const fonts = normalizeFontDeclarations([{ family: 'Range', weight: '900 100' }]);
  assert.equal(fonts[0].weight, '100 900');
});

test('deduplicates identical declarations', () => {
  const font = normalizeFontDeclarations([{ family: 'Caveat', weight: 500 }])[0];
  assert.equal(dedupeFonts([font, { ...font }]).length, 1);
});

test('builds a batched Google Fonts CSS URL', () => {
  const declarations = [
    { style: 'normal', weight: '400' },
    { style: 'normal', weight: '700' },
    { style: 'italic', weight: '400' }
  ];
  assert.equal(
    buildGoogleCssUrl('Crimson Pro', declarations),
    'https://fonts.googleapis.com/css2?family=Crimson+Pro:ital,wght@0,400;0,700;1,400&display=swap'
  );
});

test('collapses mixed weight ranges per style', () => {
  assert.equal(
    buildGoogleCssUrl('Rokkitt', [
      { style: 'normal', weight: '100 900' },
      { style: 'normal', weight: '400' }
    ]),
    'https://fonts.googleapis.com/css2?family=Rokkitt:wght@100..900&display=swap'
  );
  assert.equal(
    buildGoogleCssUrl('Mixed', [
      { style: 'normal', weight: '300 700' },
      { style: 'normal', weight: '500 900' }
    ]),
    'https://fonts.googleapis.com/css2?family=Mixed:wght@300..900&display=swap'
  );
  assert.equal(
    buildGoogleCssUrl('Mixed', [
      { style: 'normal', weight: '100 900' },
      { style: 'italic', weight: '400' }
    ]),
    'https://fonts.googleapis.com/css2?family=Mixed:ital,wght@0,100..900;1,400&display=swap'
  );
  assert.equal(
    buildGoogleCssUrl('Mixed', [
      { style: 'normal', weight: '100 900' },
      { style: 'italic', weight: '100 900' }
    ]),
    'https://fonts.googleapis.com/css2?family=Mixed:ital,wght@0,100..900;1,100..900&display=swap'
  );
  assert.equal(
    buildGoogleCssUrl('Discrete', [
      { style: 'normal', weight: '400' },
      { style: 'italic', weight: '700' }
    ]),
    'https://fonts.googleapis.com/css2?family=Discrete:ital,wght@0,400;1,700&display=swap'
  );
  assert.equal(
    buildGoogleCssUrl('Duplicate', [
      { style: 'normal', weight: '400' },
      { style: 'normal', weight: '400' },
      { style: 'normal', weight: '700' }
    ]),
    'https://fonts.googleapis.com/css2?family=Duplicate:wght@400;700&display=swap'
  );
});

test('parses Google Fonts CSS into subset blocks', () => {
  const css = `/* runic */
@font-face {
  font-family: 'Noto Sans Runic';
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  src: url(https://fonts.gstatic.com/s/notosansrunic/v18/runic.woff2) format('woff2');
  unicode-range: U+16A0-16F8;
}
/* latin */
@font-face {
  font-family: 'Noto Sans Runic';
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  src: url(https://fonts.gstatic.com/s/notosansrunic/v18/latin.woff2) format('woff2');
  unicode-range: U+0000-00FF;
}`;
  const blocks = parseGoogleFontCss(css, 'Noto Sans Runic');
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].subset, 'runic');
  assert.equal(blocks[0].unicodeRange, 'U+16A0-16F8');
  assert.equal(blocks[1].subset, 'latin');
  assert.equal(blocks[1].extension, 'woff2');
});

test('matches declared unicode ranges against Google font blocks', () => {
  assert.equal(rangesIntersect(new Set(['U+16A0-16F8']), 'U+16A0-16F8'), true);
  assert.equal(rangesIntersect(new Set(['U+16A0-16F8']), 'U+0000-00FF'), false);
  assert.equal(rangesIntersect(['U+16A0-16F8'], 'U+16A0-16F8'), true);
  assert.equal(rangesIntersect(new Set(), 'U+16A0-16F8'), false);
  assert.equal(rangesIntersect(new Set(['U+16A0-16F8']), ''), true);
});

test('sanitizes descriptors and parses a leading block without a subset comment', () => {
  const css = `@font-face {
  font-family: 'Leading';
  font-style: weird;
  font-weight: 400;
  font-display: evil;
  src: url(https://fonts.gstatic.com/s/leading/latin.woff2) format('woff2');
  unicode-range: not-a-range;
}`;
  const blocks = parseGoogleFontCss(css, 'Leading');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].subset, '');
  assert.equal(blocks[0].style, 'normal');
  assert.equal(blocks[0].display, 'swap');
  assert.equal(blocks[0].unicodeRange, '');
  assert.equal(matchesFontSubset(new Set(['latin']), blocks[0]), true);
});

test('parses Google Font blocks without a trailing semicolon', () => {
  const css = `/* latin */
@font-face{font-family:'Minified';font-style:normal;font-weight:400;font-display:swap;src:url(https://fonts.gstatic.com/s/minified/latin.woff2) format('woff2');unicode-range:U+0000-00FF}`;
  const blocks = parseGoogleFontCss(css, 'Minified');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].style, 'normal');
  assert.equal(blocks[0].weight, '400');
  assert.equal(blocks[0].display, 'swap');
  assert.equal(blocks[0].unicodeRange, 'U+0000-00FF');
  assert.equal(blocks[0].extension, 'woff2');
});

test('matches CJK subsets by unicode range', () => {
  const japanese = new Set(['japanese']);
  assert.equal(matchesFontSubset(japanese, { subset: '[12]', unicodeRange: 'U+4E00-9FFF' }), true);
  assert.equal(matchesFontSubset(japanese, { subset: '[12]', unicodeRange: 'U+3040-30FF' }), true);
  assert.equal(matchesFontSubset(japanese, { subset: '[12]', unicodeRange: 'U+0400-04FF' }), false);

  const korean = new Set(['korean']);
  assert.equal(matchesFontSubset(korean, { subset: '[8]', unicodeRange: 'U+AC00-D7AF' }), true);
  assert.equal(matchesFontSubset(korean, { subset: '[8]', unicodeRange: 'U+3040-30FF' }), false);

  const chinese = new Set(['chinese-simplified']);
  assert.equal(matchesFontSubset(chinese, { subset: '[5]', unicodeRange: 'U+4E00-9FFF' }), true);
  assert.equal(matchesFontSubset(chinese, { subset: '[5]', unicodeRange: 'U+AC00-D7AF' }), false);

  assert.equal(matchesFontSubset(new Set(['latin']), { subset: 'latin', unicodeRange: 'U+0000-00FF' }), true);
  assert.equal(matchesFontSubset(new Set(['latin']), { subset: '[0]', unicodeRange: 'U+0000-00FF' }), false);
});

test('matches un-subsetted blocks without a unicode range', () => {
  assert.equal(matchesFontSubset(new Set(['latin']), { subset: '', unicodeRange: '' }), true);
  assert.equal(matchesFontSubset(new Set(['cyrillic']), { subset: '', unicodeRange: '' }), true);
  assert.equal(matchesFontSubset(new Set(['latin']), { subset: 'fallback', unicodeRange: '' }), true);
  assert.equal(matchesFontSubset(new Set(), { subset: '', unicodeRange: '' }), false);
  assert.equal(matchesFontSubset(new Set(['cyrillic']), { subset: 'latin', unicodeRange: '' }), false);
});

test('gives each Google font URL a stable unique file name', () => {
  const base = ['Caveat', 'normal', '500', 'latin'];
  const first = googleFontFileName(...base, 'https://example.com/a.woff2', 'woff2');
  const again = googleFontFileName(...base, 'https://example.com/a.woff2', 'woff2');
  const other = googleFontFileName(...base, 'https://example.com/b.woff2', 'woff2');
  assert.equal(first, again);
  assert.notEqual(first, other);
  assert.match(first, /-latin-[0-9a-f]{8}\.woff2$/);
});

test('rejects non-HTTPS Google font URLs', () => {
  const css = `/* latin */
@font-face {
  font-family: 'Insecure';
  font-style: normal;
  font-weight: 400;
  src: url(http://example.com/insecure.woff2) format('woff2');
  unicode-range: U+0000-00FF;
}`;
  assert.deepEqual(parseGoogleFontCss(css, 'Insecure'), []);
});

test('builds @font-face CSS from resolved entries', () => {
  const css = fontFaceCss([{
    fileName: 'caveat-500-normal-latin.woff2',
    family: 'Caveat',
    style: 'normal',
    weight: '500',
    display: 'swap',
    unicodeRange: 'U+0000-00FF',
    extension: 'woff2'
  }]);
  assert.match(css, /@font-face/);
  assert.match(css, /font-family: "Caveat"/);
  assert.match(css, /font-weight: 500/);
  assert.match(css, /url\("\/api\/fonts\/caveat-500-normal-latin\.woff2"\) format\("woff2"\)/);
  assert.match(css, /unicode-range: U\+0000-00FF/);
});

test('keeps aliased families that share a direct file', () => {
  const entry = {
    fileName: 'demo-variable.woff2',
    style: 'normal',
    weight: '100 900',
    display: 'swap',
    unicodeRange: 'U+0000-00FF',
    extension: 'woff2'
  };
  const css = fontFaceCss([
    { ...entry, family: 'Variable' },
    { ...entry, family: 'Variable Display' }
  ]);
  assert.match(css, /font-family: "Variable"/);
  assert.match(css, /font-family: "Variable Display"/);
});

test('keeps all ranges and descriptors for a shared direct file', () => {
  const css = fontFaceCss([
    {
      fileName: 'demo-variable.woff2',
      family: 'Variable',
      style: 'normal',
      weight: '100 900',
      display: 'swap',
      unicodeRange: 'U+0000-00FF, U+0100-017F',
      extension: 'woff2'
    },
    {
      fileName: 'demo-variable.woff2',
      family: 'Variable',
      style: 'italic',
      weight: '100 900',
      display: 'swap',
      unicodeRange: 'U+0000-00FF, U+0100-017F',
      extension: 'woff2'
    }
  ]);
  assert.equal(css.split('\n').length, 2);
  assert.match(css, /unicode-range: U\+0000-00FF, U\+0100-017F;/);
  assert.match(css, /font-style: italic/);
});

test('downloads a shared font once and reuses the cache', async () => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-fonts-'));
  const bytes = Buffer.from('wOF2font bytes');
  const entry = {
    fileName: 'caveat-500-normal-latin.woff2',
    family: 'Caveat',
    style: 'normal',
    weight: '500',
    url: 'https://example.com/caveat.woff2',
    extension: 'woff2'
  };
  let calls = 0;
  const fetch = async () => {
    calls += 1;
    return responseFor(bytes);
  };

  try {
    const file = await ensureFontAsset(entry, { cacheRoot, fetch });
    assert.equal(await fs.readFile(file, 'utf8'), 'wOF2font bytes');
    assert.equal(file, fontAssetPath(entry, cacheRoot));

    const again = await ensureFontAsset(entry, {
      cacheRoot,
      fetch: async () => {
        calls += 1;
        throw new Error('cache should have been used');
      }
    });
    assert.equal(again, file);
    assert.equal(calls, 1);
  } finally {
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('clears cached font failures so the next attempt retries', async () => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-fonts-'));
  const entry = {
    fileName: 'retry-400-normal-latin.woff2',
    family: 'Retry',
    style: 'normal',
    weight: '400',
    url: 'https://example.com/retry.woff2',
    extension: 'woff2'
  };
  let calls = 0;
  const fail = async () => {
    calls += 1;
    throw new Error('network down');
  };
  try {
    await assert.rejects(ensureFontAsset(entry, { cacheRoot, fetch: fail }), /network down/);
    await assert.rejects(ensureFontAsset(entry, { cacheRoot, fetch: fail }), /network down/);
    assert.equal(calls, 1);

    clearFontAssetState(cacheRoot);
    const file = await ensureFontAsset(entry, {
      cacheRoot,
      fetch: async () => responseFor(Buffer.from('wOF2font bytes'))
    });
    assert.equal(await fs.readFile(file, 'utf8'), 'wOF2font bytes');
  } finally {
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('holds new font downloads while the cache is being cleared', async () => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-fonts-'));
  const entry = {
    fileName: 'hold-active-400-normal-latin.woff2',
    family: 'Hold Active',
    style: 'normal',
    weight: '400',
    url: 'https://example.com/hold-active.woff2',
    extension: 'woff2'
  };
  let started;
  const startedPromise = new Promise(resolve => {
    started = resolve;
  });
  let finish;
  const active = ensureFontAsset(entry, {
    cacheRoot,
    fetch: () => new Promise(resolve => {
      started();
      finish = () => resolve(responseFor(Buffer.from('wOF2font bytes')));
    })
  });
  await startedPromise;

  let released = false;
  const hold = holdFontDownloads().then(release => {
    released = true;
    return release;
  });
  let secondCalls = 0;
  const second = ensureFontAsset({ ...entry, fileName: 'hold-second-400-normal-latin.woff2' }, {
    cacheRoot,
    fetch: async () => {
      secondCalls += 1;
      return responseFor(Buffer.from('wOF2font bytes'));
    }
  });

  let release = null;
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(released, false);
    assert.equal(secondCalls, 0);

    finish();
    await active;
    release = await hold;
    assert.equal(secondCalls, 0);

    release();
    release = null;
    await second;
    assert.equal(secondCalls, 1);
  } finally {
    if (!release) {
      finish();
      await active.catch(() => {});
      release = await hold.catch(() => null);
    }
    release?.();
    await second.catch(() => {});
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('serves a cached font but refuses a download when asset downloads are disabled', async () => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-fonts-'));
  const entry = {
    fileName: 'offline-400-normal-latin.woff2',
    family: 'Offline',
    style: 'normal',
    weight: '400',
    url: 'https://example.com/offline.woff2',
    extension: 'woff2'
  };
  const previous = process.env.TAVERN_NO_ASSET_DOWNLOADS;
  try {
    const file = await ensureFontAsset(entry, {
      cacheRoot,
      fetch: async () => responseFor(Buffer.from('wOF2font bytes'))
    });
    process.env.TAVERN_NO_ASSET_DOWNLOADS = '1';
    assert.equal(await ensureFontAsset(entry, { cacheRoot }), file);
    await fs.rm(file, { force: true });
    await assert.rejects(ensureFontAsset(entry, { cacheRoot }), /Asset downloads are disabled/);
  } finally {
    if (previous === undefined) delete process.env.TAVERN_NO_ASSET_DOWNLOADS;
    else process.env.TAVERN_NO_ASSET_DOWNLOADS = previous;
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('refuses non-HTTPS font downloads before fetching', async () => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-fonts-'));
  const entry = {
    fileName: 'insecure-400-normal-latin.woff2',
    family: 'Insecure',
    style: 'normal',
    weight: '400',
    url: 'http://example.com/insecure.woff2',
    extension: 'woff2'
  };
  let calls = 0;
  try {
    await assert.rejects(
      ensureFontAsset(entry, {
        cacheRoot,
        fetch: async () => {
          calls += 1;
          return responseFor(Buffer.from('wOF2font bytes'));
        }
      }),
      /HTTPS/
    );
    assert.equal(calls, 0);
  } finally {
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('rejects downloads that are not fonts', async () => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lt-fonts-'));
  const entry = {
    fileName: 'caveat-500-normal-latin.woff2',
    family: 'Caveat',
    style: 'normal',
    weight: '500',
    url: 'https://example.com/caveat.woff2',
    extension: 'woff2'
  };
  try {
    await assert.rejects(
      ensureFontAsset(entry, { cacheRoot, fetch: async () => responseFor(Buffer.from('<html>')) }),
      /does not look like a font/
    );
    await assert.rejects(fs.stat(fontAssetPath(entry, cacheRoot)), { code: 'ENOENT' });
  } finally {
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});
