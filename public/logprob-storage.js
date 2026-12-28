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

function cloneTokenEntries(tokens) {
  return tokens.map(entry => {
    if (!entry || typeof entry !== 'object') return entry;
    const clone = { token: entry.token };
    if (entry.logprob !== undefined) clone.logprob = entry.logprob;
    if (Array.isArray(entry.alternatives)) {
      clone.alternatives = entry.alternatives.map(alternative => {
        const next = { token: alternative?.token };
        if (alternative?.logprob !== undefined) next.logprob = alternative.logprob;
        return next;
      });
    }
    return clone;
  });
}

export function collectLogprobTokenSnapshot(messages) {
  if (!Array.isArray(messages)) return [];
  const snapshot = [];
  for (const message of messages) {
    if (!message || typeof message.id !== 'string' || !Array.isArray(message.swipes)) continue;
    for (const swipe of message.swipes) {
      if (!swipe || typeof swipe.id !== 'string' || !Array.isArray(swipe.rounds)) continue;
      swipe.rounds.forEach((round, roundIndex) => {
        if (!round || !Array.isArray(round.segments)) return;
        for (const segment of round.segments) {
          if (!segment || typeof segment.id !== 'string' || !Array.isArray(segment.tokens) || segment.tokens.length === 0) continue;
          snapshot.push({
            messageId: message.id,
            swipeId: swipe.id,
            roundIndex,
            segmentId: segment.id,
            tokens: cloneTokenEntries(segment.tokens)
          });
        }
      });
    }
  }
  return snapshot;
}

export function applyLogprobTokenSnapshot(messages, snapshot) {
  if (!Array.isArray(messages) || !Array.isArray(snapshot) || snapshot.length === 0) return messages;
  const byKey = new Map();
  for (const entry of snapshot) {
    if (!entry || typeof entry !== 'object' || !Array.isArray(entry.tokens) || entry.tokens.length === 0) continue;
    byKey.set(JSON.stringify([entry.messageId, entry.swipeId, entry.roundIndex, entry.segmentId]), entry.tokens);
  }
  if (byKey.size === 0) return messages;
  let changed = false;
  const result = messages.map(message => {
    if (!message || !Array.isArray(message.swipes)) return message;
    let messageChanged = false;
    const swipes = message.swipes.map(swipe => {
      if (!swipe || !Array.isArray(swipe.rounds)) return swipe;
      let swipeChanged = false;
      const rounds = swipe.rounds.map((round, roundIndex) => {
        if (!round || !Array.isArray(round.segments)) return round;
        let roundChanged = false;
        const segments = round.segments.map(segment => {
          if (!segment || (Array.isArray(segment.tokens) && segment.tokens.length > 0)) return segment;
          const tokens = byKey.get(JSON.stringify([message.id, swipe.id, roundIndex, segment.id]));
          if (!tokens) return segment;
          roundChanged = true;
          return { ...segment, tokens: cloneTokenEntries(tokens) };
        });
        if (!roundChanged) return round;
        swipeChanged = true;
        return { ...round, segments };
      });
      if (!swipeChanged) return swipe;
      messageChanged = true;
      return { ...swipe, rounds };
    });
    if (!messageChanged) return message;
    changed = true;
    return { ...message, swipes };
  });
  return changed ? result : messages;
}
