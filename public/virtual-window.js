const CHARS_PER_LINE = 92;
const BASE_HEIGHT = 120;
const LINE_HEIGHT = 23;
const IMAGE_HEIGHT = 300;
const MIN_HEIGHT = 90;
const MAX_HEIGHT = 6000;
const DEFAULT_OVERSCAN = 1000;

function textLength(value) {
  return typeof value === 'string' ? value.length : 0;
}

export function messageContentLength(message) {
  let length = textLength(message?.mes);
  length += textLength(message?.extra?.reasoning);
  length += textLength(message?.extra?.reasoning_content);
  const parts = Array.isArray(message?.extra?.parts) ? message.extra.parts : [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' || part.type === 'reasoning') {
      length += textLength(part.text);
    } else if (part.type === 'tool') {
      length += textLength(part.result);
      length += textLength(part.display);
      length += textLength(part.error);
    }
  }
  return length;
}

function imageCount(message) {
  const inline = Array.isArray(message?.extra?.images) ? message.extra.images.length : 0;
  const parts = Array.isArray(message?.extra?.parts) ? message.extra.parts : [];
  let toolImages = 0;
  for (const part of parts) {
    if (Array.isArray(part?.images)) toolImages += part.images.length;
  }
  return inline + toolImages;
}

export function estimateMessageHeight(message) {
  const lines = Math.ceil(messageContentLength(message) / CHARS_PER_LINE);
  const height = BASE_HEIGHT + lines * LINE_HEIGHT + imageCount(message) * IMAGE_HEIGHT;
  return Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, height));
}

export function buildOffsets(heights) {
  const offsets = [0];
  for (let index = 0; index < heights.length; index += 1) {
    offsets.push(offsets[index] + heights[index]);
  }
  return offsets;
}

function lastIndexAtOrBefore(offsets, value, count) {
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (offsets[middle] <= value) low = middle;
    else high = middle - 1;
  }
  return low;
}

export function findWindow(offsets, scrollTop, viewportHeight, overscan = DEFAULT_OVERSCAN) {
  const count = Math.max(0, offsets.length - 1);
  const total = count > 0 ? offsets[count] : 0;
  if (count === 0) {
    return { start: 0, end: 0, top: 0, bottom: 0, total };
  }

  const top = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  const height = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0;
  const margin = Number.isFinite(overscan) && overscan > 0 ? overscan : 0;
  const min = Math.max(0, top - margin);
  const max = Math.min(total, top + height + margin);

  const start = Math.min(count - 1, lastIndexAtOrBefore(offsets, min, count));
  const last = Math.min(count - 1, lastIndexAtOrBefore(offsets, max, count));
  const end = Math.max(start + 1, Math.min(count, last + 1));

  return {
    start,
    end,
    top: offsets[start],
    bottom: total - offsets[end],
    total
  };
}
