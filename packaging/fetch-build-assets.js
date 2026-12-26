import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureExtensionAsset, normalizeAssetDeclarations } from '../lib/asset-cache.js';

const packagingDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(packagingDir, '..');
const manifestPath = path.join(repoRoot, 'extensions', 'backgrounds', 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const assets = normalizeAssetDeclarations(manifest.assets);
const declaration = assets['backgrounds-1.zip'];
if (!declaration) throw new Error('Missing backgrounds-1.zip asset declaration');
const file = await ensureExtensionAsset('backgrounds', 'backgrounds-1.zip', declaration);
console.log(`Build asset ready: ${file}`);
