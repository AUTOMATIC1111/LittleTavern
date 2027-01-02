import fs from 'node:fs/promises';
import path from 'node:path';
import { extractCharacterCard, parseJsonCharacterCard } from './card-import.js';
import { importCharacterCard, saveSvgAvatar } from './characters.js';
import { updateCharacterSettings } from './character-settings.js';
import { ensureExtensionAssetById, listExtensionManifests } from './extensions.js';
import { isPlainObject } from './objects.js';
import { charactersRoot, sanitizeSegment } from './paths.js';
import { readZipEntries, readZipEntry } from './zip.js';

const ONBOARDING_EXTENSION = 'onboarding';
const TUTORIAL_WISP_EXTENSION = 'tutorial-wisp';
const SERAPHINA_ASSET = 'seraphina.zip';
const SERAPHINA_CARD = 'Seraphina.png';
const TUTORIAL_WISP_CARD = 'tutorial-wisp.json';
const TUTORIAL_WISP_AVATAR = 'wisp.svg';
const WISP_UI_TOOL_OVERRIDE_KEY = 'group:ui';

async function applyWispToolOverrides(user, characterId) {
  await updateCharacterSettings(user, characterId, settings => {
    const tools = isPlainObject(settings.tools) ? { ...settings.tools } : {};
    const overrides = isPlainObject(tools.overrides) ? { ...tools.overrides } : {};
    if (!Object.hasOwn(overrides, WISP_UI_TOOL_OVERRIDE_KEY)) overrides[WISP_UI_TOOL_OVERRIDE_KEY] = true;
    settings.tools = { ...tools, overrides };
  });
}

export async function loadSeraphinaCard(options = {}) {
  const archive = options.archive || await ensureExtensionAssetById(ONBOARDING_EXTENSION, SERAPHINA_ASSET, options);
  const entries = await readZipEntries(archive);
  const entry = entries.find(item => item.name === SERAPHINA_CARD)
    || entries.find(item => item.name.toLowerCase().endsWith('.png'));
  if (!entry) throw new Error('Seraphina card was not found in the asset archive');
  const data = await readZipEntry(archive, entry);
  extractCharacterCard(data);
  return { data, filename: entry.name };
}

export async function addSeraphinaCard(user, options = {}) {
  return importCharacterCard(user, await loadSeraphinaCard(options));
}

async function extensionCardPath(extensionId, label, filename) {
  const manifests = await listExtensionManifests();
  const manifest = manifests.find(item => item.id === extensionId);
  if (!manifest) throw new Error(`${label} extension was not found`);
  return path.join(manifest.root, manifest.directory, filename);
}

export async function loadTutorialWispCard(options = {}) {
  const file = options.card || await extensionCardPath(TUTORIAL_WISP_EXTENSION, 'Tutorial Wisp', TUTORIAL_WISP_CARD);
  const data = await fs.readFile(file);
  parseJsonCharacterCard(data.toString('utf8'));
  return { data, filename: 'Wisp.json' };
}

export async function loadTutorialWispAvatar(options = {}) {
  const file = options.avatar || await extensionCardPath(TUTORIAL_WISP_EXTENSION, 'Tutorial Wisp', TUTORIAL_WISP_AVATAR);
  return fs.readFile(file);
}

export async function addTutorialWispCard(user, options = {}) {
  const card = options.preloadedCard || await loadTutorialWispCard(options);
  const avatar = options.preloadedAvatar !== undefined ? options.preloadedAvatar : await loadTutorialWispAvatar(options);
  const imported = await importCharacterCard(user, card);
  await applyWispToolOverrides(user, imported.id);
  // New profiles import this after Seraphina; nudge equal timestamps so Wisp sorts first under Updated newest.
  if (Number.isFinite(options.updatedAfter)) {
    const cardFile = path.join(charactersRoot(user), sanitizeSegment(imported.id, 'Character id'), 'card.json');
    const stats = await fs.stat(cardFile).catch(() => null);
    if (stats && stats.mtimeMs <= options.updatedAfter) {
      const stamp = new Date(options.updatedAfter + 1);
      await fs.utimes(cardFile, stamp, stamp);
    }
  }
  if (!avatar) return imported;
  const savedAvatar = await saveSvgAvatar(user, imported.id, avatar);
  return {
    ...imported,
    ...savedAvatar,
    importSummary: {
      ...imported.importSummary,
      avatar: {
        imported: true,
        width: null,
        height: null,
        originalWidth: null,
        originalHeight: null,
        resized: false
      }
    }
  };
}
