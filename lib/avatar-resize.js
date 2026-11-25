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

export async function resizeAvatar(buffer, implementation = loadSharp()) {
  if (!implementation) return buffer;
  try {
    const metadata = await implementation(buffer, { failOn: 'error' }).metadata();
    if (!metadata.width || !metadata.height) return buffer;
    const { width, height } = dimensionsInView(metadata);
    if (width <= MAX_WIDTH && height <= MAX_HEIGHT) return buffer;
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
    return await applyFormat(pipeline, format).toBuffer();
  } catch {
    return buffer;
  }
}
