import { createMessage, createRound, createSwipe } from './message-schema.js';
import { executionAnchorSpans, roundStreamOffset } from './round-text.js';
import { parseRoundInline } from './round-inline.js';
import { normalizeToolOutput } from './tool-output.js';

function inlineToolList(tools) {
  if (tools instanceof Map) return tools.size > 0 ? tools : null;
  if (tools instanceof Set) return tools.size > 0 ? [...tools] : null;
  return Array.isArray(tools) && tools.length > 0 ? tools : null;
}

function inlineToolMap(tools) {
  const map = new Map();
  if (tools instanceof Map) {
    for (const [name, tool] of tools) {
      if (!tool || typeof tool !== 'object') continue;
      const key = typeof tool.name === 'string' && tool.name ? tool.name : name;
      if (typeof key === 'string' && key) map.set(key, tool);
    }
    return map;
  }
  for (const tool of Array.isArray(tools) ? tools : [...(tools instanceof Set ? tools : [])]) {
    if (tool && typeof tool === 'object' && typeof tool.name === 'string' && tool.name) map.set(tool.name, tool);
  }
  return map;
}

function executionInterval(round, execution) {
  let start = null;
  let end = null;
  for (const span of executionAnchorSpans(execution)) {
    const spanStart = roundStreamOffset(round, span?.start);
    const spanEnd = roundStreamOffset(round, span?.end);
    if (spanStart === null || spanEnd === null || spanEnd <= spanStart) continue;
    if (start === null || spanStart < start) start = spanStart;
    if (end === null || spanEnd > end) end = spanEnd;
  }
  return start === null ? null : { start, end };
}

export function previewInlineExecution(execution, tool) {
  if (!tool || typeof tool.preview !== 'function') return execution;
  try {
    const argumentsText = JSON.stringify(execution.arguments ?? {});
    const output = normalizeToolOutput(tool.preview(execution.arguments ?? {}, {
      type: 'tool',
      inline: true,
      callId: execution.id,
      name: execution.name,
      arguments: argumentsText,
      result: '',
      display: '',
      error: ''
    }));
    const next = { ...execution };
    if (output.error) {
      next.error = output.error;
      next.status = 'error';
    } else {
      next.status = 'ok';
    }
    if (output.display) next.display = output.display;
    if (output.data && typeof output.data === 'object') next.data = output.data;
    return next;
  } catch {
    return execution;
  }
}

export function materializeRoundInline(round, tools, usedIds) {
  const inlineTools = inlineToolList(tools);
  if (!inlineTools) return { round, added: [] };
  const existing = Array.isArray(round?.inlineExecutions) ? round.inlineExecutions : [];
  const occupied = existing
    .map(execution => executionInterval(round, execution))
    .filter(Boolean);
  let sequence = 0;
  const reserved = usedIds instanceof Set ? usedIds : new Set();
  const idFactory = () => {
    let id = `ie_edited_${++sequence}`;
    while (reserved.has(id)) id = `ie_edited_${++sequence}`;
    reserved.add(id);
    return id;
  };
  const parsed = parseRoundInline(round, inlineTools, {
    existingExecutions: existing,
    idFactory
  });
  const byName = inlineToolMap(inlineTools);
  const added = [];
  for (const execution of parsed.executions) {
    const interval = executionInterval(round, execution);
    if (!interval) continue;
    if (occupied.some(item => interval.start < item.end && interval.end > item.start)) continue;
    added.push(previewInlineExecution(execution, byName.get(execution.name)));
  }
  if (added.length === 0) return { round, added: [] };
  const executions = [...existing, ...added].sort((left, right) => (
    (executionInterval(round, left)?.start ?? 0) - (executionInterval(round, right)?.start ?? 0)
  ));
  return {
    round: createRound({
      ...round,
      inlineExecutions: executions
    }),
    added
  };
}

function swipeUsedIds(swipe) {
  const usedIds = new Set();
  for (const round of Array.isArray(swipe?.rounds) ? swipe.rounds : []) {
    for (const segment of Array.isArray(round?.segments) ? round.segments : []) usedIds.add(segment.id);
    for (const execution of Array.isArray(round?.inlineExecutions) ? round.inlineExecutions : []) usedIds.add(execution.id);
  }
  return usedIds;
}

export function materializeSwipeInline(swipe, tools) {
  if (!swipe || !inlineToolList(tools)) {
    return { swipe, changed: false, materializedExecutionIds: [] };
  }
  const usedIds = swipeUsedIds(swipe);
  const materializedExecutionIds = [];
  let changed = false;
  const rounds = (Array.isArray(swipe.rounds) ? swipe.rounds : []).map(round => {
    const result = materializeRoundInline(round, tools, usedIds);
    if (result.added.length === 0) return round;
    changed = true;
    materializedExecutionIds.push(...result.added.map(execution => execution.id));
    return result.round;
  });
  if (!changed) return { swipe, changed: false, materializedExecutionIds: [] };
  return {
    swipe: createSwipe({ ...swipe, rounds }),
    changed: true,
    materializedExecutionIds
  };
}

export function materializeMessageInline(message, tools) {
  if (!message || message.role !== 'assistant' || !inlineToolList(tools)) {
    return { message, changed: false, materializedExecutionIds: [] };
  }
  const materializedExecutionIds = [];
  let changed = false;
  const swipes = (Array.isArray(message.swipes) ? message.swipes : []).map(swipe => {
    const result = materializeSwipeInline(swipe, tools);
    if (!result.changed) return swipe;
    changed = true;
    materializedExecutionIds.push(...result.materializedExecutionIds);
    return result.swipe;
  });
  if (!changed) return { message, changed: false, materializedExecutionIds: [] };
  return {
    message: createMessage({ ...message, swipes }),
    changed: true,
    materializedExecutionIds
  };
}

export function withMaterializedInlineMacros(messages, tools) {
  if (!Array.isArray(messages) || !inlineToolList(tools)) return null;
  let changed = false;
  const next = messages.map(message => {
    const result = materializeMessageInline(message, tools);
    if (!result.changed) return message;
    changed = true;
    return result.message;
  });
  return changed ? next : null;
}
