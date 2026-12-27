import { createReasoningSegment, createRound, createSwipe } from './message-schema.js';
import {
  editorExecutionSource,
  executionAnchorSpans,
  executionStripRanges,
  stripSegmentText,
  visibleEditorInlineToolNames
} from './round-text.js';
import { resolveSwipe, textSegmentBlock } from './message-projections.js';
import { imageIdsInRounds } from './image-references.js';
import { extensionStateKeysForExecution } from './message-state-keys.js';
import { materializeRoundInline } from './inline-materialize.js';

// One editor block per round spans all text segments, including text separated by reasoning; edits are addressed by roundIndex only.
function blockLocalData(round) {
  const block = textSegmentBlock(round);
  if (!block) throw new Error('Editor block not found');
  const segmentStarts = new Map();
  let raw = '';
  for (const segment of block.segments) {
    segmentStarts.set(segment.id, raw.length);
    raw += typeof segment.raw === 'string' ? segment.raw : '';
  }
  return { block, segmentStarts, raw };
}

function hiddenChunksInBlock(round, data, visibleNames) {
  const blockSegmentIds = new Set(data.block.segmentIds);
  const chunks = [];
  const executions = editorExecutionSource(round, visibleNames);
  for (const range of executionStripRanges(round, 'display', executions)) {
    if (!blockSegmentIds.has(range.segmentId)) continue;
    const base = data.segmentStarts.get(range.segmentId);
    if (base === undefined) continue;
    chunks.push({
      executionId: range.executionId,
      start: base + range.start,
      end: base + range.end
    });
  }
  chunks.sort((left, right) => left.start - right.start || left.end - right.end);
  return chunks;
}

function buildVisibleBlock(raw, chunks) {
  const visibleIndexToRaw = [];
  let visible = '';
  let cursor = 0;
  const orderedChunks = [];
  for (const chunk of chunks) {
    const start = Math.max(cursor, Math.min(raw.length, chunk.start));
    const end = Math.max(start, Math.min(raw.length, chunk.end));
    for (let index = cursor; index < start; index += 1) {
      visibleIndexToRaw.push(index);
      visible += raw[index];
    }
    orderedChunks.push({
      ...chunk,
      start,
      end,
      boundary: visible.length
    });
    cursor = Math.max(cursor, end);
  }
  for (let index = cursor; index < raw.length; index += 1) {
    visibleIndexToRaw.push(index);
    visible += raw[index];
  }
  return { visible, visibleIndexToRaw, chunks: orderedChunks };
}

function diffMap(oldVisible, newVisible) {
  const oldLength = oldVisible.length;
  const newLength = newVisible.length;
  let prefix = 0;
  while (prefix < oldLength && prefix < newLength && oldVisible[prefix] === newVisible[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < oldLength - prefix
    && suffix < newLength - prefix
    && oldVisible[oldLength - 1 - suffix] === newVisible[newLength - 1 - suffix]
  ) suffix += 1;
  const suffixStartOld = oldLength - suffix;
  const suffixStartNew = newLength - suffix;
  const mapBoundary = boundary => {
    const value = Math.max(0, Math.min(oldLength, boundary));
    if (suffix > 0 && value >= suffixStartOld && (value > prefix || (prefix === 0 && oldLength > 0))) {
      return suffixStartNew + (value - suffixStartOld);
    }
    if (value <= prefix) return value;
    return null;
  };
  return {
    prefix,
    suffix,
    suffixStartOld,
    suffixStartNew,
    mapBoundary,
    keptNewChar(newIndex) {
      if (newIndex < prefix) return newIndex;
      if (newIndex >= suffixStartNew) return suffixStartOld + (newIndex - suffixStartNew);
      return null;
    }
  };
}

function newVisibleRawIndex(map, built, index) {
  const oldVisibleIndex = map.keptNewChar(index);
  if (oldVisibleIndex === null || oldVisibleIndex === undefined) return null;
  const rawIndex = built.visibleIndexToRaw[oldVisibleIndex];
  return rawIndex === undefined ? null : rawIndex;
}

function insertionBoundary(map, built, index, newVisible) {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const rawIndex = newVisibleRawIndex(map, built, cursor);
    if (rawIndex !== null) return rawIndex + 1;
  }
  for (let cursor = index; cursor < newVisible.length; cursor += 1) {
    const rawIndex = newVisibleRawIndex(map, built, cursor);
    if (rawIndex !== null) return rawIndex;
  }
  return 0;
}

function buildBlockMapping(raw, built, map, newVisible, excludedExecutions) {
  const chunksAtBoundary = new Map();
  for (const chunk of built.chunks) {
    if (excludedExecutions.has(chunk.executionId)) continue;
    const boundary = map.mapBoundary(chunk.boundary);
    if (boundary === null) continue;
    if (!chunksAtBoundary.has(boundary)) chunksAtBoundary.set(boundary, []);
    chunksAtBoundary.get(boundary).push(chunk);
  }
  const pieces = [];
  const origins = [];
  let newRaw = '';
  for (let index = 0; index <= newVisible.length; index += 1) {
    for (const chunk of chunksAtBoundary.get(index) || []) {
      const newStart = newRaw.length;
      const text = raw.slice(chunk.start, chunk.end);
      for (let offset = 0; offset < text.length; offset += 1) {
        origins.push({ oldIndex: chunk.start + offset });
      }
      newRaw += text;
      pieces.push({
        oldStart: chunk.start,
        oldEnd: chunk.end,
        newStart,
        newEnd: newRaw.length
      });
    }
    if (index === newVisible.length) break;
    const oldVisibleIndex = map.keptNewChar(index);
    const newStart = newRaw.length;
    newRaw += newVisible[index];
    if (oldVisibleIndex !== null && oldVisibleIndex !== undefined) {
      const oldRawIndex = built.visibleIndexToRaw[oldVisibleIndex];
      if (oldRawIndex !== undefined) {
        origins.push({ oldIndex: oldRawIndex });
        pieces.push({
          oldStart: oldRawIndex,
          oldEnd: oldRawIndex + 1,
          newStart,
          newEnd: newRaw.length
        });
      } else {
        origins.push({ insertAt: insertionBoundary(map, built, index, newVisible) });
      }
    } else {
      origins.push({ insertAt: insertionBoundary(map, built, index, newVisible) });
    }
  }
  pieces.sort((left, right) => left.oldStart - right.oldStart || left.newStart - right.newStart);
  return { newRaw, pieces, origins };
}

function rangeForOldIndex(ranges, index) {
  return ranges.find(range => index >= range.start && index < range.end) || null;
}

function rangeForInsertion(ranges, rawLength, position) {
  if (ranges.length === 0) return null;
  if (position <= 0) return ranges[0];
  if (position >= rawLength) return ranges[ranges.length - 1];
  const previous = ranges.find(range => position > range.start && position <= range.end);
  if (previous) return previous;
  return ranges[ranges.length - 1];
}

function assignOriginsToRanges(raw, origins, ranges) {
  const rawByRange = new Map(ranges.map(range => [range.id, '']));
  for (let index = 0; index < raw.length; index += 1) {
    const origin = origins[index];
    const range = origin && origin.oldIndex !== undefined
      ? rangeForOldIndex(ranges, origin.oldIndex)
      : rangeForInsertion(ranges, raw.length, origin?.insertAt ?? 0);
    if (!range) continue;
    rawByRange.set(range.id, `${rawByRange.get(range.id)}${raw[index]}`);
  }
  const entries = [];
  let cursor = 0;
  for (const range of ranges) {
    const value = rawByRange.get(range.id) || '';
    if (!value) continue;
    entries.push({
      id: range.id,
      start: cursor,
      end: cursor + value.length,
      length: value.length
    });
    cursor += value.length;
  }
  return { rawByRange, entries };
}

function mapRawOffset(pieces, offset, role) {
  const candidates = pieces.filter(piece => offset >= piece.oldStart && offset <= piece.oldEnd);
  if (candidates.length === 0) return null;
  if (role === 'start') {
    const starts = candidates.find(piece => piece.oldStart === offset);
    if (starts) return starts.newStart;
    const ends = candidates.find(piece => piece.oldEnd === offset);
    if (ends) return ends.newEnd;
  } else {
    const ends = candidates.find(piece => piece.oldEnd === offset);
    if (ends) return ends.newEnd;
    const starts = candidates.find(piece => piece.oldStart === offset);
    if (starts) return starts.newStart;
  }
  const piece = candidates[0];
  return piece.newStart + (offset - piece.oldStart);
}

function newRawPoint(entries, offset, role) {
  if (entries.length === 0) return null;
  const total = entries[entries.length - 1].end;
  const bounded = Math.max(0, Math.min(total, offset));
  if (role === 'end') {
    for (const entry of entries) {
      if (bounded <= entry.end) {
        return { segmentId: entry.id, offset: Math.max(0, bounded - entry.start) };
      }
    }
    const last = entries[entries.length - 1];
    return { segmentId: last.id, offset: last.length };
  }
  for (const entry of entries) {
    if (bounded < entry.end) {
      return { segmentId: entry.id, offset: bounded - entry.start };
    }
  }
  const last = entries[entries.length - 1];
  return { segmentId: last.id, offset: last.length };
}

function mapPointThroughBlock(point, role, data, pieces, entries) {
  if (!point) return null;
  const segmentStart = data.segmentStarts.get(point.segmentId);
  if (segmentStart === undefined) return { ...point };
  const mapped = mapRawOffset(pieces, segmentStart + point.offset, role);
  if (mapped === null) return null;
  return newRawPoint(entries, mapped, role);
}

function executionTouchesBlock(execution, data, chunks) {
  if (chunks.some(chunk => chunk.executionId === execution.id)) return true;
  const points = [];
  for (const span of executionAnchorSpans(execution)) {
    points.push(span.start, span.end);
  }
  return points.some(point => point && data.segmentStarts.has(point.segmentId));
}

function blockOffset(data, point) {
  const base = data.segmentStarts.get(point?.segmentId);
  if (base === undefined || !Number.isInteger(point?.offset)) return null;
  return base + point.offset;
}

function executionSourcePreserved(execution, data, mapping) {
  const startPoint = execution.supersededSpan?.start || execution.anchor?.start;
  const endPoint = execution.anchor?.end;
  const oldStart = blockOffset(data, startPoint);
  const oldEnd = blockOffset(data, endPoint);
  if (oldStart === null || oldEnd === null || oldEnd <= oldStart) return false;
  const newStart = mapRawOffset(mapping.pieces, oldStart, 'start');
  const newEnd = mapRawOffset(mapping.pieces, oldEnd, 'end');
  if (newStart === null || newEnd === null || newEnd <= newStart) return false;
  return mapping.newRaw.slice(newStart, newEnd) === data.raw.slice(oldStart, oldEnd);
}

function remapExecution(execution, data, pieces, entries) {
  const start = mapPointThroughBlock(execution.anchor?.start, 'start', data, pieces, entries);
  const end = mapPointThroughBlock(execution.anchor?.end, 'end', data, pieces, entries);
  if (!start || !end || end.offset <= 0) return null;
  if (start.segmentId === end.segmentId && end.offset < start.offset) return null;
  const next = { ...execution, anchor: { start, end } };
  if (execution.supersededSpan) {
    const superStart = mapPointThroughBlock(execution.supersededSpan.start, 'start', data, pieces, entries);
    const superEnd = mapPointThroughBlock(execution.supersededSpan.end, 'end', data, pieces, entries);
    if (!superStart || !superEnd || superEnd.offset <= 0 || superEnd.offset > start.offset) return null;
    next.supersededSpan = { start: superStart, end: superEnd };
  }
  return next;
}

function removeSegmentIntervals(raw, intervals) {
  const merged = [];
  for (const interval of [...intervals].sort((left, right) => left.start - right.start || left.end - right.end)) {
    const last = merged[merged.length - 1];
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
    else merged.push({ start: interval.start, end: interval.end });
  }
  const text = stripSegmentText(raw, merged);
  const mapOffset = (offset, role) => {
    let removed = 0;
    for (const interval of merged) {
      if (offset < interval.start) break;
      if (offset >= interval.end) {
        removed += interval.end - interval.start;
        continue;
      }
      if (role === 'start') return Math.max(0, interval.start - removed);
      return Math.max(0, interval.end - removed);
    }
    return Math.max(0, offset - removed);
  };
  return { text, mapOffset };
}

function stripExecutionSpans(round, droppedExecutions, keepSegmentIds, rangeRound = round) {
  const keepIds = keepSegmentIds instanceof Set ? keepSegmentIds : new Set([keepSegmentIds]);
  let currentRound = round;
  let currentRangeRound = rangeRound;
  let currentDropped = [...droppedExecutions];
  while (true) {
    const ranges = executionStripRanges(currentRangeRound, 'display', currentDropped)
      .filter(range => !keepIds.has(range.segmentId));
    if (ranges.length === 0) return { round: currentRound, droppedExecutions: currentDropped };
    const bySegment = new Map();
    for (const range of ranges) {
      if (!bySegment.has(range.segmentId)) bySegment.set(range.segmentId, []);
      bySegment.get(range.segmentId).push(range);
    }
    const mappings = new Map();
    const segments = currentRound.segments.map(segment => {
      if (!bySegment.has(segment.id)) return segment;
      const removal = removeSegmentIntervals(segment.raw, bySegment.get(segment.id));
      mappings.set(segment.id, removal.mapOffset);
      const next = { ...segment, raw: removal.text, edited: true };
      delete next.tokens;
      return next;
    });
    const extraDropped = [];
    const remapped = [];
    for (const execution of currentRound.inlineExecutions || []) {
      const mapPoint = (point, role) => {
        if (!point) return point;
        const mapper = mappings.get(point.segmentId);
        if (!mapper) return point;
        const mapped = mapper(point.offset, role);
        return mapped === null ? null : { ...point, offset: mapped };
      };
      const start = mapPoint(execution.anchor?.start, 'start');
      const end = mapPoint(execution.anchor?.end, 'end');
      if (!start || !end || end.offset <= 0) {
        extraDropped.push(execution);
        continue;
      }
      const next = { ...execution, anchor: { start, end } };
      if (execution.supersededSpan) {
        const superStart = mapPoint(execution.supersededSpan.start, 'start');
        const superEnd = mapPoint(execution.supersededSpan.end, 'end');
        if (!superStart || !superEnd || superEnd.offset <= 0 || superEnd.offset > start.offset) {
          extraDropped.push(execution);
          continue;
        }
        next.supersededSpan = { start: superStart, end: superEnd };
      }
      remapped.push(next);
    }
    const result = { ...currentRound, segments };
    if (remapped.length > 0) result.inlineExecutions = remapped;
    else delete result.inlineExecutions;
    currentRound = result;
    if (extraDropped.length === 0) return { round: currentRound, droppedExecutions: currentDropped };
    currentDropped = [...currentDropped, ...extraDropped];
    currentRangeRound = currentRound;
  }
}

function applyRoundBlockEdit(round, editedText, options = {}) {
  const data = blockLocalData(round);
  const visibleNames = visibleEditorInlineToolNames(options.tools);
  const chunks = hiddenChunksInBlock(round, data, visibleNames);
  const built = buildVisibleBlock(data.raw, chunks);
  const newVisible = String(editedText ?? '');
  const map = diffMap(built.visible, newVisible);
  const usedIds = options.usedIds instanceof Set
    ? new Set(options.usedIds)
    : new Set((round.segments || []).map(segment => segment.id));
  let newSegmentId = typeof options.newSegmentId === 'string' && options.newSegmentId
    ? options.newSegmentId
    : (typeof options.idFactory === 'function' ? options.idFactory('segment', { round }) : null);
  if (typeof newSegmentId !== 'string' || !newSegmentId) newSegmentId = 'seg_edited';
  const baseSegmentId = newSegmentId;
  let segmentSuffix = 1;
  while (usedIds.has(newSegmentId)) newSegmentId = `${baseSegmentId}_${segmentSuffix++}`;

  const ranges = [];
  let rawCursor = 0;
  let currentRange = null;
  for (let segmentIndex = data.block.startSegmentIndex; segmentIndex <= data.block.endSegmentIndex; segmentIndex += 1) {
    const segment = round.segments[segmentIndex];
    if (segment?.type !== 'text') {
      currentRange = null;
      continue;
    }
    const raw = typeof segment.raw === 'string' ? segment.raw : '';
    if (!currentRange) {
      currentRange = {
        id: segment.id,
        segments: [],
        start: rawCursor,
        end: rawCursor
      };
      ranges.push(currentRange);
    }
    currentRange.segments.push(segment);
    rawCursor += raw.length;
    currentRange.end = rawCursor;
  }

  const excluded = new Set();
  for (const chunk of built.chunks) {
    if (map.mapBoundary(chunk.boundary) === null) excluded.add(chunk.executionId);
  }
  let mapping = null;
  let assigned = null;
  let surviving = [];
  while (true) {
    mapping = buildBlockMapping(data.raw, built, map, newVisible, excluded);
    assigned = assignOriginsToRanges(mapping.newRaw, mapping.origins, ranges);
    surviving = [];
    let added = false;
    for (const execution of round.inlineExecutions || []) {
      if (excluded.has(execution.id)) continue;
      if (!executionTouchesBlock(execution, data, chunks)) {
        surviving.push(execution);
        continue;
      }
      if (visibleNames.has(execution.name) && !executionSourcePreserved(execution, data, mapping)) {
        excluded.add(execution.id);
        continue;
      }
      const remapped = remapExecution(execution, data, mapping.pieces, assigned.entries);
      if (!remapped) {
        excluded.add(execution.id);
        added = true;
        continue;
      }
      surviving.push(remapped);
    }
    if (!added) break;
  }

  let idSequence = 0;
  const allocateSegmentId = () => {
    let id = newSegmentId;
    while (usedIds.has(id)) {
      idSequence += 1;
      id = `${newSegmentId}_${idSequence}`;
    }
    usedIds.add(id);
    return id;
  };

  const replacements = new Map();
  const finalRangeSegments = new Map();
  const replacementIds = new Set();
  let firstChangedId = null;
  for (const range of ranges) {
    const oldRaw = range.segments
      .map(segment => (typeof segment.raw === 'string' ? segment.raw : ''))
      .join('');
    const nextRaw = assigned.rawByRange.get(range.id) || '';
    if (nextRaw === oldRaw) {
      const kept = [];
      for (const segment of range.segments) {
        replacements.set(segment.id, segment);
        replacementIds.add(segment.id);
        kept.push({ id: segment.id, raw: typeof segment.raw === 'string' ? segment.raw : '' });
      }
      finalRangeSegments.set(range.id, kept);
      continue;
    }
    if (!nextRaw) {
      for (const segment of range.segments) replacements.set(segment.id, null);
      finalRangeSegments.set(range.id, []);
      continue;
    }
    const id = allocateSegmentId();
    if (!firstChangedId) firstChangedId = id;
    const replacement = {
      id,
      type: 'text',
      raw: nextRaw,
      edited: true
    };
    replacements.set(range.segments[0].id, replacement);
    for (const segment of range.segments.slice(1)) replacements.set(segment.id, null);
    replacementIds.add(id);
    finalRangeSegments.set(range.id, [{ id, raw: nextRaw }]);
  }

  const relocatePoint = (point, role) => {
    if (!point) return point;
    if (!finalRangeSegments.has(point.segmentId)) return point;
    const segmentsInRange = finalRangeSegments.get(point.segmentId);
    if (segmentsInRange.length === 0) return null;
    const entries = [];
    let cursor = 0;
    for (const segment of segmentsInRange) {
      const length = segment.raw.length;
      entries.push({
        id: segment.id,
        start: cursor,
        end: cursor + length,
        length
      });
      cursor += length;
    }
    return newRawPoint(entries, point.offset, role);
  };

  const droppedIds = new Set(excluded);
  const finalizedExecutions = [];
  for (const execution of surviving) {
    const start = relocatePoint(execution.anchor?.start, 'start');
    const end = relocatePoint(execution.anchor?.end, 'end');
    if (!start || !end || end.offset <= 0 || (start.segmentId === end.segmentId && end.offset < start.offset)) {
      droppedIds.add(execution.id);
      continue;
    }
    const next = { ...execution, anchor: { start, end } };
    if (execution.supersededSpan) {
      const supersededStart = relocatePoint(execution.supersededSpan.start, 'start');
      const supersededEnd = relocatePoint(execution.supersededSpan.end, 'end');
      if (!supersededStart || !supersededEnd || supersededEnd.offset <= 0 || supersededEnd.offset > start.offset) {
        droppedIds.add(execution.id);
        continue;
      }
      next.supersededSpan = { start: supersededStart, end: supersededEnd };
    }
    finalizedExecutions.push(next);
  }

  const nextSegments = [];
  for (const segment of round.segments) {
    if (!data.segmentStarts.has(segment.id)) {
      nextSegments.push(segment);
      continue;
    }
    const replacement = replacements.get(segment.id);
    if (replacement) nextSegments.push(replacement);
  }

  let nextRound = { ...round, segments: nextSegments };
  if (finalizedExecutions.length > 0) nextRound.inlineExecutions = finalizedExecutions;
  else delete nextRound.inlineExecutions;

  let droppedExecutions = (round.inlineExecutions || []).filter(execution => droppedIds.has(execution.id));
  if (droppedExecutions.length > 0) {
    const visibleDropped = droppedExecutions.filter(execution => visibleNames.has(execution.name));
    const hiddenDropped = droppedExecutions.filter(execution => !visibleNames.has(execution.name));
    if (hiddenDropped.length > 0) {
      const stripped = stripExecutionSpans(nextRound, hiddenDropped, replacementIds, round);
      nextRound = stripped.round;
      droppedExecutions = [...visibleDropped, ...stripped.droppedExecutions];
    } else {
      droppedExecutions = visibleDropped;
    }
  }
  const orphanedImageIds = [...new Set(droppedExecutions.flatMap(execution => (
    Array.isArray(execution.imageIds) ? execution.imageIds : []
  )))];
  const normalizedRound = createRound({
    segments: nextRound.segments,
    ...(nextRound.inlineExecutions ? { inlineExecutions: nextRound.inlineExecutions } : {}),
    ...(nextRound.tools ? { tools: nextRound.tools } : {})
  });
  return {
    round: normalizedRound,
    newSegmentId: firstChangedId || newSegmentId,
    droppedExecutionIds: droppedExecutions.map(execution => execution.id),
    droppedExecutions,
    orphanedImageIds,
    oldSegmentIds: [...data.block.segmentIds]
  };
}

function updateContinueFrom(swipe, roundIndex, block, removedSegments) {
  const cut = swipe.continueFrom;
  if (!cut || cut.round !== roundIndex) return;
  if (block.endSegmentIndex < cut.segment) {
    swipe.continueFrom = { round: cut.round, segment: Math.max(0, cut.segment - removedSegments) };
    return;
  }
  if (block.startSegmentIndex >= cut.segment) return;
  delete swipe.continueFrom;
}

export function pruneSwipeImages(swipe, candidateIds) {
  const candidates = candidateIds instanceof Set ? candidateIds : new Set(candidateIds || []);
  if (!swipe || candidates.size === 0 || !Array.isArray(swipe.images)) {
    return { swipe, removedImageIds: [] };
  }
  const referenced = imageIdsInRounds(swipe.rounds);
  const removedImageIds = [];
  const images = swipe.images.filter(image => {
    if (!candidates.has(image.id) || referenced.has(image.id)) return true;
    removedImageIds.push(image.id);
    return false;
  });
  if (removedImageIds.length === 0) return { swipe, removedImageIds: [] };
  const next = { ...swipe };
  if (images.length > 0) next.images = images;
  else delete next.images;
  return { swipe: next, removedImageIds };
}

function reasoningLocations(rounds) {
  const locations = [];
  rounds.forEach((round, roundIndex) => {
    (round.segments || []).forEach((segment, segmentIndex) => {
      if (segment?.type === 'reasoning') locations.push({ round, roundIndex, segmentIndex, segment });
    });
  });
  return locations;
}

function nextReasoningSegmentId(swipe) {
  const used = new Set();
  for (const round of Array.isArray(swipe.rounds) ? swipe.rounds : []) {
    for (const segment of Array.isArray(round.segments) ? round.segments : []) used.add(segment.id);
    for (const execution of Array.isArray(round.inlineExecutions) ? round.inlineExecutions : []) used.add(execution.id);
  }
  let id = 'seg_reasoning_edited';
  let suffix = 1;
  while (used.has(id)) id = `seg_reasoning_edited_${++suffix}`;
  return id;
}

export function applySwipeReasoningEdit(swipe, reasoning) {
  const value = String(reasoning ?? '');
  const source = {
    ...swipe,
    rounds: (Array.isArray(swipe.rounds) ? swipe.rounds : []).map(round => ({
      ...round,
      segments: (Array.isArray(round.segments) ? round.segments : []).map(segment => ({ ...segment }))
    })),
    ...(swipe.continueFrom && typeof swipe.continueFrom === 'object'
      ? { continueFrom: { ...swipe.continueFrom } }
      : {})
  };
  const rounds = source.rounds;
  const locations = reasoningLocations(rounds);
  const originalCut = source.continueFrom && typeof source.continueFrom === 'object'
    ? { round: source.continueFrom.round, segment: source.continueFrom.segment }
    : null;
  let cutShift = 0;
  let changed = false;
  const removed = [];
  if (locations.length === 0) {
    if (!value.trim()) return { swipe, changed: false };
    if (rounds.length === 0) rounds.push({ segments: [] });
    const firstRound = rounds[0];
    if (!Array.isArray(firstRound.segments)) firstRound.segments = [];
    firstRound.segments.unshift(createReasoningSegment(value, {
      id: nextReasoningSegmentId(source),
      edited: true
    }));
    if (originalCut && originalCut.round === 0 && originalCut.segment > 0) cutShift += 1;
    changed = true;
  } else if (!value.trim()) {
    removed.push(...locations);
    changed = true;
  } else {
    const first = locations[0];
    if (locations.length > 1 || first.segment.raw !== value) {
      first.segment.raw = value;
      first.segment.edited = true;
      delete first.segment.signature;
      delete first.segment.tokens;
      removed.push(...locations.slice(1));
      changed = true;
    }
  }
  if (!changed) return { swipe, changed: false };
  for (const location of removed) {
    if (originalCut && location.roundIndex === originalCut.round && location.segmentIndex < originalCut.segment) {
      cutShift -= 1;
    }
  }
  const byRound = new Map();
  for (const location of removed) {
    if (!byRound.has(location.roundIndex)) {
      byRound.set(location.roundIndex, { round: location.round, indices: [] });
    }
    byRound.get(location.roundIndex).indices.push(location.segmentIndex);
  }
  for (const { round, indices } of byRound.values()) {
    for (const segmentIndex of [...indices].sort((left, right) => right - left)) {
      round.segments.splice(segmentIndex, 1);
    }
  }
  if (originalCut && cutShift !== 0 && source.continueFrom) {
    source.continueFrom = {
      round: originalCut.round,
      segment: Math.max(0, originalCut.segment + cutShift)
    };
  }
  return { swipe: createSwipe(source), changed: true };
}

function applySwipeBlockEdit(swipe, edit = {}) {
  const roundIndex = edit.roundIndex;
  if (!Number.isInteger(roundIndex)) throw new Error('Round index is required');
  const source = {
    ...swipe,
    rounds: Array.isArray(swipe.rounds) ? [...swipe.rounds] : [],
    ...(swipe.continueFrom ? { continueFrom: { ...swipe.continueFrom } } : {})
  };
  const round = source.rounds?.[roundIndex];
  if (!round) throw new Error('Round not found');
  const block = textSegmentBlock(round);
  if (!block) throw new Error('Editor block not found');
  const previousSegmentCount = round.segments.length;
  const usedIds = new Set();
  for (const item of Array.isArray(source.rounds) ? source.rounds : []) {
    for (const segment of Array.isArray(item?.segments) ? item.segments : []) usedIds.add(segment.id);
    for (const execution of Array.isArray(item?.inlineExecutions) ? item.inlineExecutions : []) usedIds.add(execution.id);
  }
  const baseSegmentId = typeof edit.newSegmentId === 'string' && edit.newSegmentId
    ? edit.newSegmentId
    : `seg_edited_${roundIndex}`;
  let newSegmentId = baseSegmentId;
  let suffix = 1;
  while (usedIds.has(newSegmentId)) newSegmentId = `${baseSegmentId}_${suffix++}`;
  const result = applyRoundBlockEdit(round, String(edit.text ?? ''), {
    ...edit,
    newSegmentId,
    usedIds
  });
  for (const segment of result.round.segments) usedIds.add(segment.id);
  for (const execution of result.round.inlineExecutions || []) usedIds.add(execution.id);
  const materialized = materializeRoundInline(result.round, edit.tools, usedIds);
  const nextRound = materialized.round;
  source.rounds[roundIndex] = nextRound;
  updateContinueFrom(source, roundIndex, block, previousSegmentCount - nextRound.segments.length);
  const droppedExtensionKeys = new Set();
  for (const execution of result.droppedExecutions || []) {
    for (const key of extensionStateKeysForExecution(execution.name)) droppedExtensionKeys.add(key);
  }
  if (droppedExtensionKeys.size > 0 && source.extensions && typeof source.extensions === 'object') {
    const extensions = { ...source.extensions };
    for (const key of droppedExtensionKeys) delete extensions[key];
    if (Object.keys(extensions).length > 0) source.extensions = extensions;
    else delete source.extensions;
  }
  const pruned = pruneSwipeImages(source, result.orphanedImageIds);
  const nextSwipe = pruned.swipe;
  return {
    swipe: createSwipe(nextSwipe),
    removedImageIds: pruned.removedImageIds,
    droppedExecutionIds: result.droppedExecutionIds,
    newSegmentId: result.newSegmentId,
    materializedExecutionIds: materialized.added.map(execution => execution.id)
  };
}

export function applyMessageBlockEdit(message, edit = {}) {
  const swipe = resolveSwipe(message, edit.swipeIndex ?? edit.swipe);
  if (!swipe) throw new Error('Swipe not found');
  const result = applySwipeBlockEdit(swipe, edit);
  return {
    message: {
      ...message,
      swipes: message.swipes.map(item => (item.id === swipe.id ? result.swipe : item))
    },
    removedImageIds: result.removedImageIds,
    droppedExecutionIds: result.droppedExecutionIds,
    newSegmentId: result.newSegmentId,
    materializedExecutionIds: result.materializedExecutionIds
  };
}
