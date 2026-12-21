import { activeSwipeOf, isCanonicalMessage } from './message-view.js';
import { projectSwipeDisplay } from './message-projections.js';
import { imageIdsInSwipe } from './image-references.js';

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
  if (!isCanonicalMessage(message)) return 0;
  const swipe = message.swipes.find(item => item.id === message.activeSwipeId) || message.swipes[0];
  let length = swipe ? projectSwipeDisplay(swipe).text.length : 0;
  for (const round of Array.isArray(swipe?.rounds) ? swipe.rounds : []) {
    for (const segment of Array.isArray(round.segments) ? round.segments : []) {
      if (segment?.type === 'reasoning') length += textLength(segment.raw);
    }
    for (const tool of Array.isArray(round.tools) ? round.tools : []) {
      length += textLength(tool.arguments);
      length += textLength(tool.result);
      length += textLength(tool.display);
      length += textLength(tool.error);
    }
    for (const execution of Array.isArray(round.inlineExecutions) ? round.inlineExecutions : []) {
      length += textLength(execution.display);
      length += textLength(execution.error);
    }
  }
  return length;
}

function imageCount(message) {
  if (!isCanonicalMessage(message)) return 0;
  const ids = imageIdsInSwipe(activeSwipeOf(message));
  for (const image of Array.isArray(message.attachments?.images) ? message.attachments.images : []) {
    if (typeof image?.id === 'string' && image.id) ids.add(image.id);
  }
  return ids.size;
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

export function findWindow(offsets, scrollTop, viewportHeight, overscan = DEFAULT_OVERSCAN, minItems = 0, maxHeight = Infinity) {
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

  let start = Math.min(count - 1, lastIndexAtOrBefore(offsets, min, count));
  const last = Math.min(count - 1, lastIndexAtOrBefore(offsets, max, count));
  let end = Math.max(start + 1, Math.min(count, last + 1));
  const windowStart = start;
  const windowEnd = end;

  const floor = Math.min(count, Math.max(0, Math.floor(minItems) || 0));
  if (end - start < floor) {
    let extra = floor - (end - start);
    const before = Math.min(start, Math.floor(extra / 2));
    start -= before;
    extra -= before;
    const after = Math.min(count - end, extra);
    end += after;
    extra -= after;
    start -= Math.min(start, extra);
  }

  const cap = Number.isFinite(maxHeight) && maxHeight > 0 ? maxHeight : Infinity;
  if (cap !== Infinity && count > floor) {
    let addedBefore = offsets[windowStart] - offsets[start];
    let addedAfter = offsets[end] - offsets[windowEnd];
    while (offsets[end] - offsets[start] > cap) {
      const canBefore = start < windowStart;
      const canAfter = end > windowEnd;
      if (!canBefore && !canAfter) break;
      if (canBefore && (!canAfter || addedBefore >= addedAfter)) {
        addedBefore -= offsets[start + 1] - offsets[start];
        start += 1;
      } else {
        addedAfter -= offsets[end] - offsets[end - 1];
        end -= 1;
      }
    }
  }

  return {
    start,
    end,
    top: offsets[start],
    bottom: total - offsets[end],
    total
  };
}
