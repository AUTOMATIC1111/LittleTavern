import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries, readZipEntry } from '../../lib/zip.js';

export const ARTIFACT_SOURCE_ROOT = fileURLToPath(new URL('./objects/', import.meta.url));

const SKIN_MARKER = /^\/\*\s*\.([A-Za-z0-9][A-Za-z0-9-]*)\s*:\s*([a-z0-9][a-z0-9-]*)\s*(?:;\s*(.*?))?\s*\*\/\s*$/;
const OBJECT_DEFINITION = /^\/\*\s*object\s*:\s*([a-z0-9][a-z0-9-]*)\s*(?:;\s*(.*?))?\s*\*\/\s*$/i;
const TAG_SYNONYMS = /^\/\*\s*tag\s+synonyms\s*:\s*(.*?)\s*\*\/\s*$/i;
const MALFORMED_MARKER = /^\/\*\s*\.[A-Za-z0-9-]+\s*:\s*[^*]+\*\/\s*$/;
const ANIMATION_KEYWORDS = new Set([
  'none',
  'infinite',
  'normal',
  'reverse',
  'alternate',
  'alternate-reverse',
  'forwards',
  'backwards',
  'both',
  'running',
  'paused',
  'linear',
  'ease',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'step-start',
  'step-end'
]);

function readSourceOptions(value) {
  if (typeof value === 'string') return { root: value, archive: null };
  if (!value || typeof value !== 'object') return { root: ARTIFACT_SOURCE_ROOT, archive: null };
  return {
    root: typeof value.root === 'string' && value.root ? value.root : ARTIFACT_SOURCE_ROOT,
    archive: typeof value.archive === 'string' && value.archive ? value.archive : null
  };
}

async function listArchiveFiles(archive, label, warnings) {
  let archiveEntries;
  try {
    archiveEntries = await readZipEntries(archive);
  } catch (error) {
    warnings?.push(`${label}: ${error.message}`);
    return [];
  }
  const files = [];
  for (const entry of archiveEntries) {
    const entryPath = entry.name.replace(/\\/g, '/');
    if (!entryPath.endsWith('.txt')) continue;
    files.push({
      kind: 'zip',
      archive,
      entry,
      label: `${label}/${entryPath}`
    });
  }
  return files;
}

async function listSourceFiles(root, warnings = null, archive = null) {
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    entries = [];
  }

  const archiveFiles = archive
    ? await listArchiveFiles(archive, path.basename(archive), warnings)
    : [];
  archiveFiles.sort((left, right) => left.label.localeCompare(right.label));
  const files = [];
  const scan = async (directory, prefix, directoryEntries) => {
    for (const entry of directoryEntries) {
      const target = path.join(directory, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        let children;
        try {
          children = await fs.readdir(target, { withFileTypes: true });
        } catch {
          continue;
        }
        await scan(target, relative, children);
      } else if (entry.isFile() && entry.name.endsWith('.txt')) {
        files.push({ kind: 'file', path: target, label: relative });
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.zip')) {
        files.push(...await listArchiveFiles(target, relative, warnings));
      }
    }
  };
  await scan(root, '', entries);
  files.sort((left, right) => left.label.localeCompare(right.label));
  return [...archiveFiles, ...files];
}

function tagList(value) {
  return String(value ?? '')
    .split(',')
    .map(tag => tag.trim())
    .filter(Boolean);
}

function normalizedTag(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseObjectFields(value, id, warn) {
  const object = { id, family: 'object', desc: '', aliases: [], fallback: false };
  if (!value) return object;

  for (const field of value.split(/;\s*(?=[A-Za-z_][A-Za-z0-9_-]*\s*=)/)) {
    const equals = field.indexOf('=');
    if (equals === -1) {
      warn(`object ${id}: ignored field ${JSON.stringify(field.trim())}`);
      continue;
    }
    const key = field.slice(0, equals).trim().toLowerCase();
    const text = field.slice(equals + 1).trim();
    if (!text) continue;
    if (key === 'family') object.family = text;
    else if (key === 'desc') object.desc = text;
    else if (key === 'alias') object.aliases.push(...tagList(text));
    else if (key === 'fallback') object.fallback = text === '1' || text.toLowerCase() === 'true';
    else warn(`object ${id}: unknown field ${key}`);
  }
  return object;
}

function cssProblem(css) {
  let depth = 0;
  let quote = '';
  let comment = false;

  for (let index = 0; index < css.length; index += 1) {
    const current = css[index];
    const next = css[index + 1];
    if (comment) {
      if (current === '*' && next === '/') {
        comment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (current === '\\') {
        index += 1;
        continue;
      }
      if (current === quote) quote = '';
      continue;
    }
    if (current === '/' && next === '*') {
      comment = true;
      index += 1;
      continue;
    }
    if (current === '"' || current === "'") {
      quote = current;
      continue;
    }
    if (current === '{') {
      depth += 1;
      continue;
    }
    if (current === '}') {
      depth -= 1;
      if (depth < 0) return 'unbalanced braces';
    }
  }

  if (comment) return 'unclosed comment';
  if (quote) return 'unclosed string';
  if (depth !== 0) return 'unbalanced braces';
  return '';
}

function ownSelector(className) {
  return new RegExp(`\\.artifact\\.${className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9-])`);
}

function animationNames(css) {
  const names = new Set();
  for (const match of css.matchAll(/@keyframes\s+([A-Za-z0-9_-]+)/g)) names.add(match[1]);
  return names;
}

function animationBlocks(css) {
  const blocks = new Map();
  for (const match of css.matchAll(/@keyframes\s+([A-Za-z0-9_-]+)\s*\{/g)) {
    const open = match.index + match[0].length - 1;
    let depth = 1;
    let quote = '';
    let comment = false;
    let index = open + 1;
    for (; index < css.length && depth > 0; index += 1) {
      const current = css[index];
      const next = css[index + 1];
      if (comment) {
        if (current === '*' && next === '/') {
          comment = false;
          index += 1;
        }
        continue;
      }
      if (quote) {
        if (current === '\\') {
          index += 1;
          continue;
        }
        if (current === quote) quote = '';
        continue;
      }
      if (current === '/' && next === '*') {
        comment = true;
        index += 1;
        continue;
      }
      if (current === '"' || current === "'") {
        quote = current;
        continue;
      }
      if (current === '{') depth += 1;
      else if (current === '}') depth -= 1;
    }
    if (!blocks.has(match[1])) blocks.set(match[1], []);
    blocks.get(match[1]).push(css.slice(open, index).replace(/\s+/g, ' ').trim());
  }
  return blocks;
}

function animationTokens(css) {
  const tokens = new Set();
  for (const match of css.matchAll(/animation(?:-name)?\s*:\s*([^;}]+)/g)) {
    for (const token of match[1].split(/[\s,]+/)) {
      const value = token.trim().replace(/^["']|["']$/g, '');
      if (!value) continue;
      if (/^[\d.]+m?s$/.test(value)) continue;
      if (/[^A-Za-z0-9_-]/.test(value)) continue;
      tokens.add(value);
    }
  }
  return tokens;
}

function parseSource(text, file, entries, objects, tagSynonyms, warnings) {
  const lines = text.split(/\r?\n/);
  let current = null;

  const finish = () => {
    if (!current) return;
    entries.push({ ...current, css: current.lines.join('\n').trim() });
    current = null;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const marker = line.match(SKIN_MARKER);
    if (marker) {
      finish();
      current = {
        className: marker[1],
        type: marker[2],
        tags: tagList(marker[3]),
        file,
        line: index + 1,
        lines: []
      };
      continue;
    }

    const definition = line.match(OBJECT_DEFINITION);
    if (definition) {
      finish();
      const id = definition[1];
      const object = parseObjectFields(definition[2], id, message => {
        warnings.push(`${file}:${index + 1}: ${message}`);
      });
      objects.set(id, object);
      continue;
    }

    const synonyms = line.match(TAG_SYNONYMS);
    if (synonyms) {
      finish();
      const tags = tagList(synonyms[1]).map(normalizedTag).filter(Boolean);
      if (tags.length < 2) {
        warnings.push(`${file}:${index + 1}: tag synonyms need a key and at least one synonym, ignored`);
      } else {
        tagSynonyms[tags[0]] = [...new Set([...(tagSynonyms[tags[0]] || []), ...tags.slice(1)])];
      }
      continue;
    }

    if (MALFORMED_MARKER.test(line)) {
      warnings.push(`${file}:${index + 1}: malformed skin marker, kept as CSS`);
    }

    if (current) {
      current.lines.push(line);
    }
  }

  finish();
}

function validateEntries(entries, warnings) {
  const valid = [];
  for (const entry of entries) {
    const problems = [];
    const problem = cssProblem(entry.css);
    if (problem) problems.push(problem);
    if (!entry.css) problems.push('empty CSS block');
    if (entry.css && !ownSelector(entry.className).test(entry.css)) {
      problems.push(`no rule for .artifact.${entry.className}`);
    }
    if (problems.length > 0) {
      for (const message of problems) {
        warnings.push(`${entry.file}:${entry.line}: ${entry.className}: ${message}, entry skipped`);
      }
      continue;
    }
    valid.push(entry);
  }
  return valid;
}

function keyframeMap(entries) {
  const keyframes = new Map();
  for (const entry of entries) {
    for (const [name, bodies] of animationBlocks(entry.css)) {
      if (!keyframes.has(name)) keyframes.set(name, new Map());
      const owners = keyframes.get(name);
      for (const body of bodies) {
        if (!owners.has(body)) owners.set(body, new Set());
        owners.get(body).add(entry.className);
      }
    }
  }
  return keyframes;
}

function checkEntryReferences(entries, warnings) {
  const keyframes = keyframeMap(entries);
  for (const entry of entries) {
    const foreign = new Set();
    for (const match of entry.css.matchAll(/\.artifact\.([A-Za-z0-9-]+)/g)) {
      if (match[1] !== entry.className) foreign.add(match[1]);
    }
    for (const className of foreign) {
      warnings.push(`${entry.file}:${entry.line}: ${entry.className}: also styles .artifact.${className}`);
    }

    const own = animationNames(entry.css);
    for (const name of animationTokens(entry.css)) {
      if (keyframes.has(name)) {
        if (!own.has(name)) {
          warnings.push(`${entry.file}:${entry.line}: ${entry.className}: animation ${name} is defined by another entry`);
        }
        continue;
      }
      if (!ANIMATION_KEYWORDS.has(name) && /^[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+$/.test(name)) {
        warnings.push(`${entry.file}:${entry.line}: ${entry.className}: animation ${name} has no keyframes`);
      }
    }
  }
}

function checkKeyframeConflicts(entries, warnings) {
  const keyframes = keyframeMap(entries);
  for (const [name, bodies] of keyframes) {
    if (bodies.size > 1) {
      const owners = [...new Set([...bodies.values()].flatMap(set => [...set]))];
      warnings.push(`keyframe ${name} has conflicting definitions in ${owners.join(', ')}`);
    }
  }
}

function buildObjects(definitions, skins) {
  const types = new Set(skins.map(skin => skin.type));
  const objects = [];
  const seen = new Set();

  for (const object of definitions.values()) {
    if (!types.has(object.id) || seen.has(object.id)) continue;
    seen.add(object.id);
    objects.push(object);
  }

  for (const id of [...types].filter(type => !seen.has(type)).sort((left, right) => left.localeCompare(right))) {
    objects.push({ id, family: 'object', desc: '', aliases: [], fallback: false });
  }
  return objects;
}

export async function readArtifactLibrary(options = {}) {
  const { root, archive } = readSourceOptions(options);
  const warnings = [];
  const files = await listSourceFiles(root, warnings, archive);
  if (files.length === 0) {
    return { objects: [], skins: [], tagSynonyms: {}, warnings: [`no artifact sources under ${root}`] };
  }

  const entries = [];
  const definitions = new Map();
  const tagSynonyms = Object.create(null);
  for (const source of files) {
    let text;
    try {
      if (source.kind === 'zip') {
        text = (await readZipEntry(source.archive, source.entry)).toString('utf8');
      } else {
        text = await fs.readFile(source.path, 'utf8');
      }
    } catch (error) {
      warnings.push(`${source.label}: ${error.message}`);
      continue;
    }
    parseSource(text, source.label, entries, definitions, tagSynonyms, warnings);
  }

  const valid = validateEntries(entries, warnings);
  if (valid.length === 0) warnings.push(`no valid skins under ${root}`);

  const byClass = new Map();
  for (const entry of valid) byClass.set(entry.className, entry);
  const finalEntries = [...byClass.values()];
  checkEntryReferences(finalEntries, warnings);
  checkKeyframeConflicts(finalEntries, warnings);
  const skins = finalEntries
    .sort((left, right) => left.className.localeCompare(right.className))
    .map(entry => ({
      className: entry.className,
      type: entry.type,
      tags: entry.tags,
      css: entry.css
    }));

  return { objects: buildObjects(definitions, skins), skins, tagSynonyms, warnings };
}

let cache = null;

function collectTags(skins) {
  const tags = new Set();
  for (const skin of Array.isArray(skins) ? skins : []) {
    const value = skin?.tags;
    const list = Array.isArray(value) ? value : String(value ?? '').split(',');
    for (const tag of list) {
      const text = String(tag ?? '').trim();
      if (text) tags.add(text);
    }
  }
  return [...tags];
}

function viewEtag(json) {
  return `"${createHash('sha1').update(json).digest('hex').slice(0, 16)}"`;
}

export async function getArtifactCatalog(options = {}) {
  const source = readSourceOptions(options);
  const root = path.resolve(source.root);
  const archive = source.archive ? path.resolve(source.archive) : null;
  const files = await listSourceFiles(root, null, archive);
  const statsCache = new Map();
  const statsFor = target => {
    if (!statsCache.has(target)) {
      statsCache.set(target, fs.stat(target).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      }));
    }
    return statsCache.get(target);
  };
  const parts = [];
  for (const source of files) {
    const target = source.kind === 'zip' ? source.archive : source.path;
    const stats = await statsFor(target);
    if (stats) parts.push(`${source.label}:${stats.mtimeMs}:${stats.size}`);
  }
  const signature = parts.join('|');

  if (cache && cache.root === root && cache.archive === archive && cache.signature === signature) return cache;

  const library = await readArtifactLibrary({ root, archive });
  const json = JSON.stringify({ objects: library.objects, skins: library.skins, tagSynonyms: library.tagSynonyms });
  const summaryJson = JSON.stringify({
    objects: library.objects,
    tagSynonyms: library.tagSynonyms,
    tags: collectTags(library.skins)
  });
  const skinsJson = JSON.stringify({ skins: library.skins });
  for (const warning of library.warnings) console.warn(`[artifacts] ${warning}`);

  cache = {
    root,
    archive,
    signature,
    json,
    body: Buffer.from(json),
    etag: viewEtag(json),
    skins: library.skins.length,
    summaryJson,
    summaryBody: Buffer.from(summaryJson),
    summaryEtag: viewEtag(summaryJson),
    skinsJson,
    skinsBody: Buffer.from(skinsJson),
    skinsEtag: viewEtag(skinsJson)
  };
  return cache;
}
