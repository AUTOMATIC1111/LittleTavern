const CATALOG_REVISION = '0ee17205f254b5abc43b266c8a0f215565c352f7';
export const VOICE_BASE = `https://huggingface.co/gradium/phonon-voices/resolve/${CATALOG_REVISION}/`;
export const CATALOG_URL = `${VOICE_BASE}voices.jsonl`;

const LOCALE_NAMES = {
  'en-us': 'American English',
  'en-gb': 'British English',
  'en-au': 'Australian English',
  'en-ca': 'Canadian English',
  'en-ie': 'Irish English',
  'en-nz': 'New Zealand English',
  'en-in': 'Indian English',
  'en-za': 'South African English'
};

let catalogPromise = null;

function normalizeEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const filename = typeof value.filename === 'string' ? value.filename.trim() : '';
  if (!name || !filename || !filename.endsWith('.safetensors')) return null;
  return {
    name,
    filename,
    language: typeof value.language === 'string' ? value.language.trim() : '',
    locale: typeof value.locale === 'string' ? value.locale.trim() : '',
    gender: typeof value.gender === 'string' ? value.gender.trim() : '',
    age: typeof value.age === 'string' ? value.age.trim() : '',
    description: typeof value.description === 'string' ? value.description.trim() : ''
  };
}

export function parseCatalog(text) {
  const voices = [];
  const seen = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const value = line.trim();
    if (!value) continue;
    let parsed;
    try {
      parsed = JSON.parse(value);
    } catch {
      continue;
    }
    const entry = normalizeEntry(parsed);
    if (!entry || entry.language !== 'en' || seen.has(entry.name)) continue;
    seen.add(entry.name);
    voices.push(entry);
  }
  return voices;
}

export function loadCatalog(fetchImpl = fetch) {
  if (!catalogPromise) {
    catalogPromise = fetchImpl(CATALOG_URL).then(response => {
      if (!response.ok) throw new Error(`Voice catalog failed with HTTP ${response.status}`);
      return response.text();
    }).then(parseCatalog).catch(error => {
      catalogPromise = null;
      throw error;
    });
  }
  return catalogPromise;
}

export function voiceUrl(entry) {
  return `${VOICE_BASE}${entry.filename}`;
}

export function localeName(locale) {
  return LOCALE_NAMES[locale] || (locale ? locale.toUpperCase() : 'Other voices');
}

export function groupVoices(voices) {
  const groups = [];
  const index = new Map();
  for (const voice of voices) {
    const key = voice.locale || '';
    let group = index.get(key);
    if (!group) {
      group = { locale: key, label: localeName(key), voices: [] };
      index.set(key, group);
      groups.push(group);
    }
    group.voices.push(voice);
  }
  return groups;
}
