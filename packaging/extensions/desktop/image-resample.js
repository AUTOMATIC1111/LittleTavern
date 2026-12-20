const LANCZOS_RADIUS = 3;
const AREA_FILTER_THRESHOLD = 0.5;

function lanczosWeight(distance) {
  const value = Math.abs(distance);
  if (value < 1e-9) return 1;
  if (value >= LANCZOS_RADIUS) return 0;
  const piValue = Math.PI * value;
  return (Math.sin(piValue) / piValue) * (Math.sin(piValue / LANCZOS_RADIUS) / (piValue / LANCZOS_RADIUS));
}

function buildAreaContributions(sourceSize, targetSize) {
  const scale = targetSize / sourceSize;
  const contributions = [];
  for (let targetIndex = 0; targetIndex < targetSize; targetIndex += 1) {
    const start = targetIndex / scale;
    const end = (targetIndex + 1) / scale;
    const first = Math.max(0, Math.floor(start));
    const last = Math.min(sourceSize - 1, Math.ceil(end) - 1);
    const taps = [];
    let total = 0;
    for (let sourceIndex = first; sourceIndex <= last; sourceIndex += 1) {
      const weight = Math.max(0, Math.min(end, sourceIndex + 1) - Math.max(start, sourceIndex));
      if (weight <= 0) continue;
      taps.push({ index: sourceIndex, weight });
      total += weight;
    }
    contributions.push(taps.map(tap => ({ index: tap.index, weight: tap.weight / total })));
  }
  return contributions;
}

function buildLanczosContributions(sourceSize, targetSize) {
  const scale = targetSize / sourceSize;
  const factor = Math.min(1, scale);
  const radius = LANCZOS_RADIUS / factor;
  const contributions = [];
  for (let targetIndex = 0; targetIndex < targetSize; targetIndex += 1) {
    const center = (targetIndex + 0.5) / scale - 0.5;
    const first = Math.max(0, Math.ceil(center - radius));
    const last = Math.min(sourceSize - 1, Math.floor(center + radius));
    const taps = [];
    let total = 0;
    for (let sourceIndex = first; sourceIndex <= last; sourceIndex += 1) {
      const weight = lanczosWeight((sourceIndex - center) * factor);
      if (weight === 0) continue;
      taps.push({ index: sourceIndex, weight });
      total += weight;
    }
    if (taps.length === 0) {
      contributions.push([{ index: Math.min(sourceSize - 1, Math.max(0, Math.round(center))), weight: 1 }]);
    } else {
      contributions.push(taps.map(tap => ({ index: tap.index, weight: tap.weight / total })));
    }
  }
  return contributions;
}

function buildContributions(sourceSize, targetSize) {
  if (sourceSize === targetSize) {
    return Array.from({ length: sourceSize }, (_, index) => [{ index, weight: 1 }]);
  }
  if (targetSize / sourceSize < AREA_FILTER_THRESHOLD) return buildAreaContributions(sourceSize, targetSize);
  return buildLanczosContributions(sourceSize, targetSize);
}

function hasTransparency(source) {
  for (let index = 3; index < source.length; index += 4) {
    if (source[index] !== 255) return true;
  }
  return false;
}

function resampleHorizontal(source, sourceWidth, sourceHeight, targetWidth, contributions, premultiplied) {
  const row = new Float32Array(targetWidth * 4);
  const output = new Float32Array(targetWidth * sourceHeight * 4);
  for (let y = 0; y < sourceHeight; y += 1) {
    const sourceRow = y * sourceWidth * 4;
    for (let x = 0; x < targetWidth; x += 1) {
      const taps = contributions[x];
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      for (const tap of taps) {
        const offset = sourceRow + tap.index * 4;
        const weight = tap.weight;
        if (premultiplied) {
          const a = source[offset + 3] / 255;
          red += source[offset] * a * weight;
          green += source[offset + 1] * a * weight;
          blue += source[offset + 2] * a * weight;
          alpha += source[offset + 3] * weight;
        } else {
          red += source[offset] * weight;
          green += source[offset + 1] * weight;
          blue += source[offset + 2] * weight;
          alpha += source[offset + 3] * weight;
        }
      }
      const target = x * 4;
      row[target] = red;
      row[target + 1] = green;
      row[target + 2] = blue;
      row[target + 3] = alpha;
    }
    output.set(row, y * targetWidth * 4);
  }
  return output;
}

function resampleVertical(source, width, sourceHeight, targetHeight, contributions, premultiplied) {
  const targetWidth = width;
  const output = new Uint8ClampedArray(targetWidth * targetHeight * 4);
  const rowStride = targetWidth * 4;
  for (let y = 0; y < targetHeight; y += 1) {
    const taps = contributions[y];
    for (let x = 0; x < targetWidth; x += 1) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      for (const tap of taps) {
        const offset = tap.index * rowStride + x * 4;
        const weight = tap.weight;
        red += source[offset] * weight;
        green += source[offset + 1] * weight;
        blue += source[offset + 2] * weight;
        alpha += source[offset + 3] * weight;
      }
      let outputRed = red;
      let outputGreen = green;
      let outputBlue = blue;
      const outputAlpha = Math.min(255, Math.max(0, alpha));
      if (premultiplied) {
        if (outputAlpha >= 0.5) {
          outputRed = red * 255 / outputAlpha;
          outputGreen = green * 255 / outputAlpha;
          outputBlue = blue * 255 / outputAlpha;
        } else {
          outputRed = 0;
          outputGreen = 0;
          outputBlue = 0;
        }
      }
      const target = y * rowStride + x * 4;
      output[target] = Math.round(outputRed);
      output[target + 1] = Math.round(outputGreen);
      output[target + 2] = Math.round(outputBlue);
      output[target + 3] = Math.round(outputAlpha);
    }
  }
  return output;
}

export function resampleRgba(source, sourceWidth, sourceHeight, targetWidth, targetHeight) {
  if (!source || sourceWidth <= 0 || sourceHeight <= 0 || targetWidth <= 0 || targetHeight <= 0) {
    return new Uint8ClampedArray(0);
  }
  if (targetWidth === sourceWidth && targetHeight === sourceHeight) return new Uint8ClampedArray(source);
  const horizontalContributions = buildContributions(sourceWidth, targetWidth);
  const verticalContributions = buildContributions(sourceHeight, targetHeight);
  const premultiplied = hasTransparency(source);
  const intermediate = resampleHorizontal(
    source,
    sourceWidth,
    sourceHeight,
    targetWidth,
    horizontalContributions,
    premultiplied
  );
  return resampleVertical(intermediate, targetWidth, sourceHeight, targetHeight, verticalContributions, premultiplied);
}

export async function createResampledImageUrl(sourceUrl, targetWidth, targetHeight = null) {
  const height = targetHeight == null ? null : Number(targetHeight);
  if (
    typeof fetch !== 'function'
    || typeof createImageBitmap !== 'function'
    || typeof document === 'undefined'
    || typeof URL === 'undefined'
    || typeof URL.createObjectURL !== 'function'
    || !Number.isFinite(targetWidth)
    || targetWidth <= 0
    || (height !== null && (!Number.isFinite(height) || height <= 0))
  ) {
    return null;
  }
  const response = await fetch(sourceUrl, { credentials: 'same-origin', cache: 'force-cache' });
  if (!response.ok) return null;
  const blob = await response.blob();
  if (blob.type && !blob.type.startsWith('image/')) return null;
  const bitmap = await createImageBitmap(blob);
  try {
    if (!bitmap.width || !bitmap.height) return null;
    const outputWidth = Math.max(1, Math.round(targetWidth));
    const outputHeight = height === null
      ? Math.max(1, Math.round(bitmap.height * outputWidth / bitmap.width))
      : Math.max(1, Math.round(height));
    if (outputWidth >= bitmap.width && outputHeight >= bitmap.height) return null;
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = bitmap.width;
    sourceCanvas.height = bitmap.height;
    const sourceContext = sourceCanvas.getContext('2d', { willReadFrequently: true });
    if (!sourceContext) return null;
    sourceContext.drawImage(bitmap, 0, 0);
    const sourceData = sourceContext.getImageData(0, 0, bitmap.width, bitmap.height);
    const resampled = resampleRgba(sourceData.data, bitmap.width, bitmap.height, outputWidth, outputHeight);
    const targetCanvas = document.createElement('canvas');
    targetCanvas.width = outputWidth;
    targetCanvas.height = outputHeight;
    const targetContext = targetCanvas.getContext('2d');
    if (!targetContext) return null;
    const targetData = targetContext.createImageData(outputWidth, outputHeight);
    targetData.data.set(resampled);
    targetContext.putImageData(targetData, 0, 0);
    const outputBlob = await new Promise(resolve => targetCanvas.toBlob(resolve, 'image/png'));
    if (!outputBlob) return null;
    return {
      url: URL.createObjectURL(outputBlob),
      width: outputWidth,
      height: outputHeight,
      sourceWidth: bitmap.width,
      sourceHeight: bitmap.height
    };
  } finally {
    bitmap.close?.();
  }
}
