const sessionStates = new WeakMap();
const NAVIGATION_SCOPE = { requireChat: false, allowArchived: true, allowConflict: true };
const WRITABLE_SCOPE = { writable: true };
const SCOPES = {
  navigation: NAVIGATION_SCOPE,
  open: { ...NAVIGATION_SCOPE, busyResult: false },
  generate: {},
  extension: { ...WRITABLE_SCOPE, allowExtensionBusy: true, flush: false, busy: 'throw' },
  extensionSwipe: { ...WRITABLE_SCOPE, allowArchived: true, busy: 'throw' },
  write: WRITABLE_SCOPE,
  writeThrow: { ...WRITABLE_SCOPE, busy: 'throw' },
  writeArchived: { ...WRITABLE_SCOPE, allowArchived: true },
  reloadConflict: { allowArchived: true, allowConflict: true, flush: false },
  overwriteConflict: { ...WRITABLE_SCOPE, allowConflict: true, flush: false }
};

function sessionState(app) {
  let state = sessionStates.get(app);
  if (!state) {
    state = { active: null, flushTail: Promise.resolve() };
    sessionStates.set(app, state);
  }
  return state;
}

function resolveOptions(options = {}) {
  const scope = options.scope ? SCOPES[options.scope] : null;
  if (!scope) return options;
  const resolved = { ...scope, ...options };
  delete resolved.scope;
  return resolved;
}

export function sessionReadinessError(app, rawOptions = {}) {
  const options = resolveOptions(rawOptions);
  if (options.requireChat !== false && (!app.selectedChat || !app.selectedCharacter)) {
    return { code: 'noChat', message: 'No chat is open' };
  }
  if (options.allowArchived !== true && app.selectedChat?.archived === true) {
    return { code: 'archived', message: 'Archived chat is read-only' };
  }
  if (options.allowConflict !== true && app.chatConflict) {
    return { code: 'conflict', message: 'Resolve the chat conflict first' };
  }
  if (options.allowBusy !== true) {
    if (app.isGenerating) {
      return {
        code: options.writable === true ? 'generatingWritable' : 'generating',
        message: options.writable === true ? 'Cannot change messages while generating' : 'Chat is busy'
      };
    }
    if (options.allowLoading !== true && app.chatLoading) {
      return { code: 'loading', message: 'Chat is busy' };
    }
    if (app.sendingMessage) {
      return { code: 'sending', message: 'Chat is busy' };
    }
    if (options.allowExtensionBusy !== true && app.extensionBusy) {
      return { code: 'extensionBusy', message: 'Another extension action is running' };
    }
  }
  return null;
}

function blockedResult(options, reason) {
  if (options.busy === 'throw') throw new Error(reason.message);
  return options.busyResult;
}

// Flushes wait before the lock is taken so flush handlers that call extension mutation APIs cannot deadlock against the core action.
function serializedFlush(app, state, options) {
  const previous = state.flushTail;
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  state.flushTail = previous.then(() => gate);
  return previous.then(async () => {
    try {
      if (state.active) return { locked: true };
      if (typeof options.beforeFlush === 'function') await options.beforeFlush();
      if (state.active) return { locked: true };
      await app.runExtensionFlushes();
      if (state.active) return { locked: true };
      const readiness = sessionReadinessError(app, options);
      if (readiness) return { blocked: readiness };
      const active = {};
      state.active = active;
      return { active };
    } finally {
      release();
    }
  });
}

export async function runExclusiveChatAction(app, rawOptions = {}, task) {
  if (typeof task !== 'function') throw new Error('Exclusive action task is required');
  const options = resolveOptions(rawOptions);
  const state = sessionState(app);
  const lockedReason = { code: 'locked', message: 'Another chat action is running' };
  if (state.active) return blockedResult(options, lockedReason);
  const initial = sessionReadinessError(app, options);
  if (initial) return blockedResult(options, initial);
  let active = null;
  if (options.flush !== false) {
    const acquired = await serializedFlush(app, state, options);
    if (acquired.locked) return blockedResult(options, lockedReason);
    if (acquired.blocked) return blockedResult(options, acquired.blocked);
    active = acquired.active;
  } else {
    const afterFlush = sessionReadinessError(app, options);
    if (afterFlush) return blockedResult(options, afterFlush);
    active = {};
    state.active = active;
  }
  try {
    return await task();
  } finally {
    if (state.active === active) state.active = null;
  }
}
