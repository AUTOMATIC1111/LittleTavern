export function textSegmentOrder(round) {
  const entries = [];
  const map = new Map();
  let offset = 0;
  for (const segment of Array.isArray(round?.segments) ? round.segments : []) {
    if (segment?.type !== 'text') continue;
    const raw = typeof segment.raw === 'string' ? segment.raw : '';
    const entry = {
      segment,
      id: segment.id,
      index: entries.length,
      start: offset,
      end: offset + raw.length,
      length: raw.length,
      raw
    };
    entries.push(entry);
    map.set(segment.id, entry);
    offset += raw.length;
  }
  return { entries, map, total: offset };
}

export function roundTextStream(round) {
  const order = textSegmentOrder(round);
  return {
    entries: order.entries.map(entry => ({
      id: entry.id,
      start: entry.start,
      end: entry.end,
      raw: entry.raw
    })),
    source: order.entries.map(entry => entry.raw).join(''),
    length: order.total
  };
}

export function roundStreamOffset(round, point) {
  return anchorPointOffset(textSegmentOrder(round), point);
}

export function anchorPointOffset(order, point) {
  const entry = order.map.get(point?.segmentId);
  if (!entry) return null;
  const offset = Number.isInteger(point?.offset) ? point.offset : 0;
  if (offset < 0 || offset > entry.length) return null;
  return entry.start + offset;
}

function mergeIntervals(intervals) {
  const sorted = intervals
    .filter(item => item && item.end > item.start)
    .map(item => [item.start, item.end])
    .sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const merged = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
    else merged.push([...interval]);
  }
  return merged.map(([start, end]) => ({ start, end }));
}

function flagKeyFor(key) {
  return key === 'history' ? 'stripFromHistory' : 'stripFromDisplay';
}

export function roundReasoningSegments(round) {
  const texts = [];
  for (const segment of Array.isArray(round?.segments) ? round.segments : []) {
    if (segment?.type === 'reasoning' && typeof segment.raw === 'string') texts.push(segment.raw);
  }
  return texts;
}

export function executionAnchorSpans(execution) {
  if (!execution) return [];
  const spans = [];
  if (execution.supersededSpan) spans.push(execution.supersededSpan);
  if (execution.anchor) spans.push(execution.anchor);
  return spans;
}

function executionStripSpans(execution, key = 'display') {
  if (!execution) return [];
  const flagKey = flagKeyFor(key);
  const spans = [];
  if (execution.supersededSpan) spans.push(execution.supersededSpan);
  if (execution[flagKey] === true && execution.anchor) spans.push(execution.anchor);
  return spans;
}

function stripRangesForOrder(order, executions, key) {
  const ranges = [];
  for (const execution of Array.isArray(executions) ? executions : []) {
    for (const span of executionStripSpans(execution, key)) {
      const start = anchorPointOffset(order, span?.start);
      const end = anchorPointOffset(order, span?.end);
      if (start === null || end === null || end <= start) continue;
      for (const entry of order.entries) {
        if (entry.end <= start || entry.start >= end) continue;
        ranges.push({
          executionId: execution.id,
          segmentId: entry.id,
          start: Math.max(entry.start, start) - entry.start,
          end: Math.min(entry.end, end) - entry.start
        });
      }
    }
  }
  return ranges;
}

export function executionStripRanges(round, key = 'display', executions = round?.inlineExecutions) {
  return stripRangesForOrder(textSegmentOrder(round), executions, key);
}

function hiddenIntervalsForOrder(order, ranges) {
  const local = new Map(order.entries.map(entry => [entry.id, []]));
  for (const range of ranges) {
    if (!local.has(range.segmentId)) continue;
    local.get(range.segmentId).push({ start: range.start, end: range.end });
  }
  for (const [id, list] of local.entries()) local.set(id, mergeIntervals(list));
  return local;
}

export function roundHiddenState(round, key = 'display', executions = round?.inlineExecutions) {
  const order = textSegmentOrder(round);
  const ranges = stripRangesForOrder(order, executions, key);
  return { order, hidden: hiddenIntervalsForOrder(order, ranges) };
}

export function roundHiddenIntervals(round, key = 'display', executions = round?.inlineExecutions) {
  return roundHiddenState(round, key, executions).hidden;
}

export function visibleEditorInlineToolNames(tools) {
  const names = new Set();
  const list = tools instanceof Map
    ? [...tools.values()]
    : (tools instanceof Set ? [...tools] : (Array.isArray(tools) ? tools : []));
  for (const tool of list) {
    if (!tool || typeof tool !== 'object' || tool.inline !== true || tool.hidden === true) continue;
    if (typeof tool.name === 'string' && tool.name) names.add(tool.name);
  }
  return names;
}

export function editorExecutionSource(round, visibleNames) {
  const executions = Array.isArray(round?.inlineExecutions) ? round.inlineExecutions : [];
  if (!(visibleNames instanceof Set) || visibleNames.size === 0) return executions;
  return executions.map(execution => (
    execution && visibleNames.has(execution.name)
      ? { ...execution, stripFromDisplay: false }
      : execution
  ));
}

export function editorHiddenIntervals(round, visibleNames) {
  return roundHiddenIntervals(round, 'display', editorExecutionSource(round, visibleNames));
}

export function stripSegmentText(raw, intervals) {
  const source = typeof raw === 'string' ? raw : '';
  if (!Array.isArray(intervals) || intervals.length === 0) return source;
  let result = '';
  let cursor = 0;
  for (const interval of intervals) {
    const start = Math.max(0, Math.min(source.length, interval.start));
    const end = Math.max(start, Math.min(source.length, interval.end));
    if (start > cursor) result += source.slice(cursor, start);
    cursor = Math.max(cursor, end);
  }
  if (cursor < source.length) result += source.slice(cursor);
  return result;
}

export function visibleOffsetInSegment(intervals, offset) {
  let hidden = 0;
  for (const interval of Array.isArray(intervals) ? intervals : []) {
    if (offset <= interval.start) break;
    hidden += Math.max(0, Math.min(offset, interval.end) - interval.start);
  }
  return Math.max(0, offset - hidden);
}

export function displayedRoundSegments(round, key = 'display') {
  const { order, hidden } = roundHiddenState(round, key);
  return order.entries.map(entry => ({
    id: entry.id,
    type: 'text',
    text: stripSegmentText(entry.raw, hidden.get(entry.id) || [])
  }));
}

export function roundDisplayText(round) {
  return displayedRoundSegments(round).map(segment => segment.text).join('');
}

export function messageDisplayText(message) {
  if (!message || typeof message !== 'object') return '';
  const swipes = Array.isArray(message.swipes) ? message.swipes : [];
  const swipe = swipes.find(item => item.id === message.activeSwipeId) || swipes[0];
  if (!swipe) return '';
  return (Array.isArray(swipe.rounds) ? swipe.rounds : []).map(roundDisplayText).join('');
}
