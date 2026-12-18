import { normalizeGreetings } from './greetings.js';
import { deepEqual, isPlainObject } from './primitives.js';

export function base64ToBlob(base64, mime) {
  const binary = atob(String(base64 ?? ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime || 'image/png' });
}

export function cloneMessages(messages) {
  return JSON.parse(JSON.stringify(messages));
}

export function messageChangeOps(baseline, current) {
  const base = Array.isArray(baseline) ? baseline : [];
  const next = Array.isArray(current) ? current : [];

  if (base.length === next.length) {
    const ops = [];
    let start = -1;
    for (let index = 0; index < base.length; index += 1) {
      const changed = !deepEqual(base[index], next[index]);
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
  while (prefix < base.length && prefix < next.length && deepEqual(base[prefix], next[prefix])) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < base.length - prefix
    && suffix < next.length - prefix
    && deepEqual(base[base.length - 1 - suffix], next[next.length - 1 - suffix])
  ) {
    suffix += 1;
  }

  const removed = base.length - prefix - suffix;
  const inserted = next.slice(prefix, next.length - suffix);
  if (removed === 0 && inserted.length === 0) return [];
  return [{ index: prefix, delete: removed, insert: inserted }];
}

function imageRecordsFromExtra(extra) {
  if (!extra || !Array.isArray(extra.images)) return [];
  return extra.images.filter(image => (
    image && typeof image.id === 'string' && typeof image.path === 'string'
  ));
}

export function messageImageRecords(message) {
  return imageRecordsFromExtra(message?.extra);
}

export function collectMessageImages(messages) {
  const records = new Map();
  for (const message of Array.isArray(messages) ? messages : []) {
    for (const image of imageRecordsFromExtra(message?.extra)) records.set(image.id, image);
  }
  return records;
}

export function addMessageImage(message, image) {
  if (!message || !image) return;
  message.extra = isPlainObjectValue(message.extra) ? message.extra : {};
  message.extra.images = [...imageRecordsFromExtra(message.extra), image];
}

export function removeMessageImageRecord(message, imageId) {
  if (!message) return;
  const extra = message.extra;
  if (!extra || !Array.isArray(extra.images)) return;
  const images = extra.images.filter(image => !image || image.id !== imageId);
  if (images.length > 0) extra.images = images;
  else delete extra.images;
}

export const isPlainObjectValue = isPlainObject;

export function cleanParts(parts) {
  const result = [];
  for (const part of Array.isArray(parts) ? parts : []) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'reasoning') {
      const text = typeof part.text === 'string' ? part.text : '';
      const signature = typeof part.signature === 'string' ? part.signature : '';
      if (!text && !signature) continue;
      const item = { type: 'reasoning', text };
      if (signature) item.signature = signature;
      result.push(item);
      continue;
    }
    if (part.type === 'text') {
      const text = typeof part.text === 'string' ? part.text : '';
      if (text) result.push({ type: 'text', text });
      continue;
    }
    if (part.type === 'tool') {
      const item = {
        type: 'tool',
        callId: typeof part.callId === 'string' ? part.callId : '',
        name: typeof part.name === 'string' ? part.name : '',
        arguments: typeof part.arguments === 'string' ? part.arguments : '',
        result: typeof part.result === 'string' ? part.result : '',
        display: typeof part.display === 'string' ? part.display : '',
        error: typeof part.error === 'string' ? part.error : ''
      };
      if (isPlainObjectValue(part.data)) item.data = JSON.parse(JSON.stringify(part.data));
      if (part.hidden === true) item.hidden = true;
      if (part.inline === true) item.inline = true;
      if (Number.isInteger(part.round)) item.round = part.round;
      result.push(item);
    }
  }
  return result;
}

export function needsStoredParts(parts) {
  let seenText = false;
  let reasoningCount = 0;
  let textCount = 0;
  for (const part of parts) {
    if (part.type === 'tool') return true;
    if (part.type === 'text') {
      seenText = true;
      textCount += 1;
      continue;
    }
    if (part.type === 'reasoning') {
      reasoningCount += 1;
      if (typeof part.signature === 'string' && part.signature) return true;
      if (seenText) return true;
    }
  }
  return reasoningCount > 1 || textCount > 1;
}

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

function normalizeToolImages(value) {
  if (!Array.isArray(value)) return [];
  const images = [];
  for (const image of value) {
    if (!isPlainObjectValue(image)) continue;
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
  if (!isPlainObjectValue(output)) {
    const text = output === undefined || output === null ? '' : String(output);
    return { content: text, display: text, error: '', data: null, images: [] };
  }
  const content = typeof output.content === 'string'
    ? output.content
    : (output.content === undefined || output.content === null ? '' : JSON.stringify(output.content));
  const display = typeof output.display === 'string' ? output.display : content;
  const error = typeof output.error === 'string' ? output.error : '';
  const data = isPlainObjectValue(output.data) ? JSON.parse(JSON.stringify(output.data)) : null;
  const images = normalizeToolImages(output.images);
  return {
    content: content || (error ? `Error: ${error}` : ''),
    display: display || content || error,
    error,
    data,
    images
  };
}

export const GENERATION_EXTRA_KEYS = ['model', 'finish_reason', 'usage', 'usageTotal', 'startUsage', 'timings', 'timingsTotal', 'startTimings', 'continuation', 'logprobs'];

export function applyGenerationMetadata(extra, meta) {
  for (const key of GENERATION_EXTRA_KEYS) delete extra[key];
  if (!meta) return extra;
  if (typeof meta.model === 'string' && meta.model) extra.model = meta.model;
  if (typeof meta.finishReason === 'string' && meta.finishReason) extra.finish_reason = meta.finishReason;
  if (isPlainObjectValue(meta.usage)) extra.usage = meta.usage;
  if (isPlainObjectValue(meta.usageTotal)) extra.usageTotal = meta.usageTotal;
  if (isPlainObjectValue(meta.startUsage)) extra.startUsage = meta.startUsage;
  if (isPlainObjectValue(meta.timings)) extra.timings = meta.timings;
  if (isPlainObjectValue(meta.timingsTotal)) extra.timingsTotal = meta.timingsTotal;
  if (isPlainObjectValue(meta.startTimings)) extra.startTimings = meta.startTimings;
  if (Array.isArray(meta.logprobs) && meta.logprobs.length > 0) extra.logprobs = meta.logprobs;
  if (typeof meta.continuation === 'boolean') extra.continuation = meta.continuation;
  return extra;
}

export function applyGenerationExtra(extra, generationExtra) {
  if (!isPlainObjectValue(generationExtra)) return extra;
  for (const [key, value] of Object.entries(generationExtra)) {
    if (value === undefined) delete extra[key];
    else extra[key] = value;
  }
  return extra;
}

export function applySnapshotExtra(extra, snapshotExtra) {
  if (!isPlainObjectValue(snapshotExtra)) return extra;
  for (const [key, value] of Object.entries(snapshotExtra)) {
    if (value === undefined) delete extra[key];
    else extra[key] = value;
  }
  return extra;
}

export function buildGenerationExtra(reasoning, meta, generationExtra) {
  const extra = {};
  if (reasoning) extra.reasoning = reasoning;
  applyGenerationMetadata(extra, meta);
  return applyGenerationExtra(extra, generationExtra);
}

export function withSwipeMessage(message, snapshot, meta, generationExtra) {
  const { text, reasoning, startedAt, finishedAt, speaker } = snapshot;
  const swipes = Array.isArray(message.swipes) && message.swipes.length
    ? [...message.swipes]
    : [typeof message.mes === 'string' ? message.mes : ''];
  const swipeInfo = Array.isArray(message.swipe_info) ? [...message.swipe_info] : [];
  const index = swipes.length;
  swipes.push(text);

  const extra = { ...(message.extra || {}) };
  if (reasoning) extra.reasoning = reasoning;
  else delete extra.reasoning;
  applyGenerationMetadata(extra, meta);
  applyGenerationExtra(extra, generationExtra);
  applySnapshotExtra(extra, snapshot.extra);
  if (Array.isArray(snapshot.parts) && snapshot.parts.length > 0) extra.parts = JSON.parse(JSON.stringify(snapshot.parts));
  else delete extra.parts;
  const infoExtra = { ...extra };
  delete infoExtra.images;
  if (speaker && (speaker.id || speaker.name)) {
    infoExtra.speaker = { id: speaker.id || '', name: speaker.name || '' };
  }

  swipeInfo.push({
    send_date: finishedAt,
    gen_started: startedAt,
    gen_finished: finishedAt,
    extra: infoExtra
  });

  return {
    ...message,
    ...(speaker?.name ? { name: speaker.name } : {}),
    send_date: finishedAt,
    mes: text,
    extra,
    gen_started: startedAt,
    gen_finished: finishedAt,
    swipes,
    swipe_id: index,
    swipe_info: swipeInfo
  };
}

export function withSwipeIndex(message, index, extraKeys = []) {
  const swipes = Array.isArray(message.swipes) ? message.swipes : [];
  if (!swipes.length) return message;
  const next = Math.min(Math.max(index, 0), swipes.length - 1);
  const updated = { ...message, mes: swipes[next], swipe_id: next };
  const info = Array.isArray(message.swipe_info) ? message.swipe_info[next] : null;

  if (info && typeof info === 'object') {
    if (typeof info.send_date === 'string') updated.send_date = info.send_date;
    else delete updated.send_date;
    if (typeof info.gen_started === 'string') updated.gen_started = info.gen_started;
    else delete updated.gen_started;
    if (typeof info.gen_finished === 'string') updated.gen_finished = info.gen_finished;
    else delete updated.gen_finished;
  } else {
    delete updated.send_date;
    delete updated.gen_started;
    delete updated.gen_finished;
  }

  const infoExtra = isPlainObjectValue(info?.extra) ? info.extra : null;
  if (infoExtra?.speaker && typeof infoExtra.speaker === 'object') {
    const speakerName = typeof infoExtra.speaker.name === 'string' ? infoExtra.speaker.name.trim() : '';
    if (speakerName) updated.name = speakerName;
  }
  const extra = { ...(message.extra || {}) };
  const reasoning = typeof infoExtra?.reasoning === 'string'
    ? infoExtra.reasoning
    : (typeof infoExtra?.reasoning_content === 'string' ? infoExtra.reasoning_content : '');
  if (reasoning) extra.reasoning = reasoning;
  else delete extra.reasoning;

  for (const key of GENERATION_EXTRA_KEYS) {
    if (infoExtra && infoExtra[key] !== undefined) extra[key] = infoExtra[key];
    else delete extra[key];
  }
  for (const key of extraKeys) {
    if (infoExtra && infoExtra[key] !== undefined) extra[key] = infoExtra[key];
    else delete extra[key];
  }
  if (infoExtra && Array.isArray(infoExtra.parts) && infoExtra.parts.length > 0) {
    extra.parts = JSON.parse(JSON.stringify(infoExtra.parts));
  } else {
    delete extra.parts;
  }
  updated.extra = extra;

  return updated;
}

export function withGreetingSwipes(messages, card) {
  if (messages.length !== 1) return null;
  const message = messages[0];
  if (!message || message.is_user || message.is_system || message.gen_started) return null;

  const available = normalizeGreetings(card?.first_mes, card?.alternate_greetings);
  if (!available.length) return null;

  const swipes = Array.isArray(message.swipes) && message.swipes.length
    ? [...message.swipes]
    : [String(message.mes ?? '')];
  let added = false;
  for (const greeting of available) {
    if (swipes.includes(greeting)) continue;
    swipes.push(greeting);
    added = true;
  }
  if (!added) return null;

  const info = Array.isArray(message.swipe_info) ? [...message.swipe_info] : [];
  while (info.length < swipes.length) info.push({ extra: {} });

  const current = typeof message.swipe_id === 'number' && Number.isInteger(message.swipe_id) && message.swipe_id >= 0 && message.swipe_id < swipes.length
    ? message.swipe_id
    : 0;

  return [{
    ...message,
    mes: swipes[current],
    swipes,
    swipe_id: current,
    swipe_info: info
  }];
}

export function withGroupGreetingSwipes(messages, groups) {
  if (messages.length !== 1) return null;
  const message = messages[0];
  if (!message || message.is_user || message.is_system || message.gen_started) return null;
  if (Array.isArray(message.extra?.parts) && message.extra.parts.length > 0) return null;

  const sources = (Array.isArray(groups) ? groups : [])
    .map(group => ({
      speaker: group?.speaker && typeof group.speaker === 'object' ? group.speaker : null,
      greetings: Array.isArray(group?.greetings) ? group.greetings.map(text => String(text ?? '')) : []
    }))
    .filter(group => group.greetings.some(text => text.trim()));

  const swipes = [];
  const info = [];
  const seen = new Set();
  const push = (text, speaker, previous) => {
    const value = String(text ?? '');
    if (!value.trim()) return;
    const key = `${speaker?.id || speaker?.name || ''}\u0000${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    swipes.push(value);
    const source = previous && typeof previous === 'object' ? { ...previous } : {};
    const extra = source.extra && typeof source.extra === 'object' && !Array.isArray(source.extra) ? { ...source.extra } : {};
    if (speaker && (speaker.id || speaker.name)) extra.speaker = { id: speaker.id || '', name: speaker.name || '' };
    info.push({ ...source, extra });
  };

  const existing = Array.isArray(message.swipes) && message.swipes.length
    ? message.swipes
    : [String(message.mes ?? '')];
  const existingInfo = Array.isArray(message.swipe_info) ? message.swipe_info : [];
  existing.forEach((text, index) => {
    let speaker = null;
    const previous = Array.isArray(message.swipe_info) ? message.swipe_info[index] : null;
    if (previous?.extra?.speaker && typeof previous.extra.speaker === 'object') {
      speaker = previous.extra.speaker;
    } else {
      const matched = sources.find(group => group.greetings.includes(text));
      if (matched) speaker = matched.speaker;
      else if (message.name) speaker = { id: '', name: message.name };
    }
    push(text, speaker, previous);
  });

  for (const source of sources) {
    for (const greeting of source.greetings) push(greeting, source.speaker, null);
  }
  if (swipes.length === 0) return null;

  const current = Number.isInteger(message.swipe_id) && message.swipe_id >= 0 && message.swipe_id < swipes.length
    ? message.swipe_id
    : 0;
  const currentInfo = info[current];
  const speaker = currentInfo?.extra?.speaker;
  const next = {
    ...message,
    ...(speaker?.name ? { name: speaker.name } : {}),
    mes: swipes[current],
    swipes,
    swipe_id: current,
    swipe_info: info
  };
  const unchanged = swipes.length === existing.length
    && swipes.every((text, index) => text === existing[index])
    && JSON.stringify(info) === JSON.stringify(existingInfo)
    && next.mes === message.mes
    && next.swipe_id === message.swipe_id
    && next.name === message.name;
  return unchanged ? null : [next];
}
