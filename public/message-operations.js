import { cloneJson } from './primitives.js';
import {
  createSwipe,
  createTextSegment,
  createTokenEntry,
  isCanonicalMessage,
  segmentTokenRerollable
} from './message-schema.js';
import { resolveSwipe, projectSwipePromptParts } from './message-projections.js';
import { messageRawText, messageRoleOf } from './message-view.js';
import { imageIdsInRounds } from './image-references.js';
import { clearExtensionState } from './message-state-keys.js';

function roundSegmentIndex(round) {
  const map = new Map();
  (Array.isArray(round?.segments) ? round.segments : []).forEach((segment, index) => {
    map.set(segment.id, index);
  });
  return map;
}

function executionEndIndex(round, execution) {
  const map = roundSegmentIndex(round);
  const end = execution?.anchor?.end;
  if (!end) return -1;
  return map.has(end.segmentId) ? map.get(end.segmentId) : -1;
}

function executionEndOffset(round, execution) {
  const end = execution?.anchor?.end;
  return Number.isInteger(end?.offset) ? end.offset : 0;
}

function survivesCut(round, execution, cut, hasOffset) {
  const endIndex = executionEndIndex(round, execution);
  if (endIndex < 0) return false;
  if (!hasOffset) return endIndex < cut.segment;
  if (endIndex < cut.segment) return true;
  if (endIndex > cut.segment) return false;
  return executionEndOffset(round, execution) <= cut.offset;
}

function filterRoundExecutions(round, cut, hasOffset) {
  const executions = Array.isArray(round.inlineExecutions) ? round.inlineExecutions : [];
  const kept = [];
  const dropped = [];
  for (const execution of executions) {
    if (survivesCut(round, execution, cut, hasOffset)) kept.push(execution);
    else dropped.push(execution);
  }
  return { kept, dropped };
}

function filterExtensions(sourceExtensions, droppedAnything) {
  if (!sourceExtensions || typeof sourceExtensions !== 'object') return undefined;
  const extensions = cloneJson(sourceExtensions);
  clearExtensionState(extensions, { droppedAnything });
  return Object.keys(extensions).length > 0 ? extensions : undefined;
}

function sliceSegmentAtToken(segment, tokenIndex, replacementToken) {
  if (!segmentTokenRerollable(segment)) throw new Error('Segment tokens are not aligned');
  if (!Number.isInteger(tokenIndex) || tokenIndex < 0 || tokenIndex >= segment.tokens.length) {
    throw new Error('Token index is out of range');
  }
  const prefixTokens = segment.tokens.slice(0, tokenIndex);
  const original = segment.tokens[tokenIndex];
  const prefixRaw = prefixTokens.map(entry => entry.token).join('');
  if (prefixRaw !== segment.raw.slice(0, prefixRaw.length)) {
    throw new Error('Segment tokens are not aligned');
  }
  const replacement = createTokenEntry({
    token: typeof replacementToken === 'string' ? replacementToken : replacementToken?.token,
    logprob: replacementToken && typeof replacementToken === 'object' && replacementToken.logprob !== undefined
      ? replacementToken.logprob
      : original.logprob,
    alternatives: replacementToken && typeof replacementToken === 'object' && replacementToken.alternatives !== undefined
      ? replacementToken.alternatives
      : original.alternatives
  });
  const tokens = [...prefixTokens, replacement];
  const raw = `${prefixRaw}${replacement.token}`;
  return {
    segment: {
      ...cloneJson(segment),
      raw,
      tokens: cloneJson(tokens)
    },
    charOffset: prefixRaw.length,
    replacementToken: replacement.token
  };
}

function buildTokenRerollPrefix(source, cut, options) {
  const round = source.rounds?.[cut.round];
  if (!round) throw new Error('Round not found');
  const targetSegment = round.segments?.[cut.segment];
  if (!targetSegment || targetSegment.type !== 'text') throw new Error('Target segment must be text');
  const sliced = sliceSegmentAtToken(targetSegment, cut.tokenIndex, options.replacementToken);
  const charOffset = sliced.charOffset;
  const prefixRounds = [];
  for (let index = 0; index < cut.round; index += 1) {
    prefixRounds.push(cloneJson(source.rounds[index]));
  }
  const { kept: keptExecutions, dropped: droppedExecutions } = filterRoundExecutions(round, {
    segment: cut.segment,
    offset: charOffset
  }, true);
  const segments = round.segments.slice(0, cut.segment).map(segment => cloneJson(segment));
  segments.push(sliced.segment);
  const targetRound = {
    segments,
    ...(keptExecutions.length > 0 ? { inlineExecutions: cloneJson(keptExecutions) } : {})
  };
  prefixRounds.push(targetRound);
  return {
    rounds: prefixRounds,
    droppedExecutionIds: droppedExecutions.map(execution => execution.id),
    parentCut: {
      round: cut.round,
      segment: cut.segment,
      charOffset,
      tokenIndex: cut.tokenIndex,
      replacementToken: sliced.replacementToken
    },
    continueFrom: { round: cut.round, segment: targetRound.segments.length },
    droppedAnything: true
  };
}

function buildStandardPrefix(source, cut, options = {}) {
  const round = source.rounds?.[cut.round];
  if (!round) throw new Error('Round not found');
  const segments = Array.isArray(round.segments) ? round.segments : [];
  if (!Number.isInteger(cut.segment) || cut.segment < 0 || cut.segment > segments.length) {
    throw new Error('Continue boundary is out of range');
  }
  const prefixRounds = [];
  for (let index = 0; index < cut.round; index += 1) {
    prefixRounds.push(cloneJson(source.rounds[index]));
  }
  const { kept: keptExecutions, dropped: droppedExecutions } = filterRoundExecutions(round, cut, false);
  const prefixSegments = segments.slice(0, cut.segment).map(segment => cloneJson(segment));
  const hasTools = Array.isArray(round.tools) && round.tools.length > 0;
  const preserveTools = hasTools && cut.segment === segments.length && options.dropCutTools !== true;
  let continueFrom;
  let droppedTools = 0;
  if (preserveTools) {
    // A fresh continuation over a tool round preserves that round and opens a new target round; explicit cuts drop tools.
    prefixRounds.push({
      segments: prefixSegments,
      ...(keptExecutions.length > 0 ? { inlineExecutions: cloneJson(keptExecutions) } : {}),
      tools: cloneJson(round.tools)
    });
    prefixRounds.push({ segments: [] });
    continueFrom = { round: prefixRounds.length - 1, segment: 0 };
  } else {
    prefixRounds.push({
      segments: prefixSegments,
      ...(keptExecutions.length > 0 ? { inlineExecutions: cloneJson(keptExecutions) } : {})
    });
    continueFrom = { round: cut.round, segment: prefixSegments.length };
    droppedTools = hasTools ? round.tools.length : 0;
  }
  const droppedLaterRounds = Math.max(0, (source.rounds?.length || 0) - cut.round - 1);
  const droppedSegments = segments.length - prefixSegments.length;
  return {
    rounds: prefixRounds,
    droppedExecutionIds: droppedExecutions.map(execution => execution.id),
    parentCut: { round: cut.round, segment: cut.segment },
    continueFrom,
    droppedAnything: droppedTools > 0 || droppedLaterRounds > 0 || droppedSegments > 0
  };
}

function defaultSwipeId(source) {
  return `${source.id || 'sw'}_copy`;
}

function buildChildSwipe(source, prefix, options) {
  const survivingRounds = prefix.rounds;
  const survivingRefs = imageIdsInRounds(survivingRounds);
  const sourceRefs = imageIdsInRounds(source.rounds || []);
  const images = [];
  const removedImageIds = [];
  for (const image of Array.isArray(source.images) ? source.images : []) {
    const referenced = sourceRefs.has(image.id);
    if (referenced && !survivingRefs.has(image.id)) {
      removedImageIds.push(image.id);
      continue;
    }
    images.push(cloneJson(image));
  }
  const extensions = filterExtensions(source.extensions, prefix.droppedAnything);
  const swipeId = typeof options.swipeId === 'string' && options.swipeId
    ? options.swipeId
    : (typeof options.idFactory === 'function' ? options.idFactory('swipe', source) : defaultSwipeId(source));
  const input = {
    id: swipeId,
    ...(source.speaker ? { speaker: cloneJson(source.speaker) } : {}),
    createdAt: typeof options.createdAt === 'string' && options.createdAt ? options.createdAt : new Date().toISOString(),
    ...(typeof options.startedAt === 'string' && options.startedAt ? { startedAt: options.startedAt } : {}),
    continueFrom: prefix.continueFrom,
    ...(options.includeParent === false ? {} : { parent: { swipeId: source.id, cut: prefix.parentCut } }),
    rounds: survivingRounds,
    ...(images.length > 0 ? { images } : {}),
    ...(extensions ? { extensions } : {}),
    ...(source.unaligned === true ? { unaligned: true } : {})
  };
  return {
    swipe: createSwipe(input),
    droppedExecutionIds: prefix.droppedExecutionIds,
    removedImageIds
  };
}

export function materializeContinuationSwipe(sourceSwipe, cut, options = {}) {
  if (!sourceSwipe || !Array.isArray(sourceSwipe.rounds) || sourceSwipe.rounds.length === 0) {
    throw new Error('Source swipe has no rounds');
  }
  const hasOffset = options.replacementToken !== undefined || Number.isInteger(cut.tokenIndex);
  if (hasOffset && sourceSwipe.unaligned === true) throw new Error('Segment tokens are not aligned');
  const prefix = hasOffset
    ? buildTokenRerollPrefix(sourceSwipe, cut, options)
    : buildStandardPrefix(sourceSwipe, cut, options);
  return buildChildSwipe(sourceSwipe, prefix, options);
}

export function materializeTokenRerollSwipe(sourceSwipe, options = {}) {
  if (!Number.isInteger(options.roundIndex) || !Number.isInteger(options.segmentIndex) || !Number.isInteger(options.tokenIndex)) {
    throw new Error('Round, segment, and token index are required');
  }
  if (options.replacementToken === undefined) throw new Error('Replacement token is required');
  return materializeContinuationSwipe(sourceSwipe, {
    round: options.roundIndex,
    segment: options.segmentIndex,
    tokenIndex: options.tokenIndex
  }, options);
}

export function appendSwipeToMessage(message, swipe) {
  const nextSwipe = createSwipe(swipe);
  if (message.swipes.some(item => item.id === nextSwipe.id)) {
    throw new Error('Swipe id is duplicated on the message');
  }
  return {
    ...message,
    activeSwipeId: nextSwipe.id,
    swipes: [...message.swipes, nextSwipe]
  };
}

export function setActiveSwipe(message, swipeId) {
  if (!message.swipes.some(swipe => swipe.id === swipeId)) throw new Error('Swipe not found');
  if (message.activeSwipeId === swipeId) return message;
  return { ...message, activeSwipeId: swipeId };
}

export function setActiveSwipeIndex(message, index) {
  if (!Number.isInteger(index) || index < 0 || index >= message.swipes.length) throw new Error('Swipe not found');
  return setActiveSwipe(message, message.swipes[index].id);
}

export function deleteSwipeAtIndex(message, index) {
  if (!Number.isInteger(index) || index < 0 || index >= message.swipes.length) throw new Error('Swipe not found');
  if (message.swipes.length < 2) throw new Error('Message has no swipes to delete');
  const activeIndex = Math.max(0, message.swipes.findIndex(swipe => swipe.id === message.activeSwipeId));
  const removedId = message.swipes[index].id;
  const remaining = message.swipes
    .filter((_, itemIndex) => itemIndex !== index)
    .map(swipe => {
      // Clear continuation provenance so a surviving swipe becomes a normal swipe instead of redoing a deleted prefix.
      if (swipe.parent?.swipeId !== removedId) return swipe;
      const next = { ...swipe };
      delete next.continueFrom;
      delete next.parent;
      return next;
    });
  let nextActiveId = message.activeSwipeId;
  if (message.swipes[index].id === message.activeSwipeId) {
    const nextIndex = Math.min(index, remaining.length - 1);
    nextActiveId = remaining[nextIndex].id;
  } else if (index < activeIndex) {
    nextActiveId = message.swipes[activeIndex].id;
  }
  return {
    ...message,
    swipes: remaining,
    activeSwipeId: nextActiveId
  };
}

function targetSegmentId(swipe, round) {
  const used = new Set();
  for (const item of swipe.rounds || []) {
    for (const segment of item.segments || []) used.add(segment.id);
    for (const execution of item.inlineExecutions || []) used.add(execution.id);
  }
  let sequence = (round.segments || []).length + 1;
  let id = `seg_target_${sequence}`;
  while (used.has(id)) id = `seg_target_${++sequence}`;
  return id;
}

function addContinuationToolHint(messages, tools, targetIsUser) {
  if (targetIsUser || tools.length === 0) return;
  const hint = 'If you need to use tools in the continuation, use them.';
  const last = messages[messages.length - 1];
  if (last && typeof last.content === 'string') {
    if (!last.content.toLowerCase().includes('use tools in the continuation')) {
      last.content = `${last.content} ${hint}`.trim();
    }
  } else {
    messages.push({ role: 'user', content: hint });
  }
}

export const CONTINUATION_SYNC_TOOL_NAME = 'sync_output';
const CONTINUATION_SYNC_DESCRIPTION = 'Request the continuation instruction for the partial assistant reply. Continue the reply with normal text when possible. Call this only when you need the instruction returned again.';

function continuationProjection(message) {
  if (!message || messageRoleOf(message) !== 'assistant') return null;
  const swipe = resolveSwipe(message);
  if (!swipe) return null;
  const { parts } = projectSwipePromptParts(swipe);
  if (parts.some(part => part?.type === 'tool' && part.inline !== true)) return null;
  return parts;
}

export function continuationPrefillMode(message, support, targetText = null) {
  if (!support || typeof support !== 'object') return '';
  const parts = continuationProjection(message);
  if (!parts) return '';
  const hasText = targetText !== null
    ? targetText.length > 0
    : parts.some(part => part?.type === 'text' && typeof part.text === 'string' && part.text.length > 0);
  if (hasText) return support.reasoning_text === true ? 'reasoning_text' : '';
  const hasReasoning = parts.some(part => (
    part?.type === 'reasoning' && typeof part.text === 'string' && part.text.trim().length > 0
  ));
  return hasReasoning && support.reasoning === true ? 'reasoning' : '';
}

export function continuationToolFallbackEligible(message, options = {}) {
  const uiSettings = options.uiSettings && typeof options.uiSettings === 'object' ? options.uiSettings : null;
  if (!uiSettings || uiSettings.continueWithoutPrefill !== 'tool') return false;
  if (options.toolsSupported !== true) return false;
  if (uiSettings.toolCalling === 'disabled') return false;
  if (!(Number(uiSettings.maxToolRounds) > 0)) return false;
  return continuationProjection(message) !== null;
}

function continuationSyncToolDefinition() {
  return {
    type: 'function',
    function: {
      name: CONTINUATION_SYNC_TOOL_NAME,
      description: CONTINUATION_SYNC_DESCRIPTION,
      parameters: { type: 'object', properties: {}, additionalProperties: false }
    }
  };
}

function continuationSyncInstruction(lifecycle, includeToolHint) {
  const configured = typeof lifecycle?.text === 'string' ? lifecycle.text.trim() : '';
  const base = configured || 'Continue the last message exactly from where it stops. Output only the continuation text, starting with the next character. Do not repeat or restate any part of the last message.';
  const instruction = includeToolHint ? `${base} If you need to use tools in the continuation, use them.` : base;
  return JSON.stringify({ status: 'ok', instruction });
}

function continuationSyncResult(lifecycle, tools) {
  const hasTools = Array.isArray(tools) && tools.length > 0;
  return continuationSyncInstruction(lifecycle, hasTools);
}

export function applyContinuationToolSeed(options = {}) {
  const messages = Array.isArray(options.messages) ? options.messages : null;
  if (!messages || messages.length === 0) return null;
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant') return null;
  if (Array.isArray(last.tool_calls) && last.tool_calls.length > 0) return null;
  const tools = Array.isArray(options.tools) ? options.tools : [];
  const reserved = new Set(Array.isArray(options.reservedToolNames) ? options.reservedToolNames : []);
  if (reserved.has(CONTINUATION_SYNC_TOOL_NAME)) return null;
  if (tools.some(tool => tool?.function?.name === CONTINUATION_SYNC_TOOL_NAME)) return null;
  const usedCallIds = new Set();
  for (const message of messages) {
    for (const call of Array.isArray(message?.tool_calls) ? message.tool_calls : []) {
      if (typeof call?.id === 'string' && call.id) usedCallIds.add(call.id);
    }
  }
  let callId = 'call_sync_output';
  let sequence = 2;
  while (usedCallIds.has(callId)) callId = `call_sync_output_${sequence++}`;
  const result = continuationSyncResult(options.lifecycle, tools);
  const seededMessage = {
    ...last,
    content: last.content === undefined ? null : last.content,
    tool_calls: [{
      id: callId,
      type: 'function',
      function: { name: CONTINUATION_SYNC_TOOL_NAME, arguments: '{}' }
    }]
  };
  const seededMessages = [
    ...messages.slice(0, -1),
    seededMessage,
    { role: 'tool', tool_call_id: callId, content: result }
  ];
  const seededTools = [...tools, continuationSyncToolDefinition()];
  const segments = Array.isArray(options.segments) ? options.segments.slice() : [];
  segments.push({ category: 'tool-call', text: `${CONTINUATION_SYNC_TOOL_NAME}({})` });
  segments.push({ category: 'tool', text: result });
  return {
    messages: seededMessages,
    segments,
    tools: seededTools,
    toolCallId: callId,
    toolResult: result
  };
}

export function continuationSyncTool(result) {
  return {
    name: CONTINUATION_SYNC_TOOL_NAME,
    description: CONTINUATION_SYNC_DESCRIPTION,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    transparent: true,
    hidden: true,
    execute() {
      return result;
    }
  };
}

export async function buildContinuationPromptContext(options) {
  const messages = Array.isArray(options?.messages) ? options.messages : [];
  const index = Number.isInteger(options?.targetIndex) ? options.targetIndex : messages.length - 1;
  const target = messages[index];
  if (!target) return null;
  const targetIsUser = messageRoleOf(target) === 'user';
  const targetMessage = options.targetMessage || null;
  const targetText = typeof options.targetText === 'string' ? options.targetText : null;
  const rawTargetText = messageRawText(targetMessage || target);
  const generationExtra = options.generationExtra && typeof options.generationExtra === 'object' && !Array.isArray(options.generationExtra)
    ? options.generationExtra
    : {};
  const lifecycleKey = typeof options.lifecycleKey === 'string' && options.lifecycleKey
    ? options.lifecycleKey
    : (targetIsUser ? 'continue_user' : 'continue_character');
  const lifecycle = options.resolveLifecyclePrompt(lifecycleKey);
  const instructTemplate = typeof options.activeInstructTemplate === 'function' ? options.activeInstructTemplate() : null;
  const prefill = continuationPrefillMode(targetMessage || target, options.prefillSupport, targetText);
  const toolFallback = !prefill && !targetIsUser && continuationToolFallbackEligible(targetMessage || target, options);
  const textContinuation = targetIsUser
    && !(instructTemplate?.user_continuation_unsupported === true);
  const contextOptions = {
    includeTarget: true,
    mode: 'continue',
    skipStored: true,
    generationExtra,
    textContinuation,
    openPrefix: true,
    ...(prefill ? { prefill } : {})
  };
  if (targetMessage) contextOptions.targetMessage = targetMessage;
  if (Array.isArray(options.historyMessages)) contextOptions.historyMessages = options.historyMessages;
  if (targetText !== null && targetText !== rawTargetText) contextOptions.targetText = targetText;
  if (!prefill && !toolFallback && lifecycle.text.trim()) {
    contextOptions.appendPrompt = lifecycle.text;
    contextOptions.appendRole = lifecycle.role;
    contextOptions.appendCategory = 'continuation';
  }
  const context = await options.buildMessageContext(index, contextOptions);
  if (!context) return null;
  let promptMessages = Array.isArray(context.messages) ? context.messages : [];
  let tools = Array.isArray(context.tools) ? context.tools : [];
  let segments = Array.isArray(context.segments) ? context.segments : [];
  const textMode = context.promptText !== null && context.promptText !== undefined;
  let toolContinuation = null;
  if (!textMode && toolFallback) {
    toolContinuation = applyContinuationToolSeed({
      messages: promptMessages,
      segments,
      tools,
      lifecycle,
      reservedToolNames: options.reservedToolNames
    });
    if (toolContinuation) {
      promptMessages = toolContinuation.messages;
      segments = toolContinuation.segments;
      tools = toolContinuation.tools;
    } else if (lifecycle.text.trim()) {
      promptMessages = [...promptMessages, { role: lifecycle.role, content: lifecycle.text }];
      segments = [...segments, { category: 'continuation', text: lifecycle.text }];
    }
  }
  if (!textMode && !prefill && !toolContinuation) addContinuationToolHint(promptMessages, tools, targetIsUser);
  return {
    ...context,
    messages: promptMessages,
    segments,
    tools,
    requestType: 'continue',
    textContinuation,
    ...(prefill ? { prefill } : {}),
    ...(toolContinuation ? {
      toolContinuation: true,
      toolCallId: toolContinuation.toolCallId,
      toolResult: toolContinuation.toolResult
    } : {})
  };
}

export function withTargetText(message, text) {
  if (!isCanonicalMessage(message)) return message;
  const swipe = resolveSwipe(message);
  if (!swipe) return message;
  const rounds = (Array.isArray(swipe.rounds) ? swipe.rounds : []).map(round => ({
    ...round,
    segments: [...(Array.isArray(round.segments) ? round.segments : [])]
  }));
  const hasNativeTools = rounds.some(round => Array.isArray(round.tools) && round.tools.length > 0);
  if (!hasNativeTools) {
    let placement = null;
    for (let roundIndex = 0; roundIndex < rounds.length; roundIndex += 1) {
      const round = rounds[roundIndex];
      const kept = [];
      for (const segment of round.segments) {
        if (segment?.type === 'text') {
          if (!placement) placement = { roundIndex, index: kept.length, id: segment.id, edited: segment.edited === true };
          continue;
        }
        kept.push(segment);
      }
      round.segments = kept;
      delete round.inlineExecutions;
    }
    if (placement) {
      const segment = createTextSegment(text, {
        id: placement.id,
        ...(placement.edited ? { edited: true } : {})
      });
      rounds[placement.roundIndex].segments.splice(placement.index, 0, segment);
    } else {
      if (rounds.length === 0) rounds.push({ segments: [] });
      const last = rounds[rounds.length - 1];
      last.segments.push(createTextSegment(text, { id: targetSegmentId(swipe, last) }));
    }
  } else {
    let replaced = false;
    for (let roundIndex = rounds.length - 1; roundIndex >= 0 && !replaced; roundIndex -= 1) {
      const round = rounds[roundIndex];
      for (let index = round.segments.length - 1; index >= 0; index -= 1) {
        const segment = round.segments[index];
        if (segment?.type !== 'text') continue;
        round.segments.splice(index, 1, createTextSegment(text, {
          id: segment.id,
          ...(segment.edited === true ? { edited: true } : {})
        }));
        replaced = true;
        break;
      }
    }
    if (!replaced && rounds.length > 0) {
      const last = rounds[rounds.length - 1];
      last.segments.push(createTextSegment(text, { id: targetSegmentId(swipe, last) }));
    }
  }
  const nextSwipe = createSwipe({ ...swipe, rounds });
  return {
    ...message,
    swipes: message.swipes.map(item => (item.id === swipe.id ? nextSwipe : item))
  };
}
