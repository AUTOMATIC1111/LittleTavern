import { isPlainObject } from './objects.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureExtensionAsset, normalizeAssetDeclarations } from './asset-cache.js';
import { normalizeFontDeclarations } from './fonts.js';
import { normalizeLlmRequestTypes } from '../public/llm-request-types.js';
import { extensionShortcutCommands, normalizeShortcutDeclarations } from '../public/shortcuts.js';
import { normalizeShortLabel } from '../public/tab-label.js';
import { loadSettings, updateSettings } from './settings.js';

export const EXTENSIONS_ROOT = fileURLToPath(new URL('../extensions/', import.meta.url));
const MANIFEST_CACHE_MS = 1000;
const TAB_PLACEMENTS = new Set(['main', 'left', 'right']);
const TAB_ID = /^[a-z0-9][a-z0-9.-]{0,99}$/;
const IDENTIFIER = /^[a-zA-Z][a-zA-Z0-9]*$/;
const RESERVED_TABS = {
  main: new Set(['chat', 'character', 'connections', 'context-builder', 'extensions', 'settings', 'templates', 'temporary', 'tools']),
  left: new Set(['chats', 'quick']),
  right: new Set()
};
const PUBLIC_TOP_DENIED = new Set(['captures', 'tests', 'books']);
const RESERVED_CHARACTER_EXPORT_FORMATS = new Set(['png', 'json']);
const PUBLIC_FILE_DENIED = new Set([
  'server.js',
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb'
]);
const IMPLICIT_PUBLIC_FILES = new Set(['client.js', 'style.css']);
let manifestCache = null;
let manifestCacheAt = 0;
let manifestCacheKey = '';
const characterExportConflicts = new Set();

export function isExtensionId(value) {
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(value);
}

const CHARACTER_IMPORT_EXTENSION = /^\.[a-z0-9][a-z0-9.+-]*$/i;

export function normalizeCharacterImportDeclarations(value) {
  if (!Array.isArray(value)) return [];
  const declarations = [];
  const seen = new Set();
  for (const entry of value) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string' || !isExtensionId(entry.id.trim())) continue;
    const id = entry.id.trim();
    if (seen.has(id)) continue;
    const extensions = Array.isArray(entry.extensions)
      ? [...new Set(entry.extensions
        .map(item => String(item ?? '').trim().toLowerCase())
        .filter(item => CHARACTER_IMPORT_EXTENSION.test(item)))]
      : [];
    const mimeTypes = Array.isArray(entry.mimeTypes)
      ? [...new Set(entry.mimeTypes
        .map(item => String(item ?? '').trim().toLowerCase())
        .filter(Boolean))]
      : [];
    const declaration = { id, extensions, mimeTypes };
    if (Number.isFinite(entry.order)) declaration.order = entry.order;
    declarations.push(declaration);
    seen.add(id);
  }
  return declarations;
}

export function normalizeCharacterExportDeclarations(value) {
  if (!Array.isArray(value)) return [];
  const declarations = [];
  const seen = new Set();
  for (const entry of value) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string' || !isExtensionId(entry.id.trim())) continue;
    const id = entry.id.trim();
    if (seen.has(id) || RESERVED_CHARACTER_EXPORT_FORMATS.has(id)) continue;
    const label = typeof entry.label === 'string' && entry.label.trim()
      ? entry.label.trim().slice(0, 32)
      : id.toUpperCase();
    const title = typeof entry.title === 'string' && entry.title.trim()
      ? entry.title.trim().slice(0, 120)
      : `Export as ${label}`;
    const declaration = { id, label, title };
    if (Number.isFinite(entry.order)) declaration.order = entry.order;
    declarations.push(declaration);
    seen.add(id);
  }
  return declarations;
}

export function normalizeTabDeclarations(value) {
  if (!Array.isArray(value)) return [];

  const tabs = [];
  const seen = new Set();

  for (const entry of value) {
    if (!isPlainObject(entry)) continue;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const label = typeof entry.label === 'string' ? entry.label.trim() : '';
    const exportName = typeof entry.exportName === 'string' && IDENTIFIER.test(entry.exportName) ? entry.exportName : '';
    const place = entry.place === undefined ? 'main' : entry.place;
    if (!TAB_PLACEMENTS.has(place)) continue;
    if (!id || !label || !exportName || !TAB_ID.test(id) || seen.has(id) || RESERVED_TABS[place].has(id)) continue;

    const tab = { id, place, label, exportName };
    const shortLabel = normalizeShortLabel(entry.shortLabel);
    if (shortLabel) tab.shortLabel = shortLabel;
    if (typeof entry.icon === 'string' && entry.icon.trim()) tab.icon = entry.icon.trim();
    if (Number.isFinite(entry.order)) tab.order = entry.order;

    if (typeof entry.when === 'string' && IDENTIFIER.test(entry.when)) {
      tab.when = entry.when;
    } else if (isPlainObject(entry.when) && typeof entry.when.option === 'string' && entry.when.option.trim()) {
      tab.when = { option: entry.when.option.trim() };
      if (typeof entry.when.default === 'boolean') tab.when.default = entry.when.default;
    }

    tabs.push(tab);
    seen.add(id);
  }

  return tabs;
}

function isDeniedPublicSegment(segment) {
  return !segment
    || segment === '.'
    || segment === '..'
    || segment.startsWith('.')
    || segment.includes('\\')
    || segment.includes('/');
}

// Runtime captures, dependencies, dotfiles, manifests, and server modules stay private even if a manifest declares them.
export function isDeniedExtensionPublicPath(segments) {
  if (!Array.isArray(segments) || !segments.length) return true;
  if (segments.some(isDeniedPublicSegment)) return true;
  if (segments.some(segment => segment.toLowerCase() === 'node_modules')) return true;
  if (PUBLIC_TOP_DENIED.has(segments[0].toLowerCase())) return true;
  return PUBLIC_FILE_DENIED.has(segments[segments.length - 1].toLowerCase());
}

export function normalizePublicDeclarations(value) {
  if (!Array.isArray(value)) return [];

  const paths = [];
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim().replace(/\\/g, '/').replace(/\/+$/g, '');
    if (!trimmed || trimmed.startsWith('/')) continue;
    const segments = trimmed.split('/');
    if (isDeniedExtensionPublicPath(segments)) continue;
    const normalized = segments.join('/');
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    paths.push(normalized);
  }
  return paths;
}

export function isExtensionPublicPath(manifest, relative) {
  if (!manifest || typeof relative !== 'string' || !relative) return false;
  const segments = relative.split('/');
  if (isDeniedExtensionPublicPath(segments)) return false;
  if (segments.length === 1 && IMPLICIT_PUBLIC_FILES.has(segments[0])) return true;
  const declared = Array.isArray(manifest.publicPaths) ? manifest.publicPaths : [];
  return declared.some(entry => relative === entry || relative.startsWith(`${entry}/`));
}

async function fileExists(file) {
  try {
    const stats = await fs.stat(file);
    return stats.isFile();
  } catch {
    return false;
  }
}

function extensionRoots() {
  const configured = typeof process.env.TAVERN_EXTENSION_DIRS === 'string' ? process.env.TAVERN_EXTENSION_DIRS : '';
  // Repository root stays first, so duplicate ids from extra roots resolve to the repository extension.
  const roots = [EXTENSIONS_ROOT];
  for (const entry of configured.split(path.delimiter)) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const resolved = path.resolve(trimmed);
    if (!roots.includes(resolved)) roots.push(resolved);
  }
  return roots;
}

export function listExtensionRoots() {
  return extensionRoots().map(root => path.resolve(root));
}

async function readManifest(rootBase, directory) {
  const id = directory.split('/').pop();
  if (!isExtensionId(id)) return null;

  const root = path.join(rootBase, directory);
  const file = path.join(root, 'manifest.json');
  const [raw, entries] = await Promise.all([
    fs.readFile(file, 'utf8'),
    fs.readdir(root, { withFileTypes: true })
  ]);
  const manifest = JSON.parse(raw);

  if (!isPlainObject(manifest)) return null;

  const files = new Set(entries.filter(entry => entry.isFile() || entry.isSymbolicLink()).map(entry => entry.name));
  return {
    id,
    name: typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : id,
    version: typeof manifest.version === 'string' ? manifest.version : '0.0.0',
    description: typeof manifest.description === 'string' ? manifest.description : '',
    // Store the absolute root beside the relative directory so modules and assets resolve correctly for extensions loaded from extra roots.
    root: rootBase,
    directory,
    assets: normalizeAssetDeclarations(manifest.assets),
    fonts: normalizeFontDeclarations(manifest.fonts),
    llmRequestTypes: normalizeLlmRequestTypes(manifest.llmRequestTypes),
    shortcuts: normalizeShortcutDeclarations(manifest.shortcuts),
    tabs: normalizeTabDeclarations(manifest.tabs),
    characterImports: normalizeCharacterImportDeclarations(manifest.characterImports),
    characterExports: normalizeCharacterExportDeclarations(manifest.characterExports),
    publicPaths: normalizePublicDeclarations(manifest.public),
    enabledByDefault: manifest.enabledByDefault !== false,
    enabledForNewUsers: typeof manifest.enabledForNewUsers === 'boolean' ? manifest.enabledForNewUsers : null,
    hidden: manifest.hidden === true,
    hasClient: files.has('client.js'),
    hasBackend: files.has('backend.js'),
    hasImagegen: files.has('imagegen.js'),
    hasServer: files.has('server.js')
  };
}

export async function listExtensionManifests() {
  const now = Date.now();
  const roots = extensionRoots();
  // Include the resolved roots in the cache key so changing TAVERN_EXTENSION_DIRS invalidates the manifest cache immediately.
  const rootsKey = roots.join('\0');
  if (manifestCache && manifestCacheKey === rootsKey && now - manifestCacheAt < MANIFEST_CACHE_MS) return manifestCache;

  const scanRoot = async rootBase => {
    const directories = [];
    const scan = async relative => {
      let entries;
      try {
        entries = await fs.readdir(path.join(rootBase, relative), { withFileTypes: true });
      } catch {
        return;
      }
      await Promise.all(entries.map(async entry => {
        if (!entry.isDirectory() || entry.name.startsWith('.')) return;
        const child = relative ? `${relative}/${entry.name}` : entry.name;
        if (await fileExists(path.join(rootBase, child, 'manifest.json'))) {
          directories.push(child);
        } else {
          await scan(child);
        }
      }));
    };
    await scan('');
    directories.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
    return directories;
  };

  const located = [];
  for (const rootBase of roots) {
    const directories = await scanRoot(rootBase);
    for (const directory of directories) located.push({ rootBase, directory });
  }

  const manifests = [];
  const seen = new Set();
  const loaded = await Promise.all(located.map(async ({ rootBase, directory }) => {
    try {
      return await readManifest(rootBase, directory);
    } catch {
      return null;
    }
  }));
  for (const manifest of loaded) {
    if (!manifest || seen.has(manifest.id)) continue;
    manifests.push(manifest);
    seen.add(manifest.id);
  }

  manifestCache = manifests.sort((a, b) => a.name.localeCompare(b.name));
  manifestCacheAt = now;
  manifestCacheKey = rootsKey;
  return manifestCache;
}

export function isExtensionEnabled(manifest, settings) {
  const configured = isPlainObject(settings.extensions) ? settings.extensions : {};
  return typeof configured[manifest.id] === 'boolean'
    ? configured[manifest.id]
    : manifest.enabledByDefault;
}

function characterExportOrder(entry) {
  return Number.isFinite(entry.declaration.order) ? entry.declaration.order : 0;
}

function warnShadowedCharacterExport(owner, shadowed) {
  const key = `${shadowed.declaration.id}:${shadowed.manifest.id}:${owner.manifest.id}`;
  if (characterExportConflicts.has(key)) return;
  characterExportConflicts.add(key);
  console.warn(`Extension ${shadowed.manifest.id} export format ${shadowed.declaration.id} is shadowed by ${owner.manifest.id}`);
}

export function characterExportOwners(manifests, settings) {
  const entries = [];
  for (const manifest of manifests) {
    if (manifest.hidden || !manifest.hasServer) continue;
    if (!isExtensionEnabled(manifest, settings)) continue;
    for (const declaration of manifest.characterExports) entries.push({ manifest, declaration });
  }
  entries.sort((left, right) => (
    characterExportOrder(left) - characterExportOrder(right)
    || left.manifest.id.localeCompare(right.manifest.id)
  ));
  const owners = new Map();
  for (const entry of entries) {
    const existing = owners.get(entry.declaration.id);
    if (existing) {
      warnShadowedCharacterExport(existing, entry);
      continue;
    }
    owners.set(entry.declaration.id, entry);
  }
  return owners;
}

export async function ensureExtensionAssetById(id, name, options = {}) {
  const manifests = await listExtensionManifests();
  const manifest = manifests.find(item => item.id === id);
  const declaration = manifest?.assets?.[name];
  if (!declaration) throw new Error(`Unknown extension asset: ${id}/${name}`);
  return ensureExtensionAsset(id, name, declaration, options);
}

export async function newUserExtensionDefaults() {
  const manifests = await listExtensionManifests();
  const defaults = {};
  for (const manifest of manifests) {
    if (typeof manifest.enabledForNewUsers === 'boolean') defaults[manifest.id] = manifest.enabledForNewUsers;
  }
  return defaults;
}

export async function listEnabledManifests(user, flag) {
  const manifests = await listExtensionManifests();
  const settings = await loadSettings(user);
  return manifests.filter(manifest => manifest[flag] && isExtensionEnabled(manifest, settings));
}

export async function importExtensionModule(manifest, fileName, stats = null) {
  const file = path.join(manifest.root, manifest.directory, fileName);
  const fileStats = stats ?? await fs.stat(file);
  const module = await import(`${pathToFileURL(file).href}?v=${fileStats.mtimeMs}`);
  return { module, mtimeMs: fileStats.mtimeMs };
}

function publicExtension(manifest, settings, exportOwners) {
  const enabled = isExtensionEnabled(manifest, settings);

  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    clientUrl: manifest.hasClient ? `/extensions/${encodeURIComponent(manifest.id)}/client.js` : null,
    llmRequestTypes: manifest.llmRequestTypes,
    shortcuts: manifest.shortcuts,
    tabs: manifest.tabs,
    characterImports: manifest.characterImports,
    characterExports: manifest.characterExports.filter(declaration => exportOwners.get(declaration.id)?.manifest.id === manifest.id),
    enabled
  };
}

export async function listExtensions(user) {
  const [manifests, settings] = await Promise.all([listExtensionManifests(), loadSettings(user)]);
  const store = isPlainObject(settings.extensionData) ? settings.extensionData : {};
  const exportOwners = characterExportOwners(manifests, settings);
  return manifests
    // Hidden manifests stay out of /api/extensions so their client modules never load.
    .filter(manifest => !manifest.hidden)
    .map(manifest => {
      const extension = publicExtension(manifest, settings, exportOwners);
      if (extension.enabled) extension.data = isPlainObject(store[manifest.id]) ? store[manifest.id] : {};
      return extension;
    });
}

export async function setExtensionsEnabled(user, updates) {
  if (!isPlainObject(updates)) throw new Error('extensions must be an object');
  const manifests = await listExtensionManifests();
  const known = new Set(manifests.map(manifest => manifest.id));

  const saved = await updateSettings(user, settings => {
    if (!isPlainObject(settings.extensions)) settings.extensions = {};

    for (const [id, enabled] of Object.entries(updates)) {
      if (!known.has(id)) throw new Error('Unknown extension');
      if (typeof enabled !== 'boolean') throw new Error('enabled must be a boolean');
      settings.extensions[id] = enabled;
    }
  });

  const exportOwners = characterExportOwners(manifests, saved);
  return manifests.map(manifest => publicExtension(manifest, saved, exportOwners));
}

export async function setExtensionEnabled(user, id, enabled) {
  return setExtensionsEnabled(user, { [id]: enabled });
}

export async function loadExtensionData(user, id) {
  if (!isExtensionId(id)) throw new Error('Invalid extension id');
  const settings = await loadSettings(user);
  const store = isPlainObject(settings.extensionData) ? settings.extensionData : {};
  return isPlainObject(store[id]) ? store[id] : {};
}

export async function saveExtensionData(user, id, data) {
  if (!isExtensionId(id)) throw new Error('Invalid extension id');
  if (!isPlainObject(data)) throw new Error('Extension data must be an object');
  const manifests = await listExtensionManifests();
  if (!manifests.some(manifest => manifest.id === id)) throw new Error('Unknown extension');
  await updateSettings(user, settings => {
    if (!isPlainObject(settings.extensionData)) settings.extensionData = {};
    settings.extensionData[id] = data;
  });
  return data;
}

const STYLE_CACHE_LIMIT = 16;
const styleCache = new Map();

async function styleFileStats(target) {
  try {
    return await fs.stat(target);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function listFontDeclarations() {
  const manifests = await listExtensionManifests();
  const fonts = [];
  for (const manifest of manifests) {
    for (const font of manifest.fonts) fonts.push({ ...font, extensionId: manifest.id });
  }
  return fonts;
}

export async function listExtensionShortcutCommands() {
  return extensionShortcutCommands(await listExtensionManifests());
}

export async function readExtensionStyles(user = null) {
  const manifests = await listExtensionManifests();
  const settings = user ? await loadSettings(user) : {};
  const entries = await Promise.all(manifests
    .filter(manifest => isExtensionEnabled(manifest, settings))
    .map(async manifest => {
      const target = path.join(manifest.root, manifest.directory, 'style.css');
      return {
        manifest,
        target,
        source: `extensions/${manifest.directory}/style.css`,
        stats: await styleFileStats(target)
      };
    }));
  const key = user?.handle || '';
  const signature = entries
    .map(({ manifest, stats }) => `${manifest.id}:${stats ? `${stats.mtimeMs}:${stats.size}` : 'missing'}`)
    .join('|');
  const cached = styleCache.get(key);
  if (cached?.signature === signature) return cached.styles;

  const contents = await Promise.all(entries.map(async ({ target, stats }) => {
    if (!stats) return null;
    try {
      return await fs.readFile(target, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }));
  const styles = entries
    .map(({ manifest, source }, index) => {
      const content = contents[index];
      if (typeof content !== 'string' || !content.trim()) return null;
      return { id: manifest.id, source, content };
    })
    .filter(Boolean);

  if (styleCache.size >= STYLE_CACHE_LIMIT && !styleCache.has(key)) {
    styleCache.delete(styleCache.keys().next().value);
  }
  styleCache.set(key, { signature, styles });
  return styles;
}
