import { isPlainObject } from './primitives.js';

function normalizeToolImages(value) {
  if (!Array.isArray(value)) return [];
  const images = [];
  for (const image of value) {
    if (!isPlainObject(image)) continue;
    if (typeof image.base64 !== 'string' || !image.base64) continue;
    const item = {
      base64: image.base64,
      mime: typeof image.mime === 'string' && image.mime ? image.mime : 'image/png',
      width: Number.isInteger(image.width) ? image.width : null,
      height: Number.isInteger(image.height) ? image.height : null
    };
    if (typeof image.prompt === 'string' && image.prompt.trim()) item.prompt = image.prompt.trim();
    if (typeof image.profile === 'string' && image.profile.trim()) item.profile = image.profile.trim();
    images.push(item);
  }
  return images;
}

export function normalizeToolOutput(output) {
  if (typeof output === 'string') {
    return { content: output, display: output, error: '', data: null, images: [] };
  }
  if (!isPlainObject(output)) {
    const text = output === undefined || output === null ? '' : String(output);
    return { content: text, display: text, error: '', data: null, images: [] };
  }
  const content = typeof output.content === 'string'
    ? output.content
    : (output.content === undefined || output.content === null ? '' : JSON.stringify(output.content));
  const display = typeof output.display === 'string' ? output.display : content;
  const error = typeof output.error === 'string' ? output.error : '';
  const data = isPlainObject(output.data) ? JSON.parse(JSON.stringify(output.data)) : null;
  const images = normalizeToolImages(output.images);
  return {
    content: content || (error ? `Error: ${error}` : ''),
    display: display || content || error,
    error,
    data,
    images
  };
}
