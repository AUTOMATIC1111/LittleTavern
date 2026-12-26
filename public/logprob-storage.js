export const DEFAULT_LOGPROB_STORAGE_MODE = 'memory';
export const DEFAULT_LOGPROB_RECENT_MESSAGES = 20;
export const MIN_LOGPROB_RECENT_MESSAGES = 1;
export const MAX_LOGPROB_RECENT_MESSAGES = 100;

export const LOGPROB_STORAGE_OPTIONS = Object.freeze([
  {
    id: 'memory',
    label: 'Only recent, in memory',
    description: 'Keep logprobs for recent messages while the chat is open. Chat files do not store logprobs.'
  },
  {
    id: 'disk',
    label: 'Only recent, on disk',
    description: 'Save logprobs for recent messages in chat files and drop them from older messages.'
  },
  {
    id: 'all',
    label: 'All, in chat',
    description: 'Save logprobs for every message in chat files.'
  }
]);

function stripSegmentTokens(segment) {
  if (!segment || typeof segment !== 'object' || !Object.prototype.hasOwnProperty.call(segment, 'tokens')) return segment;
  const next = { ...segment };
  delete next.tokens;
  return next;
}

function stripRoundTokens(round) {
  if (!round || typeof round !== 'object' || !Array.isArray(round.segments)) return round;
  let changed = false;
  const segments = round.segments.map(segment => {
    const next = stripSegmentTokens(segment);
    if (next !== segment) changed = true;
    return next;
  });
  return changed ? { ...round, segments } : round;
}

function stripSwipeTokens(swipe) {
  if (!swipe || typeof swipe !== 'object' || !Array.isArray(swipe.rounds)) return swipe;
  let changed = false;
  const rounds = swipe.rounds.map(round => {
    const next = stripRoundTokens(round);
    if (next !== round) changed = true;
    return next;
  });
  return changed ? { ...swipe, rounds } : swipe;
}

export function stripMessageLogprobTokens(message) {
  if (!message || typeof message !== 'object' || !Array.isArray(message.swipes)) return message;
  let changed = false;
  const swipes = message.swipes.map(swipe => {
    const next = stripSwipeTokens(swipe);
    if (next !== swipe) changed = true;
    return next;
  });
  return changed ? { ...message, swipes } : message;
}

function stripAllLogprobTokens(messages) {
  let changed = false;
  const result = messages.map(message => {
    const next = stripMessageLogprobTokens(message);
    if (next !== message) changed = true;
    return next;
  });
  return changed ? result : messages;
}

export function clampLogprobRecentMessages(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_LOGPROB_RECENT_MESSAGES;
  return Math.min(MAX_LOGPROB_RECENT_MESSAGES, Math.max(MIN_LOGPROB_RECENT_MESSAGES, Math.round(number)));
}

export function normalizeLogprobStoragePolicy(value = {}) {
  const mode = LOGPROB_STORAGE_OPTIONS.some(option => option.id === value?.mode)
    ? value.mode
    : DEFAULT_LOGPROB_STORAGE_MODE;
  return {
    mode,
    recentMessages: clampLogprobRecentMessages(value?.recentMessages)
  };
}

const storagePolicyProviders = [];

export function registerLogprobStoragePolicy(provider) {
  if (typeof provider !== 'function') {
    throw new Error('Logprob storage policy provider must be a function');
  }
  storagePolicyProviders.push(provider);
  return () => {
    const index = storagePolicyProviders.lastIndexOf(provider);
    if (index !== -1) storagePolicyProviders.splice(index, 1);
  };
}

export function currentLogprobStoragePolicy() {
  for (let index = storagePolicyProviders.length - 1; index >= 0; index -= 1) {
    try {
      const value = storagePolicyProviders[index]();
      if (value && typeof value === 'object') return normalizeLogprobStoragePolicy(value);
    } catch (error) {
      console.error('Logprob storage policy provider failed', error);
    }
  }
  return normalizeLogprobStoragePolicy({ mode: 'all', recentMessages: DEFAULT_LOGPROB_RECENT_MESSAGES });
}

function trimLogprobTokensToRecent(messages, recentMessages) {
  if (!Array.isArray(messages)) return messages;
  const cutoff = messages.length - clampLogprobRecentMessages(recentMessages);
  if (cutoff <= 0) return messages;
  let changed = false;
  const result = messages.map((message, index) => {
    if (index >= cutoff) return message;
    const next = stripMessageLogprobTokens(message);
    if (next !== message) changed = true;
    return next;
  });
  return changed ? result : messages;
}

export function trimLogprobMemory(messages, policy) {
  const normalized = normalizeLogprobStoragePolicy(policy);
  if (normalized.mode === 'all') return messages;
  return trimLogprobTokensToRecent(messages, normalized.recentMessages);
}

export function projectLogprobStorage(messages, policy) {
  const normalized = normalizeLogprobStoragePolicy(policy);
  if (!Array.isArray(messages) || normalized.mode === 'all') return messages;
  if (normalized.mode === 'memory') return stripAllLogprobTokens(messages);
  return trimLogprobTokensToRecent(messages, normalized.recentMessages);
}
