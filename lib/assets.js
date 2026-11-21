import fs from 'node:fs/promises';

export function assetRevision(stats) {
  return `${Math.floor(stats.mtimeMs).toString(36)}-${stats.size.toString(36)}`;
}

export function assetEtag(stats) {
  return `"${assetRevision(stats)}"`;
}

export async function removeFile(filePath) {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
