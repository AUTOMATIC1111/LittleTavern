import { createTimeoutSignal, describeFetchError, upstreamErrorMessage } from '../../lib/net.js';

const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
const DEFAULT_TIMEOUT_SECONDS = 180;
const MAX_IMAGE_BYTES = 24 * 1024 * 1024;
const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
const ASPECT_RATIOS = [
  [1, 1],
  [16, 9],
  [9, 16],
  [4, 3],
  [3, 4],
  [3, 2],
  [2, 3],
  [4, 5],
  [5, 4],
  [1, 2],
  [2, 1],
  [1, 4],
  [4, 1],
  [1, 8],
  [8, 1],
  [9, 21],
  [21, 9]
];
const RESOLUTION_TIERS = [
  { limit: 512, value: '512' },
  { limit: 768, value: '768' },
  { limit: 1024, value: '1K' },
  { limit: 2048, value: '2K' },
  { limit: 4096, value: '4K' },
  { limit: Infinity, value: '8K' }
];

function rootUrl(config) {
  const raw = typeof config.baseUrl === 'string' && config.baseUrl.trim() ? config.baseUrl.trim() : DEFAULT_BASE_URL;
  return raw.replace(/\/+$/, '');
}

function aspectRatio(width, height) {
  const target = width / height;
  let result = '1:1';
  let best = Infinity;
  for (const [left, right] of ASPECT_RATIOS) {
    const distance = Math.abs(Math.log(target / (left / right)));
    if (distance < best) {
      best = distance;
      result = `${left}:${right}`;
    }
  }
  return result;
}

function resolution(width, height) {
  const longest = Math.max(width, height);
  const tier = RESOLUTION_TIERS.find(entry => longest <= entry.limit) ?? RESOLUTION_TIERS[RESOLUTION_TIERS.length - 1];
  return tier.value;
}

function mediaType(item) {
  const raw = typeof item.media_type === 'string' ? item.media_type.trim().toLowerCase() : '';
  if (!raw) return '';
  if (!ALLOWED_MIME.has(raw)) throw new Error(`OpenRouter returned an unsupported image type: ${raw}`);
  return raw;
}

async function downloadImage(url, signal, fetchImpl) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('OpenRouter returned an invalid image URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('OpenRouter returned an unsupported image URL');
  }

  const response = await fetchImpl(parsed.toString(), { signal });
  if (!response.ok) throw new Error(`Image download failed with HTTP ${response.status}`);
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) throw new Error('Generated image is too large');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0) throw new Error('OpenRouter returned an empty image');
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error('Generated image is too large');
  return buffer;
}

async function generate({ prompt, config, params, signal }, context = {}) {
  const fetchImpl = context.fetch ?? globalThis.fetch;
  const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
  if (!apiKey) throw new Error('OpenRouter API key is required');
  const model = typeof params.model === 'string' ? params.model.trim() : '';
  if (!model) throw new Error('OpenRouter image model is required');

  const timeoutSeconds = Number.isFinite(config.timeoutSeconds) ? config.timeoutSeconds : DEFAULT_TIMEOUT_SECONDS;
  const control = createTimeoutSignal(signal, timeoutSeconds * 1000);
  const body = {
    model,
    prompt,
    response_format: 'b64_json'
  };

  const width = Number(params.width);
  const height = Number(params.height);
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    body.aspect_ratio = aspectRatio(width, height);
    body.resolution = resolution(width, height);
  }
  if (Number.isInteger(params.seed)) body.seed = params.seed;
  const batchSize = Number(params.batchSize);
  if (Number.isInteger(batchSize) && batchSize > 1) body.n = Math.min(10, batchSize);
  if (typeof params.quality === 'string' && params.quality && params.quality !== 'auto') body.quality = params.quality;
  if (typeof params.outputFormat === 'string' && params.outputFormat && params.outputFormat !== 'auto') {
    body.output_format = params.outputFormat;
  }
  if (typeof params.background === 'string' && params.background && params.background !== 'auto') {
    body.background = params.background;
  }

  try {
    const response = await fetchImpl(`${rootUrl(config)}/images`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'LittleTavern/0.1.0',
        'X-Title': 'LittleTavern'
      },
      body: JSON.stringify(body),
      signal: control.signal,
      redirect: 'error'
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
    if (!data || typeof data !== 'object') throw new Error('OpenRouter returned invalid JSON');

    const list = Array.isArray(data.data) ? data.data : [];
    const images = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const mime = mediaType(item);
      if (typeof item.b64_json === 'string' && item.b64_json) {
        images.push({ base64: item.b64_json, mime });
      } else if (typeof item.url === 'string' && item.url) {
        const buffer = await downloadImage(item.url, control.signal, fetchImpl);
        images.push({ data: buffer, mime });
      }
    }
    if (images.length === 0) throw new Error('OpenRouter returned no images');

    const seed = Number.isInteger(params.seed) ? params.seed : null;
    return {
      images: images.map(image => ({ ...image, seed }))
    };
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(control.timedOut() ? 'OpenRouter image generation timed out' : 'Image generation was cancelled');
    }
    throw new Error(`OpenRouter image generation failed: ${describeFetchError(error)}`);
  } finally {
    control.cleanup();
  }
}

export default {
  id: 'openrouter',
  name: 'OpenRouter',
  description: 'One API for image models from OpenAI, Google, Black Forest Labs, ByteDance, and others.',
  configFields: [
    { name: 'apiKey', label: 'API key', type: 'password', default: '', group: 'Connection' },
    { name: 'baseUrl', label: 'Base URL', type: 'url', default: DEFAULT_BASE_URL, group: 'Connection' },
    { name: 'timeoutSeconds', label: 'Timeout', type: 'integer', default: DEFAULT_TIMEOUT_SECONDS, min: 5, max: 600, unit: 's', group: 'Connection' }
  ],
  parameters: [
    { name: 'model', label: 'Model', type: 'text', default: 'bytedance-seed/seedream-4.5', group: 'Model', description: 'Image model slug from the OpenRouter catalog.' },
    { name: 'width', label: 'Width', type: 'integer', default: 1024, min: 256, max: 8192, step: 64, unit: 'px', group: 'Image', description: 'Selects the aspect ratio and the nearest OpenRouter resolution tier.' },
    { name: 'height', label: 'Height', type: 'integer', default: 1024, min: 256, max: 8192, step: 64, unit: 'px', group: 'Image', description: 'Selects the aspect ratio and the nearest OpenRouter resolution tier.' },
    { name: 'batchSize', label: 'Batch size', type: 'integer', default: 1, min: 1, max: 10, group: 'Image' },
    { name: 'seed', label: 'Seed', type: 'integer', default: null, nullable: true, group: 'Image', description: 'Leave empty for a random seed.' },
    { name: 'quality', label: 'Quality', type: 'enum', default: 'auto', options: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'], group: 'Output', description: 'Model-dependent quality setting.' },
    { name: 'outputFormat', label: 'Output format', type: 'enum', default: 'auto', options: ['auto', 'png', 'jpeg', 'webp', 'gif'], group: 'Output', description: 'SVG output is not supported by the image store. Choose png when a model defaults to vector output.' },
    { name: 'background', label: 'Background', type: 'enum', default: 'auto', options: ['auto', 'transparent', 'opaque'], group: 'Output' }
  ],
  resolution: { width: 'width', height: 'height' },
  generate
};
