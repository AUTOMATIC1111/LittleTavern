import { createMessage, createImageRecord, createSwipe, createTextSegment } from './message-schema.js';
import { materializeSwipeInline } from './inline-materialize.js';
import { isCanonicalAssetUri } from './asset-uri.js';

function greetingTexts(firstMes, alternateGreetings) {
  return [
    String(firstMes ?? ''),
    ...(Array.isArray(alternateGreetings) ? alternateGreetings.map(greeting => String(greeting ?? '')) : [])
  ];
}

function normalizeGreetingImageList(value) {
  if (!Array.isArray(value)) return [];
  const images = [];
  const seen = new Set();
  for (const item of value) {
    let image;
    try {
      image = createImageRecord(item);
    } catch {
      continue;
    }
    if (!image?.id || !image?.path || seen.has(image.id)) continue;
    if (image.assetUri !== undefined && !isCanonicalAssetUri(image.assetUri)) delete image.assetUri;
    seen.add(image.id);
    images.push(image);
  }
  return images;
}

export function greetingImageCount(card) {
  return 1 + (Array.isArray(card?.alternate_greetings) ? card.alternate_greetings.length : 0);
}

export function greetingImageSource(card) {
  if (Array.isArray(card?.greeting_images)) return card.greeting_images;
  return card?.extensions?.little_tavern?.greeting_images;
}

function greetingImageLists(value, count = null) {
  const raw = Array.isArray(value) ? value : [];
  if (count === null) return raw.map(list => (Array.isArray(list) ? list : []));
  const length = Number.isInteger(count) && count > 0 ? count : 0;
  return Array.from({ length }, (_, index) => (Array.isArray(raw[index]) ? raw[index] : []));
}

export function cloneGreetingImageLists(value) {
  return greetingImageLists(value).map(list => list.map(record => ({ ...record })));
}

export function greetingImageIds(lists) {
  const ids = new Set();
  for (const list of Array.isArray(lists) ? lists : []) {
    for (const image of Array.isArray(list) ? list : []) {
      if (typeof image?.id === 'string' && image.id) ids.add(image.id.toLowerCase());
    }
  }
  return ids;
}

function sameGreetingImage(left, right) {
  if (left === right) return true;
  if (!left || !right) return false;
  return String(left.id ?? '') === String(right.id ?? '')
    && String(left.path ?? '') === String(right.path ?? '')
    && String(left.mime ?? '') === String(right.mime ?? '')
    && String(left.assetUri ?? '') === String(right.assetUri ?? '')
    && Boolean(left.modelVisible) === Boolean(right.modelVisible)
    && Boolean(left.fullsize) === Boolean(right.fullsize);
}

export function sameGreetingImageList(left, right) {
  const first = Array.isArray(left) ? left : [];
  const second = Array.isArray(right) ? right : [];
  return first.length === second.length
    && first.every((image, index) => sameGreetingImage(image, second[index]));
}

export function matchGreetingTexts(previousTexts, nextTexts) {
  const queues = new Map();
  previousTexts.forEach((text, index) => {
    if (!queues.has(text)) queues.set(text, []);
    queues.get(text).push(index);
  });
  const pairs = [];
  const matchedPrevious = new Set();
  const unmatchedNext = [];
  nextTexts.forEach((text, index) => {
    const queue = queues.get(text);
    if (queue && queue.length > 0) {
      const previousIndex = queue.shift();
      matchedPrevious.add(previousIndex);
      pairs.push({ previous: previousIndex, next: index });
      return;
    }
    unmatchedNext.push(index);
  });
  const unmatchedPrevious = [];
  for (let index = 0; index < previousTexts.length; index += 1) {
    if (!matchedPrevious.has(index)) unmatchedPrevious.push(index);
  }
  return { pairs, unmatchedPrevious, unmatchedNext };
}

export function normalizeGreetingImageLists(value, count = null) {
  const lists = Array.isArray(value) ? value.map(normalizeGreetingImageList) : [];
  if (count === null) return lists;
  return greetingImageLists(lists, count);
}

export function greetingEntriesFromCard(card) {
  const texts = greetingTexts(card?.first_mes, card?.alternate_greetings);
  const lists = normalizeGreetingImageLists(greetingImageSource(card), texts.length);
  const entries = [];
  for (let index = 0; index < texts.length; index += 1) {
    if (!texts[index].trim() && lists[index].length === 0) continue;
    entries.push({ text: texts[index], images: lists[index] });
  }
  return entries;
}

export function normalizeGreetings(firstMes, alternateGreetings) {
  const greetings = [String(firstMes ?? '')];
  if (Array.isArray(alternateGreetings)) {
    greetings.push(...alternateGreetings.map(greeting => String(greeting)));
  }
  return greetings.filter(greeting => greeting.trim());
}

export function normalizeGreetingSpeaker(speaker, fallback = null) {
  if (speaker && (speaker.id || speaker.name)) {
    return {
      ...(speaker.id ? { id: speaker.id } : {}),
      ...(speaker.name ? { name: speaker.name } : {})
    };
  }
  if (fallback && (fallback.id || fallback.name)) {
    return {
      ...(fallback.id ? { id: fallback.id } : {}),
      ...(fallback.name ? { name: fallback.name } : {})
    };
  }
  return null;
}

export function nextGreetingSwipeId(usedIds, prefix = 'sw_greeting', start = 1) {
  let index = start;
  let id = `${prefix}_${index}`;
  while (usedIds.has(id)) {
    index += 1;
    id = `${prefix}_${index}`;
  }
  usedIds.add(id);
  return id;
}

export function createGreetingSwipe(text, options = {}) {
  const base = options.swipe ? { ...options.swipe } : {};
  const id = options.id || base.id;
  const createdAt = options.createdAt || base.createdAt || new Date().toISOString();
  const speaker = options.speaker || base.speaker;
  const segmentId = options.segmentId || `seg_${id}`;
  const images = normalizeGreetingImageList(options.images !== undefined ? options.images : base.images);
  delete base.images;
  const swipe = createSwipe({
    ...base,
    id,
    ...(speaker ? { speaker } : {}),
    createdAt,
    rounds: [{
      segments: [createTextSegment(String(text ?? ''), { id: segmentId })]
    }],
    ...(images.length > 0 ? { images } : {})
  });
  if (!options.inlineTools) return swipe;
  return materializeSwipeInline(swipe, options.inlineTools).swipe;
}

export function createCanonicalGreetingMessage(characterName, greetings, speaker = null, options = {}) {
  const createdAt = new Date().toISOString();
  const activeSpeaker = normalizeGreetingSpeaker(speaker, { name: characterName }) || { name: characterName };
  const entries = greetings.map(greeting => ({
    text: typeof greeting === 'string' ? greeting : String(greeting?.text ?? ''),
    images: typeof greeting === 'string' ? undefined : greeting?.images
  }));
  const swipes = entries.map((greeting, index) => createGreetingSwipe(greeting.text, {
    id: `sw_greeting_${index + 1}`,
    speaker: activeSpeaker,
    createdAt,
    segmentId: `seg_greeting_${index + 1}`,
    images: greeting.images,
    inlineTools: options.inlineTools
  }));
  return createMessage({
    id: 'msg_greeting',
    role: 'assistant',
    createdAt,
    activeSwipeId: swipes[0].id,
    swipes
  });
}
