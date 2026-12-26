import { isPlainObject } from './objects.js';
import { fetchJson, fetchOpenAiModels, normalizeOpenAiModel } from './model-catalog.js';

export function serverRoot(baseUrl) {
  const url = new URL(baseUrl);
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

export function authHeaders(apiKey, headers = {}) {
  if (typeof apiKey === 'string' && apiKey.length > 0) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

export async function postJson(fetchImpl, url, body, apiKey, signal) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: authHeaders(apiKey, {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    }),
    body: JSON.stringify(body),
    signal
  });

  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).trim().slice(0, 500);
    } catch {}
    throw new Error(`TabbyAPI returned ${response.status}${detail ? `: ${detail}` : ''}`);
  }

  try {
    return await response.json();
  } catch {
    throw new Error('TabbyAPI returned invalid JSON');
  }
}

function addUnique(list, value) {
  if (typeof value === 'string' && value && !list.includes(value)) list.push(value);
}

async function optionalJson(fetchImpl, url, apiKey, signal) {
  try {
    return await fetchJson(fetchImpl, url, {
      method: 'GET',
      headers: authHeaders(apiKey, { Accept: 'application/json' }),
      signal
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return null;
  }
}

export async function listModels({ config, fetchImpl, signal }) {
  const items = await fetchOpenAiModels({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    fetchImpl,
    signal
  });
  const models = items.map(normalizeOpenAiModel).filter(Boolean);
  const root = serverRoot(config.baseUrl);
  const [props, card] = await Promise.all([
    optionalJson(fetchImpl, `${root}/props`, config.apiKey, signal),
    optionalJson(fetchImpl, `${root}/v1/model`, config.apiKey, signal)
  ]);
  const loadedId = typeof card?.id === 'string' && card.id ? card.id : '';
  const propsModalities = isPlainObject(props?.modalities) ? props.modalities : {};
  const modalityCapabilities = [];
  if (propsModalities.vision === true) addUnique(modalityCapabilities, 'vision');
  if (propsModalities.video === true) addUnique(modalityCapabilities, 'video');
  if (propsModalities.audio === true) addUnique(modalityCapabilities, 'audio');

  if (models.length === 0 && loadedId) {
    models.push({
      id: loadedId,
      name: loadedId,
      capabilities: ['completion'],
      parameters: {}
    });
  }

  const loadedModel = loadedId ? models.find(model => model.id === loadedId) : null;
  for (const model of models) {
    const isLoaded = !loadedId || model.id === loadedId;
    if (isLoaded) {
      for (const capability of modalityCapabilities) addUnique(model.capabilities, capability);
    }
  }

  if (loadedModel) {
    const parameters = isPlainObject(card.parameters) ? card.parameters : {};
    if (parameters.use_vision === true) addUnique(loadedModel.capabilities, 'vision');
    if (parameters.use_vision === false) {
      loadedModel.capabilities = loadedModel.capabilities.filter(capability => capability !== 'vision');
    }
    const contextLength = card.meta?.n_ctx
      ?? card.max_model_len
      ?? parameters.max_seq_len
      ?? props?.default_generation_settings?.n_ctx;
    if (Number.isFinite(contextLength) && contextLength > 0) {
      loadedModel.parameters.contextLength = contextLength;
    }
    if (typeof props?.model_path === 'string' && props.model_path) {
      loadedModel.parameters.modelPath = props.model_path;
    }
    const index = models.indexOf(loadedModel);
    if (index > 0) {
      models.splice(index, 1);
      models.unshift(loadedModel);
    }
  }

  return models;
}

async function encodeTokens({ config, body, fetchImpl, signal }) {
  return await postJson(
    fetchImpl,
    `${serverRoot(config.baseUrl)}/v1/token/encode`,
    body,
    config.apiKey,
    signal
  );
}

// TabbyAPI exposes /v1/apply-template and /v1/token/encode; /v1/models returns incomplete metadata for the loaded model.
export async function applyTemplate({ config, messages, addGenerationPrompt, fetchImpl, signal }) {
  const body = {
    messages,
    add_generation_prompt: addGenerationPrompt === true
  };
  const templateVars = isPlainObject(config?.defaultParams?.template_vars)
    ? config.defaultParams.template_vars
    : (isPlainObject(config?.defaultParams?.chat_template_kwargs) ? config.defaultParams.chat_template_kwargs : null);
  if (templateVars && Object.keys(templateVars).length > 0) body.template_vars = templateVars;
  const result = await postJson(
    fetchImpl,
    `${serverRoot(config.baseUrl)}/v1/apply-template`,
    body,
    config.apiKey,
    signal
  );
  if (typeof result?.prompt !== 'string') throw new Error('TabbyAPI returned no prompt for the messages');
  return result.prompt;
}

export async function countTokens({ config, text, messages, addSpecial, fetchImpl, signal }) {
  if (Array.isArray(messages)) {
    const prompt = await applyTemplate({
      config,
      messages,
      addGenerationPrompt: true,
      fetchImpl,
      signal
    });
    const result = await encodeTokens({
      config,
      body: {
        text: prompt,
        add_bos_token: false,
        encode_special_tokens: true
      },
      fetchImpl,
      signal
    });
    if (!Array.isArray(result?.tokens)) throw new Error('TabbyAPI returned no tokens');
    return result.tokens.length;
  }

  const result = await encodeTokens({
    config,
    body: {
      text: typeof text === 'string' ? text : '',
      add_bos_token: addSpecial === true,
      encode_special_tokens: true
    },
    fetchImpl,
    signal
  });
  if (!Array.isArray(result?.tokens)) throw new Error('TabbyAPI returned no tokens');
  return result.tokens.length;
}
