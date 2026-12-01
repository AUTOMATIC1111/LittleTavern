const sources = new Map();

function createSource() {
  return {
    options: [],
    loading: false,
    loaded: false,
    error: '',
    updatedAt: 0,
    promise: null,
    listeners: new Set()
  };
}

function notify(source) {
  for (const listener of [...source.listeners]) listener(source);
}

export function getOptionSource(key) {
  let source = sources.get(key);
  if (!source) {
    source = createSource();
    sources.set(key, source);
  }
  return source;
}

export function subscribeOptionSource(key, listener) {
  const source = getOptionSource(key);
  source.listeners.add(listener);
  return () => {
    source.listeners.delete(listener);
    if (source.listeners.size === 0 && !source.loading && !source.loaded) sources.delete(key);
  };
}

export async function loadOptionSource(key, loader, { force = false } = {}) {
  const source = getOptionSource(key);
  if (source.loading) return source.promise;
  if (source.loaded && !force) return source.options;

  source.loading = true;
  source.error = '';
  notify(source);

  source.promise = (async () => {
    try {
      const result = await loader();
      source.options = Array.isArray(result)
        ? result
        : (Array.isArray(result?.options) ? result.options : []);
      source.loaded = true;
      source.updatedAt = Date.now();
      return source.options;
    } catch (error) {
      source.error = error?.message || String(error);
      throw error;
    } finally {
      source.loading = false;
      source.promise = null;
      notify(source);
    }
  })();

  return source.promise;
}

export function clearOptionSources() {
  sources.clear();
}
