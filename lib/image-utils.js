const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isPng(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE);
}

function isJpeg(buffer) {
  return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

function isWebp(buffer) {
  return buffer.length >= 12
    && buffer.toString('latin1', 0, 4) === 'RIFF'
    && buffer.toString('latin1', 8, 12) === 'WEBP';
}

export function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (isPng(buffer)) return { extension: '.png', contentType: 'image/png' };
  if (isJpeg(buffer)) return { extension: '.jpg', contentType: 'image/jpeg' };
  if (isWebp(buffer)) return { extension: '.webp', contentType: 'image/webp' };
  return null;
}

export function detectImageMime(buffer) {
  if (buffer.length >= 8 && isPng(buffer)) return 'image/png';
  if (isJpeg(buffer)) return 'image/jpeg';
  if (buffer.length >= 6 && buffer.subarray(0, 3).toString('ascii') === 'GIF') return 'image/gif';
  if (isWebp(buffer)) return 'image/webp';
  return 'image/png';
}

export function decodeImageData(value) {
  const source = value?.data ?? value?.base64 ?? value;
  if (Buffer.isBuffer(source)) return source;
  if (source instanceof Uint8Array) return Buffer.from(source);
  if (typeof source !== 'string') return null;
  const encoded = source.includes(',') && source.startsWith('data:')
    ? source.slice(source.indexOf(',') + 1)
    : source;
  return Buffer.from(encoded, 'base64');
}
