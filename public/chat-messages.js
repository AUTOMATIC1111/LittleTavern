import { toRaw } from 'vue';
import { createGreetingSwipe, greetingEntriesFromCard, matchGreetingTexts, nextGreetingSwipeId, normalizeGreetingSpeaker, sameGreetingImageList } from './greetings.js';
import { activeSwipeOf, swipeRawText } from './message-view.js';
import { isPlainObject } from './primitives.js';
import { createMessage, createSwipe, createTextSegment, isCanonicalMessage } from './message-schema.js';

export { normalizeToolOutput } from './tool-output.js';

let localIdSequence = 0;

export function nextLocalId(prefix = 'id') {
  const cryptoApi = globalThis.crypto;
  const suffix = cryptoApi && typeof cryptoApi.randomUUID === 'function'
    ? cryptoApi.randomUUID().replace(/-/g, '').slice(0, 12)
    : `${Date.now().toString(36)}${(++localIdSequence).toString(36)}`;
  return `${prefix}_${suffix}`;
}

export function createCanonicalUserMessage(text, options = {}) {
  const createdAt = typeof options.createdAt === 'string' && options.createdAt ? options.createdAt : new Date().toISOString();
  const swipeId = typeof options.swipeId === 'string' && options.swipeId ? options.swipeId : nextLocalId('sw');
  const images = Array.isArray(options.images) ? options.images.filter(Boolean) : [];
  const input = {
    id: typeof options.id === 'string' && options.id ? options.id : nextLocalId('msg'),
    role: 'user',
    ...(options.name ? { name: options.name } : {}),
    createdAt,
    activeSwipeId: swipeId,
    swipes: [{
      id: swipeId,
      createdAt,
      rounds: [{
        segments: [createTextSegment(String(text ?? ''), { id: nextLocalId('seg') })]
      }]
    }]
  };
  if (images.length > 0) input.attachments = { images };
  return createMessage(input);
}

export function createCanonicalAssistantMessage(swipe, options = {}) {
  const swipeInput = swipe;
  const createdAt = typeof swipeInput.createdAt === 'string' && swipeInput.createdAt ? swipeInput.createdAt : new Date().toISOString();
  return createMessage({
    id: typeof options.id === 'string' && options.id ? options.id : nextLocalId('msg'),
    role: 'assistant',
    createdAt,
    activeSwipeId: swipeInput.id,
    swipes: [swipeInput]
  });
}

function canonicalImageRecords(message) {
  const images = [];
  const seen = new Set();
  const add = records => {
    for (const image of Array.isArray(records) ? records : []) {
      if (!image || typeof image.id !== 'string' || typeof image.path !== 'string') continue;
      if (seen.has(image.id)) continue;
      seen.add(image.id);
      images.push(image);
    }
  };
  add(message?.attachments?.images);
  add(activeSwipeOf(message)?.images);
  return images;
}

export function base64ToBlob(base64, mime) {
  const binary = atob(String(base64 ?? ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime || 'image/png' });
}

function rawObject(value) {
  if (!value || typeof value !== 'object') return value;
  let raw = toRaw(value);
  if (typeof raw.toJSON === 'function') raw = raw.toJSON();
  return raw;
}

function cloneJsonValue(value) {
  const raw = rawObject(value);
  if (raw === null) return null;
  if (Array.isArray(raw)) {
    const result = [];
    for (let index = 0; index < raw.length; index += 1) {
      const cloned = cloneJsonValue(raw[index]);
      result.push(cloned === undefined ? null : cloned);
    }
    return result;
  }
  if (typeof raw === 'object') {
    const prototype = Object.getPrototypeOf(raw);
    if (prototype !== Object.prototype && prototype !== null) return JSON.parse(JSON.stringify(raw));
    const result = {};
    for (const key of Object.keys(raw)) {
      const cloned = cloneJsonValue(raw[key]);
      if (cloned !== undefined) result[key] = cloned;
    }
    return result;
  }
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' || typeof raw === 'boolean') return raw;
  if (typeof raw === 'bigint') throw new TypeError('Do not know how to serialize a BigInt');
  return undefined;
}

function jsonEqual(left, right) {
  const leftValue = rawObject(left);
  const rightValue = rawObject(right);
  if (leftValue === rightValue) return true;
  if (!leftValue || !rightValue || typeof leftValue !== 'object' || typeof rightValue !== 'object') return false;
  if (Array.isArray(leftValue) || Array.isArray(rightValue)) {
    if (!Array.isArray(leftValue) || !Array.isArray(rightValue) || leftValue.length !== rightValue.length) return false;
    for (let index = 0; index < leftValue.length; index += 1) {
      if (!jsonEqual(leftValue[index], rightValue[index])) return false;
    }
    return true;
  }
  const leftKeys = Object.keys(leftValue).filter(key => leftValue[key] !== undefined);
  const rightKeys = Object.keys(rightValue).filter(key => rightValue[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let index = 0; index < leftKeys.length; index += 1) {
    const key = leftKeys[index];
    if (key !== rightKeys[index]) return false;
    if (!jsonEqual(leftValue[key], rightValue[key])) return false;
  }
  return true;
}

export function cloneMessage(message) {
  return message === undefined ? undefined : cloneJsonValue(message);
}

function sameMessage(left, right) {
  if (left === right) return true;
  if (!left || !right) return false;
  if (typeof left.id === 'string' && typeof right.id === 'string' && left.id !== right.id) return false;
  return jsonEqual(left, right);
}

export function messageChangeOps(baseline, current) {
  const base = Array.isArray(baseline) ? baseline : [];
  const next = Array.isArray(current) ? current : [];

  if (base.length === next.length) {
    const ops = [];
    let start = -1;
    for (let index = 0; index < base.length; index += 1) {
      const changed = !sameMessage(base[index], next[index]);
      if (changed && start === -1) start = index;
      if (!changed && start !== -1) {
        ops.push({ index: start, delete: index - start, insert: next.slice(start, index) });
        start = -1;
      }
    }
    if (start !== -1) {
      ops.push({ index: start, delete: base.length - start, insert: next.slice(start) });
    }
    return ops;
  }

  let prefix = 0;
  while (prefix < base.length && prefix < next.length && sameMessage(base[prefix], next[prefix])) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < base.length - prefix
    && suffix < next.length - prefix
    && sameMessage(base[base.length - 1 - suffix], next[next.length - 1 - suffix])
  ) {
    suffix += 1;
  }

  const removed = base.length - prefix - suffix;
  const inserted = next.slice(prefix, next.length - suffix);
  if (removed === 0 && inserted.length === 0) return [];
  return [{ index: prefix, delete: removed, insert: inserted }];
}

export function messageImageRecords(message) {
  if (!isCanonicalMessage(message)) return [];
  return canonicalImageRecords(message);
}

export function collectMessageImages(messages) {
  const records = new Map();
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!isCanonicalMessage(message)) continue;
    for (const image of Array.isArray(message.attachments?.images) ? message.attachments.images : []) {
      if (image && typeof image.id === 'string' && typeof image.path === 'string') records.set(image.id, image);
    }
    for (const swipe of message.swipes) {
      for (const image of Array.isArray(swipe?.images) ? swipe.images : []) {
        if (image && typeof image.id === 'string' && typeof image.path === 'string') records.set(image.id, image);
      }
    }
  }
  return records;
}

function imageRecordInput(image) {
  const record = { ...image };
  const callId = typeof record.callId === 'string' ? record.callId : '';
  delete record.callId;
  return { record, callId };
}

function withSwipeImageLinks(swipe, callId, imageId) {
  if (!callId || !swipe) return swipe;
  let changed = false;
  const rounds = (Array.isArray(swipe.rounds) ? swipe.rounds : []).map(round => {
    let roundChanged = false;
    const tools = Array.isArray(round.tools) ? round.tools.map(tool => {
      if (tool.callId !== callId) return tool;
      const imageIds = [...new Set([...(tool.imageIds || []), imageId])];
      if (imageIds.length === (tool.imageIds || []).length && (tool.imageIds || []).includes(imageId)) return tool;
      roundChanged = true;
      return { ...tool, imageIds };
    }) : round.tools;
    const inlineExecutions = Array.isArray(round.inlineExecutions) ? round.inlineExecutions.map(execution => {
      if (execution.id !== callId) return execution;
      const imageIds = [...new Set([...(execution.imageIds || []), imageId])];
      if (imageIds.length === (execution.imageIds || []).length && (execution.imageIds || []).includes(imageId)) return execution;
      roundChanged = true;
      return { ...execution, imageIds };
    }) : round.inlineExecutions;
    if (!roundChanged) return round;
    changed = true;
    return {
      ...round,
      ...(tools !== undefined ? { tools } : {}),
      ...(inlineExecutions !== undefined ? { inlineExecutions } : {})
    };
  });
  return changed ? { ...swipe, rounds } : swipe;
}

export function addMessageImage(message, image) {
  if (!isCanonicalMessage(message) || !image) return message;
  const { record, callId } = imageRecordInput(image);
  const active = activeSwipeOf(message);
  if (message.role === 'user') {
    const current = Array.isArray(message.attachments?.images) ? message.attachments.images : [];
    const images = [...current.filter(item => item.id !== record.id), record];
    return createMessage({
      ...message,
      attachments: { ...(message.attachments || {}), images }
    });
  }
  if (!active) return message;
  const linked = withSwipeImageLinks(active, callId, record.id);
  const current = Array.isArray(linked.images) ? linked.images : [];
  const nextSwipe = { ...linked, images: [...current.filter(item => item.id !== record.id), record] };
  return createMessage({
    ...message,
    swipes: message.swipes.map(swipe => (swipe.id === active.id ? nextSwipe : swipe))
  });
}

function stripImageId(ids, imageId) {
  if (!Array.isArray(ids) || !ids.includes(imageId)) return ids;
  const remaining = ids.filter(id => id !== imageId);
  return remaining.length > 0 ? remaining : undefined;
}

function stripSwipeImageLinksInRound(round, imageId) {
  if (!round || typeof round !== 'object') return round;
  let changed = false;
  const tools = Array.isArray(round.tools) ? round.tools.map(tool => {
    const imageIds = stripImageId(tool?.imageIds, imageId);
    if (imageIds === tool?.imageIds) return tool;
    changed = true;
    const next = { ...tool };
    if (imageIds === undefined) delete next.imageIds;
    else next.imageIds = imageIds;
    return next;
  }) : round.tools;
  const inlineExecutions = Array.isArray(round.inlineExecutions) ? round.inlineExecutions.map(execution => {
    const imageIds = stripImageId(execution?.imageIds, imageId);
    if (imageIds === execution?.imageIds) return execution;
    changed = true;
    const next = { ...execution };
    if (imageIds === undefined) delete next.imageIds;
    else next.imageIds = imageIds;
    return next;
  }) : round.inlineExecutions;
  if (!changed) return round;
  return {
    ...round,
    ...(tools !== undefined ? { tools } : {}),
    ...(inlineExecutions !== undefined ? { inlineExecutions } : {})
  };
}

export function removeMessageImageRecord(message, imageId) {
  if (!isCanonicalMessage(message)) return message;
  const attachments = message.attachments;
  let nextAttachments = attachments;
  if (Array.isArray(attachments?.images)) {
    const images = attachments.images.filter(image => !image || image.id !== imageId);
    if (images.length > 0) nextAttachments = { ...attachments, images };
    else {
      const rest = { ...attachments };
      delete rest.images;
      nextAttachments = Object.keys(rest).length > 0 ? rest : undefined;
    }
  }
  const swipes = message.swipes.map(swipe => {
    const images = Array.isArray(swipe.images)
      ? swipe.images.filter(image => !image || image.id !== imageId)
      : null;
    const imagesChanged = Array.isArray(swipe.images) && images.length !== swipe.images.length;
    const rounds = Array.isArray(swipe.rounds)
      ? swipe.rounds.map(round => stripSwipeImageLinksInRound(round, imageId))
      : swipe.rounds;
    const roundsChanged = Array.isArray(rounds) && rounds.some((round, index) => round !== swipe.rounds[index]);
    if (!imagesChanged && !roundsChanged) return swipe;
    const next = { ...swipe };
    if (imagesChanged) {
      if (images.length > 0) next.images = images;
      else delete next.images;
    }
    if (roundsChanged) next.rounds = rounds;
    return next;
  });
  return createMessage({
    ...message,
    ...(nextAttachments !== undefined ? { attachments: nextAttachments } : { attachments: undefined }),
    swipes
  });
}

export function setMessageImageFlag(message, imageId, flag, value) {
  if (!isCanonicalMessage(message)) return message;
  const updateImage = image => {
    if (image?.id !== imageId) return image;
    const next = { ...image };
    if (value) next[flag] = true;
    else delete next[flag];
    return next;
  };
  let changed = false;
  let attachments = message.attachments;
  if (Array.isArray(attachments?.images)) {
    const images = attachments.images.map(updateImage);
    if (images.some((image, index) => image !== attachments.images[index])) {
      changed = true;
      attachments = { ...attachments, images };
    }
  }
  const swipes = message.swipes.map(swipe => {
    if (!Array.isArray(swipe.images)) return swipe;
    const images = swipe.images.map(updateImage);
    if (!images.some((image, index) => image !== swipe.images[index])) return swipe;
    changed = true;
    return { ...swipe, images };
  });
  if (!changed) return message;
  return createMessage({
    ...message,
    ...(attachments !== undefined ? { attachments } : {}),
    swipes
  });
}

export const isPlainObjectValue = isPlainObject;

export function mergeNumericObjects(current, next) {
  if (!isPlainObjectValue(next)) return current;
  const result = isPlainObjectValue(current) ? { ...current } : {};
  for (const [key, value] of Object.entries(next)) {
    if (Number.isFinite(value)) {
      result[key] = Number.isFinite(result[key]) ? result[key] + value : value;
    } else if (isPlainObjectValue(value)) {
      result[key] = mergeNumericObjects(isPlainObjectValue(result[key]) ? result[key] : {}, value);
    } else if (result[key] === undefined) {
      result[key] = value;
    }
  }
  return result;
}

const TIMING_SUM_KEYS = ['prompt_n', 'predicted_n', 'prompt_ms', 'predicted_ms', 'cache_n', 'total_n'];

export function mergeTimings(current, next) {
  if (!isPlainObjectValue(next)) return current;
  const result = isPlainObjectValue(current) ? { ...current } : {};
  for (const key of TIMING_SUM_KEYS) {
    if (Number.isFinite(next[key])) {
      result[key] = Number.isFinite(result[key]) ? result[key] + next[key] : next[key];
    }
  }
  for (const [key, value] of Object.entries(next)) {
    if (TIMING_SUM_KEYS.includes(key)) continue;
    if (result[key] === undefined) result[key] = value;
  }
  if (Number.isFinite(result.prompt_n) && Number.isFinite(result.prompt_ms) && result.prompt_ms > 0) {
    result.prompt_per_second = result.prompt_n / (result.prompt_ms / 1000);
  }
  if (Number.isFinite(result.predicted_n) && Number.isFinite(result.predicted_ms) && result.predicted_ms > 0) {
    result.predicted_per_second = result.predicted_n / (result.predicted_ms / 1000);
  }
  return result;
}

function canonicalGreetingSwipe(message, text, speaker, id, createdAt, inlineTools = null, images = undefined) {
  const normalizedSpeaker = normalizeGreetingSpeaker(speaker, activeSwipeOf(message)?.speaker || (message.name ? { name: message.name } : null));
  return createGreetingSwipe(text, {
    id,
    speaker: normalizedSpeaker,
    createdAt: createdAt || message.createdAt,
    segmentId: `${id}_seg_1`,
    images,
    ...(inlineTools ? { inlineTools } : {})
  });
}

function isPlainGreetingMessage(message) {
  if (!isCanonicalMessage(message) || message.role !== 'assistant') return false;
  const active = activeSwipeOf(message);
  if (Array.isArray(active?.rounds) && active.rounds.length > 1) return false;
  if (active && Array.isArray(active.rounds) && active.rounds.some(round => (
    (round.tools || []).length || (round.inlineExecutions || []).some(execution => !String(execution.id || '').startsWith('ie_edited_'))
  ))) return false;
  return !active?.generation && !active?.continueFrom && !active?.parent;
}

export function withGreetingSwipes(messages, card, options = {}) {
  if (messages.length !== 1) return null;
  const message = messages[0];
  if (!isPlainGreetingMessage(message)) return null;
  const available = greetingEntriesFromCard(card);
  if (!available.length) return null;
  const existing = message.swipes.map(swipeRawText);
  const { pairs, unmatchedPrevious } = matchGreetingTexts(available.map(greeting => greeting.text), existing);
  const greetingBySwipe = new Map(pairs.map(pair => [pair.next, pair.previous]));
  let changed = false;
  const nextSwipes = message.swipes.map((swipe, index) => {
    const greetingIndex = greetingBySwipe.get(index);
    if (greetingIndex === undefined) return swipe;
    const greeting = available[greetingIndex];
    if (greeting.images.length === 0 || Array.isArray(swipe.images)) return swipe;
    changed = true;
    return createSwipe({ ...swipe, images: greeting.images });
  });
  const usedIds = new Set(nextSwipes.map(swipe => swipe.id));
  for (const greetingIndex of unmatchedPrevious) {
    const greeting = available[greetingIndex];
    const represented = nextSwipes.some(swipe => (
      swipeRawText(swipe) === greeting.text
      && sameGreetingImageList(swipe.images, greeting.images)
    ));
    if (represented) continue;
    const id = nextGreetingSwipeId(usedIds, 'sw_greeting', nextSwipes.length + 1);
    nextSwipes.push(canonicalGreetingSwipe(message, greeting.text, null, id, message.createdAt, options.inlineTools, greeting.images));
    changed = true;
  }
  if (!changed) return null;
  return [{ ...message, swipes: nextSwipes }];
}

function greetingSwipeWithSpeaker(swipe, speaker) {
  const nextSpeaker = normalizeGreetingSpeaker(speaker, swipe.speaker);
  if (!nextSpeaker) return swipe;
  if (swipe.speaker?.id === nextSpeaker.id && swipe.speaker?.name === nextSpeaker.name) return swipe;
  return createSwipe({ ...swipe, speaker: nextSpeaker });
}

export function withGroupGreetingSwipes(messages, groups, options = {}) {
  if (messages.length !== 1) return null;
  const message = messages[0];
  if (!isPlainGreetingMessage(message)) return null;
  const sources = (Array.isArray(groups) ? groups : [])
    .map(group => ({
      speaker: group?.speaker && typeof group.speaker === 'object' ? group.speaker : null,
      greetings: Array.isArray(group?.greetings) ? group.greetings.map(text => String(text ?? '')) : []
    }))
    .filter(group => group.greetings.some(text => text.trim()));
  const swipes = [];
  const seen = new Map();
  const sourceToNew = new Map();
  const usedIds = new Set(message.swipes.map(swipe => swipe.id));
  const push = (text, speaker, existingSwipe = null) => {
    const value = String(text ?? '');
    if (!value.trim()) return null;
    const key = `${speaker?.id || speaker?.name || ''}\u0000${value}`;
    if (seen.has(key)) return seen.get(key);
    const index = swipes.length;
    const swipe = existingSwipe
      ? greetingSwipeWithSpeaker(existingSwipe, speaker)
      : canonicalGreetingSwipe(message, value, speaker, nextGreetingSwipeId(usedIds, 'sw_group_greeting'), message.createdAt, options.inlineTools);
    swipes.push(swipe);
    seen.set(key, index);
    return index;
  };
  for (let index = 0; index < message.swipes.length; index += 1) {
    const swipe = message.swipes[index];
    const text = swipeRawText(swipe);
    let speaker = swipe.speaker || null;
    if (!speaker) {
      const matched = sources.find(group => group.greetings.includes(text));
      if (matched) speaker = matched.speaker;
      else if (message.name) speaker = { name: message.name };
    }
    const nextIndex = push(text, speaker, swipe);
    if (nextIndex !== null) sourceToNew.set(index, nextIndex);
  }
  for (const source of sources) {
    for (const greeting of source.greetings) push(greeting, source.speaker);
  }
  if (swipes.length === 0) return null;
  const unchanged = swipes.length === message.swipes.length
    && swipes.every((swipe, index) => swipe === message.swipes[index]);
  if (unchanged) return null;
  const activeIndex = Math.max(0, message.swipes.findIndex(swipe => swipe.id === message.activeSwipeId));
  const mappedActive = sourceToNew.get(activeIndex);
  const activeSwipeId = swipes[mappedActive]?.id || swipes[0].id;
  return [{ ...message, activeSwipeId, swipes }];
}
