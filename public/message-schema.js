import { cloneJson, isPlainObject } from './primitives.js';
import { textSegmentOrder } from './round-text.js';

export const CHAT_FORMAT = 'littletavern-chat';
export const CHAT_FORMAT_VERSION = 2;
const MESSAGE_ROLES = ['assistant', 'user', 'system'];
const SEGMENT_TYPES = ['reasoning', 'text'];
const LEGACY_MESSAGE_FIELDS = ['mes', 'extra', 'swipe_id', 'swipe_info', 'send_date', 'gen_started', 'gen_finished', 'is_user', 'is_system'];
const FORBIDDEN_GENERATION_FIELDS = ['promptContext', 'segments', 'lorebookKeywords', 'messages'];
const IMAGE_RECORD_KEYS = new Set(['id', 'path', 'mime', 'width', 'height', 'modelVisible', 'fullsize', 'prompt', 'profile']);

export function tokenProbability(entry) {
  return Number.isFinite(entry?.logprob) ? Math.exp(entry.logprob) : null;
}

function schemaError(path, message) {
  return new TypeError(`${path}: ${message}`);
}

function reportError(errors, path, message) {
  if (errors) {
    errors.push(`${path} ${message}`);
    return;
  }
  throw schemaError(path, message);
}

function reportOptionalError(errors, path, message) {
  if (errors) errors.push(`${path} ${message}`);
}

function requireString(input, path, errors) {
  if (typeof input !== 'string' || !input) {
    reportError(errors, path, 'must be a non-empty string');
    return '';
  }
  return input;
}

function requireStringValue(input, path, errors) {
  if (typeof input !== 'string') {
    reportError(errors, path, 'must be a string');
    return '';
  }
  return input;
}

function requirePlainObject(input, path, errors) {
  if (!isPlainObject(input)) {
    reportError(errors, path, 'must be an object');
    return false;
  }
  return true;
}

function optionalText(value) {
  return typeof value === 'string' && value ? value : undefined;
}

function optionalObject(value) {
  if (!isPlainObject(value)) return undefined;
  const cloned = cloneJson(value);
  return Object.keys(cloned).length > 0 ? cloned : undefined;
}

function extensionMap(value) {
  if (!isPlainObject(value)) return undefined;
  const map = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!key || entry === undefined) continue;
    map[key] = cloneJson(entry);
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

function createAnchorPoint(input, path, errors) {
  if (!requirePlainObject(input, path, errors)) return null;
  const segmentId = requireString(input.segmentId, `${path}.segmentId`, errors);
  if (!Number.isInteger(input.offset) || input.offset < 0) {
    reportError(errors, `${path}.offset`, 'must be a non-negative integer');
  }
  return { segmentId, offset: Number.isInteger(input.offset) && input.offset >= 0 ? input.offset : 0 };
}

function createAnchor(input, path, errors) {
  if (!requirePlainObject(input, path, errors)) return null;
  return {
    start: createAnchorPoint(input.start, `${path}.start`, errors),
    end: createAnchorPoint(input.end, `${path}.end`, errors)
  };
}

function parseImageIds(value, path, errors) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    reportOptionalError(errors, path, 'must be a non-empty array when present');
    return undefined;
  }
  const ids = [];
  value.forEach((id, index) => {
    if (typeof id !== 'string' || !id) {
      reportOptionalError(errors, `${path}[${index}]`, 'must be a non-empty string');
      return;
    }
    ids.push(id);
  });
  return ids.length > 0 ? ids : undefined;
}

function parseTokenEntry(input, path, errors) {
  if (!requirePlainObject(input, path, errors)) return null;
  if (typeof input.token !== 'string') {
    reportError(errors, `${path}.token`, 'must be a string');
    return null;
  }
  if ('probability' in input) reportOptionalError(errors, `${path}.probability`, 'must not be persisted');
  if ('reasoning' in input) reportOptionalError(errors, `${path}.reasoning`, 'must not be persisted');
  if (input.logprob !== undefined && input.logprob !== null && (typeof input.logprob !== 'number' || !Number.isFinite(input.logprob))) {
    reportOptionalError(errors, `${path}.logprob`, 'must be a finite number, null, or absent');
  }
  const entry = { token: input.token };
  if (Number.isFinite(input.logprob)) entry.logprob = input.logprob;
  if (input.alternatives !== undefined) {
    if (!Array.isArray(input.alternatives) || input.alternatives.length === 0) {
      reportOptionalError(errors, `${path}.alternatives`, 'must be a non-empty array when present');
    }
    if (Array.isArray(input.alternatives)) {
      const alternatives = [];
      input.alternatives.forEach((item, index) => {
        const alternativePath = `${path}.alternatives[${index}]`;
        if (!isPlainObject(item)) {
          reportOptionalError(errors, alternativePath, 'must be an object');
          return;
        }
        if (typeof item.token !== 'string') reportOptionalError(errors, `${alternativePath}.token`, 'must be a string');
        if ('probability' in item) reportOptionalError(errors, `${alternativePath}.probability`, 'must not be persisted');
        if ('reasoning' in item) reportOptionalError(errors, `${alternativePath}.reasoning`, 'must not be persisted');
        if ('alternatives' in item) reportOptionalError(errors, `${alternativePath}.alternatives`, 'must not be nested');
        if (
          item.logprob !== undefined
          && item.logprob !== null
          && (typeof item.logprob !== 'number' || !Number.isFinite(item.logprob))
        ) {
          reportOptionalError(errors, `${alternativePath}.logprob`, 'must be a finite number, null, or absent');
        }
        if (typeof item.token !== 'string') return;
        const alternative = { token: item.token };
        if (Number.isFinite(item.logprob)) alternative.logprob = item.logprob;
        alternatives.push(alternative);
      });
      if (alternatives.length > 0) entry.alternatives = alternatives;
    }
  }
  return entry;
}

export function createTokenEntry(input, path = 'token') {
  return parseTokenEntry(input, path, null);
}

function completeTokenEntries(tokens) {
  return Array.isArray(tokens)
    && tokens.length > 0
    && tokens.every(entry => isPlainObject(entry) && typeof entry.token === 'string');
}

function tokensJoinRaw(raw, tokens) {
  return typeof raw === 'string'
    && completeTokenEntries(tokens)
    && tokens.map(entry => entry.token).join('') === raw;
}

function reportTokenCoverage(raw, tokens, path, errors) {
  if (!Array.isArray(tokens) || tokens.length === 0) return;
  if (!completeTokenEntries(tokens) || typeof raw !== 'string') return;
  if (tokens.map(entry => entry.token).join('') === raw) return;
  reportError(errors, `${path}.tokens`, 'must join exactly to raw');
}

function parseSegment(input, path, errors) {
  if (!requirePlainObject(input, path, errors)) return null;
  if (!SEGMENT_TYPES.includes(input.type)) reportError(errors, `${path}.type`, 'must be reasoning or text');
  const segment = {
    id: requireString(input.id, `${path}.id`, errors),
    type: SEGMENT_TYPES.includes(input.type) ? input.type : 'text',
    raw: requireStringValue(input.raw, `${path}.raw`, errors)
  };
  if (segment.type === 'reasoning') {
    if (input.signature !== undefined && (typeof input.signature !== 'string' || !input.signature)) {
      reportOptionalError(errors, `${path}.signature`, 'must be a non-empty string when present');
    }
    const signature = optionalText(input.signature);
    if (signature !== undefined) segment.signature = signature;
  } else if (input.signature !== undefined) {
    reportOptionalError(errors, `${path}.signature`, 'is only valid on reasoning segments');
  }
  if (typeof input.edited === 'boolean') segment.edited = input.edited;
  else if (input.edited !== undefined) {
    reportOptionalError(errors, `${path}.edited`, 'must be a boolean when present');
  }
  if (input.tokens !== undefined) {
    if (!Array.isArray(input.tokens) || input.tokens.length === 0) {
      reportOptionalError(errors, `${path}.tokens`, 'must be a non-empty array when present');
    }
    if (Array.isArray(input.tokens)) {
      const tokens = [];
      input.tokens.forEach((entry, index) => {
        const parsed = parseTokenEntry(entry, `${path}.tokens[${index}]`, errors);
        if (parsed) tokens.push(parsed);
      });
      if (tokens.length > 0) segment.tokens = tokens;
    }
  }
  return segment;
}

export function createTextSegment(raw, options = {}, path = 'segment') {
  return parseSegment({ ...options, id: options.id, type: 'text', raw }, path, null);
}

export function createReasoningSegment(raw, options = {}, path = 'segment') {
  return parseSegment({ ...options, id: options.id, type: 'reasoning', raw }, path, null);
}

function parseInlineExecution(input, path, errors) {
  if (!requirePlainObject(input, path, errors)) return null;
  const execution = {
    id: requireString(input.id, `${path}.id`, errors),
    name: requireString(input.name, `${path}.name`, errors),
    anchor: createAnchor(input.anchor, `${path}.anchor`, errors)
  };
  if (input.arguments !== undefined) {
    if (!isPlainObject(input.arguments)) {
      reportOptionalError(errors, `${path}.arguments`, 'must be a plain object when present');
    }
    const args = optionalObject(input.arguments);
    if (args !== undefined) execution.arguments = args;
  }
  if (input.supersededSpan !== undefined) {
    if (!isPlainObject(input.supersededSpan)) {
      reportOptionalError(errors, `${path}.supersededSpan`, 'must be an object');
    } else {
      execution.supersededSpan = createAnchor(input.supersededSpan, `${path}.supersededSpan`, errors);
    }
  }
  for (const key of ['stripFromDisplay', 'stripFromHistory']) {
    if (typeof input[key] === 'boolean') execution[key] = input[key];
    else if (input[key] !== undefined) {
      reportOptionalError(errors, `${path}.${key}`, 'must be a boolean when present');
    }
  }
  for (const key of ['status', 'display', 'error']) {
    if (input[key] !== undefined && (typeof input[key] !== 'string' || !input[key])) {
      reportOptionalError(errors, `${path}.${key}`, 'must be a non-empty string when present');
    }
    const value = optionalText(input[key]);
    if (value !== undefined) execution[key] = value;
  }
  if (input.data !== undefined) {
    if (!isPlainObject(input.data)) reportOptionalError(errors, `${path}.data`, 'must be a plain object when present');
    const data = optionalObject(input.data);
    if (data !== undefined) execution.data = data;
  }
  const imageIds = parseImageIds(input.imageIds, `${path}.imageIds`, errors);
  if (imageIds !== undefined) execution.imageIds = imageIds;
  return execution;
}

export function createInlineExecution(input, path = 'inlineExecution') {
  return parseInlineExecution(input, path, null);
}

function parseToolEntry(input, path, errors) {
  if (!requirePlainObject(input, path, errors)) return null;
  const tool = {
    callId: requireString(input.callId, `${path}.callId`, errors),
    name: requireString(input.name, `${path}.name`, errors),
    arguments: typeof input.arguments === 'string' ? input.arguments : '',
    result: typeof input.result === 'string' ? input.result : ''
  };
  for (const key of ['arguments', 'result']) {
    if (input[key] !== undefined && typeof input[key] !== 'string') {
      reportOptionalError(errors, `${path}.${key}`, 'must be a string');
    }
  }
  for (const key of ['display', 'error']) {
    if (input[key] !== undefined && (typeof input[key] !== 'string' || !input[key])) {
      reportOptionalError(errors, `${path}.${key}`, 'must be a non-empty string when present');
    }
    const value = optionalText(input[key]);
    if (value !== undefined) tool[key] = value;
  }
  if (input.data !== undefined) {
    if (!isPlainObject(input.data)) reportOptionalError(errors, `${path}.data`, 'must be a plain object when present');
    const data = optionalObject(input.data);
    if (data !== undefined) tool.data = data;
  }
  if (input.hidden === true) tool.hidden = true;
  else if (input.hidden !== undefined && typeof input.hidden !== 'boolean') {
    reportOptionalError(errors, `${path}.hidden`, 'must be a boolean when present');
  }
  const imageIds = parseImageIds(input.imageIds, `${path}.imageIds`, errors);
  if (imageIds !== undefined) tool.imageIds = imageIds;
  return tool;
}

export function createToolEntry(input, path = 'tool') {
  return parseToolEntry(input, path, null);
}

function parseRound(input, path, errors) {
  if (!requirePlainObject(input, path, errors)) return null;
  if (input.segments === undefined) {
    reportOptionalError(errors, `${path}.segments`, 'must be an array');
  } else if (!Array.isArray(input.segments)) {
    reportError(errors, `${path}.segments`, 'must be an array');
  }
  const segments = Array.isArray(input.segments)
    ? input.segments.map((segment, index) => parseSegment(segment, `${path}.segments[${index}]`, errors)).filter(Boolean)
    : [];
  const round = { segments };
  for (const key of ['inlineExecutions', 'tools']) {
    if (input[key] === undefined) continue;
    if (!Array.isArray(input[key]) || input[key].length === 0) {
      reportOptionalError(errors, `${path}.${key}`, 'must be a non-empty array when present');
      continue;
    }
    const parse = key === 'inlineExecutions' ? parseInlineExecution : parseToolEntry;
    const entries = input[key]
      .map((entry, index) => parse(entry, `${path}.${key}[${index}]`, errors))
      .filter(Boolean);
    if (entries.length > 0) round[key] = entries;
  }
  return round;
}

export function createRound(input, path = 'round') {
  return parseRound(input, path, null);
}

function parseImageRecord(input, path, errors) {
  if (!requirePlainObject(input, path, errors)) return null;
  const image = {
    id: requireString(input.id, `${path}.id`, errors),
    path: requireString(input.path, `${path}.path`, errors)
  };
  for (const key of ['mime', 'prompt', 'profile']) {
    if (input[key] !== undefined && (typeof input[key] !== 'string' || !input[key])) {
      reportOptionalError(errors, `${path}.${key}`, 'must be a non-empty string when present');
    }
    const value = optionalText(input[key]);
    if (value !== undefined) image[key] = value;
  }
  for (const key of ['width', 'height']) {
    if (Number.isInteger(input[key]) && input[key] > 0) image[key] = input[key];
    else if (input[key] !== undefined) {
      reportOptionalError(errors, `${path}.${key}`, 'must be a positive integer when present');
    }
  }
  for (const key of ['modelVisible', 'fullsize']) {
    if (typeof input[key] === 'boolean') image[key] = input[key];
    else if (input[key] !== undefined) {
      reportOptionalError(errors, `${path}.${key}`, 'must be a boolean when present');
    }
  }
  for (const [key, value] of Object.entries(input)) {
    if (IMAGE_RECORD_KEYS.has(key) || value === undefined || value === null) continue;
    image[key] = cloneJson(value);
  }
  return image;
}

export function createImageRecord(input, path = 'image') {
  return parseImageRecord(input, path, null);
}

function parseAttachments(input, path, errors) {
  if (!isPlainObject(input)) {
    reportOptionalError(errors, path, 'must be a plain object');
    return undefined;
  }
  if (input.images !== undefined && !Array.isArray(input.images)) {
    reportOptionalError(errors, `${path}.images`, 'must be an array');
  }
  if (!Array.isArray(input.images) || input.images.length === 0) return undefined;
  const images = input.images
    .map((image, index) => parseImageRecord(image, `${path}.images[${index}]`, errors))
    .filter(Boolean);
  return images.length > 0 ? { images } : undefined;
}

export function createAttachments(input, path = 'attachments') {
  return parseAttachments(input, path, null);
}

function parseSpeaker(input, path, errors) {
  if (!isPlainObject(input)) {
    reportOptionalError(errors, path, 'must be an object');
    return undefined;
  }
  if (input.id !== undefined && typeof input.id !== 'string') {
    reportOptionalError(errors, `${path}.id`, 'must be a string');
  }
  if (input.name !== undefined && typeof input.name !== 'string') {
    reportOptionalError(errors, `${path}.name`, 'must be a string');
  }
  const speaker = {};
  const id = optionalText(input.id);
  if (id !== undefined) speaker.id = id;
  const name = optionalText(input.name);
  if (name !== undefined) speaker.name = name;
  return Object.keys(speaker).length > 0 ? speaker : undefined;
}

function parseContinueFromBoundary(input, path, errors) {
  if (!Number.isInteger(input?.round) || input.round < 0) {
    reportError(errors, `${path}.round`, 'must be a non-negative integer');
    return false;
  }
  if (!Number.isInteger(input?.segment) || input.segment < 0) {
    reportError(errors, `${path}.segment`, 'must be a non-negative integer');
    return false;
  }
  return true;
}

function parseContinueFrom(input, path, errors) {
  if (!requirePlainObject(input, path, errors)) return null;
  parseContinueFromBoundary(input, path, errors);
  return {
    round: Number.isInteger(input.round) && input.round >= 0 ? input.round : 0,
    segment: Number.isInteger(input.segment) && input.segment >= 0 ? input.segment : 0
  };
}

function parseParent(input, path, errors) {
  if (!isPlainObject(input)) {
    reportOptionalError(errors, path, 'must be an object');
    return undefined;
  }
  if (typeof input.swipeId !== 'string' || !input.swipeId) {
    reportOptionalError(errors, `${path}.swipeId`, 'must be a non-empty string');
    return undefined;
  }
  const parent = { swipeId: input.swipeId };
  if (input.cut !== undefined) {
    if (!isPlainObject(input.cut)) {
      reportOptionalError(errors, `${path}.cut`, 'must be an object');
    } else {
      const cut = {};
      for (const key of ['round', 'segment', 'charOffset', 'tokenIndex']) {
        if (Number.isInteger(input.cut[key]) && input.cut[key] >= 0) cut[key] = input.cut[key];
        else if (input.cut[key] !== undefined) {
          reportOptionalError(errors, `${path}.cut.${key}`, 'must be a non-negative integer');
        }
      }
      if (typeof input.cut.replacementToken === 'string') cut.replacementToken = input.cut.replacementToken;
      else if (input.cut.replacementToken !== undefined) {
        reportOptionalError(errors, `${path}.cut.replacementToken`, 'must be a string');
      }
      if (Object.keys(cut).length > 0) parent.cut = cut;
    }
  }
  return parent;
}

function parseGeneration(input, path, errors) {
  if (input === undefined) return undefined;
  if (!isPlainObject(input)) {
    reportOptionalError(errors, path, 'must be a plain object');
    return undefined;
  }
  for (const key of FORBIDDEN_GENERATION_FIELDS) {
    if (key in input) reportError(errors, `${path}.${key}`, 'must stay out of swipe generation metadata');
  }
  const generation = {};
  for (const [key, value] of Object.entries(input)) {
    if (FORBIDDEN_GENERATION_FIELDS.includes(key)) continue;
    if (value !== undefined) generation[key] = cloneJson(value);
  }
  return Object.keys(generation).length > 0 ? generation : undefined;
}

function parseSwipe(input, path, errors) {
  if (!requirePlainObject(input, path, errors)) return null;
  const swipe = { id: requireString(input.id, `${path}.id`, errors) };
  if (input.speaker !== undefined) {
    const speaker = parseSpeaker(input.speaker, `${path}.speaker`, errors);
    if (speaker !== undefined) swipe.speaker = speaker;
  }
  for (const key of ['createdAt', 'startedAt', 'finishedAt', 'diagnosticsRef']) {
    if (input[key] !== undefined && (typeof input[key] !== 'string' || !input[key])) {
      reportOptionalError(errors, `${path}.${key}`, 'must be a non-empty string when present');
    }
    const value = optionalText(input[key]);
    if (value !== undefined) swipe[key] = value;
  }
  if (input.continueFrom === null) {
    reportOptionalError(errors, `${path}.continueFrom`, 'must be an object');
  } else if (input.continueFrom !== undefined) {
    const continueFrom = parseContinueFrom(input.continueFrom, `${path}.continueFrom`, errors);
    if (continueFrom) swipe.continueFrom = continueFrom;
  }
  if (input.parent !== undefined) {
    const parent = parseParent(input.parent, `${path}.parent`, errors);
    if (parent !== undefined) swipe.parent = parent;
  }
  if (!Array.isArray(input.rounds) || input.rounds.length === 0) {
    reportError(errors, `${path}.rounds`, 'must be a non-empty array');
  }
  const rounds = Array.isArray(input.rounds)
    ? input.rounds.map((round, index) => parseRound(round, `${path}.rounds[${index}]`, errors)).filter(Boolean)
    : [];
  swipe.rounds = rounds;
  if (typeof input.unaligned === 'boolean') swipe.unaligned = input.unaligned;
  else if (input.unaligned !== undefined) {
    reportOptionalError(errors, `${path}.unaligned`, 'must be a boolean when present');
  }
  if (input.images !== undefined) {
    if (!Array.isArray(input.images) || input.images.length === 0) {
      reportOptionalError(errors, `${path}.images`, 'must be a non-empty array when present');
    } else {
      const images = input.images
        .map((image, index) => parseImageRecord(image, `${path}.images[${index}]`, errors))
        .filter(Boolean);
      if (images.length > 0) swipe.images = images;
    }
  }
  if (input.generation !== undefined) {
    const generation = parseGeneration(input.generation, `${path}.generation`, errors);
    if (generation !== undefined) swipe.generation = generation;
  }
  if (input.extensions !== undefined) {
    if (!isPlainObject(input.extensions)) {
      reportOptionalError(errors, `${path}.extensions`, 'must be a plain object');
    } else {
      const extensions = extensionMap(input.extensions);
      if (extensions !== undefined) swipe.extensions = extensions;
    }
  }
  return swipe;
}

export function createSwipe(input, path = 'swipe') {
  return parseSwipe(input, path, null);
}

export function isCanonicalMessage(message) {
  return Boolean(message)
    && typeof message === 'object'
    && typeof message.role === 'string'
    && typeof message.activeSwipeId === 'string'
    && Array.isArray(message.swipes);
}

function parseMessage(input, path, errors) {
  if (!requirePlainObject(input, path, errors)) return null;
  if (!MESSAGE_ROLES.includes(input.role)) reportError(errors, `${path}.role`, 'must be assistant, user, or system');
  for (const key of LEGACY_MESSAGE_FIELDS) {
    if (key in input) reportError(errors, `${path}.${key}`, 'must not be present in the canonical message shape');
  }
  const message = {
    id: requireString(input.id, `${path}.id`, errors),
    role: MESSAGE_ROLES.includes(input.role) ? input.role : 'assistant'
  };
  if (input.name !== undefined && (typeof input.name !== 'string' || !input.name)) {
    reportOptionalError(errors, `${path}.name`, 'must be a non-empty string when present');
  }
  const name = optionalText(input.name);
  if (name !== undefined) message.name = name;
  message.createdAt = requireString(input.createdAt, `${path}.createdAt`, errors);
  if (input.extensions !== undefined) {
    if (!isPlainObject(input.extensions)) {
      reportOptionalError(errors, `${path}.extensions`, 'must be a plain object');
    } else {
      const extensions = extensionMap(input.extensions);
      if (extensions !== undefined) message.extensions = extensions;
    }
  }
  if (input.attachments !== undefined) {
    const attachments = parseAttachments(input.attachments, `${path}.attachments`, errors);
    if (attachments !== undefined) message.attachments = attachments;
  }
  message.activeSwipeId = requireString(input.activeSwipeId, `${path}.activeSwipeId`, errors);
  if (!Array.isArray(input.swipes) || input.swipes.length === 0) {
    reportError(errors, `${path}.swipes`, 'must be a non-empty array');
  }
  const swipes = Array.isArray(input.swipes)
    ? input.swipes.map((swipe, index) => parseSwipe(swipe, `${path}.swipes[${index}]`, errors)).filter(Boolean)
    : [];
  message.swipes = swipes;
  if (Array.isArray(input.swipes) && input.swipes.length > 0 && !swipes.some(swipe => swipe.id === message.activeSwipeId)) {
    reportError(errors, `${path}.activeSwipeId`, 'must reference a swipe on the message');
  }
  return message;
}

export function createMessage(input, path = 'message') {
  return parseMessage(input, path, null);
}

function withExtensionEntry(target, extensionId, value) {
  const extensions = { ...(target.extensions || {}) };
  if (value === undefined) delete extensions[extensionId];
  else extensions[extensionId] = value;
  const next = { ...target };
  if (Object.keys(extensions).length > 0) next.extensions = extensions;
  else delete next.extensions;
  return next;
}

export function withMessageExtension(message, extensionId, value) {
  if (!isCanonicalMessage(message)) return message;
  return withExtensionEntry(message, extensionId, value);
}

export function withSwipeExtension(message, extensionId, value) {
  if (!isCanonicalMessage(message)) return message;
  const swipe = message.swipes.find(item => item.id === message.activeSwipeId) || message.swipes[0];
  if (!swipe) return message;
  const nextSwipe = withExtensionEntry(swipe, extensionId, value);
  return {
    ...message,
    swipes: message.swipes.map(item => (item === swipe ? nextSwipe : item))
  };
}

function anchorOrderMap(round) {
  const map = new Map();
  for (const entry of textSegmentOrder(round).entries) {
    map.set(entry.id, { start: entry.start, end: entry.end });
  }
  return map;
}

function anchorPointErrors(round, point, path, orderMap, errors) {
  if (!isPlainObject(point) || typeof point.segmentId !== 'string' || !point.segmentId
    || !Number.isInteger(point.offset) || point.offset < 0) {
    return null;
  }
  const segment = Array.isArray(round?.segments)
    ? round.segments.find(item => item?.id === point.segmentId)
    : null;
  if (!segment) {
    reportError(errors, path, 'segmentId must reference a segment in the same round');
    return null;
  }
  if (segment.type !== 'text') {
    reportError(errors, path, 'must reference a text segment');
    return null;
  }
  if (typeof segment.raw !== 'string' || point.offset > segment.raw.length) {
    reportError(errors, `${path}.offset`, 'is outside the referenced segment');
    return null;
  }
  const bounds = orderMap.get(point.segmentId);
  return bounds ? bounds.start + point.offset : null;
}

function anchorErrors(round, anchor, path, orderMap, errors) {
  if (!isPlainObject(anchor)) return { start: null, end: null };
  const start = anchorPointErrors(round, anchor.start, `${path}.start`, orderMap, errors);
  const end = anchorPointErrors(round, anchor.end, `${path}.end`, orderMap, errors);
  if (start !== null && end !== null && start > end) reportError(errors, path, 'start must be at or before end');
  else if (start !== null && end !== null && start === end) reportError(errors, path, 'must span at least one character');
  return { start, end };
}

function samePoint(left, right) {
  return isPlainObject(left) && isPlainObject(right)
    && left.segmentId === right.segmentId
    && left.offset === right.offset;
}

function inlineExecutionCrossErrors(round, execution, path, orderMap, errors) {
  if (!isPlainObject(execution)) return { effectiveStart: null, anchorStart: null, anchorEnd: null };
  if (!isPlainObject(execution.anchor)) return { effectiveStart: null, anchorStart: null, anchorEnd: null };
  const anchor = anchorErrors(round, execution.anchor, `${path}.anchor`, orderMap, errors);
  if (isPlainObject(execution.anchor?.end) && execution.anchor.end.offset === 0) {
    reportError(errors, `${path}.anchor.end.offset`, 'must be greater than zero');
  }
  let effectiveStart = anchor.start;
  if (execution.supersededSpan !== undefined) {
    if (!isPlainObject(execution.supersededSpan)) {
      return { effectiveStart, anchorStart: anchor.start, anchorEnd: anchor.end };
    }
    const superseded = anchorErrors(round, execution.supersededSpan, `${path}.supersededSpan`, orderMap, errors);
    if (isPlainObject(execution.supersededSpan?.end) && execution.supersededSpan.end.offset === 0) {
      reportError(errors, `${path}.supersededSpan.end.offset`, 'must be greater than zero');
    }
    if (!samePoint(execution.supersededSpan?.end, execution.anchor?.start)) {
      reportError(errors, `${path}.supersededSpan.end`, 'must equal anchor.start');
    }
    effectiveStart = superseded.start;
  }
  return { effectiveStart, anchorStart: anchor.start, anchorEnd: anchor.end };
}

function roundCrossErrors(round, path, errors) {
  if (!isPlainObject(round)) return;
  if (Array.isArray(round.segments)) {
    round.segments.forEach((segment, index) => {
      if (!isPlainObject(segment)) return;
      reportTokenCoverage(segment.raw, segment.tokens, `${path}.segments[${index}]`, errors);
    });
  }
  if (!Array.isArray(round.inlineExecutions)) return;
  const orderMap = anchorOrderMap(round);
  let previousEnd = null;
  round.inlineExecutions.forEach((execution, index) => {
    const executionPath = `${path}.inlineExecutions[${index}]`;
    const analysis = inlineExecutionCrossErrors(round, execution, executionPath, orderMap, errors);
    if (
      execution?.supersededSpan !== undefined
      && analysis.effectiveStart !== null
      && analysis.anchorStart !== null
      && analysis.effectiveStart > analysis.anchorStart
    ) {
      reportError(errors, `${executionPath}.supersededSpan.start`, 'must be at or before anchor.start');
    }
    if (previousEnd !== null && analysis.effectiveStart !== null && analysis.effectiveStart < previousEnd) {
      reportError(errors, executionPath, 'must be ordered and non-overlapping with the previous inline execution');
    }
    previousEnd = analysis.anchorEnd;
  });
}

function continueFromBoundaryErrors(swipe, path, errors) {
  const cut = swipe?.continueFrom;
  if (cut === undefined) return;
  if (!isPlainObject(cut) || !Number.isInteger(cut.round) || cut.round < 0 || !Number.isInteger(cut.segment) || cut.segment < 0) return;
  const rounds = Array.isArray(swipe.rounds) ? swipe.rounds : [];
  if (cut.round >= rounds.length) {
    reportError(errors, `${path}.round`, 'must reference a materialized round');
    return;
  }
  const segments = Array.isArray(rounds[cut.round]?.segments) ? rounds[cut.round].segments : [];
  if (cut.segment > segments.length) reportError(errors, `${path}.segment`, 'must be at or before the segment count');
}

function swipeCrossErrors(swipe, path, errors) {
  if (!isPlainObject(swipe)) return;
  if (Array.isArray(swipe.rounds)) {
    const seenIds = new Set();
    swipe.rounds.forEach((round, roundIndex) => {
      const roundPath = `${path}.rounds[${roundIndex}]`;
      roundCrossErrors(round, roundPath, errors);
      if (!Array.isArray(round?.segments)) return;
      round.segments.forEach((segment, segmentIndex) => {
        if (typeof segment?.id !== 'string' || !segment.id) return;
        if (seenIds.has(segment.id)) reportError(errors, `${roundPath}.segments[${segmentIndex}].id`, 'is duplicated in the swipe');
        else seenIds.add(segment.id);
      });
      if (Array.isArray(round?.inlineExecutions)) {
        round.inlineExecutions.forEach((execution, executionIndex) => {
          if (typeof execution?.id !== 'string' || !execution.id) return;
          if (seenIds.has(execution.id)) {
            reportError(errors, `${roundPath}.inlineExecutions[${executionIndex}].id`, 'is duplicated in the swipe');
          } else {
            seenIds.add(execution.id);
          }
        });
      }
    });
  }
  if (Array.isArray(swipe.images)) {
    const imageIds = new Set();
    swipe.images.forEach((image, index) => {
      if (typeof image?.id !== 'string' || !image.id) return;
      if (imageIds.has(image.id)) reportError(errors, `${path}.images[${index}].id`, 'is duplicated in the swipe');
      else imageIds.add(image.id);
    });
  }
  continueFromBoundaryErrors(swipe, `${path}.continueFrom`, errors);
}

function referencedImageErrors(rounds, allowedIds, path, errors) {
  if (!Array.isArray(rounds)) return;
  rounds.forEach((round, roundIndex) => {
    const roundPath = `${path}.rounds[${roundIndex}]`;
    if (Array.isArray(round?.tools)) {
      round.tools.forEach((tool, toolIndex) => {
        if (!Array.isArray(tool?.imageIds)) return;
        tool.imageIds.forEach((id, imageIndex) => {
          if (typeof id === 'string' && !allowedIds.has(id)) {
            reportError(errors, `${roundPath}.tools[${toolIndex}].imageIds[${imageIndex}]`, 'references a missing image');
          }
        });
      });
    }
    if (Array.isArray(round?.inlineExecutions)) {
      round.inlineExecutions.forEach((execution, executionIndex) => {
        if (!Array.isArray(execution?.imageIds)) return;
        execution.imageIds.forEach((id, imageIndex) => {
          if (typeof id === 'string' && !allowedIds.has(id)) {
            reportError(errors, `${roundPath}.inlineExecutions[${executionIndex}].imageIds[${imageIndex}]`, 'references a missing image');
          }
        });
      });
    }
  });
}

function messageCrossErrors(message, path, errors) {
  if (!isPlainObject(message)) return;
  const attachmentImageIds = new Set();
  if (Array.isArray(message.attachments?.images)) {
    message.attachments.images.forEach((image, index) => {
      if (typeof image?.id !== 'string' || !image.id) return;
      if (attachmentImageIds.has(image.id)) reportError(errors, `${path}.attachments.images[${index}].id`, 'is duplicated in attachments');
      else attachmentImageIds.add(image.id);
    });
  }
  if (!Array.isArray(message.swipes) || message.swipes.length === 0) return;
  const swipeIds = new Set();
  const seenRounds = new Set();
  const seenImages = new Set();
  message.swipes.forEach((swipe, index) => {
    const swipePath = `${path}.swipes[${index}]`;
    swipeCrossErrors(swipe, swipePath, errors);
    if (typeof swipe?.id !== 'string' || !swipe.id) return;
    if (swipeIds.has(swipe.id)) reportError(errors, `${swipePath}.id`, 'is duplicated on the message');
    else swipeIds.add(swipe.id);
    if (Array.isArray(swipe.rounds)) {
      swipe.rounds.forEach((round, roundIndex) => {
        if (!isPlainObject(round)) return;
        if (seenRounds.has(round)) reportError(errors, `${swipePath}.rounds[${roundIndex}]`, 'must not be shared across swipes');
        else seenRounds.add(round);
      });
    }
    const allowedImageIds = new Set(attachmentImageIds);
    if (Array.isArray(swipe.images)) {
      for (const image of swipe.images) {
        if (!isPlainObject(image)) continue;
        if (seenImages.has(image)) reportError(errors, `${swipePath}.images`, 'must not share image records across swipes');
        else seenImages.add(image);
        if (typeof image?.id === 'string' && image.id) allowedImageIds.add(image.id);
      }
    }
    if (Array.isArray(swipe.rounds)) referencedImageErrors(swipe.rounds, allowedImageIds, swipePath, errors);
  });
}

function parseMessageWithCrossErrors(input, path, errors) {
  const message = parseMessage(input, path, errors);
  messageCrossErrors(input, path, errors);
  return message;
}

export function messageInvariantErrors(message, path = 'message') {
  const errors = [];
  parseMessageWithCrossErrors(message, path, errors);
  return errors;
}

export function normalizeMessage(input, path = 'message') {
  const errors = [];
  const message = parseMessageWithCrossErrors(input, path, errors);
  if (errors.length > 0) throw new Error(`Invalid message invariants:\n${errors.join('\n')}`);
  return message;
}

export function chatInvariantErrors(messages, path = 'messages', options = {}) {
  if (!Array.isArray(messages)) return [`${path} must be an array`];
  const errors = [];
  const ids = new Set();
  const validateMessages = options.validateMessages !== false;
  messages.forEach((message, index) => {
    const messagePath = `${path}[${index}]`;
    if (validateMessages) errors.push(...messageInvariantErrors(message, messagePath));
    if (typeof message?.id !== 'string' || !message.id) {
      if (!validateMessages) reportError(errors, `${messagePath}.id`, 'must be a non-empty string');
      return;
    }
    if (ids.has(message.id)) reportError(errors, `${messagePath}.id`, 'is duplicated in the chat');
    else ids.add(message.id);
  });
  return errors;
}

export function segmentTokenRerollable(segment) {
  if (!segment || segment.edited === true) return false;
  return tokensJoinRaw(segment.raw, segment.tokens);
}
