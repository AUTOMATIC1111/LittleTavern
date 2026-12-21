const extensionStates = new Map();
const hiddenMessageChecks = new Set();

function stringList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(item => typeof item === 'string' && item))];
}

export function registerExtensionState(id, options = {}) {
  if (typeof id !== 'string' || !id) throw new Error('Extension state id is required');
  if (extensionStates.has(id)) throw new Error(`Duplicate extension state: ${id}`);
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Extension state options must be an object');
  }
  const entry = {
    id,
    dropOnTruncate: options.dropOnTruncate === true,
    resetOnContinue: options.resetOnContinue === true,
    executionNames: new Set(stringList(options.executionNames))
  };
  extensionStates.set(id, entry);
  return () => {
    if (extensionStates.get(id) === entry) extensionStates.delete(id);
  };
}

export function registerHiddenMessageCheck(check) {
  if (typeof check !== 'function') throw new Error('Hidden message check must be a function');
  hiddenMessageChecks.add(check);
  return () => {
    hiddenMessageChecks.delete(check);
  };
}

export function messageIsHidden(message) {
  if (!message || typeof message !== 'object') return false;
  for (const check of hiddenMessageChecks) {
    try {
      if (check(message) === true) return true;
    } catch {}
  }
  return false;
}

export function clearExtensionState(extensions, options = {}) {
  if (!extensions || typeof extensions !== 'object') return;
  for (const entry of extensionStates.values()) {
    if (!entry.resetOnContinue && !(options.droppedAnything === true && entry.dropOnTruncate)) continue;
    delete extensions[entry.id];
  }
}

export function extensionStateKeysForExecution(name) {
  if (typeof name !== 'string' || !name) return [];
  const keys = [];
  for (const entry of extensionStates.values()) {
    if (entry.executionNames.has(name)) keys.push(entry.id);
  }
  return keys;
}

export function clearExtensionStateRegistry() {
  extensionStates.clear();
  hiddenMessageChecks.clear();
}
