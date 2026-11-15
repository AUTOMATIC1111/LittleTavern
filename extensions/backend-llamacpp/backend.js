import { fetchJson, fetchOpenAiModels, normalizeOpenAiModel } from '../../lib/model-catalog.js';

function serverRoot(baseUrl) {
  const url = new URL(baseUrl);
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

function addUnique(list, value) {
  if (typeof value === 'string' && value && !list.includes(value)) list.push(value);
}

async function listModels({ config, fetchImpl, signal }) {
  const items = await fetchOpenAiModels({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    fetchImpl,
    signal
  });
  const models = items.map(normalizeOpenAiModel).filter(Boolean);

  let props = null;
  try {
    props = await fetchJson(fetchImpl, `${serverRoot(config.baseUrl)}/props`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
  }

  if (props && typeof props === 'object') {
    const modalities = props.modalities && typeof props.modalities === 'object' ? props.modalities : {};
    const extraCapabilities = [];
    if (modalities.vision) addUnique(extraCapabilities, 'vision');
    if (modalities.video) addUnique(extraCapabilities, 'video');
    if (modalities.audio) addUnique(extraCapabilities, 'audio');

    const extraParameters = {};
    if (typeof props.model_alias === 'string' && props.model_alias) extraParameters.modelAlias = props.model_alias;
    if (typeof props.model_ftype === 'string' && props.model_ftype) extraParameters.quantization = props.model_ftype;
    const nCtx = props.default_generation_settings?.n_ctx ?? props.n_ctx;
    if (Number.isFinite(nCtx)) extraParameters.contextLength = nCtx;

    if (models.length === 0 && typeof props.model_alias === 'string' && props.model_alias) {
      models.push({
        id: props.model_alias,
        name: props.model_alias,
        capabilities: ['completion', ...extraCapabilities],
        parameters: extraParameters
      });
    }

    for (const model of models) {
      for (const capability of extraCapabilities) addUnique(model.capabilities, capability);
      model.parameters = { ...model.parameters, ...extraParameters };
      if (typeof props.model_alias === 'string' && props.model_alias) model.name = props.model_alias;
    }
  }

  return models;
}

async function postJson(fetchImpl, url, body, signal) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify(body),
    signal
  });

  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).trim().slice(0, 500);
    } catch {}
    throw new Error(`llama.cpp returned ${response.status}${detail ? `: ${detail}` : ''}`);
  }

  try {
    return await response.json();
  } catch {
    throw new Error('llama.cpp returned invalid JSON');
  }
}

export default {
  id: 'llamacpp',
  name: 'llama.cpp',
  description: 'llama.cpp server over its OpenAI-compatible API.',
  reasoningField: 'reasoning_content',
  defaultBaseUrl: 'http://localhost:8080/v1',
  baseUrlPlaceholder: 'http://localhost:8080/v1',
  supportsTokenCounting: true,
  supportsModelListing: true,
  listModels,

  async countTokens({ config, text, messages, addSpecial, fetchImpl, signal }) {
    const root = serverRoot(config.baseUrl);
    let content = text;
    let special = addSpecial;

    if (Array.isArray(messages)) {
      const template = await postJson(fetchImpl, `${root}/apply-template`, { messages }, signal);
      if (typeof template.prompt !== 'string') {
        throw new Error('llama.cpp returned no prompt for the messages');
      }
      content = template.prompt;
      if (special === undefined) special = true;
    } else if (special === undefined) {
      special = false;
    }

    const result = await postJson(fetchImpl, `${root}/tokenize`, {
      content,
      add_special: special
    }, signal);

    if (!Array.isArray(result.tokens)) {
      throw new Error('llama.cpp returned no tokens');
    }

    return result.tokens.length;
  }
};
