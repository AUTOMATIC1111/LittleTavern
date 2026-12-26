import { cloneJson } from './primitives.js';
import { tokenProbability } from './message-schema.js';
import {
  displayedRoundSegments,
  editorHiddenIntervals,
  roundHiddenIntervals,
  roundHiddenState,
  stripSegmentText,
  visibleEditorInlineToolNames,
  visibleOffsetInSegment
} from './round-text.js';

export function resolveSwipe(message, swipeOrIndex) {
  const swipes = Array.isArray(message?.swipes) ? message.swipes : [];
  if (!swipes.length) return null;
  if (swipeOrIndex && typeof swipeOrIndex === 'object') return swipeOrIndex;
  if (Number.isInteger(swipeOrIndex)) return swipes[swipeOrIndex] ?? null;
  return swipes.find(swipe => swipe.id === message.activeSwipeId) || swipes[0];
}

function roundPlacements(round) {
  const { order, hidden } = roundHiddenState(round, 'display');
  const entries = (Array.isArray(round?.inlineExecutions) ? round.inlineExecutions : []).map((execution, index) => {
    const start = execution.anchor?.start;
    const entry = start ? order.map.get(start.segmentId) : null;
    const localIntervals = entry ? hidden.get(entry.id) || [] : [];
    const rawOffset = entry && Number.isInteger(start?.offset)
      ? Math.max(0, Math.min(entry.length, start.offset))
      : 0;
    const visibleOffset = entry ? visibleOffsetInSegment(localIntervals, rawOffset) : 0;
    return {
      execution,
      order: index,
      entry,
      segmentId: entry?.id || start?.segmentId || '',
      rawOffset,
      visibleOffset
    };
  });
  return { order, hidden, entries };
}

export function projectRoundDisplay(round) {
  const { entries } = roundPlacements(round);
  const segments = displayedRoundSegments(round);
  const placements = entries.map(({ execution, segmentId, visibleOffset }) => {
    const placement = {
      id: execution.id,
      executionId: execution.id,
      name: execution.name
    };
    if (execution.arguments !== undefined) placement.arguments = cloneJson(execution.arguments);
    placement.anchor = cloneJson(execution.anchor);
    if (execution.supersededSpan) placement.supersededSpan = cloneJson(execution.supersededSpan);
    placement.position = { segmentId, offset: visibleOffset };
    placement.stripFromDisplay = execution.stripFromDisplay === true;
    for (const key of ['status', 'display', 'error']) {
      if (typeof execution[key] === 'string' && execution[key]) placement[key] = execution[key];
    }
    if (execution.data !== undefined) placement.data = cloneJson(execution.data);
    if (Array.isArray(execution.imageIds) && execution.imageIds.length > 0) {
      placement.imageIds = [...execution.imageIds];
    }
    return placement;
  });
  return {
    text: segments.map(segment => segment.text).join(''),
    segments,
    placements
  };
}

export function projectSwipeDisplay(swipe) {
  const rounds = (Array.isArray(swipe?.rounds) ? swipe.rounds : []).map((round, roundIndex) => ({
    roundIndex,
    ...projectRoundDisplay(round)
  }));
  const segments = rounds.flatMap(round => round.segments.map(segment => ({
    ...segment,
    roundIndex: round.roundIndex
  })));
  const placements = rounds.flatMap(round => round.placements.map(placement => ({
    ...placement,
    roundIndex: round.roundIndex
  })));
  return {
    text: rounds.map(round => round.text).join(''),
    rounds,
    segments,
    placements
  };
}

function reasoningPartFromSegment(segment, skipEmpty = true) {
  const text = typeof segment?.raw === 'string' ? segment.raw : '';
  const signature = typeof segment?.signature === 'string' && segment.signature ? segment.signature : '';
  if (skipEmpty && !text && !signature) return null;
  return {
    type: 'reasoning',
    text,
    ...(signature ? { signature } : {})
  };
}

export function nativeToolPart(tool, options = {}) {
  const useImages = options.imageIds !== false;
  const stringifyArguments = options.stringifyArguments !== false;
  const part = {
    type: 'tool',
    callId: tool.callId,
    name: tool.name,
    arguments: typeof tool.arguments === 'string'
      ? tool.arguments
      : (stringifyArguments ? JSON.stringify(tool.arguments ?? {}) : ''),
    result: typeof tool.result === 'string' ? tool.result : '',
    display: typeof tool.display === 'string' ? tool.display : '',
    error: typeof tool.error === 'string' ? tool.error : ''
  };
  if (tool.data !== undefined && (options.truthyData !== true || tool.data)) part.data = cloneJson(tool.data);
  if (tool.hidden === true) part.hidden = true;
  if (useImages && Array.isArray(tool.imageIds) && tool.imageIds.length > 0) part.imageIds = [...tool.imageIds];
  if (Number.isInteger(options.round)) part.round = options.round;
  return part;
}

export function inlineToolPart(execution, options = {}) {
  const part = {
    type: 'tool',
    inline: true,
    callId: execution.id,
    name: execution.name,
    arguments: JSON.stringify(execution.arguments ?? {}),
    result: options.resultFromDisplay === true ? (execution.display || execution.error || '') : '',
    display: execution.display || '',
    error: execution.error || ''
  };
  if (options.status === true && execution.status) part.status = execution.status;
  if (execution.data !== undefined && (options.truthyData !== true || execution.data)) part.data = cloneJson(execution.data);
  if (options.imageIds === true && Array.isArray(execution.imageIds) && execution.imageIds.length > 0) {
    part.imageIds = [...execution.imageIds];
  }
  if (Number.isInteger(options.round)) part.round = options.round;
  return part;
}

export function projectRoundSegmentParts(round, options = {}) {
  const hidden = options.hidden || null;
  const skipEmptyReasoning = options.skipEmptyReasoning !== false;
  const skipEmptyText = options.skipEmptyText !== false;
  const parts = [];
  let text = '';
  for (const segment of Array.isArray(round?.segments) ? round.segments : []) {
    if (segment?.type === 'reasoning') {
      const part = reasoningPartFromSegment(segment, skipEmptyReasoning);
      if (part) parts.push(part);
      continue;
    }
    if (segment?.type !== 'text') continue;
    const raw = typeof segment.raw === 'string' ? segment.raw : '';
    const value = hidden ? stripSegmentText(raw, hidden.get(segment.id) || []) : raw;
    text += value;
    if (skipEmptyText && !value) continue;
    parts.push({ type: 'text', text: value });
  }
  return { parts, text };
}

export function projectSwipePromptParts(swipe) {
  const parts = [];
  const textParts = [];
  (Array.isArray(swipe?.rounds) ? swipe.rounds : []).forEach((round, roundIndex) => {
    const hidden = roundHiddenIntervals(round, 'history');
    const projected = projectRoundSegmentParts(round, { hidden });
    parts.push(...projected.parts);
    textParts.push(projected.text);
    for (const tool of Array.isArray(round.tools) ? round.tools : []) {
      parts.push(nativeToolPart(tool, {
        round: roundIndex + 1,
        imageIds: false,
        stringifyArguments: false,
        truthyData: true
      }));
    }
  });
  return { parts, text: textParts.join('') };
}

function projectRoundRenderParts(round) {
  const { hidden, entries } = roundPlacements(round);
  const placementsBySegment = new Map();
  for (const entry of entries) {
    if (!entry.entry) continue;
    if (!placementsBySegment.has(entry.segmentId)) placementsBySegment.set(entry.segmentId, []);
    placementsBySegment.get(entry.segmentId).push(entry);
  }
  const parts = [];
  for (const segment of Array.isArray(round?.segments) ? round.segments : []) {
    if (segment?.type === 'reasoning') {
      const part = reasoningPartFromSegment(segment);
      if (part) parts.push(part);
      continue;
    }
    if (segment?.type !== 'text') continue;
    const visible = stripSegmentText(segment.raw, hidden.get(segment.id) || []);
    const segmentPlacements = (placementsBySegment.get(segment.id) || [])
      .map(item => ({
        execution: item.execution,
        order: item.order,
        offset: item.visibleOffset
      }))
      .filter(item => item.offset >= 0 && item.offset <= visible.length)
      .sort((left, right) => left.offset - right.offset || left.order - right.order);
    let cursor = 0;
    for (const item of segmentPlacements) {
      if (item.offset > cursor) {
        parts.push({ type: 'text', text: visible.slice(cursor, item.offset) });
      }
      parts.push(inlineToolPart(item.execution, {
        resultFromDisplay: true,
        status: true,
        imageIds: true
      }));
      cursor = Math.max(cursor, item.offset);
    }
    if (cursor < visible.length) {
      parts.push({ type: 'text', text: visible.slice(cursor) });
    }
  }
  for (const tool of Array.isArray(round?.tools) ? round.tools : []) {
    parts.push(nativeToolPart(tool));
  }
  return parts;
}

export function projectSwipeRenderParts(swipe) {
  const parts = [];
  const rounds = Array.isArray(swipe?.rounds) ? swipe.rounds : [];
  rounds.forEach((round, roundIndex) => {
    for (const part of projectRoundRenderParts(round)) {
      parts.push({ ...part, roundIndex });
    }
  });
  return parts;
}

export function textSegmentBlock(round) {
  const segments = Array.isArray(round?.segments) ? round.segments : [];
  const entries = [];
  segments.forEach((segment, index) => {
    if (segment?.type !== 'text') return;
    entries.push({ segment, index });
  });
  if (entries.length === 0) return null;
  return {
    startSegmentIndex: entries[0].index,
    endSegmentIndex: entries[entries.length - 1].index,
    segmentIds: entries.map(entry => entry.segment.id),
    segments: entries.map(entry => entry.segment)
  };
}

function projectRoundEditorBlocks(round, options = {}) {
  const block = textSegmentBlock(round);
  if (!block) return [];
  const visibleNames = visibleEditorInlineToolNames(options.inlineTools);
  const hiddenMap = editorHiddenIntervals(round, visibleNames);
  const text = block.segments
    .map(segment => stripSegmentText(segment.raw || '', hiddenMap.get(segment.id) || []))
    .join('');
  return [{
    startSegmentIndex: block.startSegmentIndex,
    endSegmentIndex: block.endSegmentIndex,
    segmentIds: block.segmentIds,
    text,
    edited: block.segments.some(segment => segment.edited === true),
    hasTokens: block.segments.some(segment => Array.isArray(segment.tokens) && segment.tokens.length > 0)
  }];
}

export function projectSwipeLogprobTokens(swipe) {
  const tokens = [];
  if (!swipe) return tokens;
  const continueFrom = swipe.continueFrom;
  const parentCut = swipe.parent?.cut && typeof swipe.parent.cut === 'object' ? swipe.parent.cut : null;
  const rounds = Array.isArray(swipe.rounds) ? swipe.rounds : [];
  rounds.forEach((round, roundIndex) => {
    const segments = Array.isArray(round.segments) ? round.segments : [];
    segments.forEach((segment, segmentIndex) => {
      if (!Array.isArray(segment.tokens) || segment.tokens.length === 0) return;
      const prefix = Boolean(continueFrom) && (
        roundIndex < continueFrom.round
        || (roundIndex === continueFrom.round && segmentIndex < continueFrom.segment)
      );
      segment.tokens.forEach((entry, tokenIndex) => {
        const probability = tokenProbability(entry);
        const replacement = Boolean(parentCut && Number.isInteger(parentCut.tokenIndex)
          && parentCut.round === roundIndex
          && parentCut.segment === segmentIndex
          && parentCut.tokenIndex === tokenIndex);
        tokens.push({
          token: entry.token,
          logprob: entry.logprob,
          probability,
          alternatives: Array.isArray(entry.alternatives)
            ? entry.alternatives.map(alternative => ({
              token: alternative.token,
              logprob: alternative.logprob,
              probability: tokenProbability(alternative)
            }))
            : [],
          reasoning: segment.type === 'reasoning',
          prefix,
          replacement,
          roundIndex,
          segmentIndex,
          tokenIndex,
          segmentType: segment.type
        });
      });
    });
    const tools = Array.isArray(round.tools) ? round.tools : [];
    tools.forEach((tool, toolIndex) => {
      tokens.push({
        tool: true,
        name: typeof tool.name === 'string' && tool.name ? tool.name : 'tool',
        callId: typeof tool.callId === 'string' ? tool.callId : '',
        arguments: typeof tool.arguments === 'string' ? tool.arguments : '',
        result: typeof tool.result === 'string' ? tool.result : '',
        hidden: tool.hidden === true,
        prefix: Boolean(continueFrom) && roundIndex < continueFrom.round,
        roundIndex,
        toolIndex
      });
    });
  });
  return tokens;
}

function matchSegmentTokens(queue, cursor, raw) {
  for (let start = cursor; start < queue.length; start += 1) {
    let joined = '';
    for (let end = start; end < queue.length; end += 1) {
      joined += queue[end].entry.token;
      if (joined === raw) return { end: end + 1, tokens: queue.slice(start, end + 1).map(item => item.entry) };
      if (!raw.startsWith(joined)) break;
    }
  }
  for (let start = cursor; start < queue.length; start += 1) {
    let joined = '';
    let end = start;
    while (end < queue.length && raw.startsWith(joined + queue[end].entry.token)) {
      joined += queue[end].entry.token;
      end += 1;
      if (joined === raw) break;
    }
    if (joined.length > 0 && joined.length < raw.length && raw.startsWith(joined)) {
      return {
        end,
        tokens: [...queue.slice(start, end).map(item => item.entry), { token: raw.slice(joined.length) }]
      };
    }
  }
  return null;
}

export function alignLogprobTokens(rounds, queue, options = {}) {
  if (!Array.isArray(queue) || queue.length === 0) return { assignments: [], unaligned: false };
  if (options.strict === true) {
    const assignments = [];
    let tokenIndex = 0;
    for (const round of rounds) {
      for (const segment of round.segments || []) {
        const raw = typeof segment.raw === 'string' ? segment.raw : '';
        if (!raw) continue;
        let joined = '';
        const slice = [];
        while (tokenIndex < queue.length && joined.length < raw.length) {
          const item = queue[tokenIndex];
          joined += item.entry.token;
          slice.push(item);
          tokenIndex += 1;
        }
        if (joined !== raw) return { assignments: [], unaligned: true };
        const expectedReasoning = segment.type === 'reasoning';
        if (slice.some(item => item.reasoning !== null && item.reasoning !== undefined && item.reasoning !== expectedReasoning)) {
          return { assignments: [], unaligned: true };
        }
        assignments.push({ segment, tokens: slice.map(item => item.entry) });
      }
    }
    if (tokenIndex !== queue.length) return { assignments: [], unaligned: true };
    return { assignments, unaligned: false };
  }
  const assignments = [];
  let cursor = 0;
  const includeSegment = typeof options.includeSegment === 'function' ? options.includeSegment : () => true;
  for (const round of rounds) {
    for (const segment of round.segments || []) {
      if (!includeSegment(segment)) continue;
      const raw = typeof segment.raw === 'string' ? segment.raw : '';
      if (!raw) continue;
      const match = matchSegmentTokens(queue, cursor, raw);
      if (!match) continue;
      cursor = match.end;
      assignments.push({ segment, tokens: match.tokens });
    }
  }
  return { assignments, unaligned: false };
}

export function projectMessageEditorBlocks(message, options = {}) {
  const swipe = resolveSwipe(message);
  if (!swipe) return [];
  const blocks = [];
  (Array.isArray(swipe.rounds) ? swipe.rounds : []).forEach((round, roundIndex) => {
    for (const block of projectRoundEditorBlocks(round, options)) {
      blocks.push({
        messageId: message.id,
        swipeId: swipe.id,
        roundIndex,
        ...block
      });
    }
  });
  return blocks;
}
