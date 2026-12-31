import {
  chatInvariantErrors,
  createAttachments,
  createImageRecord,
  createInlineExecution,
  createMessage,
  createReasoningSegment,
  createRound,
  createSwipe,
  createTextSegment,
  createTokenEntry,
  createToolEntry,
  isCanonicalMessage
} from '../public/message-schema.js';
import { normalizeChatHeader } from '../public/chat-codec.js';
import { httpError } from './errors.js';
import { isPlainObject } from './objects.js';
import { cloneJson } from '../public/primitives.js';
import { anchorPointOffset, roundDisplayText, textSegmentOrder } from '../public/round-text.js';
import { alignLogprobTokens, inlineToolPart, nativeToolPart, projectRoundSegmentParts } from '../public/message-projections.js';
import { scanRoundInline } from '../public/round-inline.js';
import { inlineStripFlags } from '../public/inline-parser.js';

const DEFAULT_TIMESTAMP = '1970-01-01T00:00:00.000Z';
const GENERATION_KEYS = ['usage', 'usageTotal', 'startUsage', 'timings', 'timingsTotal', 'startTimings'];
const DIAGNOSTIC_KEYS = ['promptContext', 'lorebookKeywords'];
const MESSAGE_EXTENSION_KEYS = ['ghosted', 'note', 'noteId', 'noteStyle', 'messageGuidance', 'contextCompaction'];
const LEGACY_SWIPE_EXTENSION_KEYS = new Map([
  ['emotions', 'emotions'],
  ['autosuggest', 'autosuggest'],
  ['contextCompaction', 'context-compaction'],
  ['bookquotes', 'bookquotes']
]);
const LEGACY_INLINE_STRIP_POLICIES = {
  emotion: { stripFromDisplay: true, stripFromHistory: true },
  autosuggest: { stripFromDisplay: true, stripFromHistory: true },
  suggestions: { stripFromDisplay: true, stripFromHistory: true }
};
const CONSUMED_EXTRA_KEYS = new Set([
  'parts',
  'reasoning',
  'reasoning_content',
  'logprobs',
  'images',
  'speaker',
  'model',
  'finish_reason',
  'finishReason',
  'continuation',
  'emptyInput',
  ...GENERATION_KEYS,
  ...DIAGNOSTIC_KEYS,
  ...MESSAGE_EXTENSION_KEYS,
  ...LEGACY_SWIPE_EXTENSION_KEYS.keys()
]);

function nonEmptyString(value) {
  return typeof value === 'string' && value ? value : undefined;
}

function parseLegacyArguments(value) {
  if (isPlainObject(value)) return cloneJson(value);
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function createSequentialIdFactory() {
  const counters = new Map();
  return kind => {
    const next = (counters.get(kind) || 0) + 1;
    counters.set(kind, next);
    return `${kind}_${next}`;
  };
}

const LEGACY_MESSAGE_TOP_LEVEL_FIELDS = new Set([
  'id',
  'name',
  'is_user',
  'is_system',
  'send_date',
  'mes',
  'extra',
  'swipes',
  'swipe_id',
  'swipe_info',
  'gen_started',
  'gen_finished'
]);

function messageExtensionsFromLegacy(extra) {
  const extensions = {};
  if (extra.ghosted === true) extensions['message-ghost'] = { ghosted: true };
  const note = {};
  if (extra.note === true) note.note = true;
  if (typeof extra.noteId === 'string') note.noteId = extra.noteId;
  if (typeof extra.noteStyle === 'string') note.noteStyle = extra.noteStyle;
  if (Object.keys(note).length > 0) extensions.notes = note;
  if (extra.messageGuidance !== undefined) extensions['message-guidance'] = { guidance: cloneJson(extra.messageGuidance) };
  if (extra.contextCompaction !== undefined) extensions['context-compaction'] = cloneJson(extra.contextCompaction);
  return Object.keys(extensions).length > 0 ? extensions : undefined;
}

function legacyImageRecords(images, warnings) {
  const records = [];
  const callIds = new Map();
  for (const image of Array.isArray(images) ? images : []) {
    if (!isPlainObject(image) || typeof image.id !== 'string' || !image.id || typeof image.path !== 'string' || !image.path) {
      warnings.push('Dropped an incomplete legacy image record');
      continue;
    }
    const recordInput = { ...image };
    const callId = typeof recordInput.callId === 'string' ? recordInput.callId : '';
    delete recordInput.callId;
    const record = createImageRecord(recordInput, 'image');
    records.push(record);
    if (callId) {
      if (!callIds.has(callId)) callIds.set(callId, []);
      callIds.get(callId).push(record.id);
    }
  }
  return { records, callIds };
}

function legacyGeneration(extra) {
  const generation = {};
  if (typeof extra.model === 'string' && extra.model) generation.model = extra.model;
  const finishReason = typeof extra.finishReason === 'string'
    ? extra.finishReason
    : (typeof extra.finish_reason === 'string' ? extra.finish_reason : '');
  if (finishReason) generation.finishReason = finishReason;
  for (const key of GENERATION_KEYS) {
    if (isPlainObject(extra[key])) generation[key] = cloneJson(extra[key]);
  }
  if (typeof extra.continuation === 'boolean') generation.continuation = extra.continuation;
  if (extra.emptyInput === true) generation.emptyInput = true;
  return Object.keys(generation).length > 0 ? generation : undefined;
}

function legacySwipeExtensions(extra) {
  const extensions = {};
  for (const [legacyKey, extensionId] of LEGACY_SWIPE_EXTENSION_KEYS.entries()) {
    if (extra[legacyKey] === undefined || extra[legacyKey] === null) continue;
    extensions[extensionId] = cloneJson(extra[legacyKey]);
  }
  const legacyExtra = {};
  for (const [key, value] of Object.entries(extra)) {
    if (CONSUMED_EXTRA_KEYS.has(key) || value === undefined) continue;
    legacyExtra[key] = cloneJson(value);
  }
  if (Object.keys(legacyExtra).length > 0) extensions.legacyExtra = legacyExtra;
  return Object.keys(extensions).length > 0 ? extensions : undefined;
}

function buildLegacyRounds(parts, fallbackText, fallbackReasoning, idFactory) {
  const rounds = [];
  const inlineParts = [];
  let current = null;
  const nextSegmentId = () => idFactory('segment');
  const ensureRound = () => {
    if (!current) current = { segments: [], tools: [], toolRound: null };
    return current;
  };
  const pushRound = () => {
    if (current && (current.segments.length > 0 || current.tools.length > 0)) {
      rounds.push(current);
      current = null;
      return true;
    }
    current = null;
    return false;
  };
  const sourceParts = Array.isArray(parts) ? parts : [];
  for (const part of sourceParts) {
    if (!isPlainObject(part)) continue;
    if (part.type === 'reasoning') {
      if (current && current.tools.length > 0) pushRound();
      const text = typeof part.text === 'string' ? part.text : '';
      const signature = nonEmptyString(part.signature);
      if (!text && !signature) continue;
      const round = ensureRound();
      round.segments.push(createReasoningSegment(text, {
        id: nextSegmentId(),
        ...(signature ? { signature } : {})
      }));
      continue;
    }
    if (part.type === 'text') {
      if (current && current.tools.length > 0) pushRound();
      const text = typeof part.text === 'string' ? part.text : '';
      if (!text) continue;
      const round = ensureRound();
      round.segments.push(createTextSegment(text, { id: nextSegmentId() }));
      continue;
    }
    if (part.type === 'tool') {
      if (part.inline === true) {
        inlineParts.push(part);
        continue;
      }
      ensureRound();
      if (
        current.tools.length > 0
        && Number.isInteger(part.round)
        && Number.isInteger(current.toolRound)
        && part.round !== current.toolRound
      ) {
        pushRound();
        ensureRound();
      }
      const name = nonEmptyString(part.name);
      if (!name) continue;
      const callId = nonEmptyString(part.callId) || idFactory('call');
      const tool = {
        callId,
        name,
        arguments: typeof part.arguments === 'string'
          ? part.arguments
          : (isPlainObject(part.arguments) ? JSON.stringify(part.arguments) : ''),
        result: typeof part.result === 'string' ? part.result : ''
      };
      const display = nonEmptyString(part.display);
      if (display) tool.display = display;
      const error = nonEmptyString(part.error);
      if (error) tool.error = error;
      if (isPlainObject(part.data)) tool.data = cloneJson(part.data);
      if (part.hidden === true) tool.hidden = true;
      current.tools.push(createToolEntry(tool));
      if (Number.isInteger(part.round)) current.toolRound = part.round;
    }
  }
  pushRound();
  if (rounds.length === 0) {
    const segments = [];
    if (typeof fallbackReasoning === 'string' && fallbackReasoning) {
      segments.push(createReasoningSegment(fallbackReasoning, { id: nextSegmentId() }));
    }
    segments.push(createTextSegment(typeof fallbackText === 'string' ? fallbackText : '', { id: nextSegmentId() }));
    rounds.push({ segments, tools: [], toolRound: null });
  }
  return { rounds, inlineParts };
}

function inlineToolDefinitions(inlineParts) {
  const keysByName = new Map();
  for (const part of inlineParts) {
    const name = nonEmptyString(part.name);
    if (!name) continue;
    if (!keysByName.has(name)) keysByName.set(name, new Set());
    const args = parseLegacyArguments(part.arguments);
    if (args) {
      for (const key of Object.keys(args)) keysByName.get(name).add(key);
    }
  }
  const registry = new Map();
  for (const [name, keys] of keysByName.entries()) {
    const properties = {};
    for (const key of keys) properties[key] = { type: 'string' };
    registry.set(name, {
      name,
      inline: true,
      ...(keys.size > 0 ? { parameters: { type: 'object', properties } } : {})
    });
  }
  return registry;
}

function argumentsEqual(left, right) {
  if (left === null || right === null) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function recoverInlineExecutions(rounds, inlineParts, idFactory, options, warnings, usedIds, imageCallIds) {
  if (inlineParts.length === 0) return { recovered: false };
  const toolDefs = inlineToolDefinitions(inlineParts);
  const stripOptions = {
    ...options,
    stripPolicies: { ...LEGACY_INLINE_STRIP_POLICIES, ...(options.stripPolicies || {}) }
  };
  const callsByRound = rounds.map(round => {
    const roundObject = createRound({
      segments: round.segments,
      ...(round.tools.length > 0 ? { tools: round.tools } : {})
    });
    return scanRoundInline(roundObject, toolDefs, { fromOffset: 0 }).calls.map(call => ({
      ...call,
      used: false
    }));
  });
  let recovered = false;
  let missing = false;
  for (const part of inlineParts) {
    const name = nonEmptyString(part.name);
    if (!name) continue;
    const parsedArgs = parseLegacyArguments(part.arguments);
    let match = null;
    for (let roundIndex = 0; roundIndex < callsByRound.length && !match; roundIndex += 1) {
      const calls = callsByRound[roundIndex];
      let candidate = calls.find(call => !call.used && call.name === name && parsedArgs && argumentsEqual(call.arguments, parsedArgs));
      if (!candidate) candidate = calls.find(call => !call.used && call.name === name);
      if (candidate) match = { roundIndex, call: candidate };
    }
    if (!match) {
      missing = true;
      warnings.push(`Legacy inline tool ${name} has no recoverable tag span`);
      continue;
    }
    match.call.used = true;
    const flags = inlineStripFlags(name, null, stripOptions);
    const legacyCallId = nonEmptyString(part.callId);
    let id = legacyCallId ? `ie_${legacyCallId}` : idFactory('inlineExecution');
    while (usedIds.has(id)) id = `${id}_${usedIds.size + 1}`;
    usedIds.add(id);
    const linkedImages = legacyCallId ? imageCallIds.get(legacyCallId) : null;
    const execution = createInlineExecution({
      id,
      name,
      arguments: parsedArgs || match.call.arguments || {},
      anchor: match.call.anchor,
      ...(match.call.supersededSpan ? { supersededSpan: match.call.supersededSpan } : {}),
      stripFromDisplay: flags.stripFromDisplay,
      stripFromHistory: flags.stripFromHistory,
      status: nonEmptyString(part.error) ? 'error' : 'ok',
      ...(nonEmptyString(part.display) ? { display: part.display } : {}),
      ...(nonEmptyString(part.error) ? { error: part.error } : {}),
      ...(isPlainObject(part.data) ? { data: cloneJson(part.data) } : {}),
      ...(linkedImages && linkedImages.length > 0 ? { imageIds: [...new Set(linkedImages)] } : {})
    });
    const round = rounds[match.roundIndex];
    if (!round.inlineExecutions) round.inlineExecutions = [];
    round.inlineExecutions.push(execution);
    recovered = true;
  }
  return { recovered, missing };
}

function pointOffsetInRound(round, point) {
  return anchorPointOffset(textSegmentOrder(round), point);
}

function sortRoundExecutions(round) {
  if (!Array.isArray(round.inlineExecutions)) return;
  round.inlineExecutions.sort((left, right) => {
    const leftOffset = pointOffsetInRound(round, left.anchor?.start) ?? 0;
    const rightOffset = pointOffsetInRound(round, right.anchor?.start) ?? 0;
    return leftOffset - rightOffset;
  });
}

function distributeLegacyLogprobs(rounds, logprobs) {
  if (!Array.isArray(logprobs) || logprobs.length === 0) return { aligned: true, unaligned: false };
  const tokens = [];
  for (const raw of logprobs) {
    if (!isPlainObject(raw) || typeof raw.token !== 'string') return { aligned: false, unaligned: true };
    tokens.push({
      entry: createTokenEntry({
        token: raw.token,
        logprob: raw.logprob,
        alternatives: raw.alternatives
      }),
      reasoning: typeof raw.reasoning === 'boolean' ? raw.reasoning : null
    });
  }
  const result = alignLogprobTokens(rounds, tokens, { strict: true });
  if (result.unaligned) return { aligned: false, unaligned: true };
  for (const assignment of result.assignments) {
    assignment.segment.tokens = assignment.tokens;
  }
  return { aligned: true, unaligned: false };
}

function buildLegacySwipe(context) {
  const {
    message,
    role,
    index,
    activeIndex,
    text,
    info,
    messageExtra,
    idFactory,
    options,
    usedExecutionIds
  } = context;
  const warnings = [];
  const infoExtra = isPlainObject(info?.extra) ? info.extra : {};
  const extra = index === activeIndex && isPlainObject(messageExtra)
    ? { ...infoExtra, ...messageExtra }
    : { ...infoExtra };
  const swipeId = idFactory('swipe');
  const createdAt = nonEmptyString(info?.send_date) || nonEmptyString(message.send_date) || DEFAULT_TIMESTAMP;
  const startedAt = nonEmptyString(info?.gen_started);
  const finishedAt = nonEmptyString(info?.gen_finished);
  const speakerInput = isPlainObject(extra.speaker) ? extra.speaker : null;
  let speaker;
  if (role === 'assistant') {
    if (speakerInput && (nonEmptyString(speakerInput.id) || nonEmptyString(speakerInput.name))) {
      speaker = {
        ...(nonEmptyString(speakerInput.id) ? { id: speakerInput.id } : {}),
        ...(nonEmptyString(speakerInput.name) ? { name: speakerInput.name } : {})
      };
    } else if (nonEmptyString(message.name)) {
      speaker = { name: message.name };
    }
  }
  const reasoningFallback = typeof extra.reasoning === 'string'
    ? extra.reasoning
    : (typeof extra.reasoning_content === 'string' ? extra.reasoning_content : '');
  const parts = Array.isArray(extra.parts) ? extra.parts : [];
  const built = buildLegacyRounds(parts, typeof text === 'string' ? text : '', reasoningFallback, idFactory);
  const inlineParts = built.inlineParts;
  const imagesResult = role === 'assistant'
    ? legacyImageRecords(Array.isArray(extra.images) ? extra.images : [], warnings)
    : { records: [], callIds: new Map() };
  const inlineResult = recoverInlineExecutions(
    built.rounds,
    inlineParts,
    idFactory,
    options,
    warnings,
    usedExecutionIds,
    imagesResult.callIds
  );
  for (const round of built.rounds) {
    for (const tool of round.tools) {
      const imageIds = imagesResult.callIds.get(tool.callId);
      if (imageIds) tool.imageIds = [...new Set(imageIds)];
    }
    sortRoundExecutions(round);
  }
  let unaligned = inlineResult.missing === true;
  const tokenResult = distributeLegacyLogprobs(built.rounds, extra.logprobs);
  if (tokenResult.unaligned) {
    unaligned = true;
    for (const round of built.rounds) {
      for (const segment of round.segments) delete segment.tokens;
    }
  }
  const generation = legacyGeneration(extra);
  const extensions = legacySwipeExtensions(extra);
  const diagnostics = [];
  if (isPlainObject(extra.promptContext) || Array.isArray(extra.lorebookKeywords)) {
    const ref = idFactory('diagnostics');
    diagnostics.push({
      ref,
      messageId: context.messageId,
      swipeId,
      payload: {
        ...(isPlainObject(extra.promptContext) ? cloneJson(extra.promptContext) : {}),
        ...(Array.isArray(extra.lorebookKeywords) ? { lorebookKeywords: cloneJson(extra.lorebookKeywords) } : {})
      }
    });
  }
  const swipeInput = {
    id: swipeId,
    ...(speaker ? { speaker } : {}),
    createdAt,
    ...(startedAt ? { startedAt } : {}),
    ...(finishedAt ? { finishedAt } : {}),
    rounds: built.rounds.map(round => ({
      segments: round.segments,
      ...(round.inlineExecutions && round.inlineExecutions.length > 0 ? { inlineExecutions: round.inlineExecutions } : {}),
      ...(round.tools.length > 0 ? { tools: round.tools } : {})
    })),
    ...(imagesResult.records.length > 0 ? { images: imagesResult.records } : {}),
    ...(generation ? { generation } : {}),
    ...(extensions ? { extensions } : {}),
    ...(unaligned ? { unaligned: true } : {})
  };
  const swipe = createSwipe({
    ...swipeInput,
    ...(diagnostics.length > 0 ? { diagnosticsRef: diagnostics[diagnostics.length - 1].ref } : {})
  });
  return { swipe, warnings, diagnostics };
}

function legacyMessageToV2(message, options = {}) {
  const source = isPlainObject(message) ? message : {};
  const idFactory = typeof options.idFactory === 'function' ? options.idFactory : createSequentialIdFactory();
  const role = source.is_system === true ? 'system' : (source.is_user === true ? 'user' : 'assistant');
  const messageId = nonEmptyString(source.id) || idFactory('message');
  const messageExtra = isPlainObject(source.extra) ? source.extra : {};
  const swipesText = Array.isArray(source.swipes) && source.swipes.length > 0
    ? source.swipes.map(item => String(item ?? ''))
    : [typeof source.mes === 'string' ? source.mes : ''];
  const safeActiveIndex = Number.isInteger(source.swipe_id) && source.swipe_id >= 0 && source.swipe_id < swipesText.length
    ? source.swipe_id
    : 0;
  const swipeInfoList = Array.isArray(source.swipe_info) ? source.swipe_info : [];
  const createdAt = nonEmptyString(source.send_date)
    || nonEmptyString(swipeInfoList[safeActiveIndex]?.send_date)
    || DEFAULT_TIMESTAMP;
  const warnings = [];
  const diagnostics = [];
  const usedExecutionIds = new Set();
  const swipes = [];
  for (let index = 0; index < swipesText.length; index += 1) {
    const info = isPlainObject(swipeInfoList[index]) ? swipeInfoList[index] : {};
    const built = buildLegacySwipe({
      message: source,
      role,
      index,
      activeIndex: safeActiveIndex,
      text: swipesText[index],
      info,
      messageExtra,
      idFactory,
      options,
      messageId,
      usedExecutionIds
    });
    swipes.push(built.swipe);
    warnings.push(...built.warnings);
    diagnostics.push(...built.diagnostics);
  }
  const attachments = role === 'user' && Array.isArray(messageExtra.images)
    ? legacyImageRecords(messageExtra.images, warnings).records
    : [];
  const legacyFields = {};
  for (const [key, value] of Object.entries(source)) {
    if (LEGACY_MESSAGE_TOP_LEVEL_FIELDS.has(key) || value === undefined) continue;
    legacyFields[key] = cloneJson(value);
  }
  const extensions = messageExtensionsFromLegacy(messageExtra) || {};
  if (Object.keys(legacyFields).length > 0) extensions.legacyFields = legacyFields;
  const messageInput = {
    id: messageId,
    role,
    createdAt,
    activeSwipeId: swipes[safeActiveIndex].id,
    swipes
  };
  if (role !== 'assistant' && nonEmptyString(source.name)) messageInput.name = source.name;
  if (Object.keys(extensions).length > 0) messageInput.extensions = extensions;
  if (attachments.length > 0) messageInput.attachments = createAttachments({ images: attachments });
  return { message: createMessage(messageInput), diagnostics, warnings };
}

export function legacyChatToV2(chat, options = {}) {
  const source = isPlainObject(chat) ? chat : {};
  const legacyMessages = Array.isArray(source.messages) ? source.messages : [];
  const idFactory = typeof options.idFactory === 'function' ? options.idFactory : createSequentialIdFactory();
  const messages = [];
  const diagnostics = [];
  const warnings = [];
  for (const legacyMessage of legacyMessages) {
    const converted = legacyMessageToV2(legacyMessage, { ...options, idFactory });
    messages.push(converted.message);
    diagnostics.push(...converted.diagnostics);
    warnings.push(...converted.warnings);
  }
  const chatErrors = chatInvariantErrors(messages, 'messages', { validateMessages: false });
  if (chatErrors.length > 0) throw new Error(`Invalid converted legacy chat:\n${chatErrors.join('\n')}`);
  return {
    header: normalizeChatHeader(source.header),
    messages,
    diagnostics,
    warnings
  };
}

function legacySwipeDisplayText(swipe) {
  return (Array.isArray(swipe?.rounds) ? swipe.rounds : []).map(roundDisplayText).join('');
}

function legacyPartsFromSwipe(swipe) {
  const parts = [];
  const rounds = Array.isArray(swipe?.rounds) ? swipe.rounds : [];
  let hasStructured = false;
  for (const round of rounds) {
    if ((round.segments || []).some(segment => segment.type === 'reasoning') || (round.tools || []).length > 0) {
      hasStructured = true;
    }
    if ((round.inlineExecutions || []).length > 0) hasStructured = true;
  }
  if (rounds.length > 1) hasStructured = true;
  if (!hasStructured) return undefined;
  rounds.forEach((round, roundIndex) => {
    const projected = projectRoundSegmentParts(round, {
      hidden: null,
      skipEmptyReasoning: false,
      skipEmptyText: false
    });
    parts.push(...projected.parts);
    for (const execution of round.inlineExecutions || []) {
      parts.push(inlineToolPart(execution, { truthyData: true, round: roundIndex }));
    }
    for (const tool of round.tools || []) {
      parts.push(nativeToolPart(tool, {
        round: roundIndex + 1,
        imageIds: false,
        stringifyArguments: false,
        truthyData: true
      }));
    }
  });
  return parts.length > 0 ? parts : undefined;
}

function legacyImageCallIds(swipe) {
  const callIdsByImage = new Map();
  for (const round of Array.isArray(swipe?.rounds) ? swipe.rounds : []) {
    for (const execution of round.inlineExecutions || []) {
      for (const imageId of execution.imageIds || []) callIdsByImage.set(imageId, execution.id);
    }
    for (const tool of round.tools || []) {
      for (const imageId of tool.imageIds || []) callIdsByImage.set(imageId, tool.callId);
    }
  }
  return callIdsByImage;
}

function legacyImagesFromSwipe(swipe) {
  const callIdsByImage = legacyImageCallIds(swipe);
  return (Array.isArray(swipe?.images) ? swipe.images : []).map(image => {
    const item = cloneJson(image);
    const callId = callIdsByImage.get(image.id);
    if (callId) item.callId = callId;
    return item;
  });
}

function legacyGenerationExtra(swipe) {
  const extra = {};
  const generation = isPlainObject(swipe?.generation) ? swipe.generation : null;
  if (generation) {
    if (nonEmptyString(generation.model)) extra.model = generation.model;
    if (nonEmptyString(generation.finishReason)) extra.finish_reason = generation.finishReason;
    for (const key of GENERATION_KEYS) {
      if (isPlainObject(generation[key])) extra[key] = cloneJson(generation[key]);
    }
    if (typeof generation.continuation === 'boolean') extra.continuation = generation.continuation;
    if (generation.emptyInput === true) extra.emptyInput = true;
  }
  const reasoning = (Array.isArray(swipe?.rounds) ? swipe.rounds : [])
    .flatMap(round => round.segments || [])
    .filter(segment => segment.type === 'reasoning')
    .map(segment => segment.raw)
    .join('\n\n');
  if (reasoning) extra.reasoning = reasoning;
  if (swipe?.speaker && (swipe.speaker.id || swipe.speaker.name)) {
    extra.speaker = {
      ...(swipe.speaker.id ? { id: swipe.speaker.id } : {}),
      ...(swipe.speaker.name ? { name: swipe.speaker.name } : {})
    };
  }
  const extensions = isPlainObject(swipe?.extensions) ? swipe.extensions : null;
  if (extensions) {
    for (const [legacyKey, extensionId] of LEGACY_SWIPE_EXTENSION_KEYS.entries()) {
      if (extensions[extensionId] !== undefined) extra[legacyKey] = cloneJson(extensions[extensionId]);
    }
    if (isPlainObject(extensions.legacyExtra)) {
      for (const [key, value] of Object.entries(extensions.legacyExtra)) {
        if (!(key in extra)) extra[key] = cloneJson(value);
      }
    }
  }
  return extra;
}

function swipeIsLossy(swipe) {
  if (swipe?.unaligned === true) return true;
  if (swipe?.continueFrom || swipe?.parent) return true;
  for (const round of Array.isArray(swipe?.rounds) ? swipe.rounds : []) {
    for (const segment of round.segments || []) {
      if (segment.edited === true) return true;
      if (Array.isArray(segment.tokens) && segment.tokens.length > 0) return true;
    }
    for (const execution of round.inlineExecutions || []) {
      if (execution.supersededSpan) return true;
    }
  }
  return false;
}

function exportMessageToLegacy(message) {
  const source = createMessage(message);
  const swipes = source.swipes;
  const activeIndex = Math.max(0, swipes.findIndex(swipe => swipe.id === source.activeSwipeId));
  const active = swipes[activeIndex];
  const warnings = [];
  const swipeTexts = [];
  const swipeInfos = [];
  for (let index = 0; index < swipes.length; index += 1) {
    const swipe = swipes[index];
    const text = legacySwipeDisplayText(swipe);
    swipeTexts.push(text);
    const lossy = swipeIsLossy(swipe);
    if (lossy) warnings.push(`Swipe ${swipe.id} was marked unaligned in legacy projection`);
    const extra = legacyGenerationExtra(swipe);
    const parts = legacyPartsFromSwipe(swipe);
    if (parts) extra.parts = parts;
    if (lossy) extra.unaligned = true;
    const sendDate = swipe.finishedAt || swipe.createdAt || source.createdAt;
    const info = { send_date: sendDate };
    if (swipe.startedAt) info.gen_started = swipe.startedAt;
    if (swipe.finishedAt) info.gen_finished = swipe.finishedAt;
    info.extra = extra;
    swipeInfos.push(info);
  }
  const activeExtra = { ...cloneJson(swipeInfos[activeIndex].extra) };
  const messageExtensions = isPlainObject(source.extensions) ? source.extensions : {};
  if (messageExtensions['message-ghost']?.ghosted === true) activeExtra.ghosted = true;
  if (isPlainObject(messageExtensions.notes)) {
    const notes = messageExtensions.notes;
    if (notes.note === true) activeExtra.note = true;
    if (typeof notes.noteId === 'string' && notes.noteId) activeExtra.noteId = notes.noteId;
    if (typeof notes.noteStyle === 'string' && notes.noteStyle) activeExtra.noteStyle = notes.noteStyle;
  }
  if (messageExtensions['message-guidance']?.guidance !== undefined) {
    activeExtra.messageGuidance = cloneJson(messageExtensions['message-guidance'].guidance);
  }
  if (messageExtensions['context-compaction'] !== undefined) {
    activeExtra.contextCompaction = cloneJson(messageExtensions['context-compaction']);
  }
  const images = legacyImagesFromSwipe(active);
  const imageIds = new Set(images.map(image => image.id));
  const callIdsByImage = legacyImageCallIds(active);
  for (const image of Array.isArray(source.attachments?.images) ? source.attachments.images : []) {
    if (!image || typeof image.id !== 'string' || imageIds.has(image.id)) continue;
    const item = cloneJson(image);
    const callId = callIdsByImage.get(image.id);
    if (callId) item.callId = callId;
    images.push(item);
    imageIds.add(image.id);
  }
  if (images.length > 0) activeExtra.images = images;
  const speaker = active?.speaker;
  const name = source.role === 'assistant'
    ? (speaker?.name || source.name || '')
    : (source.name || '');
  const legacyFields = isPlainObject(source.extensions?.legacyFields)
    ? cloneJson(source.extensions.legacyFields)
    : {};
  const legacy = {
    ...legacyFields,
    name,
    is_user: source.role === 'user',
    is_system: source.role === 'system',
    send_date: swipeInfos[activeIndex].send_date,
    ...(swipeInfos[activeIndex].gen_started ? { gen_started: swipeInfos[activeIndex].gen_started } : {}),
    ...(swipeInfos[activeIndex].gen_finished ? { gen_finished: swipeInfos[activeIndex].gen_finished } : {}),
    mes: swipeTexts[activeIndex],
    extra: activeExtra,
    swipes: swipeTexts,
    swipe_id: activeIndex,
    swipe_info: swipeInfos
  };
  return { message: legacy, warnings, lossy: swipeInfos.some(info => info.extra.unaligned === true) };
}

export function exportChatV2ToLegacy(chat) {
  const source = isPlainObject(chat) ? chat : {};
  const headerInput = isPlainObject(source.header) ? { ...source.header } : {};
  delete headerInput.format;
  delete headerInput.version;
  const messages = [];
  const warnings = [];
  for (const message of Array.isArray(source.messages) ? source.messages : []) {
    const converted = exportMessageToLegacy(message);
    messages.push(converted.message);
    warnings.push(...converted.warnings);
  }
  return { header: headerInput, messages, warnings };
}


export function prepareChatImport(options = {}) {
  const source = isPlainObject(options) ? options : {};
  const messages = Array.isArray(source.messages) ? source.messages : null;
  if (!messages || messages.every(isCanonicalMessage)) return source;
  if (messages.some(isCanonicalMessage)) {
    throw httpError(400, 'Chat mixes legacy and canonical messages');
  }
  const converted = legacyChatToV2({ header: source.header, messages });
  const diagnostics = Array.isArray(source.diagnostics) ? [...source.diagnostics] : [];
  diagnostics.push(...converted.diagnostics);
  return {
    ...source,
    header: converted.header,
    messages: converted.messages,
    ...(diagnostics.length > 0 ? { diagnostics } : {})
  };
}
