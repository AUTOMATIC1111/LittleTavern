import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MAX_WIDTH = 512;
const MAX_HEIGHT = 1024;
const OUTPUT_FORMATS = new Set(['png', 'jpeg', 'webp']);

let sharpImplementation;
let sharpChecked = false;

function loadSharp() {
  if (sharpChecked) return sharpImplementation;
  sharpChecked = true;
  try {
    sharpImplementation = require('sharp');
  } catch {
    sharpImplementation = null;
  }
  return sharpImplementation;
}

function dimensionsInView(metadata) {
  const orientation = metadata.orientation ?? 1;
  const swapped = orientation >= 5 && orientation <= 8;
  return {
    width: swapped ? metadata.height : metadata.width,
    height: swapped ? metadata.width : metadata.height
  };
}

function applyFormat(pipeline, format) {
  if (format === 'jpeg') return pipeline.jpeg({ quality: 90 });
  if (format === 'webp') return pipeline.webp({ quality: 90 });
  return pipeline.png({ compressionLevel: 9 });
}

function avatarResult(buffer, width, height, originalWidth, originalHeight, resized) {
  return { buffer, width, height, originalWidth, originalHeight, resized };
}

async function readAvatarDimensions(buffer, implementation) {
  if (!implementation) return null;
  try {
    const metadata = await implementation(buffer, { failOn: 'error' }).metadata();
    if (!metadata.width || !metadata.height) return null;
    return { ...dimensionsInView(metadata), metadata };
  } catch {
    return null;
  }
}

export async function inspectAvatarInfo(buffer, implementation = loadSharp()) {
  const dimensions = await readAvatarDimensions(buffer, implementation);
  if (!dimensions) return avatarResult(buffer, null, null, null, null, false);
  return avatarResult(buffer, dimensions.width, dimensions.height, dimensions.width, dimensions.height, false);
}

export async function resizeAvatarInfo(buffer, implementation = loadSharp()) {
  const dimensions = await readAvatarDimensions(buffer, implementation);
  if (!dimensions) return avatarResult(buffer, null, null, null, null, false);
  const { width, height, metadata } = dimensions;
  if (width <= MAX_WIDTH && height <= MAX_HEIGHT) {
    return avatarResult(buffer, width, height, width, height, false);
  }
  try {
    const format = OUTPUT_FORMATS.has(metadata.format) ? metadata.format : 'jpeg';
    const pipeline = implementation(buffer, { failOn: 'error' })
      .rotate()
      .resize({
        width: MAX_WIDTH,
        height: MAX_HEIGHT,
        fit: 'inside',
        withoutEnlargement: true
      })
      .withMetadata({ orientation: 1 });
    const result = await applyFormat(pipeline, format).toBuffer({ resolveWithObject: true });
    const data = Buffer.isBuffer(result) ? result : (Buffer.isBuffer(result?.data) ? result.data : null);
    if (!data) return avatarResult(buffer, width, height, width, height, false);
    return avatarResult(
      data,
      Number.isInteger(result?.info?.width) ? result.info.width : null,
      Number.isInteger(result?.info?.height) ? result.info.height : null,
      width,
      height,
      true
    );
  } catch {
    return avatarResult(buffer, width, height, width, height, false);
  }
}

export async function resizeAvatar(buffer, implementation = loadSharp()) {
  const result = await resizeAvatarInfo(buffer, implementation);
  return result.buffer;
}
