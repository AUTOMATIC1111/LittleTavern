import { detectImageType } from '../../lib/image-utils.js';
import { isPlainObject } from '../../lib/objects.js';
import { createZip } from '../../lib/zip.js';
import {
  assetUriFileName,
  createGreetingAssetUri,
  formatAssetImageMarkdown,
  isCanonicalAssetUri,
  referencedAssetUris,
  transformAssetImageLinks
} from '../../public/asset-uri.js';
import { characterCardName, characterFileName } from '../../public/card-export.js';
import { normalizeCharxSettings } from './settings.js';

const EMBEDED_PREFIX = 'embeded://';

function archivePathFromUri(uri) {
  if (typeof uri !== 'string' || !uri.startsWith(EMBEDED_PREFIX) || !isCanonicalAssetUri(uri)) return '';
  return uri.slice(EMBEDED_PREFIX.length);
}

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  return null;
}

function isMissingAssetError(error) {
  return error?.status === 404 || error?.code === 'ENOENT';
}

function assetDisplayName(record, archivePath) {
  const name = String(record?.name ?? '').trim();
  if (name) return name;
  const raw = archivePath.split('/').pop() || '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function assetExtension(uri, data) {
  const archivePath = archivePathFromUri(uri);
  let fileName = archivePath.split('/').pop() || '';
  try {
    fileName = decodeURIComponent(fileName);
  } catch {}
  const dot = fileName.lastIndexOf('.');
  if (dot > 0 && dot < fileName.length - 1) return fileName.slice(dot + 1).toLowerCase();
  const type = detectImageType(toBuffer(data));
  return type ? type.extension.slice(1).toLowerCase() : '';
}

function avatarAsset(avatar) {
  const data = toBuffer(avatar?.data);
  if (!data || data.length === 0) return null;
  const type = detectImageType(data);
  if (!type) return null;
  const archivePath = `assets/icon/image/main${type.extension}`;
  const uri = `${EMBEDED_PREFIX}${archivePath}`;
  return {
    entry: { name: archivePath, data },
    asset: { type: 'icon', name: 'main', uri, ext: assetExtension(uri, data) }
  };
}

function cardDataForExport(card) {
  const source = isPlainObject(card) ? card : {};
  const nested = isPlainObject(source.data);
  const data = nested ? { ...source.data } : { ...source };
  if (!nested) {
    delete data.spec;
    delete data.spec_version;
  }
  return { source, nested, data };
}

function finishCard({ source, nested, data }, assets) {
  data.assets = assets;
  const root = nested ? { ...source } : {};
  for (const key of Object.keys(data)) delete root[key];
  return {
    ...root,
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data
  };
}

function collectNonGreetingAssetUris(data) {
  const uris = new Set();
  const visit = (value, depth) => {
    if (typeof value === 'string') {
      for (const uri of referencedAssetUris(value)) uris.add(uri);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth);
      return;
    }
    if (!isPlainObject(value)) return;
    for (const [key, child] of Object.entries(value)) {
      if (depth === 0 && (key === 'first_mes' || key === 'alternate_greetings' || key === 'assets')) continue;
      if (key === 'greeting_images' || key === 'asset_properties') continue;
      visit(child, depth + 1);
    }
  };
  visit(data, 0);
  return uris;
}

function cardGreetingTexts(data) {
  const first = typeof data.first_mes === 'string' ? data.first_mes : '';
  const alternates = Array.isArray(data.alternate_greetings)
    ? data.alternate_greetings.map(item => (typeof item === 'string' ? item : String(item ?? '')))
    : [];
  return [first, ...alternates];
}

function applyGreetingTexts(data, greetings, previous) {
  if (greetings[0] !== previous[0]) data.first_mes = greetings[0];
  if (greetings.slice(1).some((text, index) => text !== previous[index + 1])) {
    data.alternate_greetings = greetings.slice(1);
  }
}

function appendGreetingImages(text, markers) {
  if (markers.length === 0) return text;
  const joined = markers.join('\n\n');
  if (!text) return joined;
  return `${text}${text.endsWith('\n') ? '' : '\n\n'}${joined}`;
}

function rewriteGreetingAssetUri(text, fromUri, toUri) {
  return transformAssetImageLinks(text, ({ uri, label }) => (
    uri === fromUri ? formatAssetImageMarkdown(toUri, label) : undefined
  ));
}

function collectGreetingUris(lists) {
  const uris = new Set();
  for (const list of Array.isArray(lists) ? lists : []) {
    for (const record of Array.isArray(list) ? list : []) {
      if (isPlainObject(record) && isCanonicalAssetUri(record.assetUri)) uris.add(record.assetUri);
    }
  }
  return uris;
}

function risuTagForName(name) {
  if (!name || /[\r\n<>]/.test(name)) return '';
  if (!name.includes('"')) return `<img="${name}">`;
  if (!name.includes("'")) return `<img='${name}'>`;
  return '';
}

function applyRisuImageTags(greetings, cardAssets) {
  const imageAssets = cardAssets.filter(asset => (
    asset.type === 'x-risu-asset'
    && typeof asset.uri === 'string'
    && typeof asset.name === 'string'
    && asset.name
  ));
  if (imageAssets.length === 0) return greetings;
  const nameCounts = new Map();
  for (const asset of imageAssets) {
    const key = asset.name.toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
  }
  const tagsByUri = new Map();
  for (const asset of imageAssets) {
    if (nameCounts.get(asset.name.toLowerCase()) !== 1) continue;
    const tag = risuTagForName(asset.name);
    if (tag) tagsByUri.set(asset.uri, tag);
  }
  if (tagsByUri.size === 0) return greetings;
  return greetings.map(text => transformAssetImageLinks(text, ({ uri }) => tagsByUri.get(uri)));
}

export async function buildCharxArchive({
  card,
  avatar,
  assets,
  greetingImages,
  readAsset,
  readGreetingImage,
  settings
} = {}) {
  const config = normalizeCharxSettings(settings);
  const entries = [];
  const cardAssets = [];
  const usedPaths = new Set();
  const usedUris = new Set();
  const bundledByUri = new Map();
  const greetingLists = Array.isArray(greetingImages) ? greetingImages : [];
  const greetingUris = collectGreetingUris(greetingLists);
  const { source, nested, data } = cardDataForExport(card);
  const nonGreetingUris = config.greetingImages === 'strip' ? collectNonGreetingAssetUris(data) : new Set();

  function addBundledAsset(uri, data, name) {
    const archivePath = archivePathFromUri(uri);
    if (!archivePath || usedPaths.has(archivePath)) return false;
    usedPaths.add(archivePath);
    usedUris.add(uri);
    entries.push({ name: archivePath, data });
    const asset = { type: 'x-risu-asset', name, uri, ext: assetExtension(uri, data) };
    cardAssets.push(asset);
    bundledByUri.set(uri, asset);
    return true;
  }

  const avatarEntry = avatarAsset(avatar);
  if (avatarEntry) {
    entries.push(avatarEntry.entry);
    usedPaths.add(avatarEntry.entry.name);
    usedUris.add(avatarEntry.asset.uri);
    cardAssets.push(avatarEntry.asset);
  }

  for (const record of Array.isArray(assets) ? assets : []) {
    if (!isPlainObject(record)) continue;
    const uri = typeof record.uri === 'string' ? record.uri : '';
    const archivePath = archivePathFromUri(uri);
    if (!archivePath || usedPaths.has(archivePath)) continue;
    if (config.greetingImages === 'strip' && greetingUris.has(uri) && !nonGreetingUris.has(uri)) continue;
    let data = null;
    try {
      data = typeof readAsset === 'function' ? await readAsset(record) : null;
    } catch (error) {
      if (isMissingAssetError(error)) continue;
      throw error;
    }
    const bytes = toBuffer(data);
    if (!bytes || bytes.length === 0) continue;
    addBundledAsset(uri, bytes, assetDisplayName(record, archivePath));
  }

  const originalGreetings = cardGreetingTexts(data);
  let greetings = originalGreetings;
  const assetProperties = {};

  if (config.greetingImages === 'strip') {
    if (greetingUris.size > 0) {
      greetings = greetings.map(text => {
        const next = transformAssetImageLinks(text, ({ uri }) => (greetingUris.has(uri) ? '' : undefined));
        return next === text ? text : next.trimEnd();
      });
    }
  } else {
    const greetingTextsByIndex = greetings.slice();
    const referencedByGreeting = greetingTextsByIndex.map(text => referencedAssetUris(text));
    const addedUrisByGreeting = greetingTextsByIndex.map(() => new Set());
    for (let greetingIndex = 0; greetingIndex < greetingTextsByIndex.length; greetingIndex += 1) {
      const list = Array.isArray(greetingLists[greetingIndex]) ? greetingLists[greetingIndex] : [];
      if (list.length === 0) continue;
      const existingUris = referencedByGreeting[greetingIndex];
      const addedUris = addedUrisByGreeting[greetingIndex];
      const appendedMarkers = [];
      for (const record of list) {
        if (!isPlainObject(record)) continue;
        let uri = isCanonicalAssetUri(record.assetUri) ? record.assetUri : '';
        const originalUri = uri;
        if (uri && assetProperties[uri] && assetProperties[uri].greeting !== greetingIndex) {
          uri = createGreetingAssetUri(assetUriFileName(uri) || 'image', usedUris, record.mime || 'image/png');
        }
        if (uri && !bundledByUri.has(uri) && usedPaths.has(archivePathFromUri(uri))) {
          uri = createGreetingAssetUri(assetUriFileName(uri) || 'image', usedUris, record.mime || 'image/png');
        }
        let asset = uri ? bundledByUri.get(uri) : null;
        if (!asset) {
          if (!uri) {
            const baseName = assetUriFileName(record.assetUri)
              || String(record.path ?? '').split('/').pop()
              || 'image.png';
            uri = createGreetingAssetUri(baseName, usedUris, record.mime || 'image/png');
          }
          let bytes = null;
          try {
            bytes = typeof readGreetingImage === 'function' ? await readGreetingImage(record) : null;
          } catch (error) {
            if (isMissingAssetError(error)) continue;
            throw error;
          }
          bytes = toBuffer(bytes);
          if (!bytes || bytes.length === 0) continue;
          const archivePath = archivePathFromUri(uri);
          if (!archivePath || usedPaths.has(archivePath)) continue;
          const name = assetUriFileName(uri) || 'image';
          if (!addBundledAsset(uri, bytes, name)) continue;
          asset = bundledByUri.get(uri);
        }
        if (!uri || !asset) continue;
        if (originalUri && originalUri !== uri && existingUris.has(originalUri)) {
          greetingTextsByIndex[greetingIndex] = rewriteGreetingAssetUri(greetingTextsByIndex[greetingIndex], originalUri, uri);
          existingUris.delete(originalUri);
          existingUris.add(uri);
        }
        if (!assetProperties[uri]) {
          const properties = { greeting: greetingIndex };
          if (typeof record.modelVisible === 'boolean') properties.modelVisible = record.modelVisible;
          if (typeof record.fullsize === 'boolean') properties.fullsize = record.fullsize;
          assetProperties[uri] = properties;
        }
        if (!existingUris.has(uri) && !addedUris.has(uri)) {
          addedUris.add(uri);
          appendedMarkers.push(formatAssetImageMarkdown(uri));
        }
      }
      if (appendedMarkers.length > 0) {
        greetingTextsByIndex[greetingIndex] = appendGreetingImages(greetingTextsByIndex[greetingIndex], appendedMarkers);
      }
    }
    greetings = greetingTextsByIndex;
  }

  if (config.risuImageTags === 'risu') {
    greetings = applyRisuImageTags(greetings, cardAssets);
  }
  applyGreetingTexts(data, greetings, originalGreetings);

  if (Object.keys(assetProperties).length > 0) {
    const extensions = isPlainObject(data.extensions) ? { ...data.extensions } : {};
    const tavern = isPlainObject(extensions.little_tavern) ? { ...extensions.little_tavern } : {};
    tavern.asset_properties = assetProperties;
    extensions.little_tavern = tavern;
    data.extensions = extensions;
  }

  const exportedCard = finishCard({ source, nested, data }, cardAssets);
  const prefix = config.archiveLayout === 'prefixed' && avatarEntry ? avatarEntry.entry.data : null;
  const zip = createZip([
    { name: 'card.json', data: Buffer.from(JSON.stringify(exportedCard), 'utf8'), deflate: true },
    ...entries
  ], { baseOffset: prefix ? prefix.length : 0 });
  const body = prefix ? Buffer.concat([prefix, zip]) : zip;
  return {
    body,
    contentType: 'application/zip',
    filename: characterFileName(characterCardName(card), 'charx')
  };
}
