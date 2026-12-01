import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CACHE_ROOT, assetDownloadsDisabled } from '../../lib/asset-cache.js';

export const STRUDEL_VERSION = '1.3.0';
export const LIBRARY_ID = `strudel-${STRUDEL_VERSION}-7`;
export const LIBRARY_ROUTE = '/api/extensions/strudel/library';

const CDN = 'https://cdn.jsdelivr.net/npm';
const DOWNLOAD_TIMEOUT_MS = 45000;
const DOWNLOAD_WORKERS = 4;

const MODULES = new Map([
  ['@strudel/core', { version: '1.2.6', file: 'dist/index.mjs' }],
  ['@strudel/mini', { version: '1.2.6', file: 'dist/index.mjs' }],
  ['@strudel/tonal', { version: '1.2.6', file: 'dist/index.mjs' }],
  ['@strudel/transpiler', { version: '1.2.6', file: 'dist/index.mjs' }],
  ['@strudel/draw', { version: '1.2.6', file: 'dist/index.mjs' }],
  ['@strudel/webaudio', { version: '1.3.0', file: 'dist/index.mjs' }],
  ['@strudel/soundfonts', { version: '1.3.0', file: 'dist/index.mjs' }],
  ['superdough', { version: '1.3.0', file: 'dist/index.mjs' }],
  ['supradough', { version: '1.2.4', file: 'dist/index.mjs' }],
  ['sfumato', { version: '0.3.0', file: 'dist/sfumato.js' }]
]);

const BUNDLED = new Map([
  ['@kabelsalat/web', '0.4.1'],
  ['fraction.js', '5.3.4'],
  ['@tonaljs/tonal', '4.10.0'],
  ['chord-voicings', '0.0.1'],
  ['acorn', '8.19.0'],
  ['escodegen', '2.1.0'],
  ['estree-walker', '3.0.3'],
  ['nanostores', '1.5.5'],
  ['soundfont2-esm', '0.6.0']
]);

const SAMPLE_MAPS = new Map([
  ['tidal-drum-machines.json', 'https://raw.githubusercontent.com/felixroos/dough-samples/main/tidal-drum-machines.json'],
  ['piano.json', 'https://raw.githubusercontent.com/felixroos/dough-samples/main/piano.json'],
  ['Dirt-Samples.json', 'https://raw.githubusercontent.com/felixroos/dough-samples/main/Dirt-Samples.json'],
  ['vcsl.json', 'https://raw.githubusercontent.com/felixroos/dough-samples/main/vcsl.json'],
  ['mridangam.json', 'https://raw.githubusercontent.com/felixroos/dough-samples/main/mridangam.json'],
  ['uzu-drumkit.json', 'https://raw.githubusercontent.com/tidalcycles/uzu-drumkit/main/strudel.json'],
  ['tidal-drum-machines-alias.json', 'https://raw.githubusercontent.com/todepond/samples/main/tidal-drum-machines-alias.json']
]);

const IMPORT_STATEMENT = /^import\b[^;]*?\bfrom\s*(["'])([^"']+)\1/;
const IMPORT_BARE = /^import\s*(["'])([^"']+)\1/;
const EXPORT_STATEMENT = /^export\b[^;]*?\bfrom\s*(["'])([^"']+)\1/;

const libraryRoot = path.join(CACHE_ROOT, 'extensions', 'strudel', LIBRARY_ID);
const tempPrefix = path.join(CACHE_ROOT, 'extensions', 'strudel', '.build-');

let buildTask = null;
let state = { status: 'idle', error: '', files: 0 };

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function moduleKey(name) {
  const entry = MODULES.get(name);
  if (!entry) return null;
  return `${name}@${entry.version}/${entry.file}`;
}

function bundledKey(name) {
  const version = BUNDLED.get(name);
  return version ? `${name}@${version}/+esm` : null;
}

function sampleKey(name) {
  return `samples/${name}`;
}

function skipTrivia(text, index) {
  let cursor = index;
  while (cursor < text.length) {
    const char = text[cursor];
    if (/\s/.test(char) || char === ';') {
      cursor += 1;
      continue;
    }
    if (char === '/' && text[cursor + 1] === '/') {
      const newline = text.indexOf('\n', cursor);
      cursor = newline === -1 ? text.length : newline + 1;
      continue;
    }
    if (char === '/' && text[cursor + 1] === '*') {
      const close = text.indexOf('*/', cursor + 2);
      cursor = close === -1 ? text.length : close + 2;
      continue;
    }
    break;
  }
  return cursor;
}

function statementSpecifiers(text) {
  const specs = [];
  let cursor = 0;
  while (cursor < text.length) {
    cursor = skipTrivia(text, cursor);
    const rest = text.slice(cursor);
    const match = IMPORT_BARE.exec(rest) || IMPORT_STATEMENT.exec(rest) || EXPORT_STATEMENT.exec(rest);
    if (!match) break;
    const start = cursor + match[0].length - match[2].length - 1;
    specs.push({ spec: match[2], start, end: start + match[2].length });
    cursor += match[0].length;
  }
  return specs;
}

export function moduleSpecifiers(text) {
  return statementSpecifiers(String(text ?? '')).map(entry => entry.spec);
}

function resolveRelative(spec, fromKey) {
  if (spec.startsWith('/')) return spec.replace(/^\/npm\//, '');
  const url = new URL(spec, `${CDN}/${fromKey}`);
  return url.pathname.replace(/^\/npm\//, '');
}

export function resolveModuleKey(spec, fromKey = '') {
  if (!spec || spec.startsWith('http')) return null;
  if (spec.startsWith('.') || spec.startsWith('/')) return resolveRelative(spec, fromKey);
  return moduleKey(spec) ?? bundledKey(spec);
}

export function rewriteModuleImports(text, fromKey) {
  const source = String(text ?? '');
  const missing = new Set();
  const edits = [];
  const add = (spec, start, end) => {
    const key = resolveModuleKey(spec, fromKey);
    if (!key) {
      missing.add(spec);
      return;
    }
    edits.push({ start, end, value: `${LIBRARY_ROUTE}/${key}` });
  };

  for (const entry of statementSpecifiers(source)) add(entry.spec, entry.start, entry.end);
  edits.sort((a, b) => a.start - b.start);

  let out = '';
  let cursor = 0;
  for (const edit of edits) {
    out += source.slice(cursor, edit.start) + edit.value;
    cursor = edit.end;
  }
  out += source.slice(cursor);
  out = out.replaceAll('process.env.NODE_ENV', '"production"');
  return { out, missing };
}

export function patchModule(key, text) {
  if (key !== '@strudel/core@1.2.6/dist/index.mjs') return text;
  const lookaheadBefore = `      e,
      // duration of each cycle
      0.1,
      0.1,
      a,`;
  const lookaheadAfter = `      e,
      // duration of each cycle
      0.1,
      0.6,
      a,`;
  const latencyBefore = '    latency: i = 0.1,';
  const latencyAfter = '    latency: i = 0.5,';
  const loggerBefore = 'console.log(`%c${t}`, "background-color: black;color:white;border-radius:15px")';
  const loggerAfter = '(e === "error" || e === "warning" || !(e === "load-sample" || e === "loaded-sample" || e === "highlight" || /^\\[(?:cyclist|eval|superdough|sampler|wavetable|webaudio)\\]/i.test(String(t)) && !/error/i.test(String(t)))) && console.log(`%c${t}`, "background-color: black;color:white;border-radius:15px")';
  const statefulLog = 'console.log("stateful")';
  const lateQueryLog = 'console.log("skip query: too late")';
  if (![lookaheadBefore, latencyBefore, loggerBefore, statefulLog, lateQueryLog].every(target => text.includes(target))) {
    throw new Error(`Strudel library patch target was not found in ${key}`);
  }
  return text
    .replace(lookaheadBefore, lookaheadAfter)
    .replace(latencyBefore, latencyAfter)
    .replace(loggerBefore, loggerAfter)
    .replaceAll(statefulLog, 'void 0')
    .replaceAll(lateQueryLog, 'void 0');
}

async function fetchText(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    headers: { 'user-agent': 'LittleTavern' }
  });
  if (!response.ok) throw new Error(`Download failed with HTTP ${response.status}`);
  return response.text();
}

async function writeLibraryFile(root, key, content) {
  const target = path.join(root, key);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
}

async function downloadModules(root) {
  const files = new Set();
  const queue = [...MODULES.keys()].map(moduleKey);
  const seen = new Set();
  let cursor = 0;

  const worker = async () => {
    while (cursor < queue.length) {
      const key = queue[cursor];
      cursor += 1;
      if (seen.has(key)) continue;
      seen.add(key);
      const text = await fetchText(`${CDN}/${key}`);
      const { out, missing } = rewriteModuleImports(text, key);
      if (missing.size) {
        throw new Error(`Unmapped imports in ${key}: ${[...missing].join(', ')}`);
      }
      await writeLibraryFile(root, key, patchModule(key, out));
      files.add(key);
      for (const spec of moduleSpecifiers(text)) {
        const dependency = resolveModuleKey(spec, key);
        if (dependency && !seen.has(dependency)) queue.push(dependency);
      }
    }
  };

  await Promise.all(Array.from({ length: DOWNLOAD_WORKERS }, () => worker()));
  return [...files];
}

async function downloadSampleMaps(root) {
  return Promise.all([...SAMPLE_MAPS].map(async ([name, url]) => {
    const text = await fetchText(url);
    const key = sampleKey(name);
    await writeLibraryFile(root, key, text);
    return key;
  }));
}

async function readMeta() {
  try {
    const raw = await fs.readFile(path.join(libraryRoot, 'meta.json'), 'utf8');
    const meta = JSON.parse(raw);
    if (meta?.version !== LIBRARY_ID || !Array.isArray(meta.files)) return null;
    return meta;
  } catch {
    return null;
  }
}

async function refreshState() {
  const meta = await readMeta();
  if (meta) {
    state = { status: 'ready', error: '', files: meta.files.length };
    return state;
  }
  if (state.status === 'ready') state = { status: 'idle', error: '', files: 0 };
  return state;
}

async function clearStaleBuilds() {
  const parent = path.dirname(libraryRoot);
  let entries;
  try {
    entries = await fs.readdir(parent, { withFileTypes: true });
  } catch {
    return;
  }
  await Promise.all(entries
    .filter(entry => entry.isDirectory() && entry.name.startsWith('.build-'))
    .map(entry => fs.rm(path.join(parent, entry.name), { recursive: true, force: true })));
}

async function buildLibrary() {
  const temp = `${tempPrefix}${randomUUID()}`;
  state = { status: 'building', error: '', files: 0 };
  try {
    await clearStaleBuilds();
    await fs.mkdir(temp, { recursive: true });
    const [modules, samples] = await Promise.all([downloadModules(temp), downloadSampleMaps(temp)]);
    const files = [...modules, ...samples].sort();
    await fs.writeFile(path.join(temp, 'meta.json'), `${JSON.stringify({ version: LIBRARY_ID, files }, null, 2)}\n`);
    await fs.rm(libraryRoot, { recursive: true, force: true });
    await fs.mkdir(path.dirname(libraryRoot), { recursive: true });
    await fs.rename(temp, libraryRoot);
    state = { status: 'ready', error: '', files: files.length };
    console.log(`Strudel library ${STRUDEL_VERSION} ready with ${files.length} files`);
  } catch (error) {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    state = { status: 'error', error: error.message, files: 0 };
    throw error;
  }
}

export function warmStrudelLibrary() {
  if (buildTask) return buildTask;
  if (assetDownloadsDisabled()) {
    state = { status: 'disabled', error: '', files: 0 };
    return Promise.resolve(state);
  }
  buildTask = (async () => {
    const meta = await readMeta();
    if (meta) {
      state = { status: 'ready', error: '', files: meta.files.length };
      return state;
    }
    try {
      return await buildLibrary();
    } catch (error) {
      console.error(`Strudel library download failed: ${error.message}`);
      return state;
    } finally {
      buildTask = null;
    }
  })();
  return buildTask;
}

export async function strudelLibraryStatus() {
  if (state.status === 'idle') await refreshState();
  return {
    status: state.status,
    version: STRUDEL_VERSION,
    files: state.files,
    error: state.error
  };
}

function libraryKey(value) {
  const key = String(value ?? '').replace(/^\/+/, '');
  if (!key || key.includes('\\') || key.split('/').some(part => part === '..' || part === '.')) {
    throw httpError(404, 'Not found');
  }
  return key;
}

function contentType(key) {
  if (key.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'text/javascript; charset=utf-8';
}

export async function readStrudelLibraryFile(value) {
  const key = libraryKey(value);
  if (assetDownloadsDisabled()) throw httpError(503, 'Strudel library downloads are disabled');
  let meta = await readMeta();
  if (!meta) {
    await warmStrudelLibrary();
    meta = await readMeta();
  }
  if (!meta) throw httpError(503, state.error || 'The Strudel library is not available');
  if (!meta.files.includes(key)) throw httpError(404, 'Not found');
  const data = await fs.readFile(path.join(libraryRoot, key));
  return { data, contentType: contentType(key) };
}
