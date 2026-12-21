import { reactive } from 'vue';
import { approximateTokenCount } from '@tavern/tokenize';
import { createMessage, createReasoningSegment, createSwipe, createTextSegment } from '@tavern/message-schema';
import {
  messageDisplayText,
  messageExtensionValue,
  messageGenerationOf,
  messageIsAssistant,
  messageIsSystem,
  messageIsUser,
  messageSpeakerOf,
  swipeExtensionValue
} from '@tavern/message-view';
import { createHistoryIndex, formatMessageView, formatSearchResults, searchHistory } from './history.js';

const DEFAULTS = {
  automatic: true,
  triggerMode: 'percent',
  percentThreshold: 80,
  tokenThreshold: 6000,
  wordThreshold: 4000,
  keepMessages: 6,
  minCharacterResponses: 10,
  contextWindowOverride: 0
};

const MODES = ['percent', 'tokens', 'words'];
const WINDOW_CACHE_MS = 5 * 60 * 1000;
const SUMMARY_NAME = 'Context Summary';
const SUMMARY_SEPARATOR = '\n\n---\n\n';
const CONTEXT_NOTE = '[Context compaction note: the earlier conversation was condensed into the summary below to fit the model context window.]';

let settings = reactive({ ...DEFAULTS });
const stream = reactive({ active: false, text: '', reasoning: '', reasoningOpen: false, number: null });
const detection = reactive({ status: 'idle', value: null, error: '' });

let running = false;
let controller = null;
let summaryMode = null;
let windowCache = { key: '', value: null, at: 0 };
let windowWarned = false;
let compactedHistory = { key: '', entries: [], serial: 0 };
let historyIndexCache = { serial: -1, index: null };

const HISTORY_GROUP = {
  id: 'history',
  name: 'History',
  description: 'Search earlier messages that context compaction removed.',
  summary: 'Search and read compacted chat messages.'
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function numberOr(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function normalizeSettings(stored) {
  const source = isPlainObject(stored) ? stored : {};
  const mode = MODES.includes(source.triggerMode) ? source.triggerMode : DEFAULTS.triggerMode;
  return {
    automatic: source.automatic !== false,
    triggerMode: mode,
    percentThreshold: numberOr(source.percentThreshold, DEFAULTS.percentThreshold, 1, 100),
    tokenThreshold: numberOr(source.tokenThreshold, DEFAULTS.tokenThreshold, 1, 100000000),
    wordThreshold: numberOr(source.wordThreshold, DEFAULTS.wordThreshold, 1, 100000000),
    keepMessages: Math.round(numberOr(source.keepMessages, DEFAULTS.keepMessages, 1, 200)),
    minCharacterResponses: Math.round(numberOr(source.minCharacterResponses, DEFAULTS.minCharacterResponses, 0, 2000)),
    contextWindowOverride: Math.round(numberOr(source.contextWindowOverride, DEFAULTS.contextWindowOverride, 0, 1000000))
  };
}

function isSummary(message) {
  return messageExtensionValue(message, 'context-compaction')?.summary === true;
}

function isCharacterMessage(message) {
  return messageIsAssistant(message);
}

function findSummaryIndex(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (isSummary(messages[index])) return index;
  }
  return -1;
}

function summaryInfoOf(message) {
  const info = messageExtensionValue(message, 'context-compaction');
  return isPlainObject(info) ? info : null;
}

function summaryIdOf(message) {
  const info = summaryInfoOf(message);
  if (typeof info?.id === 'string' && info.id) return info.id;
  return typeof message?.id === 'string' ? message.id : '';
}

function readSummaryIds(info) {
  if (!isPlainObject(info)) return [];
  if (Array.isArray(info.summaryIds)) {
    return info.summaryIds.filter(id => typeof id === 'string' && id);
  }
  return [];
}

function storedSummaryIds(message) {
  const swipeInfo = swipeExtensionValue(message, 'context-compaction');
  if (isPlainObject(swipeInfo)) return readSummaryIds(swipeInfo);
  return [];
}

function createSummaryId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `summary-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function chatKeyOf(chat) {
  if (!chat) return '';
  const characterId = typeof chat.characterId === 'string' ? chat.characterId : '';
  const name = typeof chat.name === 'string' ? chat.name : '';
  return `${characterId}\u0000${name}`;
}

function clearCompactedHistory() {
  compactedHistory = { key: '', entries: [], serial: compactedHistory.serial + 1 };
  historyIndexCache = { serial: -1, index: null };
}

function captureCompactedHistory(messages, allMessages, boundary, chat) {
  const entries = [];
  if (boundary >= 0) {
    const positions = new Map();
    for (let index = 0; index < allMessages.length; index += 1) {
      positions.set(allMessages[index], index);
    }
    for (let index = 0; index <= boundary; index += 1) {
      const message = messages[index];
      if (!message || isSummary(message)) continue;
      const text = messageDisplayText(message);
      if (!text.trim()) continue;
      const position = positions.get(message);
      if (position === undefined) continue;
      const speakerName = messageSpeakerOf(message)?.name || message.name || '';
      entries.push({
        number: position + 1,
        name: typeof speakerName === 'string' && speakerName.trim() ? speakerName.trim() : 'Unknown',
        text
      });
    }
  }
  compactedHistory = {
    key: chatKeyOf(chat),
    entries,
    serial: compactedHistory.serial + 1
  };
  historyIndexCache = { serial: -1, index: null };
}

function currentHistoryIndex() {
  if (historyIndexCache.serial !== compactedHistory.serial) {
    historyIndexCache = {
      serial: compactedHistory.serial,
      index: createHistoryIndex(compactedHistory.entries)
    };
  }
  return historyIndexCache.index;
}

const searchHistoryTool = {
  id: 'search_history',
  name: 'search_history',
  hidden: true,
  group: HISTORY_GROUP,
  description: 'Search earlier chat messages that context compaction removed from the prompt. Use it only when the summary lacks a specific name, quote, promise, item, or event. Pass distinctive words or a short phrase, not a question and not a regular expression. Results are only returned to you, not shown to the user.',
  summary: 'Search compacted messages and return short ranked excerpts.',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Distinctive words or a short phrase to find in the compacted messages.'
      },
      limit: {
        type: 'integer',
        description: 'Maximum number of matches to return, from 1 to 20.',
        minimum: 1,
        maximum: 20,
        default: 5
      },
      offset: {
        type: 'integer',
        description: 'Number of ranked matches to skip before returning results.',
        minimum: 0,
        default: 0
      }
    },
    required: ['query'],
    additionalProperties: false
  },
  execute(args, context) {
    const chat = context?.chat || null;
    if (!chat || chatKeyOf(chat) !== compactedHistory.key) {
      return { content: 'No compacted messages are available in this chat.' };
    }
    if (compactedHistory.entries.length === 0) {
      return { content: 'No compacted messages are available in this chat.' };
    }
    const query = typeof args?.query === 'string' ? args.query.trim() : '';
    if (!query) throw new Error('query is required');
    const result = searchHistory(currentHistoryIndex(), query, {
      limit: args?.limit,
      offset: args?.offset
    });
    return { content: formatSearchResults(result) };
  }
};

const viewHistoryTool = {
  id: 'view_history',
  name: 'view_history',
  hidden: true,
  group: HISTORY_GROUP,
  description: 'Read the full text of one compacted message by its message number. Use the number shown by search_history. Results are only returned to you, not shown to the user.',
  summary: 'Read a compacted message by number.',
  parameters: {
    type: 'object',
    properties: {
      number: {
        type: 'integer',
        description: 'Message number shown by search_history, starting at 1.',
        minimum: 1
      }
    },
    required: ['number'],
    additionalProperties: false
  },
  execute(args, context) {
    const chat = context?.chat || null;
    if (!chat || chatKeyOf(chat) !== compactedHistory.key) {
      return { content: 'No compacted messages are available in this chat.' };
    }
    const number = Number(args?.number);
    if (!Number.isInteger(number) || number < 1) throw new Error('number must be a positive integer');
    const entry = compactedHistory.entries.find(item => item.number === number);
    if (!entry) return { content: `No compacted message with number ${number}.` };
    return { content: formatMessageView(entry) };
  }
};

function countWords(text) {
  const matches = String(text ?? '').match(/[\p{L}\p{N}]+/gu);
  return matches ? matches.length : 0;
}

function estimateTokens(text, model = '') {
  const trimmed = String(text ?? '').trim();
  return trimmed ? approximateTokenCount(trimmed, 'en', undefined, model).count : 0;
}

function activeRouteModel(api, llmRequestType) {
  try {
    return typeof api?.providers?.activeModel === 'function'
      ? api.providers.activeModel(llmRequestType) || ''
      : '';
  } catch {
    return '';
  }
}

async function modelVisibleText(api, messages) {
  const parts = [];
  try {
    const context = await api.context.forMessage(messages.length - 1, {
      includeTarget: true,
      mode: 'current',
      skipStored: true
    });
    for (const segment of context.segments || []) {
      if (segment.category === 'reasoning') continue;
      if (typeof segment.text === 'string' && segment.text.trim()) parts.push(segment.text);
    }
  } catch {}
  return parts.join('\n\n');
}

async function countContextTokens(api, text, llmRequestType, model = '') {
  if (!text.trim()) return 0;
  try {
    const result = await api.tokens.count(text, {
      addSpecial: false,
      llmRequestType,
      ...(model ? { model } : {})
    });
    if (Number.isFinite(result?.count)) return result.count;
  } catch {}
  return estimateTokens(text, model);
}

async function providerCatalog(api) {
  try {
    const data = await api.providers.list();
    return {
      providers: Array.isArray(data?.providers) ? data.providers : [],
      defaultProvider: typeof data?.defaultProvider === 'string' ? data.defaultProvider : '',
      routing: isPlainObject(data?.routing) ? data.routing : {}
    };
  } catch {
    return { providers: [], defaultProvider: '', routing: {} };
  }
}

function routeModelFor(catalog, llmRequestType) {
  const route = catalog.routing[llmRequestType] || null;
  const routed = route?.provider
    ? catalog.providers.find(provider => provider.id === route.provider) || null
    : null;
  const provider = routed
    || catalog.providers.find(provider => provider.id === catalog.defaultProvider)
    || catalog.providers[0]
    || null;
  if (!provider) return { provider: null, model: '' };
  const model = routed ? (route.model || provider.defaultModel || '') : (provider.defaultModel || '');
  return { provider, model };
}

async function contextLengthFor(api, provider, model) {
  if (!provider) return null;
  try {
    const data = await api.providers.models(provider.id, provider);
    const list = Array.isArray(data?.models) ? data.models : [];
    const entry = model
      ? list.find(item => item.id === model || item.name === model)
      : list[0];
    const length = Number(entry?.parameters?.contextLength);
    if (Number.isFinite(length) && length > 0) return length;
  } catch {}
  return null;
}

function usageInfo(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const generation = messageGenerationOf(messages[index]);
    const usage = isPlainObject(generation?.usage) ? generation.usage : null;
    const timings = isPlainObject(generation?.timings) ? generation.timings : null;
    const model = typeof generation?.model === 'string' ? generation.model : '';
    if (Number.isFinite(usage?.total_tokens)) return { tokens: usage.total_tokens, model };
    const prompt = Number.isFinite(usage?.prompt_tokens)
      ? usage.prompt_tokens
      : (Number.isFinite(timings?.prompt_n) ? timings.prompt_n : null);
    const completion = Number.isFinite(usage?.completion_tokens)
      ? usage.completion_tokens
      : (Number.isFinite(timings?.predicted_n) ? timings.predicted_n : null);
    if (prompt !== null && completion !== null) return { tokens: prompt + completion, model };
  }
  return { tokens: null, model: '' };
}

async function measureContext(api, messages, limit) {
  const usage = usageInfo(messages);
  const limitType = limit?.llmRequestType || 'chat';
  const model = limit?.model || activeRouteModel(api, limitType) || usage.model || '';
  if (settings.triggerMode === 'words') {
    const text = await modelVisibleText(api, messages);
    const words = countWords(text);
    return { words, tokens: usage.tokens ?? estimateTokens(text, model) };
  }
  const usageMatchesLimit = limitType === 'chat'
    || (Boolean(limit?.model) && usage.model === limit?.model);
  if (usage.tokens !== null && usageMatchesLimit) {
    return { words: null, tokens: usage.tokens };
  }
  const text = await modelVisibleText(api, messages);
  const words = countWords(text);
  return { words, tokens: await countContextTokens(api, text, limitType, model) };
}

async function contextWindowLimit(api, force = false) {
  const catalog = await providerCatalog(api);
  const chat = routeModelFor(catalog, 'chat');
  const compaction = routeModelFor(catalog, 'compaction');
  const key = JSON.stringify([
    chat.provider?.id || '', chat.provider?.type || '', chat.provider?.baseUrl || '', chat.model,
    compaction.provider?.id || '', compaction.provider?.type || '', compaction.provider?.baseUrl || '', compaction.model
  ]);

  if (!force && windowCache.key === key && Date.now() - windowCache.at < WINDOW_CACHE_MS) {
    return windowCache.value;
  }

  const sameTarget = Boolean(chat.provider)
    && Boolean(compaction.provider)
    && chat.provider.id === compaction.provider.id
    && chat.model === compaction.model;

  let limit;
  if (sameTarget) {
    limit = {
      value: await contextLengthFor(api, chat.provider, chat.model),
      llmRequestType: 'chat',
      model: chat.model
    };
  } else {
    const [chatValue, compactionValue] = await Promise.all([
      contextLengthFor(api, chat.provider, chat.model),
      contextLengthFor(api, compaction.provider, compaction.model)
    ]);
    if (compactionValue !== null && (chatValue === null || compactionValue < chatValue)) {
      limit = { value: compactionValue, llmRequestType: 'compaction', model: compaction.model };
    } else {
      limit = { value: chatValue, llmRequestType: 'chat', model: chat.model };
    }
  }

  windowCache = { key, value: limit, at: Date.now() };
  return limit;
}

async function refreshDetection(api, force = false) {
  detection.status = 'loading';
  detection.error = '';
  try {
    const limit = await contextWindowLimit(api, force);
    detection.value = limit.value;
    detection.status = Number.isFinite(limit.value) && limit.value > 0 ? 'ready' : 'missing';
  } catch (error) {
    detection.status = 'error';
    detection.error = error.message;
  }
}

function thresholdStatus(size, limit) {
  if (settings.triggerMode === 'percent') {
    const window = settings.contextWindowOverride > 0 ? settings.contextWindowOverride : limit?.value;
    if (!Number.isFinite(window) || window <= 0) {
      return {
        reached: false,
        error: 'Could not detect the model context length. Set a fallback in Context compaction settings.'
      };
    }
    return { reached: size.tokens >= window * (settings.percentThreshold / 100) };
  }
  if (settings.triggerMode === 'tokens') {
    return { reached: size.tokens >= settings.tokenThreshold };
  }
  return { reached: Number.isFinite(size.words) && size.words >= settings.wordThreshold };
}

function planCompaction(messages, options = {}) {
  const summaryIndex = findSummaryIndex(messages);
  const regionStart = summaryIndex + 1;
  const region = messages.slice(regionStart);

  const minCharacterResponses = Math.max(0, Math.round(settings.minCharacterResponses));
  if (!options.ignoreMinimum && minCharacterResponses > 0) {
    let available = 0;
    for (const message of region) {
      if (isCharacterMessage(message)) available += 1;
    }
    if (available < minCharacterResponses) return null;
  }

  const keep = Math.max(1, Math.round(settings.keepMessages));
  let keptCharacters = 0;
  let earliestKept = -1;
  for (let index = region.length - 1; index >= 0; index -= 1) {
    if (!isCharacterMessage(region[index])) continue;
    keptCharacters += 1;
    if (keptCharacters >= keep) {
      earliestKept = index;
      break;
    }
  }
  if (earliestKept < 0) return null;

  let cutoff = earliestKept;
  for (let index = earliestKept - 1; index >= 0; index -= 1) {
    if (messageIsUser(region[index])) {
      cutoff = index;
      break;
    }
  }

  while (cutoff > 0) {
    let last = cutoff - 1;
    while (last >= 0 && messageIsSystem(region[last])) last -= 1;
    if (last < 0 || !messageIsUser(region[last])) break;
    let start = last;
    while (start > 0 && (messageIsUser(region[start - 1]) || messageIsSystem(region[start - 1]))) start -= 1;
    cutoff = start;
  }
  if (cutoff <= 0) return null;

  const toSummarize = region.slice(0, cutoff);
  if (toSummarize.length === 0) return null;

  return {
    insertIndex: regionStart + cutoff,
    toSummarize,
    hasPreviousSummary: summaryIndex >= 0
  };
}

function summaryInstruction(hasPreviousSummary) {
  const rules = [
    '[Out of character request] Write a summary of this conversation for context compaction.',
    'Preserve character names, relationships, important facts, promises, plans, conflicts, emotional developments, the current scene, and unresolved threads.',
    'Write in past tense, third person, plain prose. Do not continue the story, do not invent events, do not address the reader, and do not mention that this is a summary.',
    hasPreviousSummary
      ? 'The context already contains summaries of earlier events. Summarize only the events after the last summary and do not repeat earlier summaries.'
      : 'Include the greeting and the opening scene.',
    'Output only the summary.'
  ];
  return rules.join(' ');
}

function makeSummaryMessage(text, reasoning) {
  const now = new Date().toISOString();
  const summaryId = createSummaryId();
  const messageId = `msg_${summaryId}`;
  const swipeId = `sw_${summaryId}`;
  const segments = [];
  if (reasoning) segments.push(createReasoningSegment(reasoning, { id: `seg_${summaryId}_reasoning` }));
  segments.push(createTextSegment(text, { id: `seg_${summaryId}_text` }));
  return createMessage({
    id: messageId,
    role: 'system',
    name: SUMMARY_NAME,
    createdAt: now,
    activeSwipeId: swipeId,
    swipes: [createSwipe({
      id: swipeId,
      createdAt: now,
      finishedAt: now,
      rounds: [{ segments }]
    })],
    extensions: {
      'context-compaction': {
        summary: true,
        id: summaryId
      }
    }
  });
}

function insertSummary(messages, plan, summary) {
  const next = [...messages];
  next.splice(plan.insertIndex, 0, summary);
  return next;
}

function desiredSummaryIds(allMessages, summaries, context) {
  const mode = typeof context?.mode === 'string' ? context.mode : 'inspect';
  const allIds = summaries.map(item => item.id);
  if (mode !== 'inspect') return allIds;

  const targetMessage = context?.targetMessage || null;
  const targetIndex = Number.isInteger(context?.targetIndex) ? context.targetIndex : -1;

  if (targetMessage && messageIsUser(targetMessage)) {
    for (let index = targetIndex + 1; index < allMessages.length; index += 1) {
      const message = allMessages[index];
      if (!message || messageIsUser(message) || messageIsSystem(message) || isSummary(message)) continue;
      return storedSummaryIds(message);
    }
    return allIds;
  }

  return storedSummaryIds(targetMessage);
}

function setGenerationSummaryIds(context, ids) {
  if (!isPlainObject(context?.generationExtra)) return;
  context.generationExtra['context-compaction'] = ids.length > 0 ? { summaryIds: [...ids] } : undefined;
}

function compactMessages(messages, context) {
  const allMessages = Array.isArray(context?.allMessages) ? context.allMessages : messages;
  const recordsUse = context?.mode === 'generation' || context?.mode === 'continue';
  const summaries = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (!isSummary(message)) continue;
    summaries.push({ id: summaryIdOf(message), message, index });
  }

  const desiredIds = desiredSummaryIds(allMessages, summaries, context || {});
  const desired = new Set(desiredIds);
  const selected = summaries.filter(item => desired.has(item.id));
  const appliedIds = selected.map(item => item.id);
  const boundary = selected.length > 0 ? selected[selected.length - 1].index : -1;

  if (recordsUse) {
    captureCompactedHistory(messages, allMessages, boundary, context?.chat);
    setGenerationSummaryIds(context, appliedIds);
  }
  if (selected.length === 0) return messages.filter(message => !isSummary(message));

  const lastSelected = selected[selected.length - 1];
  const combined = selected
    .map(item => messageDisplayText(item.message).trim())
    .filter(Boolean)
    .join(SUMMARY_SEPARATOR);
  const createdAt = lastSelected.message.createdAt || new Date().toISOString();
  const prepared = createMessage({
    id: `msg_compacted_${lastSelected.message.id}`,
    role: 'assistant',
    name: SUMMARY_NAME,
    createdAt,
    activeSwipeId: `sw_compacted_${lastSelected.message.id}`,
    swipes: [createSwipe({
      id: `sw_compacted_${lastSelected.message.id}`,
      createdAt,
      rounds: [{
        segments: [createTextSegment(combined ? `${CONTEXT_NOTE}\n\n${combined}` : CONTEXT_NOTE, {
          id: `seg_compacted_${lastSelected.message.id}`
        })]
      }]
    })],
    extensions: { 'context-compaction': { summary: true } }
  });

  return [prepared, ...messages.slice(lastSelected.index + 1).filter(message => !isSummary(message))];
}

async function generateCompaction(api, plan, messages, chat) {
  const lastMessage = plan.toSummarize[plan.toSummarize.length - 1];
  const lastIndex = messages.indexOf(lastMessage);
  if (lastIndex < 0) return;

  if (!summaryMode) return;
  const summaryContext = await summaryMode.build({ messages, plan });
  if (!summaryContext) return;
  const promptMessages = summaryContext.messages;

  controller = new AbortController();
  const unregisterCancel = api.activity.registerCancel(() => {
    if (controller) controller.abort();
  });
  stream.active = true;
  stream.text = '';
  stream.reasoning = '';
  stream.reasoningOpen = false;
  stream.number = messages.length + 1;

  let produced = '';
  let reasoningText = '';
  let failure = null;
  try {
    await api.generate.stream(promptMessages, {
      signal: controller.signal,
      tools: summaryContext.tools,
      toolChoice: 'none',
      llmRequestType: summaryContext.requestType || 'compaction',
      onEvent(event) {
        if (event.type === 'delta' && typeof event.text === 'string') {
          if (!produced) stream.reasoningOpen = false;
          produced += event.text;
          stream.text = produced;
        } else if (event.type === 'reasoning' && typeof event.text === 'string') {
          if (!stream.text) stream.reasoningOpen = true;
          reasoningText += event.text;
          stream.reasoning = reasoningText;
        } else if (event.type === 'error') {
          failure = new Error(event.error || 'Summary generation failed');
          controller.abort();
        }
      }
    });

    if (failure) throw failure;
    const text = produced.trim();
    const reasoning = reasoningText.trim();
    if (!text) throw new Error('The model returned an empty summary.');

    const current = api.chat.get();
    if (!current || current.name !== chat.name || current.characterId !== chat.characterId) {
      throw new Error('The chat changed while the summary was being written.');
    }
    const latest = api.messages.get();
    if (latest.length !== messages.length) {
      throw new Error('The chat changed while the summary was being written.');
    }

    await api.messages.replace(insertSummary(messages, plan, makeSummaryMessage(text, reasoning)), {
      source: 'context-compaction',
      resetReasoning: true
    });
  } catch (error) {
    if (failure) throw failure;
    throw error;
  } finally {
    unregisterCancel();
    stream.active = false;
    stream.text = '';
    stream.reasoning = '';
    stream.reasoningOpen = false;
    stream.number = null;
    controller = null;
  }
}

async function maybeCompact(api) {
  const chat = api.chat.get();
  if (!chat) return;

  const messages = api.messages.get();
  if (messages.length === 0) return;
  const last = messages[messages.length - 1];
  if (!last || messageIsUser(last) || messageIsSystem(last)) return;

  const plan = planCompaction(messages);
  if (!plan) return;

  const needsWindow = settings.triggerMode === 'percent' && settings.contextWindowOverride <= 0;
  const limit = needsWindow ? await contextWindowLimit(api) : null;
  const size = await measureContext(api, messages, limit);
  const status = thresholdStatus(size, limit);
  if (!status.reached) {
    if (status.error && !windowWarned) {
      windowWarned = true;
      api.ui.notify(status.error);
    }
    return;
  }
  windowWarned = false;
  await generateCompaction(api, plan, messages, chat);
}

async function handleGenerationFinished(api) {
  if (running || !settings.automatic || api.activity.isBusy()) return;
  running = true;
  api.activity.begin('context-compaction', { slow: true });
  try {
    await maybeCompact(api);
  } catch (error) {
    if (error?.name !== 'AbortError') {
      api.ui.notify(`Context compaction failed: ${error.message}`);
    }
  } finally {
    running = false;
    api.activity.end('context-compaction');
  }
}

async function manualCompact(api) {
  if (running || api.activity.isBusy()) return;
  const chat = api.chat.get();
  if (!chat) return;
  const messages = api.messages.get();
  if (messages.length === 0) return;

  const plan = planCompaction(messages, { ignoreMinimum: true });
  if (!plan) {
    api.ui.notify('There are not enough older messages to compact yet.');
    return;
  }

  running = true;
  api.activity.begin('context-compaction', { slow: true });
  try {
    await generateCompaction(api, plan, messages, chat);
  } catch (error) {
    if (error?.name !== 'AbortError') {
      api.ui.notify(`Context compaction failed: ${error.message}`);
    }
  } finally {
    running = false;
    api.activity.end('context-compaction');
  }
}

export async function setup(api, extension) {
  clearCompactedHistory();

  const ContextWindowStatus = {
    template: `
      <span class="compaction-window-status">
        <span class="muted">{{ status }}</span>
        <icon-button icon="icon-refresh" label="Detect context length again" :disabled="detectionState.status === 'loading'" @click="refresh"></icon-button>
      </span>
    `,
    computed: {
      detectionState() {
        return detection;
      },
      status() {
        if (detection.status === 'loading') return 'Detecting...';
        if (detection.status === 'ready') return `Auto: ${detection.value}`;
        if (detection.status === 'missing') return 'Not reported';
        if (detection.status === 'error') return 'Detection failed';
        return 'Not checked';
      }
    },
    mounted() {
      if (detection.status === 'idle') refreshDetection(api).catch(() => {});
    },
    methods: {
      refresh() {
        refreshDetection(api, true).catch(() => {});
      }
    }
  };

  const settingsState = await api.settings.define({
    id: extension.id,
    defaults: DEFAULTS,
    normalize: normalizeSettings,
    fields: [
      {
        path: 'automatic',
        label: 'Automatic compaction',
        type: 'boolean',
        description: 'After a reply, summarize older messages once the trigger is reached and move the summary into the chat.'
      },
      {
        path: 'triggerMode',
        label: 'Trigger mode',
        type: 'enum',
        control: 'select',
        options: [
          { id: 'percent', label: 'Percentage of context window' },
          { id: 'tokens', label: 'Absolute token count' },
          { id: 'words', label: 'Absolute word count' }
        ]
      },
      {
        path: 'percentThreshold',
        label: 'Compact at',
        type: 'integer',
        min: 10,
        max: 100,
        step: 1,
        unit: '%',
        show: values => values.triggerMode === 'percent'
      },
      {
        path: 'tokenThreshold',
        label: 'Compact at token count',
        type: 'integer',
        min: 1,
        max: 200000,
        step: 100,
        show: values => values.triggerMode === 'tokens',
        hint: 'Includes the system prompt, summary, and recent messages.'
      },
      {
        path: 'wordThreshold',
        label: 'Compact at word count',
        type: 'integer',
        min: 1,
        max: 200000,
        step: 100,
        show: values => values.triggerMode === 'words',
        hint: 'Counts words in the prompt that would be sent to the model.'
      },
      {
        path: 'keepMessages',
        label: 'Keep recent character messages',
        type: 'integer',
        min: 1,
        max: 200,
        step: 1,
        hint: 'Latest character replies kept outside the summary, along with the user messages leading into them.'
      },
      {
        path: 'minCharacterResponses',
        label: 'Minimum character replies before compacting',
        type: 'integer',
        min: 0,
        max: 2000,
        step: 1,
        hint: 'Do not create a new summary until this many character replies have appeared after the previous summary. Set to 0 to disable.'
      },
      {
        path: 'contextWindowOverride',
        label: 'Context length fallback',
        type: 'integer',
        min: 0,
        max: 1000000,
        step: 1000,
        emptyAs: 0,
        head: ContextWindowStatus,
        hint: 'If the smaller context length reported by the chat and compaction models is unavailable, use this value. Leave empty (0) to always rely on detection.'
      }
    ]
  });
  settings = settingsState.applied;

  summaryMode = api.context.registerMode({
    mode: 'summary',
    label: 'Summary',
    description: 'Summarizes older messages for context compaction.',
    async build({ messages, plan: suppliedPlan } = {}) {
      const plan = suppliedPlan || planCompaction(messages);
      if (!plan) return null;
      const lastMessage = plan.toSummarize[plan.toSummarize.length - 1];
      const lastIndex = messages.indexOf(lastMessage);
      if (lastIndex < 0) return null;
      const summaryContext = await api.context.forMessage(lastIndex, {
        includeTarget: true,
        mode: 'summary',
        skipStored: true
      });
      const instruction = summaryInstruction(plan.hasPreviousSummary);
      return {
        ...summaryContext,
        messages: [
          ...summaryContext.messages,
          { role: 'user', content: instruction }
        ],
        segments: [
          ...(summaryContext.segments || []),
          { category: 'user', text: instruction }
        ],
        promptText: null,
        promptTextSections: null,
        requestType: 'compaction'
      };
    }
  });

  const SummaryBody = {
    props: ['message'],
    computed: {
      text() {
        return messageDisplayText(this.message);
      }
    },
    template: `
      <div class="compaction-body">
        <div class="compaction-text">{{ text }}</div>
      </div>
    `
  };

  const SummaryStream = {
    template: `
      <article v-if="streamState.active" class="message compaction-message compaction-streaming">
        <div class="message-gutter">
          <span class="avatar" aria-hidden="true">C</span>
          <span class="message-number">#{{ streamState.number }}</span>
        </div>
        <div class="message-main">
          <header class="message-header">
            <span class="message-name">{{ summaryName }}</span>
            <span class="message-time">compacting...</span>
            <div class="message-actions">
              <button v-if="streamState.reasoning" type="button" class="message-action reasoning-toggle" :class="{ open: streamState.reasoningOpen }" :aria-expanded="streamState.reasoningOpen" title="Toggle reasoning" @click="toggleReasoning">
                <span class="icon icon-chevron" aria-hidden="true"></span>
                <span>Reasoning</span>
              </button>
            </div>
          </header>
          <div v-if="streamState.reasoningOpen && streamState.reasoning" class="reasoning-block">
            <div class="markdown-content reasoning-body compaction-reasoning">{{ streamState.reasoning }}</div>
          </div>
          <div class="compaction-body">
            <div v-if="streamState.text" class="compaction-text">{{ streamState.text }}</div>
            <p v-else class="muted">Summarizing...</p>
          </div>
        </div>
      </article>
    `,
    computed: {
      streamState() {
        return stream;
      },
      summaryName() {
        return SUMMARY_NAME;
      }
    },
    methods: {
      toggleReasoning() {
        stream.reasoningOpen = !stream.reasoningOpen;
      }
    }
  };

  const CompactButton = {
    template: `
      <button type="button" class="message-action compaction-action-button" :disabled="disabled" title="Compact context" aria-label="Compact context" @click.stop="run">
        <span class="icon icon-compaction" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      disabled() {
        return stream.active || api.activity.busy.value || Boolean(api.chat.blocker());
      }
    },
    methods: {
      run() {
        return manualCompact(api);
      }
    }
  };

  const disposers = [
    api.messages.registerExtensionState('context-compaction', {
      dropOnTruncate: true
    }),
    summaryMode.dispose,
    api.ui.registerActionButton({
      id: 'context-compaction.compact',
      component: CompactButton,
      scope: 'last',
      menu: true,
      defaultPlacement: 'chatboxMenu',
      label: 'Compact context',
      description: 'Compacts the chat history into a summary to free context space.',
      icon: 'icon-compaction',
      order: 150,
      when: () => Boolean(api.chat.get())
    }),
    api.ui.registerMessageBody({
      id: 'context-compaction.body',
      component: SummaryBody,
      order: 50,
      when: message => isSummary(message)
    }),
    api.ui.registerAnchor({
      anchor: 'chat.messages.after',
      id: 'context-compaction.stream',
      component: SummaryStream,
      order: 10
    }),
    api.ui.registerSettingsPanel({
      extension,
      settings: settingsState,
      order: 30
    }),
    settingsState.dispose,
    api.tools.register(searchHistoryTool),
    api.tools.register(viewHistoryTool),
    api.prompt.registerTransform({
      id: 'context-compaction.prompt',
      order: 10,
      apply: compactMessages
    }),
    api.events.on('generationFinished', () => handleGenerationFinished(api).catch(error => console.error('Context compaction check failed', error))),
    api.events.on('chatClosed', () => {
      clearCompactedHistory();
      if (controller) controller.abort();
    }),
    api.events.on('chatOpened', () => {
      clearCompactedHistory();
      if (controller) controller.abort();
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
    summaryMode = null;
    clearCompactedHistory();
    if (controller) controller.abort();
  };
}
