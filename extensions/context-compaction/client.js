import { reactive } from 'vue';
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
    contextWindowOverride: Math.round(numberOr(source.contextWindowOverride, DEFAULTS.contextWindowOverride, 0, 100000000))
  };
}

function isSummary(message) {
  return Boolean(message?.extra?.contextCompaction?.summary);
}

function isCharacterMessage(message) {
  return Boolean(message) && !message.is_user && !message.is_system;
}

function findSummaryIndex(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (isSummary(messages[index])) return index;
  }
  return -1;
}

function summaryInfoOf(message) {
  return isPlainObject(message?.extra?.contextCompaction) ? message.extra.contextCompaction : null;
}

function summaryIdOf(message) {
  const info = summaryInfoOf(message);
  if (typeof info?.id === 'string' && info.id) return info.id;
  return `legacy:${message?.send_date || '0'}`;
}

function readSummaryIds(info) {
  if (!isPlainObject(info)) return [];
  if (Array.isArray(info.summaryIds)) {
    return info.summaryIds.filter(id => typeof id === 'string' && id);
  }
  if (typeof info.summaryId === 'string' && info.summaryId) return [info.summaryId];
  return [];
}

function storedSummaryIds(message) {
  const swipeId = Number.isInteger(message?.swipe_id) ? message.swipe_id : 0;
  const entry = Array.isArray(message?.swipe_info) ? message.swipe_info[swipeId] : null;
  const entryInfo = isPlainObject(entry?.extra?.contextCompaction) ? entry.extra.contextCompaction : null;
  if (entryInfo) return readSummaryIds(entryInfo);

  const info = summaryInfoOf(message);
  if (!isPlainObject(info)) return [];
  const legacy = isPlainObject(info.summaryIds) ? info.summaryIds : null;
  if (legacy) {
    const value = legacy[String(swipeId)];
    if (typeof value === 'string' && value) return [value];
  }
  if (Array.isArray(message.swipes) && message.swipes.length > 1) return [];
  return readSummaryIds(info);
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
      const text = typeof message.mes === 'string' ? message.mes : '';
      if (!text.trim()) continue;
      const position = positions.get(message);
      if (position === undefined) continue;
      entries.push({
        number: position + 1,
        name: typeof message.name === 'string' && message.name.trim() ? message.name : 'Unknown',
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

function estimateTokens(text, words) {
  const count = Number.isFinite(words) ? words : countWords(text);
  return count > 0 ? Math.ceil(count * 1.35) : 0;
}

function usageTokens(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const extra = messages[index]?.extra;
    const usage = isPlainObject(extra?.usage) ? extra.usage : null;
    const timings = isPlainObject(extra?.timings) ? extra.timings : null;
    if (Number.isFinite(usage?.total_tokens)) return usage.total_tokens;
    const prompt = Number.isFinite(usage?.prompt_tokens)
      ? usage.prompt_tokens
      : (Number.isFinite(timings?.prompt_n) ? timings.prompt_n : null);
    const completion = Number.isFinite(usage?.completion_tokens)
      ? usage.completion_tokens
      : (Number.isFinite(timings?.predicted_n) ? timings.predicted_n : null);
    if (prompt !== null && completion !== null) return prompt + completion;
  }
  return null;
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

async function countContextTokens(api, text, words) {
  if (!text.trim()) return 0;
  try {
    const result = await api.tokens.count(text, { addSpecial: false });
    if (Number.isFinite(result?.count)) return result.count;
  } catch {}
  return estimateTokens(text, words);
}

async function measureContext(api, messages) {
  const tokens = usageTokens(messages);
  if (settings.triggerMode === 'words') {
    const text = await modelVisibleText(api, messages);
    const words = countWords(text);
    return { words, tokens: tokens ?? estimateTokens(text, words) };
  }
  if (tokens !== null) return { words: null, tokens };
  const text = await modelVisibleText(api, messages);
  const words = countWords(text);
  return { words, tokens: await countContextTokens(api, text, words) };
}

async function backendContextWindow(api, force = false) {
  let data;
  try {
    data = await api.providers.list();
  } catch {
    return null;
  }
  if (!Array.isArray(data?.providers) || data.providers.length === 0) return null;
  const provider = data.providers.find(item => item.id === data.defaultProvider) || data.providers[0];
  if (!provider) return null;

  const key = `${provider.id}:${provider.type || ''}:${provider.baseUrl || ''}:${provider.defaultModel || ''}`;
  if (!force && windowCache.key === key && Date.now() - windowCache.at < WINDOW_CACHE_MS) {
    return windowCache.value;
  }

  let value = null;
  try {
    const models = await api.providers.models(provider.id);
    const list = Array.isArray(models?.models) ? models.models : [];
    const target = provider.defaultModel || '';
    const model = target
      ? list.find(item => item.id === target || item.name === target)
      : list[0];
    const length = Number(model?.parameters?.contextLength);
    if (Number.isFinite(length) && length > 0) value = length;
  } catch {}

  windowCache = { key, value, at: Date.now() };
  return value;
}

async function resolveContextWindow(api) {
  if (settings.contextWindowOverride > 0) return settings.contextWindowOverride;
  return backendContextWindow(api);
}

async function refreshDetection(api, force = false) {
  detection.status = 'loading';
  detection.error = '';
  try {
    const value = await backendContextWindow(api, force);
    detection.value = value;
    detection.status = Number.isFinite(value) && value > 0 ? 'ready' : 'missing';
  } catch (error) {
    detection.status = 'error';
    detection.error = error.message;
  }
}

async function thresholdStatus(api, size) {
  if (settings.triggerMode === 'percent') {
    const window = await resolveContextWindow(api);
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
    if (region[index]?.is_user) {
      cutoff = index;
      break;
    }
  }

  while (cutoff > 0) {
    let last = cutoff - 1;
    while (last >= 0 && region[last]?.is_system) last -= 1;
    if (last < 0 || !region[last]?.is_user) break;
    let start = last;
    while (start > 0 && (region[start - 1]?.is_user || region[start - 1]?.is_system)) start -= 1;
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

function makeSummaryMessage(text, reasoning, promptContext) {
  const now = new Date().toISOString();
  const extra = {
    promptContext: JSON.parse(JSON.stringify(promptContext)),
    contextCompaction: {
      summary: true,
      id: createSummaryId()
    }
  };
  if (reasoning) extra.reasoning = reasoning;

  return {
    name: SUMMARY_NAME,
    is_user: false,
    is_system: true,
    send_date: now,
    mes: text,
    extra
  };
}

function insertSummary(messages, plan, summary) {
  const next = [...messages];
  next.splice(plan.insertIndex, 0, summary);
  return next;
}

function desiredSummaryIds(allMessages, summaries, context) {
  const mode = typeof context?.mode === 'string' ? context.mode : 'inspect';
  const allIds = summaries.map(item => item.id);
  if (mode === 'generation' || mode === 'summary' || mode === 'current' || mode === 'continue') return allIds;

  const targetMessage = context?.targetMessage || null;
  const targetIndex = Number.isInteger(context?.targetIndex) ? context.targetIndex : -1;
  if (mode === 'swipe') return storedSummaryIds(targetMessage);

  if (targetMessage?.is_user) {
    for (let index = targetIndex + 1; index < allMessages.length; index += 1) {
      const message = allMessages[index];
      if (!message || message.is_user || message.is_system || isSummary(message)) continue;
      return storedSummaryIds(message);
    }
    return allIds;
  }

  return storedSummaryIds(targetMessage);
}

function setGenerationSummaryIds(context, ids) {
  if (!isPlainObject(context?.generationExtra)) return;
  context.generationExtra.contextCompaction = ids.length > 0 ? { summaryIds: [...ids] } : undefined;
}

function compactMessages(messages, context) {
  const allMessages = Array.isArray(context?.allMessages) ? context.allMessages : messages;
  const recordsUse = context?.mode === 'generation' || context?.mode === 'swipe' || context?.mode === 'continue';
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
    .map(item => String(item.message.mes ?? '').trim())
    .filter(Boolean)
    .join(SUMMARY_SEPARATOR);

  const prepared = {
    name: SUMMARY_NAME,
    is_user: false,
    is_system: false,
    send_date: lastSelected.message.send_date,
    mes: combined ? `${CONTEXT_NOTE}\n\n${combined}` : CONTEXT_NOTE,
    extra: { contextCompaction: { summary: true } }
  };

  return [prepared, ...messages.slice(lastSelected.index + 1).filter(message => !isSummary(message))];
}

async function generateCompaction(api, plan, messages, chat) {
  const lastMessage = plan.toSummarize[plan.toSummarize.length - 1];
  const lastIndex = messages.indexOf(lastMessage);
  if (lastIndex < 0) return;

  const summaryContext = await api.context.forMessage(lastIndex, {
    includeTarget: true,
    mode: 'summary',
    skipStored: true
  });
  const instruction = summaryInstruction(plan.hasPreviousSummary);
  const promptMessages = [
    ...summaryContext.messages,
    { role: 'user', content: instruction }
  ];
  const promptContext = {
    messages: promptMessages,
    segments: [
      ...(summaryContext.segments || []),
      { category: 'user', text: instruction }
    ],
    tools: Array.isArray(summaryContext.tools) ? JSON.parse(JSON.stringify(summaryContext.tools)) : [],
    lorebook: summaryContext.lorebook ? JSON.parse(JSON.stringify(summaryContext.lorebook)) : null,
    userName: summaryContext.userName,
    characterName: summaryContext.characterName
  };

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

    await api.messages.replace(insertSummary(messages, plan, makeSummaryMessage(text, reasoning, promptContext)), {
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
  if (!last || last.is_user || last.is_system) return;

  const plan = planCompaction(messages);
  if (!plan) return;

  const size = await measureContext(api, messages);
  const status = await thresholdStatus(api, size);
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
  api.activity.begin('context-compaction');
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
  api.activity.begin('context-compaction');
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
  const settingsState = await api.settings.createDraft({
    id: extension.id,
    defaults: DEFAULTS,
    normalize: normalizeSettings
  });
  settings = settingsState.applied;

  refreshDetection(api).catch(() => {});

  const SummaryBody = {
    props: ['message'],
    template: `
      <div class="compaction-body">
        <div class="compaction-text">{{ message.mes }}</div>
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
    watch: {
      'streamState.text'() {
        this.scrollToBottom();
      },
      'streamState.reasoning'() {
        this.scrollToBottom();
      }
    },
    methods: {
      toggleReasoning() {
        stream.reasoningOpen = !stream.reasoningOpen;
      },
      scrollToBottom() {
        this.$nextTick(() => {
          const container = this.$el?.closest?.('.messages');
          if (container) container.scrollTop = container.scrollHeight;
        });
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

  const SettingsPanel = {
    template: `
      <div class="compaction-settings">
        <label class="option-card settings-option" :class="{ 'changed-field': changed('automatic') }">
          <input type="checkbox" :checked="draft.automatic" aria-label="Enable context compaction" @change="setAutomatic">
          <span class="settings-option-text">
            <span class="settings-option-title">Automatic compaction</span>
            <span class="settings-option-description">After a reply, summarize older messages once the trigger is reached and move the summary into the chat.</span>
          </span>
        </label>

        <label class="ui-card settings-field" :class="{ 'changed-field': changed('triggerMode') }">
          <span class="settings-field-head"><span>Trigger mode</span></span>
          <select :value="draft.triggerMode" aria-label="Trigger mode" @change="setMode">
            <option value="percent">Percentage of context window</option>
            <option value="tokens">Absolute token count</option>
            <option value="words">Absolute word count</option>
          </select>
        </label>

        <label v-if="draft.triggerMode === 'percent'" class="ui-card settings-field" :class="{ 'changed-field': changed('percentThreshold') }">
          <span class="settings-field-head">
            <span>Compact at</span>
            <span class="muted">{{ draft.percentThreshold }}%</span>
          </span>
          <slider-input :model-value="draft.percentThreshold" :min="10" :max="100" :step="1" input-label="Context compaction percentage" @update:model-value="setPercent"></slider-input>
        </label>

        <label v-else-if="draft.triggerMode === 'tokens'" class="ui-card settings-field" :class="{ 'changed-field': changed('tokenThreshold') }">
          <span class="settings-field-head"><span>Compact at token count</span></span>
          <slider-input :model-value="draft.tokenThreshold" :min="1" :max="200000" :step="100" input-label="Context compaction token threshold" @update:model-value="setTokens"></slider-input>
          <small>Includes the system prompt, summary, and recent messages.</small>
        </label>

        <label v-else class="ui-card settings-field" :class="{ 'changed-field': changed('wordThreshold') }">
          <span class="settings-field-head"><span>Compact at word count</span></span>
          <slider-input :model-value="draft.wordThreshold" :min="1" :max="200000" :step="100" input-label="Context compaction word threshold" @update:model-value="setWords"></slider-input>
          <small>Counts words in the prompt that would be sent to the model.</small>
        </label>

        <label class="ui-card settings-field" :class="{ 'changed-field': changed('keepMessages') }">
          <span class="settings-field-head"><span>Keep recent character messages</span></span>
          <slider-input :model-value="draft.keepMessages" :min="1" :max="200" :step="1" input-label="Character messages kept outside the summary" @update:model-value="setKeep"></slider-input>
          <small>Latest character replies kept outside the summary, along with the user messages leading into them.</small>
        </label>

        <label class="ui-card settings-field" :class="{ 'changed-field': changed('minCharacterResponses') }">
          <span class="settings-field-head"><span>Minimum character replies before compacting</span></span>
          <slider-input :model-value="draft.minCharacterResponses" :min="0" :max="2000" :step="1" input-label="Minimum character replies since the previous summary" @update:model-value="setMinCharacterResponses"></slider-input>
          <small>Do not create a new summary until this many character replies have appeared after the previous summary. Set to 0 to disable.</small>
        </label>

        <div class="ui-card settings-field compaction-window" :class="{ 'changed-field': changed('contextWindowOverride') }">
          <span class="settings-field-head">
            <span>Context length fallback</span>
            <span class="compaction-window-status">
              <span class="muted">{{ windowStatus }}</span>
              <button type="button" class="icon-button" title="Detect context length again" aria-label="Detect context length again" :disabled="detectionState.status === 'loading'" @click="refreshWindow"><span class="icon icon-refresh"></span></button>
            </span>
          </span>
          <small>If the context length reported by the active model is unavailable, use this value. Leave empty (0) to always rely on detection.</small>
          <input type="number" min="0" step="512" :value="draft.contextWindowOverride" placeholder="Auto-detect" aria-label="Context length fallback" @change="setWindowOverride">
        </div>
      </div>
    `,
    computed: {
      draft() {
        return settingsState.draft;
      },
      detectionState() {
        return detection;
      },
      windowStatus() {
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
      changed(path) {
        return settingsState.changed(path);
      },
      setAutomatic(event) {
        settingsState.draft.automatic = event.target.checked;
      },
      setMode(event) {
        settingsState.draft.triggerMode = MODES.includes(event.target.value) ? event.target.value : DEFAULTS.triggerMode;
      },
      setPercent(value) {
        settingsState.draft.percentThreshold = numberOr(value, DEFAULTS.percentThreshold, 1, 100);
      },
      setTokens(value) {
        settingsState.draft.tokenThreshold = numberOr(value, DEFAULTS.tokenThreshold, 1, 100000000);
      },
      setWords(value) {
        settingsState.draft.wordThreshold = numberOr(value, DEFAULTS.wordThreshold, 1, 100000000);
      },
      setKeep(value) {
        settingsState.draft.keepMessages = Math.round(numberOr(value, DEFAULTS.keepMessages, 1, 200));
      },
      setMinCharacterResponses(value) {
        settingsState.draft.minCharacterResponses = Math.round(numberOr(value, DEFAULTS.minCharacterResponses, 0, 2000));
      },
      setWindowOverride(event) {
        settingsState.draft.contextWindowOverride = Math.round(numberOr(event.target.value, 0, 0, 100000000));
        event.target.value = settingsState.draft.contextWindowOverride || '';
      },
      refreshWindow() {
        refreshDetection(api, true).catch(() => {});
      }
    }
  };

  const disposers = [
    api.ui.registerActionButton({
      id: 'context-compaction.compact',
      component: CompactButton,
      scope: 'last',
      menu: true,
      defaultPlacement: 'chatboxMenu',
      label: 'Compact context',
      icon: 'icon-compaction',
      order: 35,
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
      component: SettingsPanel,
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
    api.messages.registerSwipeExtraKey('contextCompaction'),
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
    clearCompactedHistory();
    if (controller) controller.abort();
  };
}
