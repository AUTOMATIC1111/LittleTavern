import { describeFetchError, upstreamErrorMessage } from '../../lib/net.js';

const DEFAULT_TIMEOUT_MS = 300000;

function rootUrl(baseUrl) {
  const url = new URL(baseUrl);
  url.pathname = url.pathname.replace(/\/+$/, '');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

function authHeader(config) {
  const username = typeof config.username === 'string' ? config.username : '';
  const password = typeof config.password === 'string' ? config.password : '';
  if (!username && !password) return '';
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

function requestHeaders(config) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
  const authorization = authHeader(config);
  if (authorization) headers.Authorization = authorization;
  return headers;
}

function createControl(signal, timeoutMs) {
  const controller = new AbortController();
  let timer = null;

  const abort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', abort, { once: true });
  }
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(abort, timeoutMs);
  }

  return {
    signal: controller.signal,
    cleanup() {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', abort);
    }
  };
}

function parseInfo(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function decodeImage(value) {
  if (typeof value !== 'string' || !value) return null;
  const encoded = value.startsWith('data:') && value.includes(',')
    ? value.slice(value.indexOf(',') + 1)
    : value;
  return Buffer.from(encoded, 'base64');
}

function detectMime(buffer) {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer.length >= 6 && buffer.subarray(0, 3).toString('ascii') === 'GIF') {
    return 'image/gif';
  }
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  return 'image/png';
}

async function interrupt(baseUrl, config, fetchImpl) {
  try {
    await fetchImpl(`${baseUrl}/sdapi/v1/interrupt`, {
      method: 'POST',
      headers: requestHeaders(config)
    });
  } catch {}
}

async function generate({ prompt, config, params, signal }, context = {}) {
  const fetchImpl = context.fetch ?? globalThis.fetch;
  const baseUrl = rootUrl(config.baseUrl);
  const timeoutMs = Number.isFinite(config.timeoutMs) ? config.timeoutMs : DEFAULT_TIMEOUT_MS;
  const control = createControl(signal, timeoutMs);
  const onAbort = () => {
    interrupt(baseUrl, config, fetchImpl);
  };
  control.signal.addEventListener('abort', onAbort, { once: true });

  const body = {
    prompt,
    negative_prompt: typeof params.negativePrompt === 'string' ? params.negativePrompt : '',
    width: params.width,
    height: params.height,
    steps: params.steps,
    cfg_scale: params.cfgScale,
    sampler_name: params.sampler,
    seed: Number.isInteger(params.seed) ? params.seed : -1,
    batch_size: params.batchSize,
    n_iter: 1,
    send_images: true,
    save_images: false
  };
  if (typeof params.scheduler === 'string' && params.scheduler.trim()) {
    body.scheduler = params.scheduler.trim();
  }
  if (typeof params.model === 'string' && params.model.trim()) {
    body.override_settings = { sd_model_checkpoint: params.model.trim() };
  }

  try {
    const response = await fetchImpl(`${baseUrl}/sdapi/v1/txt2img`, {
      method: 'POST',
      headers: requestHeaders(config),
      body: JSON.stringify(body),
      signal: control.signal
    });
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!response.ok) {
      const detail = upstreamErrorMessage(data) || text.trim() || `HTTP ${response.status}`;
      throw new Error(detail);
    }

    const list = Array.isArray(data?.images) ? data.images : [];
    if (list.length === 0) throw new Error('The image server returned no images');
    const info = parseInfo(data?.info);
    const width = Number.isInteger(info?.width) ? info.width : params.width;
    const height = Number.isInteger(info?.height) ? info.height : params.height;
    const seeds = Array.isArray(info?.all_seeds) ? info.all_seeds : [];
    const defaultSeed = Number.isFinite(info?.seed) ? info.seed : (Number.isInteger(params.seed) ? params.seed : null);

    const images = [];
    for (let index = 0; index < list.length; index += 1) {
      const buffer = decodeImage(list[index]);
      if (!buffer || buffer.length === 0) throw new Error('The image server returned an invalid image');
      images.push({
        data: buffer,
        mime: detectMime(buffer),
        width,
        height,
        seed: Number.isFinite(seeds[index]) ? seeds[index] : defaultSeed,
        info: info ?? {}
      });
    }
    return { images };
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('Image generation was cancelled');
    throw new Error(`AUTOMATIC1111 request failed: ${describeFetchError(error)}`);
  } finally {
    control.signal.removeEventListener('abort', onAbort);
    control.cleanup();
  }
}

export default {
  id: 'a1111',
  name: 'AUTOMATIC1111',
  description: 'Stable Diffusion WebUI with the built-in API enabled.',
  configFields: [
    { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'http://127.0.0.1:7860', group: 'Connection' },
    { name: 'username', label: 'Username', type: 'text', default: '', group: 'Connection' },
    { name: 'password', label: 'Password', type: 'password', default: '', group: 'Connection' },
    { name: 'timeoutMs', label: 'Timeout (ms)', type: 'integer', default: DEFAULT_TIMEOUT_MS, min: 1000, max: 600000, group: 'Connection' }
  ],
  parameters: [
    { name: 'model', label: 'Model', type: 'text', default: '', group: 'Generation', description: 'Checkpoint title. Leave empty to use the active model.' },
    { name: 'negativePrompt', label: 'Negative prompt', type: 'textarea', default: '', group: 'Generation' },
    { name: 'width', label: 'Width', type: 'integer', default: 832, min: 64, max: 4096, step: 8, group: 'Image' },
    { name: 'height', label: 'Height', type: 'integer', default: 1216, min: 64, max: 4096, step: 8, group: 'Image' },
    { name: 'batchSize', label: 'Batch size', type: 'integer', default: 1, min: 1, max: 8, group: 'Image' },
    { name: 'seed', label: 'Seed', type: 'integer', default: null, nullable: true, group: 'Image', description: 'Leave empty for a random seed.' },
    { name: 'steps', label: 'Steps', type: 'integer', default: 25, min: 1, max: 150, group: 'Sampling' },
    { name: 'cfgScale', label: 'CFG scale', type: 'number', default: 7, min: 1, max: 30, step: 0.5, group: 'Sampling' },
    { name: 'sampler', label: 'Sampler', type: 'text', default: 'Euler a', group: 'Sampling' },
    { name: 'scheduler', label: 'Scheduler', type: 'text', default: '', group: 'Sampling', description: 'Optional scheduler name.' }
  ],
  generate
};
