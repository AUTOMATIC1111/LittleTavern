const API = '/api/extensions/phonon-voice';
const LIBRARY = `${API}/library`;
const MODEL_REVISION = '8f7a37c94a4c58b04c8287300c53f11d2e208eae';
const MODEL_BASE = `https://huggingface.co/gradium/phonon-31m-en/resolve/${MODEL_REVISION}/`;

export const MODEL = {
  config: `${MODEL_BASE}config.json`,
  tokenizer: `${MODEL_BASE}tokenizer.json`,
  weights: { q8: `${MODEL_BASE}model.q8.gguf` },
  voices: { default: `${MODEL_BASE}default-voice.safetensors` },
  defaultVoice: 'default'
};

const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const POLL_MS = 500;

let libraryModule = null;
let libraryPromise = null;
let engine = null;
let enginePromise = null;

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error || `${response.status} ${response.statusText}`);
  }
  return data;
}

export async function libraryStatus() {
  return readJson(await fetch(LIBRARY));
}

export async function ensureLibrary(onProgress, options = {}) {
  let status = await libraryStatus();
  if (status.installed && options.force !== true) return status;

  status = await readJson(await fetch(`${LIBRARY}/install`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force: options.force === true })
  }));
  onProgress?.(status);
  const deadline = Date.now() + INSTALL_TIMEOUT_MS;
  let idle = 0;

  while (!status.installed) {
    if (status.error && !status.installing) throw new Error(status.error);
    if (status.installing) {
      idle = 0;
    } else {
      idle += 1;
      if (idle >= 4) throw new Error('Voice engine install did not start');
    }
    if (Date.now() > deadline) throw new Error('Voice engine install timed out');
    await delay(POLL_MS);
    status = await libraryStatus();
    onProgress?.(status);
  }

  return status;
}

export async function importLibrary() {
  if (libraryModule) return libraryModule;
  if (!libraryPromise) {
    libraryPromise = import(`${LIBRARY}/index.js`).then(module => {
      libraryModule = module;
      return module;
    }, error => {
      libraryPromise = null;
      throw error;
    });
  }
  return libraryPromise;
}

export function currentEngine() {
  return engine;
}

// Firefox compiles this engine's WebGPU shaders in about 80 seconds on every load, so auto stays on CPU there.
export function resolvedDevice(requested) {
  if (requested !== 'auto') return requested;
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent || '';
  return /firefox/i.test(agent) ? 'cpu' : 'auto';
}

export async function loadEngine(options = {}) {
  if (engine) return engine;
  if (enginePromise) return enginePromise;

  enginePromise = (async () => {
    await ensureLibrary(options.onInstallProgress);
    const library = await importLibrary();
    const value = await library.PhononTTS.load({
      lang: 'en',
      quant: 'q8',
      device: resolvedDevice(options.device || 'auto'),
      model: MODEL,
      onProgress: options.onProgress
    });
    engine = value;
    return value;
  })();

  enginePromise.then(() => {
    enginePromise = null;
  }, () => {
    enginePromise = null;
  });

  return enginePromise;
}

export function deviceInfo(value) {
  if (!value) return null;
  return {
    device: value.device,
    deviceReason: value.deviceReason,
    threads: value.threads,
    threadsReason: value.threadsReason,
    sampleRate: value.sampleRate
  };
}

export async function clearModelCache() {
  if (engine) {
    engine.dispose();
    engine = null;
  }
  const library = await importLibrary().catch(() => null);
  if (library?.clearCache) await library.clearCache();
}

export function disposeEngine() {
  if (!engine) return;
  engine.dispose();
  engine = null;
}
