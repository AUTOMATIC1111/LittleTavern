import { CardImportError, extractCharacterCard, isPng, parseJsonCharacterCard } from './card-import.js';
import { listExtensionCharacterImportProviders } from './extension-server.js';
import { httpError } from './errors.js';

function baseMime(value) {
  return String(value ?? '').split(';')[0].trim().toLowerCase();
}

function filenameExtension(filename) {
  const name = String(filename ?? '').trim().toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : '';
}

function hintMatches(provider, filename, mime) {
  const extension = filenameExtension(filename);
  const type = baseMime(mime);
  return Boolean((extension && provider.extensions.includes(extension))
    || (type && provider.mimeTypes.includes(type)));
}

function coreMaxBytes(settings) {
  return Math.max(1, Number(settings?.cardImportMaxCardMb) || 1) * 1024 * 1024;
}

function looksLikeJsonStart(head) {
  if (!Buffer.isBuffer(head) || head.length === 0) return false;
  const text = head.toString('utf8').replace(/^\uFEFF/, '').trimStart();
  return text.startsWith('{');
}

const coreProvider = {
  id: 'core',
  extensionId: '',
  extensions: ['.png', '.json'],
  mimeTypes: ['image/png', 'application/json'],
  order: 1000,
  extensionData: {},
  implementation: {
    async probe({ source, settings }) {
      let head;
      try {
        head = await source.read(0, 256);
      } catch {
        return false;
      }
      if (isPng(head)) {
        if (source.size > coreMaxBytes(settings)) return { match: true, confidence: 1 };
        try {
          extractCharacterCard(await source.readAll());
          return { match: true, confidence: 1 };
        } catch {
          return false;
        }
      }
      if (looksLikeJsonStart(head)) {
        if (source.size > coreMaxBytes(settings)) return { match: true, confidence: 0.8 };
        try {
          parseJsonCharacterCard((await source.readAll()).toString('utf8'));
          return { match: true, confidence: 0.8 };
        } catch {
          return false;
        }
      }
      return false;
    },
    async prepare({ source, settings }) {
      if (source.size > coreMaxBytes(settings)) throw httpError(413, 'Card file is too large');
      const buffer = await source.readAll();
      if (isPng(buffer)) return { card: extractCharacterCard(buffer), avatar: buffer, format: 'PNG' };
      return { card: parseJsonCharacterCard(buffer.toString('utf8')), avatar: null, format: 'JSON' };
    }
  }
};

function compareProviders(left, right) {
  const leftOrder = Number.isFinite(left.order) ? left.order : 0;
  const rightOrder = Number.isFinite(right.order) ? right.order : 0;
  return leftOrder - rightOrder
    || String(left.extensionId ?? '').localeCompare(String(right.extensionId ?? ''))
    || String(left.id).localeCompare(String(right.id));
}

function probeResult(value) {
  if (value === true) return { confidence: 1 };
  if (!value || typeof value !== 'object' || value.match !== true) return null;
  return { confidence: Number.isFinite(value.confidence) ? value.confidence : 1 };
}

async function probeProvider(provider, context) {
  try {
    const result = await provider.implementation.probe({
      ...context,
      extensionData: provider.extensionData
    });
    return probeResult(result);
  } catch {
    return null;
  }
}

export async function resolveCharacterImportProvider({ user, source, filename, mime, settings }) {
  const extensionProviders = await listExtensionCharacterImportProviders(user);
  const providers = [...extensionProviders, coreProvider].sort(compareProviders);
  const context = { source, filename, mime, size: source.size, settings };
  const probeGroup = async group => {
    const matches = [];
    for (const provider of group) {
      const result = await probeProvider(provider, context);
      if (result) matches.push({ provider, confidence: result.confidence });
    }
    matches.sort((left, right) => (
      right.confidence - left.confidence
      || compareProviders(left.provider, right.provider)
    ));
    return matches[0]?.provider || null;
  };
  const hinted = providers.filter(provider => hintMatches(provider, filename, mime));
  const others = providers.filter(provider => !hinted.includes(provider));
  const resolved = await probeGroup(hinted) || await probeGroup(others);
  if (!resolved) throw new CardImportError('Unsupported character card file');
  return resolved;
}
