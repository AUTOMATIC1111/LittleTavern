import { describeFetchError } from './net.js';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function authHeaders(apiKey) {
  const headers = { Accept: 'application/json' };
  if (typeof apiKey === 'string' && apiKey.length > 0) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

export async function fetchJson(fetchImpl, url, options = {}) {
  let response;
  try {
    response = await fetchImpl(url, options);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new Error(describeFetchError(error));
  }

  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).trim().slice(0, 500);
    } catch {}
    throw new Error(`Server returned ${response.status}${detail ? `: ${detail}` : ''}`);
  }

  try {
    return await response.json();
  } catch {
    throw new Error('Server returned invalid JSON');
  }
}

export async function fetchOpenAiModels({ baseUrl, apiKey, fetchImpl, signal }) {
  const endpoint = `${String(baseUrl).replace(/\/+$/, '')}/models`;
  const data = await fetchJson(fetchImpl, endpoint, {
    method: 'GET',
    headers: authHeaders(apiKey),
    signal
  });
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data?.models)) return data.models;
  return [];
}

function addUnique(list, value) {
  if (typeof value === 'string' && value && !list.includes(value)) list.push(value);
}

export function normalizeOpenAiModel(item) {
  if (!isPlainObject(item)) return null;

  const id = typeof item.id === 'string'
    ? item.id
    : (typeof item.model === 'string' ? item.model : (typeof item.name === 'string' ? item.name : ''));
  if (!id.trim()) return null;

  const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id;
  const capabilities = [];
  if (Array.isArray(item.capabilities)) {
    for (const capability of item.capabilities) addUnique(capabilities, capability);
  }

  const architecture = isPlainObject(item.architecture) ? item.architecture : {};
  const inputModalities = Array.isArray(architecture.input_modalities) ? architecture.input_modalities : [];
  const outputModalities = Array.isArray(architecture.output_modalities) ? architecture.output_modalities : [];
  for (const modality of inputModalities) {
    if (modality === 'image') addUnique(capabilities, 'vision');
    else if (modality === 'video') addUnique(capabilities, 'video');
    else if (modality === 'audio') addUnique(capabilities, 'audio');
  }
  if (outputModalities.includes('text')) addUnique(capabilities, 'completion');

  const parameters = {};
  if (typeof item.owned_by === 'string' && item.owned_by) parameters.ownedBy = item.owned_by;
  if (typeof item.details?.parameter_size === 'string' && item.details.parameter_size) {
    parameters.parameterSize = item.details.parameter_size;
  }
  if (typeof item.details?.quantization_level === 'string' && item.details.quantization_level) {
    parameters.quantization = item.details.quantization_level;
  }
  const meta = isPlainObject(item.meta) ? item.meta : {};
  if (Number.isFinite(meta.n_ctx)) parameters.contextLength = meta.n_ctx;
  if (Number.isFinite(meta.n_params)) parameters.parameterCount = meta.n_params;
  if (Number.isFinite(meta.n_embd)) parameters.embeddingSize = meta.n_embd;
  if (typeof meta.ftype === 'string' && meta.ftype) parameters.quantization = meta.ftype;
  if (Number.isFinite(meta.size)) parameters.sizeBytes = meta.size;

  return { id, name, capabilities, parameters };
}
