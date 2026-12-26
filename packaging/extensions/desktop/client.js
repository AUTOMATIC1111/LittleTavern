import { createResampledImageUrl } from './image-resample.js';

const TARGET_IMAGES = '.avatar:not(.avatar-croppable) img, .character-portrait img';
const RESIZE_DELAY_MS = 80;
// Dormant while Electron disables hardware acceleration; the browser's native scaling matches Chrome.
const RESAMPLING_ENABLED = false;
const CACHE_LIMIT = 32;
const MAX_TARGET_SIZE = 2048;

export function setup() {
  if (!RESAMPLING_ENABLED) return () => {};
  let stopped = false;
  const states = new WeakMap();
  const tracked = new Set();
  const cache = new Map();
  const urlRefs = new Map();
  const jobs = [];
  let running = false;

  function canResample() {
    return typeof window !== 'undefined'
      && typeof document !== 'undefined'
      && typeof fetch === 'function'
      && typeof createImageBitmap === 'function';
  }

  function startQueue() {
    if (running || stopped) return;
    running = true;
    void (async () => {
      try {
        while (jobs.length > 0 && !stopped) {
          await new Promise(resolve => setTimeout(resolve, 0));
          const job = jobs.shift();
          try {
            await job();
          } catch {
          }
        }
      } finally {
        running = false;
      }
    })();
  }

  function resampleKey(source, width, height) {
    return `${source}|${width}x${height}`;
  }

  function retainUrl(url) {
    if (!url) return;
    urlRefs.set(url, (urlRefs.get(url) || 0) + 1);
  }

  function releaseUrl(url) {
    if (!url) return;
    const count = (urlRefs.get(url) || 0) - 1;
    if (count > 0) {
      urlRefs.set(url, count);
      return;
    }
    if (urlRefs.delete(url)) URL.revokeObjectURL(url);
  }

  function trimCache(keepKey) {
    while (cache.size > CACHE_LIMIT) {
      let oldestKey = null;
      for (const key of cache.keys()) {
        if (key === keepKey) continue;
        oldestKey = key;
        break;
      }
      if (oldestKey === null) break;
      const entry = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (entry?.url) releaseUrl(entry.url);
    }
  }

  function cachedResample(source, targetWidth, targetHeight) {
    const key = resampleKey(source, targetWidth, targetHeight);
    let entry = cache.get(key);
    if (entry) {
      cache.delete(key);
      cache.set(key, entry);
      return entry.promise;
    }
    entry = { promise: null, url: '' };
    cache.set(key, entry);
    entry.promise = createResampledImageUrl(source, targetWidth, targetHeight)
      .catch(() => null)
      .then(result => {
        if (!result?.url) {
          if (cache.get(key) === entry) cache.delete(key);
          return null;
        }
        if (cache.get(key) !== entry) {
          URL.revokeObjectURL(result.url);
          return null;
        }
        entry.url = result.url;
        retainUrl(result.url);
        trimCache(key);
        return result;
      });
    trimCache(key);
    return entry.promise;
  }

  function applyResult(img, state, source, targetKey, result) {
    if (state.pendingKey === targetKey) state.pendingKey = '';
    if (stopped || !img.isConnected) return;
    if (state.source !== source || state.targetKey !== targetKey) return;
    const previous = state.applied;
    if (result?.url) {
      retainUrl(result.url);
      state.applied = result.url;
      if (result.sourceWidth > 0 && result.sourceHeight > 0) {
        state.sourceWidth = result.sourceWidth;
        state.sourceHeight = result.sourceHeight;
      }
      img.setAttribute('data-image-source-width', String(state.sourceWidth || img.naturalWidth || 0));
      img.setAttribute('data-image-source-height', String(state.sourceHeight || img.naturalHeight || 0));
      if (img.getAttribute('src') !== result.url) img.setAttribute('src', result.url);
      if (previous && previous !== result.url) releaseUrl(previous);
      return;
    }
    state.applied = source;
    img.removeAttribute('data-image-source-width');
    img.removeAttribute('data-image-source-height');
    if (img.getAttribute('src') !== source) img.setAttribute('src', source);
    if (previous && previous !== source) releaseUrl(previous);
  }

  function queueResample(img, state, source, targetKey, targetWidth, targetHeight) {
    state.pendingKey = targetKey;
    jobs.push(async () => {
      if (stopped || state.pendingKey !== targetKey) return;
      const result = await cachedResample(source, targetWidth, targetHeight);
      applyResult(img, state, source, targetKey, result);
    });
    startQueue();
  }

  function processImage(img) {
    if (stopped || !img || !img.isConnected || !canResample()) return;
    const state = states.get(img);
    if (!state) return;
    const currentSrc = img.getAttribute('src') || '';
    if (!currentSrc) return;
    if (!urlRefs.has(currentSrc)) {
      if (currentSrc !== state.source) {
        const previous = state.applied;
        state.source = currentSrc;
        state.sourceWidth = 0;
        state.sourceHeight = 0;
        state.targetKey = '';
        state.applied = null;
        state.pendingKey = '';
        if (previous && previous !== currentSrc) releaseUrl(previous);
        img.setAttribute('data-image-source', currentSrc);
        img.removeAttribute('data-image-source-width');
        img.removeAttribute('data-image-source-height');
      } else if (state.applied && state.applied !== currentSrc) {
        const previous = state.applied;
        state.applied = null;
        releaseUrl(previous);
      }
    }
    if (!state.source) return;
    const rect = img.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    if (!state.sourceWidth && img.naturalWidth > 0 && img.naturalHeight > 0) {
      state.sourceWidth = img.naturalWidth;
      state.sourceHeight = img.naturalHeight;
    }
    if (!state.sourceWidth || !state.sourceHeight) return;
    const ratio = Math.max(1, Number(window.devicePixelRatio) || 1);
    const cover = Math.max(rect.width / state.sourceWidth, rect.height / state.sourceHeight);
    const rawWidth = state.sourceWidth * cover * ratio;
    const rawHeight = state.sourceHeight * cover * ratio;
    const clampScale = Math.min(1, MAX_TARGET_SIZE / Math.max(rawWidth, rawHeight));
    const targetWidth = Math.max(1, Math.round(rawWidth * clampScale));
    const targetHeight = Math.max(1, Math.round(rawHeight * clampScale));
    if (
      targetWidth >= state.sourceWidth && targetHeight >= state.sourceHeight
      && state.source === currentSrc && !state.applied
    ) {
      state.targetKey = resampleKey(state.source, targetWidth, targetHeight);
      state.applied = currentSrc;
      return;
    }
    const targetKey = resampleKey(state.source, targetWidth, targetHeight);
    if (state.targetKey === targetKey && (state.applied === currentSrc || state.pendingKey === targetKey)) return;
    state.targetKey = targetKey;
    queueResample(img, state, state.source, targetKey, targetWidth, targetHeight);
  }

  function releaseImage(img) {
    const state = states.get(img);
    if (!state) return;
    clearTimeout(state.timer);
    img.removeEventListener?.('load', state.onLoad);
    resizeObserver?.unobserve(img);
    tracked.delete(img);
    states.delete(img);
    if (state.applied && state.applied !== state.source) {
      if (img.getAttribute('src') === state.applied) img.setAttribute('src', state.source);
      releaseUrl(state.applied);
    }
    img.removeAttribute('data-image-source');
    img.removeAttribute('data-image-source-width');
    img.removeAttribute('data-image-source-height');
  }

  function schedule(img, delay = 0) {
    if (stopped || !img || img.nodeType !== 1) return;
    let state = states.get(img);
    if (!state) {
      state = {
        source: '',
        sourceWidth: 0,
        sourceHeight: 0,
        targetKey: '',
        applied: null,
        pendingKey: '',
        timer: 0,
        onLoad: null
      };
      state.onLoad = () => {
        if (!stopped) schedule(img, 0);
      };
      states.set(img, state);
      tracked.add(img);
      img.addEventListener?.('load', state.onLoad);
      resizeObserver?.observe(img);
    }
    if (delay > 0) {
      clearTimeout(state.timer);
      state.timer = setTimeout(() => {
        state.timer = 0;
        processImage(img);
      }, delay);
      return;
    }
    clearTimeout(state.timer);
    state.timer = 0;
    processImage(img);
  }

  function scanNode(node) {
    if (!node) return;
    if (node.nodeType === 1 && node.matches?.(TARGET_IMAGES)) schedule(node, 0);
    if (node.querySelectorAll) {
      for (const img of node.querySelectorAll(TARGET_IMAGES)) schedule(img, 0);
    }
  }

  function untrackNode(node) {
    if (!node) return;
    if (node.nodeType === 1 && node.matches?.(TARGET_IMAGES)) releaseImage(node);
    if (node.querySelectorAll) {
      for (const img of node.querySelectorAll(TARGET_IMAGES)) releaseImage(img);
    }
  }

  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(entries => {
        for (const entry of entries) schedule(entry.target, RESIZE_DELAY_MS);
      })
    : null;

  const mutationObserver = typeof MutationObserver === 'function'
    ? new MutationObserver(records => {
        for (const record of records) {
          if (record.type === 'attributes') {
            if (record.target.nodeType === 1 && record.target.matches?.(TARGET_IMAGES)) schedule(record.target, 0);
            continue;
          }
          for (const added of record.addedNodes) scanNode(added);
          for (const removed of record.removedNodes) untrackNode(removed);
        }
      })
    : null;

  if (mutationObserver && typeof document !== 'undefined') {
    scanNode(document);
    mutationObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src']
    });
  }

  return () => {
    stopped = true;
    mutationObserver?.disconnect();
    resizeObserver?.disconnect();
    jobs.length = 0;
    for (const img of [...tracked]) releaseImage(img);
    for (const entry of cache.values()) {
      if (entry.url) releaseUrl(entry.url);
    }
    cache.clear();
    for (const url of [...urlRefs.keys()]) {
      urlRefs.delete(url);
      URL.revokeObjectURL(url);
    }
  };
}
