import { cloneJson } from './primitives.js';
import {
  createImageRecord,
  createSwipe,
  createToolEntry
} from './message-schema.js';
import { alignLogprobTokens, projectRoundDisplay } from './message-projections.js';
import { lastInlineExecutionOffset, parseRoundInline, seedRoundInline } from './round-inline.js';
import { roundTextStream } from './round-text.js';

function argumentsEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function continuationRepeatCandidates(baseSwipe) {
  if (!baseSwipe?.continueFrom) return [];
  const rawTexts = [];
  const visibleRounds = [];
  for (const round of Array.isArray(baseSwipe.rounds) ? baseSwipe.rounds : []) {
    for (const segment of Array.isArray(round?.segments) ? round.segments : []) {
      if (segment?.type !== 'text') continue;
      if (typeof segment.raw === 'string' && segment.raw) rawTexts.push(segment.raw);
    }
    const visible = projectRoundDisplay(round).text;
    if (visible) visibleRounds.push(visible);
  }
  const candidates = new Set();
  const fullRaw = rawTexts.join('');
  const lastRaw = rawTexts[rawTexts.length - 1];
  const fullVisible = visibleRounds.join('');
  const lastVisibleRound = visibleRounds[visibleRounds.length - 1];
  for (const value of [fullRaw, lastRaw, fullVisible, lastVisibleRound]) {
    if (typeof value === 'string' && value) candidates.add(value);
  }
  return [...candidates].sort((left, right) => right.length - left.length);
}

class CanonicalGeneration {
  constructor(options = {}) {
    this.baseSwipe = options.baseSwipe ? cloneJson(options.baseSwipe) : null;
    this.rounds = this.baseSwipe?.rounds?.length
      ? cloneJson(this.baseSwipe.rounds)
      : [{ segments: [] }];
    for (const round of this.rounds) {
      if (!Array.isArray(round.segments)) round.segments = [];
    }
    this.repeatCandidates = continuationRepeatCandidates(this.baseSwipe);
    this.repeatPending = this.repeatCandidates.length > 0;
    this.repeatBuffer = '';
    this.usedSegmentIds = new Set();
    this.usedExecutionIds = new Set();
    this.usedImageIds = new Set();
    this.generatedSegmentIds = new Set();
    this.generatedTools = new Set();
    for (const round of this.rounds) {
      for (const segment of round.segments || []) this.usedSegmentIds.add(segment.id);
      for (const execution of round.inlineExecutions || []) this.usedExecutionIds.add(execution.id);
    }
    for (const image of this.baseSwipe?.images || []) this.usedImageIds.add(image.id);
    this.segmentCounter = 0;
    this.executionCounter = 0;
    this.imageCounter = 0;
    this.swipeCounter = 0;
    this.addedImages = [];
    this.imageCallIds = new Map();
    this.logprobTokens = [];
    this.generation = null;
    this.activeText = null;
    this.activeReasoning = null;
  }

  nextSegmentId() {
    let id = `seg_gen_${++this.segmentCounter}`;
    while (this.usedSegmentIds.has(id)) id = `seg_gen_${++this.segmentCounter}`;
    this.usedSegmentIds.add(id);
    return id;
  }

  nextExecutionId() {
    let id = `ie_gen_${++this.executionCounter}`;
    while (this.usedExecutionIds.has(id)) id = `ie_gen_${++this.executionCounter}`;
    this.usedExecutionIds.add(id);
    return id;
  }

  nextImageId() {
    let id = `imggen${++this.imageCounter}`;
    while (this.usedImageIds.has(id)) id = `imggen${++this.imageCounter}`;
    this.usedImageIds.add(id);
    return id;
  }

  nextSwipeId() {
    return `sw_gen_${++this.swipeCounter}`;
  }

  hasOutput() {
    return (this.repeatPending && this.repeatBuffer.length > 0)
      || this.rounds.some(round => (
        (Array.isArray(round.segments) && round.segments.some(segment => (
          this.generatedSegmentIds.has(segment.id)
          && typeof segment.raw === 'string'
          && segment.raw.length > 0
        )))
        || (Array.isArray(round.tools) && round.tools.some(tool => this.generatedTools.has(tool)))
      ));
  }

  inlineSeedText() {
    const round = this.currentRound();
    const offset = lastInlineExecutionOffset(round);
    const source = roundTextStream(round).source;
    return offset > 0 ? source.slice(offset) : source;
  }

  currentRound() {
    if (this.rounds.length === 0) this.rounds.push({ segments: [] });
    return this.rounds[this.rounds.length - 1];
  }

  addImage(input) {
    const id = typeof input?.id === 'string' && input.id ? input.id : this.nextImageId();
    const callId = typeof input?.callId === 'string' && input.callId ? input.callId : '';
    const recordInput = { ...input, id };
    delete recordInput.callId;
    const record = createImageRecord(recordInput, 'image');
    if (callId) this.imageCallIds.set(id, callId);
    else this.imageCallIds.delete(id);
    const existingIndex = this.addedImages.findIndex(image => image.id === record.id);
    if (existingIndex >= 0) this.addedImages.splice(existingIndex, 1, record);
    else this.addedImages.push(record);
    this.usedImageIds.add(record.id);
    return record;
  }

  addLogprobTokens(tokens) {
    if (!Array.isArray(tokens) || tokens.length === 0) return;
    for (const token of tokens) {
      if (!token || typeof token !== 'object' || typeof token.token !== 'string') continue;
      const entry = {
        token: token.token,
        ...(Number.isFinite(token.logprob) ? { logprob: token.logprob } : {}),
        ...(Array.isArray(token.alternatives) && token.alternatives.length > 0 ? { alternatives: cloneJson(token.alternatives) } : {})
      };
      this.logprobTokens.push({
        entry,
        reasoning: typeof token.reasoning === 'boolean' ? token.reasoning : null
      });
    }
  }

  distributeLogprobs(rounds) {
    if (this.logprobTokens.length === 0) return;
    const { assignments } = alignLogprobTokens(rounds, this.logprobTokens, {
      includeSegment: segment => this.generatedSegmentIds.has(segment.id)
    });
    for (const assignment of assignments) {
      if (assignment.tokens.length > 0) assignment.segment.tokens = cloneJson(assignment.tokens);
    }
  }

  appendTextNow(text) {
    const round = this.currentRound();
    let segment = this.activeText;
    if (!segment || segment.type !== 'text' || !round.segments.includes(segment)) {
      segment = { id: this.nextSegmentId(), type: 'text', raw: '' };
      round.segments.push(segment);
      this.generatedSegmentIds.add(segment.id);
      this.activeText = segment;
      this.activeReasoning = null;
    }
    segment.raw += text;
    return segment;
  }

  // Non-text events flush the buffered prefix so it is not dropped when the stream switches segment types.
  flushRepeatBuffer() {
    if (!this.repeatPending || !this.repeatBuffer) return null;
    const pending = this.repeatBuffer;
    this.repeatBuffer = '';
    this.repeatPending = false;
    return this.appendTextNow(pending);
  }

  appendText(text) {
    if (typeof text !== 'string' || !text) return '';
    // A continuation may replay the materialized base prefix first; buffer matching candidates and drop them, flushing as soon as the text diverges.
    if (this.repeatPending) {
      this.repeatBuffer += text;
      const matched = this.repeatCandidates.find(candidate => this.repeatBuffer.startsWith(candidate));
      if (matched) {
        const rest = this.repeatBuffer.slice(matched.length);
        this.repeatBuffer = '';
        this.repeatPending = false;
        if (rest) this.appendTextNow(rest);
        return rest;
      }
      if (this.repeatCandidates.some(candidate => candidate.startsWith(this.repeatBuffer))) return '';
      const pending = this.repeatBuffer;
      this.repeatBuffer = '';
      this.repeatPending = false;
      this.appendTextNow(pending);
      return pending;
    }
    this.appendTextNow(text);
    return text;
  }

  appendReasoning(text) {
    if (typeof text !== 'string' || !text) return null;
    this.flushRepeatBuffer();
    const round = this.currentRound();
    let segment = this.activeReasoning;
    if (!segment || segment.type !== 'reasoning' || !round.segments.includes(segment)) {
      segment = { id: this.nextSegmentId(), type: 'reasoning', raw: '' };
      round.segments.push(segment);
      this.generatedSegmentIds.add(segment.id);
      this.activeReasoning = segment;
      this.activeText = null;
    }
    segment.raw += text;
    return segment;
  }

  appendReasoningSignature(signature) {
    if (typeof signature !== 'string' || !signature) return null;
    this.flushRepeatBuffer();
    const round = this.currentRound();
    let segment = this.activeReasoning;
    if (!segment || segment.type !== 'reasoning' || !round.segments.includes(segment)) {
      segment = { id: this.nextSegmentId(), type: 'reasoning', raw: '' };
      round.segments.push(segment);
      this.generatedSegmentIds.add(segment.id);
      this.activeReasoning = segment;
      this.activeText = null;
    }
    segment.signature = `${segment.signature || ''}${signature}`;
    return segment;
  }

  addTool(input) {
    this.flushRepeatBuffer();
    const round = this.currentRound();
    if (!Array.isArray(round.tools)) round.tools = [];
    const tool = createToolEntry(input, 'tool');
    round.tools.push(tool);
    this.generatedTools.add(tool);
    this.activeText = null;
    this.activeReasoning = null;
    return tool;
  }

  nextRound() {
    this.flushRepeatBuffer();
    const round = this.currentRound();
    if (round.segments.length > 0 || (Array.isArray(round.tools) && round.tools.length > 0)) {
      this.rounds.push({ segments: [] });
    }
    this.activeText = null;
    this.activeReasoning = null;
  }

  setGeneration(meta) {
    if (!meta || typeof meta !== 'object') return;
    const generation = {};
    if (typeof meta.model === 'string' && meta.model) generation.model = meta.model;
    if (typeof meta.finishReason === 'string' && meta.finishReason) generation.finishReason = meta.finishReason;
    for (const key of ['usage', 'usageTotal', 'startUsage', 'timings', 'timingsTotal', 'startTimings']) {
      if (meta[key] && typeof meta[key] === 'object' && !Array.isArray(meta[key])) {
        generation[key] = cloneJson(meta[key]);
      }
    }
    if (typeof meta.continuation === 'boolean') generation.continuation = meta.continuation;
    if (meta.emptyInput === true) generation.emptyInput = true;
    this.generation = Object.keys(generation).length > 0 ? generation : null;
  }

  applyInline(round, tools, options) {
    const existing = Array.isArray(round.inlineExecutions) ? round.inlineExecutions : [];
    const idFactory = kind => kind === 'inlineExecution' ? this.nextExecutionId() : this.nextSegmentId();
    const parsed = existing.length > 0
      ? seedRoundInline(round, tools, {
        idFactory,
        existingExecutions: existing,
        stripPolicies: options.stripPolicies
      })
      : parseRoundInline(round, tools, {
        idFactory,
        stripPolicies: options.stripPolicies
      });
    const executions = parsed.executions;
    const added = existing.length > 0 ? parsed.added : parsed.executions;
    const results = Array.isArray(options.inlineResults)
      ? options.inlineResults.map(result => ({ ...result, used: false }))
      : [];
    for (const execution of added) {
      let resultIndex = results.findIndex(result => (
        result && result.used !== true && result.name === execution.name && argumentsEqual(result.arguments ?? {}, execution.arguments ?? {})
      ));
      if (resultIndex === -1) {
        resultIndex = results.findIndex(result => result && result.used !== true && result.name === execution.name);
      }
      if (resultIndex === -1) continue;
      const result = results[resultIndex];
      result.used = true;
      if (typeof result.status === 'string' && result.status) execution.status = result.status;
      if (typeof result.display === 'string' && result.display) execution.display = result.display;
      if (typeof result.error === 'string' && result.error) execution.error = result.error;
      if (result.data && typeof result.data === 'object' && !Array.isArray(result.data)) execution.data = cloneJson(result.data);
      if (Array.isArray(result.imageIds) && result.imageIds.length > 0) execution.imageIds = [...result.imageIds];
    }
    if (executions.length > 0) round.inlineExecutions = executions;
    else delete round.inlineExecutions;
  }

  finalize(options = {}) {
    const previewPending = options.generation === false && this.repeatPending && this.repeatBuffer
      ? this.repeatBuffer
      : '';
    if (!previewPending) this.flushRepeatBuffer();
    const tools = Array.isArray(options.tools) ? options.tools : [];
    const imageIdsByCallId = new Map();
    for (const [imageId, callId] of this.imageCallIds.entries()) {
      if (!callId) continue;
      if (!imageIdsByCallId.has(callId)) imageIdsByCallId.set(callId, []);
      imageIdsByCallId.get(callId).push(imageId);
    }
    if (options.imageIdsByCallId && typeof options.imageIdsByCallId === 'object') {
      for (const [callId, ids] of Object.entries(options.imageIdsByCallId)) {
        if (!Array.isArray(ids)) continue;
        imageIdsByCallId.set(callId, [...new Set([...(imageIdsByCallId.get(callId) || []), ...ids])]);
      }
    }
    const sourceRounds = this.rounds.map(round => ({
      ...round,
      segments: Array.isArray(round.segments) ? round.segments.map(segment => ({ ...segment })) : [],
      ...(Array.isArray(round.tools) ? { tools: round.tools.map(tool => ({ ...tool })) } : {}),
      ...(Array.isArray(round.inlineExecutions) ? { inlineExecutions: round.inlineExecutions.slice() } : {})
    }));
    if (previewPending) {
      if (sourceRounds.length === 0) sourceRounds.push({ segments: [] });
      const lastRound = sourceRounds[sourceRounds.length - 1];
      if (!Array.isArray(lastRound.segments)) lastRound.segments = [];
      lastRound.segments.push({
        id: 'seg_repeat_pending_preview',
        type: 'text',
        raw: previewPending
      });
    }
    const rounds = sourceRounds.map(round => {
      this.applyInline(round, tools, options);
      if (Array.isArray(round.tools)) {
        for (const tool of round.tools) {
          const mapped = imageIdsByCallId.get(tool.callId);
          if (mapped && mapped.length > 0) tool.imageIds = [...new Set([...(tool.imageIds || []), ...mapped])];
        }
      }
      const clean = { segments: round.segments };
      if (Array.isArray(round.inlineExecutions) && round.inlineExecutions.length > 0) clean.inlineExecutions = round.inlineExecutions;
      if (Array.isArray(round.tools) && round.tools.length > 0) clean.tools = round.tools;
      return clean;
    }).filter(round => round.segments.length > 0 || round.inlineExecutions || round.tools);
    if (this.logprobTokens.length > 0) this.distributeLogprobs(rounds);
    const imageMap = new Map();
    for (const image of Array.isArray(this.baseSwipe?.images) ? this.baseSwipe.images : []) imageMap.set(image.id, image);
    for (const image of this.addedImages) imageMap.set(image.id, image);
    const images = [...imageMap.values()];
    const generation = options.generation === false
      ? null
      : (this.generation || (options.generation ? options.generation : null));
    const createdAt = typeof options.createdAt === 'string' && options.createdAt
      ? options.createdAt
      : (this.baseSwipe?.createdAt || new Date().toISOString());
    const base = this.baseSwipe;
    const baseFields = {};
    if (base) {
      if (base.continueFrom !== undefined) baseFields.continueFrom = base.continueFrom;
      if (base.parent !== undefined) baseFields.parent = base.parent;
      if (typeof base.unaligned === 'boolean') baseFields.unaligned = base.unaligned;
      for (const key of ['diagnosticsRef', 'startedAt', 'finishedAt']) {
        if (typeof base[key] === 'string' && base[key]) baseFields[key] = base[key];
      }
      if (base.speaker) baseFields.speaker = base.speaker;
    }
    const input = {
      ...baseFields,
      id: typeof options.swipeId === 'string' && options.swipeId
        ? options.swipeId
        : (base?.id || this.nextSwipeId()),
      ...(options.speaker ? { speaker: options.speaker } : {}),
      createdAt,
      ...(typeof options.startedAt === 'string' && options.startedAt ? { startedAt: options.startedAt } : {}),
      ...(typeof options.finishedAt === 'string' && options.finishedAt ? { finishedAt: options.finishedAt } : {}),
      rounds,
      ...(images.length > 0 ? { images } : {})
    };
    if (generation) input.generation = generation;
    if (typeof options.diagnosticsRef === 'string' && options.diagnosticsRef) input.diagnosticsRef = options.diagnosticsRef;
    const mergedExtensions = {
      ...(base?.extensions && typeof base.extensions === 'object' ? base.extensions : {})
    };
    if (options.extensions && typeof options.extensions === 'object') {
      for (const [key, value] of Object.entries(options.extensions)) {
        if (value === undefined) delete mergedExtensions[key];
        else mergedExtensions[key] = value;
      }
    }
    if (Object.keys(mergedExtensions).length > 0) input.extensions = mergedExtensions;
    return createSwipe(input);
  }
}

export function createCanonicalGeneration(options = {}) {
  return new CanonicalGeneration(options);
}
