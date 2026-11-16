import { reactive } from 'vue';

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

const settings = reactive({ ...DEFAULTS });
const stream = reactive({ active: false, text: '', reasoning: '', reasoningOpen: false, number: null });
const detection = reactive({ status: 'idle', value: null, error: '' });

let running = false;
let controller = null;
let windowCache = { key: '', value: null, at: 0 };
let windowWarned = false;
let pendingSummaryUse = null;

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

function applySettings(stored) {
  Object.assign(settings, normalizeSettings(stored));
}

async function persistSettings(api, extension) {
  await api.storage.set(extension.id, { ...settings });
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
  if (Array.isArray(message.swipes) && message.swipes.length > 1) {
    if (swipeId === message.swipe_id) return readSummaryIds(info);
    return [];
  }
  return readSummaryIds(info);
}

function summarySnapshots(summary, allMessages) {
  if (!summary) return [];
  const info = summaryInfoOf(summary);
  let snapshots = [];

  if (Array.isArray(info?.history)) {
    for (const item of info.history) {
      if (!isPlainObject(item)) continue;
      if (typeof item.id !== 'string' || !item.id) continue;
      if (typeof item.text !== 'string') continue;
      snapshots.push({
        id: item.id,
        text: item.text,
        coveredMessages: Number.isFinite(item.coveredMessages) ? item.coveredMessages : 0,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : null
      });
    }
  }

  if (snapshots.length === 0 && Array.isArray(info?.versions)) {
    const sections = info.versions.filter(item => (
      isPlainObject(item) &&
      typeof item.id === 'string' &&
      item.id &&
      typeof item.section === 'string'
    ));
    for (let index = 0; index < sections.length; index += 1) {
      const section = sections[index];
      snapshots.push({
        id: section.id,
        text: sections.slice(0, index + 1).map(item => item.section).join(SUMMARY_SEPARATOR),
        coveredMessages: Number.isFinite(section.coveredMessages) ? section.coveredMessages : 0,
        createdAt: typeof section.createdAt === 'string' ? section.createdAt : null
      });
    }
  }

  if (snapshots.length === 0) {
    const index = Array.isArray(allMessages) ? allMessages.indexOf(summary) : -1;
    const covered = index >= 0 ? allMessages.slice(0, index).filter(message => !isSummary(message)).length : 0;
    snapshots = [{
      id: typeof info?.id === 'string' && info.id ? info.id : `legacy:${summary.send_date || '0'}`,
      text: typeof summary.mes === 'string' ? summary.mes : '',
      coveredMessages: covered,
      createdAt: typeof summary.send_date === 'string' ? summary.send_date : null
    }];
  }

  const mes = typeof summary.mes === 'string' ? summary.mes : '';
  if (mes && snapshots[snapshots.length - 1].text !== mes) {
    snapshots[snapshots.length - 1].text = mes;
  }
  return snapshots;
}

function createSummaryId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `summary-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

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
    const usage = messages[index]?.extra?.usage;
    if (!isPlainObject(usage)) continue;
    const prompt = Number(usage.prompt_tokens);
    const completion = Number(usage.completion_tokens);
    if (Number.isFinite(prompt) && Number.isFinite(completion)) return prompt + completion;
    if (Number.isFinite(Number(usage.total_tokens))) return Number(usage.total_tokens);
  }
  return null;
}

async function modelVisibleText(api, messages) {
  const parts = [];
  try {
    const context = await api.context.forMessage(messages.length - 1, {
      includeTarget: true,
      mode: 'current'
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

  const key = `${provider.id}:${provider.defaultModel || ''}`;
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
        error: 'Could not detect the model context window. Set a token override in Context compaction settings.'
      };
    }
    return { reached: size.tokens >= window * (settings.percentThreshold / 100) };
  }
  if (settings.triggerMode === 'tokens') {
    return { reached: size.tokens >= settings.tokenThreshold };
  }
  return { reached: Number.isFinite(size.words) && size.words >= settings.wordThreshold };
}

function planCompaction(messages) {
  const summaryIndex = findSummaryIndex(messages);
  const summary = summaryIndex >= 0 ? messages[summaryIndex] : null;
  const originals = messages.filter(message => !isSummary(message));
  let covered = 0;
  if (summaryIndex >= 0) {
    for (let index = 0; index < summaryIndex; index += 1) {
      if (!isSummary(messages[index])) covered += 1;
    }
  }

  const minCharacterResponses = Math.max(0, Math.round(settings.minCharacterResponses));
  if (minCharacterResponses > 0) {
    let available = 0;
    for (let index = covered; index < originals.length; index += 1) {
      if (isCharacterMessage(originals[index])) available += 1;
    }
    if (available < minCharacterResponses) return null;
  }

  const keep = Math.max(1, Math.round(settings.keepMessages));
  let keptCharacters = 0;
  let earliestKept = -1;
  for (let index = originals.length - 1; index >= covered; index -= 1) {
    if (!isCharacterMessage(originals[index])) continue;
    keptCharacters += 1;
    if (keptCharacters >= keep) {
      earliestKept = index;
      break;
    }
  }
  if (earliestKept < 0) return null;

  let cutoff = earliestKept;
  for (let index = earliestKept - 1; index >= covered; index -= 1) {
    if (originals[index]?.is_user) {
      cutoff = index;
      break;
    }
  }

  while (cutoff > covered) {
    let last = cutoff - 1;
    while (last >= covered && originals[last]?.is_system) last -= 1;
    if (last < covered || !originals[last]?.is_user) break;
    let start = last;
    while (start > covered && (originals[start - 1]?.is_user || originals[start - 1]?.is_system)) start -= 1;
    cutoff = start;
  }
  if (cutoff <= covered) return null;

  const toSummarize = originals.slice(covered, cutoff);
  if (toSummarize.length === 0) return null;

  return { summary, originals, covered, cutoff, toSummarize };
}

function summaryInstruction(plan) {
  const rules = [
    '[Out of character request] Write a summary of this conversation for context compaction.',
    'Preserve character names, relationships, important facts, promises, plans, conflicts, emotional developments, the current scene, and unresolved threads.',
    'Write in past tense, third person, plain prose. Do not continue the story, do not invent events, do not address the reader, and do not mention that this is a summary.',
    plan.summary
      ? 'The earlier summary in the context already covers old events. Summarize only the events after it and do not repeat the earlier summary.'
      : 'Include the greeting and the opening scene.',
    'Output only the summary.'
  ];
  return rules.join(' ');
}

function makeSummaryMessage(plan, text, reasoning, promptContext, allMessages) {
  const snapshots = summarySnapshots(plan.summary, allMessages);
  const previousText = snapshots.length ? snapshots[snapshots.length - 1].text : '';
  const now = new Date().toISOString();
  const combined = previousText ? `${previousText}${SUMMARY_SEPARATOR}${text}` : text;
  const snapshot = {
    id: createSummaryId(),
    text: combined,
    coveredMessages: plan.cutoff,
    createdAt: now
  };
  const history = [...snapshots, snapshot];
  const previousExtra = isPlainObject(plan.summary?.extra) ? JSON.parse(JSON.stringify(plan.summary.extra)) : {};
  const info = isPlainObject(previousExtra.contextCompaction) ? { ...previousExtra.contextCompaction } : {};
  delete info.versions;
  delete info.latestId;
  delete info.sections;
  delete info.summarizedMessages;
  delete previousExtra.reasoning;
  delete previousExtra.reasoning_content;
  if (reasoning) previousExtra.reasoning = reasoning;

  return {
    name: SUMMARY_NAME,
    is_user: false,
    is_system: true,
    send_date: now,
    mes: combined,
    extra: {
      ...previousExtra,
      promptContext: JSON.parse(JSON.stringify(promptContext)),
      contextCompaction: {
        ...info,
        summary: true,
        id: snapshot.id,
        coveredMessages: plan.cutoff,
        history,
        updatedAt: now,
        keepMessages: settings.keepMessages
      }
    }
  };
}

function insertSummary(plan, summary) {
  const next = [...plan.originals];
  next.splice(plan.cutoff, 0, summary);
  return next;
}

function desiredSummaryIds(allMessages, summary, snapshots, context) {
  const mode = typeof context?.mode === 'string' ? context.mode : 'inspect';
  const latestIds = snapshots.map(item => item.id);
  if (mode === 'generation' || mode === 'summary' || mode === 'current') return latestIds;

  const targetMessage = context?.targetMessage || null;
  const targetIndex = Number.isInteger(context?.targetIndex) ? context.targetIndex : -1;
  if (mode === 'swipe') return storedSummaryIds(targetMessage);

  if (targetMessage?.is_user) {
    for (let index = targetIndex + 1; index < allMessages.length; index += 1) {
      const message = allMessages[index];
      if (!message || message.is_user || message.is_system || isSummary(message)) continue;
      return storedSummaryIds(message);
    }
    const summaryIndex = allMessages.indexOf(summary);
    return summaryIndex >= 0 && summaryIndex < targetIndex ? latestIds : [];
  }

  return storedSummaryIds(targetMessage);
}

function compactMessages(messages, context) {
  const allMessages = Array.isArray(context?.allMessages) ? context.allMessages : messages;
  const recordsUse = context?.mode === 'generation' || context?.mode === 'swipe';
  const summaryIndex = findSummaryIndex(allMessages);
  if (summaryIndex < 0) {
    if (recordsUse) pendingSummaryUse = null;
    return messages.filter(message => !isSummary(message));
  }

  const summary = allMessages[summaryIndex];
  const snapshots = summarySnapshots(summary, allMessages);
  if (snapshots.length === 0) {
    if (recordsUse) pendingSummaryUse = null;
    return messages.filter(message => !isSummary(message));
  }

  const desiredIds = desiredSummaryIds(allMessages, summary, snapshots, context || {});
  const originals = messages.filter(message => !isSummary(message));
  let snapshot = null;
  let snapshotIndex = -1;
  for (let index = desiredIds.length - 1; index >= 0; index -= 1) {
    const found = snapshots.findIndex(item => item.id === desiredIds[index]);
    if (found >= 0) {
      snapshot = snapshots[found];
      snapshotIndex = found;
      break;
    }
  }

  const covered = snapshot ? Math.max(0, Math.round(snapshot.coveredMessages)) : 0;
  const appliedIds = snapshot && originals.length > covered
    ? snapshots.slice(0, snapshotIndex + 1).map(item => item.id)
    : [];

  if (recordsUse) {
    pendingSummaryUse = {
      summaryIds: appliedIds,
      mode: context.mode,
      targetIndex: Number.isInteger(context.targetIndex) ? context.targetIndex : null,
      chatName: typeof context.chat?.name === 'string' ? context.chat.name : null,
      characterId: typeof context.chat?.characterId === 'string' ? context.chat.characterId : null,
      at: Date.now()
    };
  }

  if (!snapshot || appliedIds.length === 0) return originals;

  const preparedExtra = {
    ...(isPlainObject(summary.extra) ? summary.extra : {}),
    contextCompaction: { summary: true }
  };
  delete preparedExtra.reasoning;
  delete preparedExtra.reasoning_content;

  const prepared = {
    name: SUMMARY_NAME,
    is_user: false,
    is_system: false,
    send_date: summary.send_date,
    mes: `${CONTEXT_NOTE}\n\n${snapshot.text}`,
    extra: preparedExtra
  };

  return [prepared, ...originals.slice(covered)];
}

function takePendingSummaryUse(payload) {
  if (!pendingSummaryUse) return undefined;
  const mode = payload?.swipe ? 'swipe' : 'generation';
  const chat = payload?.chat;
  if (pendingSummaryUse.mode !== mode) return undefined;
  if (chat && pendingSummaryUse.characterId && pendingSummaryUse.characterId !== chat.characterId) return undefined;
  if (chat && pendingSummaryUse.chatName && pendingSummaryUse.chatName !== 'New chat' && pendingSummaryUse.chatName !== chat.name) return undefined;
  if (mode === 'swipe' && pendingSummaryUse.targetIndex !== payload.targetIndex) return undefined;
  const use = pendingSummaryUse;
  pendingSummaryUse = null;
  return use;
}

function fallbackSummaryIds(messages, targetIndex, swipe) {
  const summaryIndex = findSummaryIndex(messages);
  if (summaryIndex < 0 || summaryIndex >= targetIndex) return [];
  if (swipe) return [];
  const summary = messages[summaryIndex];
  return summarySnapshots(summary, messages).map(item => item.id);
}

async function annotateGeneratedMessage(api, payload) {
  const targetIndex = Number.isInteger(payload?.targetIndex) ? payload.targetIndex : -1;
  if (targetIndex < 0) return;

  const messages = api.messages.get();
  const target = messages[targetIndex];
  if (!target || target.is_user || target.is_system) return;

  const pending = takePendingSummaryUse(payload);
  if (!pending && payload?.swipe === true) return;
  const ids = (pending ? pending.summaryIds || [] : fallbackSummaryIds(messages, targetIndex, false))
    .filter(id => typeof id === 'string' && id);
  const swipeId = Number.isInteger(target.swipe_id) ? target.swipe_id : 0;
  const hasSwipeInfo = Array.isArray(target.swipe_info);
  const swipeInfo = hasSwipeInfo
    ? target.swipe_info.map(item => {
        const entry = isPlainObject(item) ? { ...item } : {};
        entry.extra = isPlainObject(entry.extra) ? { ...entry.extra } : {};
        return entry;
      })
    : [];

  const sameIds = (left, right) => (
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  );

  const setSwipeIds = (index, values) => {
    if (!hasSwipeInfo || !Number.isInteger(index) || index < 0) return false;
    while (swipeInfo.length <= index) swipeInfo.push({ extra: {} });
    const entry = swipeInfo[index];
    if (!isPlainObject(entry.extra)) entry.extra = {};
    const entryInfo = isPlainObject(entry.extra.contextCompaction) ? { ...entry.extra.contextCompaction } : {};
    const current = readSummaryIds(entryInfo);
    const hadLegacy = typeof entryInfo.summaryId === 'string' ||
      (entryInfo.summaryIds !== undefined && !Array.isArray(entryInfo.summaryIds));
    if (sameIds(current, values) && !hadLegacy) return false;
    delete entryInfo.summaryId;
    if (values.length > 0) entryInfo.summaryIds = [...values];
    else delete entryInfo.summaryIds;
    if (Object.keys(entryInfo).length > 0) entry.extra.contextCompaction = entryInfo;
    else delete entry.extra.contextCompaction;
    return true;
  };

  const extra = isPlainObject(target.extra) ? { ...target.extra } : {};
  const info = isPlainObject(extra.contextCompaction) ? { ...extra.contextCompaction } : {};
  let changed = false;

  if (isPlainObject(info.summaryIds)) {
    for (const [key, value] of Object.entries(info.summaryIds)) {
      const index = Number(key);
      if (!Number.isInteger(index)) continue;
      if (typeof value !== 'string' || !value) continue;
      if (setSwipeIds(index, [value])) changed = true;
    }
    delete info.summaryIds;
    changed = true;
  }

  const currentTop = readSummaryIds(info);
  const topLegacy = typeof info.summaryId === 'string' ||
    (info.summaryIds !== undefined && !Array.isArray(info.summaryIds));
  if (!sameIds(currentTop, ids) || topLegacy) {
    delete info.summaryId;
    if (ids.length > 0) info.summaryIds = [...ids];
    else delete info.summaryIds;
    changed = true;
  }
  if (setSwipeIds(swipeId, ids)) changed = true;
  if (!changed) return;

  if (Object.keys(info).length > 0) extra.contextCompaction = info;
  else delete extra.contextCompaction;

  const updated = { ...target, extra };
  if (hasSwipeInfo) updated.swipe_info = swipeInfo;
  const nextMessages = messages.map((message, index) => (index === targetIndex ? updated : message));
  await api.messages.replace(nextMessages, { source: 'context-compaction' });
}

async function generateCompaction(api, plan, messages, chat) {
  const lastMessage = plan.toSummarize[plan.toSummarize.length - 1];
  const lastIndex = messages.indexOf(lastMessage);
  if (lastIndex < 0) return;

  const summaryContext = await api.context.forMessage(lastIndex, {
    includeTarget: true,
    mode: 'summary'
  });
  const instruction = summaryInstruction(plan);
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
    userName: summaryContext.userName,
    characterName: summaryContext.characterName
  };

  controller = new AbortController();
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

    await api.messages.replace(insertSummary(plan, makeSummaryMessage(plan, text, reasoning, promptContext, messages)), {
      source: 'context-compaction',
      resetReasoning: true
    });
  } catch (error) {
    if (failure) throw failure;
    throw error;
  } finally {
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

async function handleGenerationFinished(api, payload) {
  if (running) return;
  running = true;
  api.activity.begin('context-compaction');
  try {
    await annotateGeneratedMessage(api, payload);
    if (settings.automatic) await maybeCompact(api);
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
  try {
    applySettings(await api.storage.get(extension.id));
  } catch (error) {
    console.error('Failed to load context compaction settings', error);
  }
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
            <header class="reasoning-header">
              <span>Reasoning</span>
            </header>
            <div class="reasoning-body compaction-reasoning">{{ streamState.reasoning }}</div>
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

  const SettingsPanel = {
    template: `
      <div class="compaction-settings">
        <label class="settings-option">
          <input type="checkbox" :checked="settings.automatic" aria-label="Enable context compaction" @change="setAutomatic">
          <span class="settings-option-text">
            <span class="settings-option-title">Automatic compaction</span>
            <span class="settings-option-description">After a reply, summarize older messages once the trigger is reached and move the summary into the chat.</span>
          </span>
        </label>

        <label class="settings-field">
          <span class="settings-field-head"><span>Trigger mode</span></span>
          <select :value="settings.triggerMode" aria-label="Trigger mode" @change="setMode">
            <option value="percent">Percentage of context window</option>
            <option value="tokens">Absolute token count</option>
            <option value="words">Absolute word count</option>
          </select>
        </label>

        <label v-if="settings.triggerMode === 'percent'" class="settings-field">
          <span class="settings-field-head">
            <span>Compact at</span>
            <span class="muted">{{ settings.percentThreshold }}%</span>
          </span>
          <input type="range" min="10" max="100" step="1" :value="settings.percentThreshold" aria-label="Context compaction percentage" @input="setPercent" @change="save">
        </label>

        <label v-else-if="settings.triggerMode === 'tokens'" class="settings-field">
          <span class="settings-field-head"><span>Compact at token count</span></span>
          <input type="number" min="1" step="100" :value="settings.tokenThreshold" aria-label="Context compaction token threshold" @change="setTokens">
          <small>Includes the system prompt, summary, and recent messages.</small>
        </label>

        <label v-else class="settings-field">
          <span class="settings-field-head"><span>Compact at word count</span></span>
          <input type="number" min="1" step="100" :value="settings.wordThreshold" aria-label="Context compaction word threshold" @change="setWords">
          <small>Counts words in the prompt that would be sent to the model.</small>
        </label>

        <label class="settings-field">
          <span class="settings-field-head"><span>Keep recent character messages</span></span>
          <input type="number" min="1" max="200" step="1" :value="settings.keepMessages" aria-label="Character messages kept outside the summary" @change="setKeep">
          <small>Latest character replies kept outside the summary, along with the user messages leading into them.</small>
        </label>

        <label class="settings-field">
          <span class="settings-field-head"><span>Minimum character replies before compacting</span></span>
          <input type="number" min="0" max="2000" step="1" :value="settings.minCharacterResponses" aria-label="Minimum character replies since the previous summary" @change="setMinCharacterResponses">
          <small>Do not create a new summary until this many character replies have appeared after the previous summary. Set to 0 to disable.</small>
        </label>

        <div class="settings-field compaction-window">
          <span class="settings-field-head">
            <span>Context window</span>
            <span class="muted">{{ windowStatus }}</span>
          </span>
          <small>Percentage mode uses the context length reported by the active model. Set an override when detection is not available.</small>
          <input type="number" min="0" step="512" :value="settings.contextWindowOverride" placeholder="Auto-detect" aria-label="Context window override" @change="setWindowOverride">
          <button type="button" class="secondary-button" :disabled="detectionState.status === 'loading'" @click="refreshWindow">{{ detectionState.status === 'loading' ? 'Detecting...' : 'Detect again' }}</button>
        </div>

        <p v-if="saveError" class="error">{{ saveError }}</p>
      </div>
    `,
    data() {
      return {
        saveError: ''
      };
    },
    computed: {
      settings() {
        return settings;
      },
      detectionState() {
        return detection;
      },
      windowStatus() {
        if (settings.contextWindowOverride > 0) return `Override: ${settings.contextWindowOverride}`;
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
      async save() {
        try {
          await persistSettings(api, extension);
          this.saveError = '';
        } catch (error) {
          this.saveError = error.message;
        }
      },
      async setAutomatic(event) {
        settings.automatic = event.target.checked;
        await this.save();
      },
      async setMode(event) {
        settings.triggerMode = MODES.includes(event.target.value) ? event.target.value : DEFAULTS.triggerMode;
        await this.save();
      },
      setPercent(event) {
        settings.percentThreshold = numberOr(event.target.value, DEFAULTS.percentThreshold, 1, 100);
      },
      async setTokens(event) {
        settings.tokenThreshold = numberOr(event.target.value, DEFAULTS.tokenThreshold, 1, 100000000);
        event.target.value = settings.tokenThreshold;
        await this.save();
      },
      async setWords(event) {
        settings.wordThreshold = numberOr(event.target.value, DEFAULTS.wordThreshold, 1, 100000000);
        event.target.value = settings.wordThreshold;
        await this.save();
      },
      async setKeep(event) {
        settings.keepMessages = Math.round(numberOr(event.target.value, DEFAULTS.keepMessages, 1, 200));
        event.target.value = settings.keepMessages;
        await this.save();
      },
      async setMinCharacterResponses(event) {
        settings.minCharacterResponses = Math.round(numberOr(event.target.value, DEFAULTS.minCharacterResponses, 0, 2000));
        event.target.value = settings.minCharacterResponses;
        await this.save();
      },
      async setWindowOverride(event) {
        settings.contextWindowOverride = Math.round(numberOr(event.target.value, 0, 0, 100000000));
        event.target.value = settings.contextWindowOverride || '';
        await this.save();
      },
      refreshWindow() {
        refreshDetection(api, true).catch(() => {});
      }
    }
  };

  const disposers = [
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
    api.prompt.registerTransform({
      id: 'context-compaction.prompt',
      order: 10,
      apply: compactMessages
    }),
    api.events.on('generationFinished', payload => {
      handleGenerationFinished(api, payload).catch(error => console.error('Context compaction check failed', error));
    }),
    api.events.on('chatClosed', () => {
      pendingSummaryUse = null;
      if (controller) controller.abort();
    }),
    api.events.on('chatOpened', () => {
      pendingSummaryUse = null;
      if (controller) controller.abort();
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
    if (controller) controller.abort();
  };
}
