import { extractCharacterCard } from './card-import.js';
import { importCharacterCard } from './characters.js';
import { ensureExtensionAssetById } from './extensions.js';
import { readZipEntries, readZipEntry } from './zip.js';

const ONBOARDING_EXTENSION = 'onboarding';
const SERAPHINA_ASSET = 'seraphina.zip';
const SERAPHINA_CARD = 'Seraphina.png';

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
