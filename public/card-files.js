import { isPlainObject } from './primitives.js';
import { CONTEXT_FORMAT, CONTEXT_VERSION } from './context.js';
import { isSillyTavernPreset } from './sillytavern-preset.js';
import { characterImportFormats } from './extension-core/imports.js';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const TEXT_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt']);

function latin1(bytes, start, end) {
  let text = '';
  for (let index = start; index < end; index += 1) text += String.fromCharCode(bytes[index]);
  return text;
}

function hasPngSignature(bytes) {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  return PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

function hasCardTextChunk(bytes) {
  if (!hasPngSignature(bytes)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let offset = PNG_SIGNATURE.length;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = latin1(bytes, offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > bytes.length) return false;

    if (TEXT_CHUNKS.has(type)) {
      let separator = start;
      while (separator < end && bytes[separator] !== 0) separator += 1;
      if (separator < end) {
        const keyword = latin1(bytes, start, separator).toLowerCase();
        if (keyword === 'chara' || keyword === 'ccv3') return true;
      }
    }

    offset = end + 4;
    if (type === 'IEND') break;
  }

  return false;
}

function looksLikeCardValue(value) {
  if (!isPlainObject(value)) return false;
  if (typeof value.spec === 'string' && value.spec.startsWith('chara_card')) return true;

  const data = isPlainObject(value.data) ? value.data : value;
  if (typeof data.name !== 'string' || !data.name.trim()) return false;
  if (isPlainObject(value.data)) return true;

  return ['description', 'personality', 'first_mes', 'scenario', 'mes_example']
    .some(key => typeof data[key] === 'string' && data[key].trim());
}

export function isPngFile(file) {
  return file?.type === 'image/png' || /\.png$/i.test(String(file?.name ?? ''));
}

export function isJsonFile(file) {
  return file?.type === 'application/json' || file?.type === 'text/json' || /\.json$/i.test(String(file?.name ?? ''));
}

function hasDeclaredCharacterImportHint(file) {
  const name = String(file?.name ?? '').trim().toLowerCase();
  const type = String(file?.type ?? '').split(';')[0].trim().toLowerCase();
  const hasExtension = /\.[^./\\]+$/.test(name);
  return characterImportFormats.some(format => (
    (name && format.extensions.some(extension => name.endsWith(extension)))
    || (!hasExtension && type && format.mimeTypes.includes(type))
  ));
}

export async function looksLikeCharacterCard(file) {
  if (!file) return false;
  if (hasDeclaredCharacterImportHint(file)) return true;

  if (isPngFile(file)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return hasCardTextChunk(bytes);
  }

  if (isJsonFile(file)) {
    try {
      const parsed = JSON.parse(String(await file.text()).replace(/^\uFEFF/, ''));
      return looksLikeCardValue(parsed);
    } catch {
      return false;
    }
  }

  return false;
}

export async function contextFileKind(file) {
  if (!file || !isJsonFile(file)) return '';
  let parsed;
  try {
    parsed = JSON.parse(String(await file.text()).replace(/^\uFEFF/, ''));
  } catch {
    return '';
  }
  if (isPlainObject(parsed) && parsed.format === CONTEXT_FORMAT) {
    const version = Number(parsed.version);
    return Number.isInteger(version) && version >= 1 && version <= CONTEXT_VERSION ? 'littletavern' : '';
  }
  if (isSillyTavernPreset(parsed)) return 'sillytavern';
  return '';
}

export async function looksLikeContextTemplate(file) {
  return (await contextFileKind(file)) === 'littletavern';
}

export async function looksLikeSillyTavernPreset(file) {
  return (await contextFileKind(file)) === 'sillytavern';
}

export async function looksLikeImportableContext(file) {
  return Boolean(await contextFileKind(file));
}
