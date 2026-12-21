import { createInlineExecution } from './message-schema.js';
import { inlineStripFlags, scanInlineTags, toolRegistry } from './inline-parser.js';
import { roundStreamOffset, roundTextStream } from './round-text.js';

const EXCLUDED_INLINE_NAMES = new Set(['speaker']);

function pointAtStart(stream, offset) {
  for (const entry of stream.entries) {
    if (entry.end > entry.start && offset >= entry.start && offset < entry.end) {
      return { segmentId: entry.id, offset: offset - entry.start };
    }
  }
  const last = stream.entries[stream.entries.length - 1];
  if (last && offset === stream.length && last.end > last.start) {
    return { segmentId: last.id, offset: last.end - last.start };
  }
  return null;
}

function pointAtEnd(stream, offset) {
  for (const entry of stream.entries) {
    if (offset > entry.start && offset <= entry.end) {
      return { segmentId: entry.id, offset: offset - entry.start };
    }
  }
  return null;
}

function anchorForStreamSpan(stream, startOffset, endOffset) {
  const start = pointAtStart(stream, startOffset);
  const end = pointAtEnd(stream, endOffset);
  if (!start || !end || end.offset <= 0) return null;
  return { start, end };
}

function defaultIdFactory() {
  let sequence = 0;
  return () => `ie_${++sequence}`;
}

function normalizeOptions(options = {}) {
  return {
    idFactory: typeof options.idFactory === 'function' ? options.idFactory : defaultIdFactory(),
    existingExecutions: Array.isArray(options.existingExecutions) ? options.existingExecutions : null,
    stripPolicies: options.stripPolicies && typeof options.stripPolicies === 'object' ? options.stripPolicies : {},
    fromOffset: Number.isInteger(options.fromOffset) ? options.fromOffset : null
  };
}

export function scanRoundInline(round, tools, options = {}) {
  const stream = roundTextStream(round);
  const fromOffset = Number.isInteger(options.fromOffset) ? options.fromOffset : 0;
  const scan = scanInlineTags(stream.source, tools, {
    fromOffset,
    excludedNames: EXCLUDED_INLINE_NAMES,
    trackVisible: false
  });
  let previousEnd = null;
  const calls = [];
  for (const call of scan.calls) {
    const anchor = anchorForStreamSpan(stream, call.start, call.end);
    if (!anchor) continue;
    if (previousEnd !== null && call.start < previousEnd) continue;
    previousEnd = call.end;
    let supersededSpan;
    if (call.duplicatePolicy === 'restart' && call.firstOpenStart < call.start) {
      supersededSpan = anchorForStreamSpan(stream, call.firstOpenStart, call.start);
      if (supersededSpan && supersededSpan.end.offset <= 0) supersededSpan = undefined;
    }
    calls.push({
      name: call.name,
      arguments: call.arguments,
      anchor,
      ...(supersededSpan ? { supersededSpan } : {}),
      start: call.start,
      end: call.end,
      raw: stream.source.slice(call.start, call.end)
    });
  }
  return { calls, pendingStart: scan.pendingStart, source: stream.source, stream };
}

function buildExecution(call, registry, options, usedIds) {
  const tool = registry.get(call.name);
  const flags = inlineStripFlags(call.name, tool, options);
  let id = options.idFactory('inlineExecution', call);
  if (typeof id !== 'string' || !id) id = `ie_${usedIds.size + 1}`;
  while (usedIds.has(id)) id = `${id}_${usedIds.size + 1}`;
  usedIds.add(id);
  return createInlineExecution({
    id,
    name: call.name,
    arguments: call.arguments,
    anchor: call.anchor,
    ...(call.supersededSpan ? { supersededSpan: call.supersededSpan } : {}),
    stripFromDisplay: flags.stripFromDisplay,
    stripFromHistory: flags.stripFromHistory
  });
}

export function parseRoundInline(round, tools, options = {}) {
  const normalized = normalizeOptions(options);
  const registry = toolRegistry(tools);
  const existing = normalized.existingExecutions ?? [];
  const usedIds = new Set(existing.map(execution => execution?.id).filter(Boolean));
  const fromOffset = normalized.fromOffset ?? 0;
  const scanned = scanRoundInline(round, tools, { ...normalized, fromOffset });
  const executions = scanned.calls.map(call => buildExecution(call, registry, normalized, usedIds));
  return {
    executions,
    pendingStart: scanned.pendingStart,
    fromOffset,
    source: scanned.source
  };
}

export function lastInlineExecutionOffset(round, executions = round?.inlineExecutions) {
  const list = Array.isArray(executions) ? executions : [];
  if (list.length === 0) return 0;
  const last = list[list.length - 1];
  const offset = roundStreamOffset(round, last?.anchor?.end);
  return offset === null ? 0 : offset;
}

export function seedRoundInline(round, tools, options = {}) {
  const normalized = normalizeOptions(options);
  const registry = toolRegistry(tools);
  const existing = normalized.existingExecutions ?? (Array.isArray(round?.inlineExecutions) ? round.inlineExecutions : []);
  const fromOffset = normalized.fromOffset ?? lastInlineExecutionOffset(round, existing);
  const usedIds = new Set(existing.map(execution => execution?.id).filter(Boolean));
  const scanned = scanRoundInline(round, tools, { ...normalized, fromOffset });
  const added = scanned.calls.map(call => buildExecution(call, registry, normalized, usedIds));
  return {
    executions: [...existing, ...added],
    added,
    fromOffset,
    pendingStart: scanned.pendingStart,
    source: scanned.source
  };
}
