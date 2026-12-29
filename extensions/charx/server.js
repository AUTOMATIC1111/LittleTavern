import { httpError } from '../../lib/errors.js';
import { openZipArchive, readZipEntries } from '../../lib/zip.js';
import {
  applyCharxAssetProperties,
  openCharxArchive,
  readCharxAvatar,
  referencedCharxAssetUris,
  rewriteStaticRisuImages,
  sanitizeCharxCard
} from './charx-import.js';
import { buildCharxArchive } from './charx-export.js';
import { normalizeCharxSettings } from './settings.js';

function sourceInput(source) {
  return source.path || source.readAll();
}

async function probe(context) {
  const input = context.source.path || await context.source.readAll();
  try {
    const entries = await readZipEntries(input);
    return entries.some(entry => entry.name === 'card.json')
      ? { match: true, confidence: 1 }
      : false;
  } catch {
    return false;
  }
}

async function finishCharxImport(input, archive, rawCard, settings, staging) {
  const maxImageBytes = settings.maxImageMb * 1024 * 1024;
  const zip = await openZipArchive(input);
  try {
    const avatar = await readCharxAvatar(entry => zip.readEntry(entry), archive, { maxImageBytes });
    const plannedAssets = archive.assets.map(asset => {
      const reserved = staging.reserveAssetUri({ name: asset.name, sourceUri: asset.sourceUri });
      return { asset, uri: reserved.uri, name: reserved.name, sourceUri: asset.sourceUri };
    });
    let referenced = null;
    if (settings.unusedMedia === 'discard') {
      const previewCard = settings.rewriteRisuTags ? rewriteStaticRisuImages(rawCard, plannedAssets) : rawCard;
      referenced = referencedCharxAssetUris(previewCard, plannedAssets);
    }
    const maxBytes = settings.maxTotalMb * 1024 * 1024;
    const media = {
      total: plannedAssets.length,
      imported: 0,
      unused: referenced ? plannedAssets.filter(item => !referenced.has(item.uri)).length : 0,
      unsupported: 0,
      overLimit: 0,
      failed: 0
    };
    const eligible = referenced ? plannedAssets.filter(item => referenced.has(item.uri)) : plannedAssets;
    media.overLimit += Math.max(0, eligible.length - settings.maxAssets);
    const candidates = eligible.slice(0, settings.maxAssets);
    const savedAssets = [];
    let totalBytes = 0;
    for (const item of candidates) {
      const entrySize = Number.isFinite(item.asset.entry?.size) ? item.asset.entry.size : null;
      if (entrySize !== null && (entrySize > maxImageBytes || totalBytes + entrySize > maxBytes)) {
        media.overLimit += 1;
        continue;
      }
      try {
        const bytes = await zip.readEntry(item.asset.entry);
        if (bytes.length > maxImageBytes || totalBytes + bytes.length > maxBytes) {
          media.overLimit += 1;
          continue;
        }
        const saved = await staging.stageAsset({
          data: bytes,
          name: item.name,
          sourceUri: item.sourceUri,
          uri: item.uri
        });
        if (!saved) {
          media.unsupported += 1;
          continue;
        }
        totalBytes += bytes.length;
        savedAssets.push(saved);
        media.imported += 1;
      } catch (error) {
        if (Number.isInteger(error?.status)) throw error;
        media.failed += 1;
      }
    }
    const rewritten = settings.rewriteRisuTags ? rewriteStaticRisuImages(rawCard, savedAssets) : rawCard;
    const card = applyCharxAssetProperties(rewritten, savedAssets);
    return {
      card,
      avatar,
      format: '.charx',
      importSummary: { media }
    };
  } finally {
    await zip.close();
  }
}

async function prepare(context) {
  const settings = normalizeCharxSettings(context.extensionData);
  const maxArchiveBytes = settings.maxArchiveMb * 1024 * 1024;
  if (context.source.size > maxArchiveBytes) throw httpError(413, 'Card archive is too large');
  const input = await sourceInput(context.source);
  const archive = await openCharxArchive(input);
  const rawCard = sanitizeCharxCard(archive.card);
  return {
    card: rawCard,
    format: '.charx',
    finish: staging => finishCharxImport(input, archive, rawCard, settings, staging)
  };
}

export const characterImports = {
  charx: { probe, prepare }
};

export const characterExports = {
  charx: {
    export: context => buildCharxArchive({
      card: context.card,
      avatar: context.avatar,
      assets: context.assets,
      greetingImages: context.greetingImages,
      readAsset: context.readAsset,
      readGreetingImage: context.readGreetingImage,
      settings: normalizeCharxSettings(context.extensionData)
    })
  }
};
