import { fetchJson, fetchOpenAiModels, normalizeOpenAiModel } from '../../lib/model-catalog.js';
import { streamOpenAiTextCompletion } from '../../lib/openai-text.js';
import { describeFetchError, upstreamErrorMessage, validateHttpUrl } from '../../lib/net.js';
import { readSseData } from '../../lib/sse.js';

const DEFAULT_MAX_TOKENS = 1024;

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

function authHeaders(apiKey, headers = {}) {
  if (typeof apiKey === 'string' && apiKey.length > 0) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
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
      headers: authHeaders(config.apiKey, { Accept: 'application/json' }),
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

async function postJson(fetchImpl, url, body, apiKey, signal) {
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
    throw new Error(`llama.cpp returned ${response.status}${detail ? `: ${detail}` : ''}`);
  }

  try {
    return await response.json();
  } catch {
    throw new Error('llama.cpp returned invalid JSON');
  }
}

const requestParameters = [
  { name: 'temperature', label: 'Temperature', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Controls randomness. Higher values are more random.' },
  { name: 'dynatemp_range', label: 'Dynamic temperature range', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Randomizes temperature within this range. 0 disables.' },
  { name: 'dynatemp_exponent', label: 'Dynamic temperature exponent', type: 'number', group: 'Sampling', min: 0, max: 5, step: 0.01, description: 'Exponent used by dynamic temperature.' },
  { name: 'top_k', label: 'Top K', type: 'integer', group: 'Sampling', min: 0, max: 200, step: 1, description: 'Limit sampling to the K most likely tokens. 0 disables.' },
  { name: 'top_p', label: 'Top P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Nucleus sampling cumulative probability. 1 disables.' },
  { name: 'min_p', label: 'Min P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Minimum probability relative to the most likely token. 0 disables.' },
  { name: 'typical_p', label: 'Typical P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Locally typical sampling probability. 1 disables.' },
  { name: 'xtc_probability', label: 'XTC probability', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Chance for XTC token removal. 0 disables.' },
  { name: 'xtc_threshold', label: 'XTC threshold', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Minimum probability threshold for XTC.' },
  { name: 'repeat_penalty', label: 'Repeat penalty', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Penalty for repeated token sequences. 1 disables.' },
  { name: 'repeat_last_n', label: 'Repeat last N', type: 'integer', group: 'Sampling', min: -1, step: 1, description: 'Recent tokens considered for repetition penalty. 0 disables.' },
  { name: 'presence_penalty', label: 'Presence penalty', type: 'number', group: 'Sampling', min: -2, max: 2, step: 0.01, description: 'Penalty based on whether a token appeared. 0 disables.' },
  { name: 'frequency_penalty', label: 'Frequency penalty', type: 'number', group: 'Sampling', min: -2, max: 2, step: 0.01, description: 'Penalty based on token frequency. 0 disables.' },
  { name: 'dry_multiplier', label: 'DRY multiplier', type: 'number', group: 'Sampling', min: 0, max: 5, step: 0.01, description: 'DRY repetition penalty multiplier. 0 disables.' },
  { name: 'dry_base', label: 'DRY base', type: 'number', group: 'Sampling', min: 1, max: 5, step: 0.01, description: 'Base value for the DRY repetition penalty.' },
  { name: 'dry_allowed_length', label: 'DRY allowed length', type: 'integer', group: 'Sampling', min: 0, max: 64, step: 1, description: 'Repeating sequences up to this length are not penalized.' },
  { name: 'dry_penalty_last_n', label: 'DRY penalty last N', type: 'integer', group: 'Sampling', min: -1, step: 1, description: 'Tokens scanned for DRY repetition. 0 disables.' },
  { name: 'mirostat', label: 'Mirostat mode', type: 'enum', group: 'Sampling', options: [{ value: 0, label: 'Disabled' }, { value: 1, label: 'Mirostat' }, { value: 2, label: 'Mirostat 2.0' }] },
  { name: 'mirostat_tau', label: 'Mirostat tau', type: 'number', group: 'Sampling', min: 0, max: 20, step: 0.01, description: 'Mirostat target entropy.' },
  { name: 'mirostat_eta', label: 'Mirostat eta', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Mirostat learning rate.' },
  { name: 'seed', label: 'Seed', type: 'integer', group: 'Sampling', min: -1, max: 4294967295, step: 1, description: 'Random seed. -1 picks a random seed.' },
  { name: 'max_tokens', label: 'Max tokens', type: 'integer', group: 'Generation', min: -1, step: 1, description: 'Maximum tokens to generate. -1 means no limit. Defaults to 1024 when unset.' },
  { name: 'n_keep', label: 'Keep tokens', type: 'integer', group: 'Generation', min: -1, step: 1, description: 'Prompt tokens retained during context shifting. -1 keeps all.' },
  { name: 'stop', label: 'Stop sequences', type: 'string-list', group: 'Generation', description: 'One stopping string per line. Template stop sequences are added automatically.' },
  { name: 'ignore_eos', label: 'Ignore EOS', type: 'boolean', group: 'Generation', description: 'Continue generating past end-of-stream tokens.' },
  { name: 'cache_prompt', label: 'Cache prompt', type: 'boolean', group: 'Generation', description: 'Reuse cached prompt prefixes when possible.' },
  { name: 'n_probs', label: 'Token probabilities', type: 'integer', group: 'Generation', min: 0, max: 20, step: 1, description: 'Return the top N token probabilities. 0 disables.' },
  { name: 'timings_per_token', label: 'Timings per token', type: 'boolean', group: 'Generation', description: 'Include per-token timing details in responses.' },
  { name: 'samplers', label: 'Sampler order', type: 'string-list', group: 'Advanced', description: 'One sampler name per line: penalties, dry, top_n_sigma, top_k, typ_p, top_p, min_p, xtc, temperature.' },
  { name: 'grammar', label: 'Grammar', type: 'text', group: 'Advanced', description: 'BNF-like grammar for constrained generation.' },
  { name: 'json_schema', label: 'JSON schema', type: 'json', group: 'Advanced', description: 'JSON schema used to constrain generation.' },
  { name: 'response_format', label: 'Response format', type: 'json', group: 'Advanced', description: 'OpenAI response format object.' },
  { name: 'logit_bias', label: 'Logit bias', type: 'json', group: 'Advanced', description: 'Token or string logit bias object.' },
  { name: 'post_sampling_probs', label: 'Post-sampling probabilities', type: 'boolean', group: 'Advanced', description: 'Return probabilities after applying the sampler chain.' },
  { name: 'lora', label: 'LoRA adapters', type: 'json', group: 'Advanced', description: 'Array of LoRA adapter objects with id and scale.' }
];

function matchingXmlReasoning(start, end) {
  const match = String(end || '').match(/^<\/([a-zA-Z][\w-]*)>$/);
  return Boolean(match && start === `<${match[1]}>`);
}

function stripBody(body) {
  delete body.messages;
  delete body.tools;
  delete body.tool_choice;
  delete body.parallel_tool_calls;
  delete body.stream_options;
  delete body.max_completion_tokens;
  delete body.chat_template_kwargs;
  delete body.reasoning_format;
  return body;
}

function mergedStop(request) {
  const result = [];
  for (const value of [request.params.stop, request.stop]) {
    const list = typeof value === 'string' ? [value] : (Array.isArray(value) ? value : []);
    for (const stop of list) {
      if (typeof stop === 'string' && stop && !result.includes(stop)) result.push(stop);
    }
  }
  return result;
}

async function readErrorBody(response) {
  try {
    return (await response.text()).trim();
  } catch {
    return '';
  }
}

function nativeProbability(logprob) {
  return Number.isFinite(logprob) ? Math.exp(logprob) : null;
}

function nativeLogprobs(entries, endTokenIds, reasoningEnd) {
  const embeddedTokenId = endTokenIds.length === 1 ? endTokenIds[0] : null;
  const tokenText = (entry, fallback = '') => {
    if (!entry || typeof entry !== 'object') return fallback;
    if (typeof entry.token === 'string' && entry.token) return entry.token;
    if (embeddedTokenId !== null && entry.id === embeddedTokenId) return reasoningEnd;
    return fallback;
  };
  const normalizeAlternative = alternative => {
    const text = tokenText(alternative);
    if (!text) return null;
    const logprob = Number.isFinite(alternative.logprob) ? alternative.logprob : null;
    return { token: text, logprob, probability: nativeProbability(logprob) };
  };

  return entries.map(entry => {
    if (!entry || typeof entry !== 'object') return null;
    const text = tokenText(entry);
    if (!text) return null;
    const logprob = Number.isFinite(entry.logprob) ? entry.logprob : null;
    const alternatives = Array.isArray(entry.top_logprobs)
      ? entry.top_logprobs.map(normalizeAlternative).filter(Boolean)
      : [];
    return { token: text, logprob, probability: nativeProbability(logprob), alternatives };
  }).filter(Boolean);
}

async function* streamNativeReasoningCompletion({ upstream, model, fallbackModel, reasoningEnd, endTokenIds, onActivity }) {
  let finishReason = null;
  let usage = null;
  let timings = null;
  let responseModel = model || fallbackModel || '';
  yield { type: 'start', model: responseModel };

  for await (const payload of readSseData(upstream.body, onActivity)) {
    if (payload === '[DONE]') break;
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new Error('Provider sent malformed stream data');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Provider sent malformed stream data');
    if (parsed.error) throw new Error(upstreamErrorMessage(parsed.error));

    let text = typeof parsed.content === 'string' ? parsed.content : '';
    if (!text.includes(reasoningEnd)
      && endTokenIds.length === 1
      && Array.isArray(parsed.tokens)
      && parsed.tokens.includes(endTokenIds[0])) {
      text += reasoningEnd;
    }
    if (text) yield { type: 'delta', text };

    if (Array.isArray(parsed.completion_probabilities)) {
      const tokens = nativeLogprobs(parsed.completion_probabilities, endTokenIds, reasoningEnd);
      if (tokens.length > 0) yield { type: 'logprobs', tokens };
    }

    if (typeof parsed.model === 'string' && parsed.model) responseModel = parsed.model;
    if (parsed.timings && typeof parsed.timings === 'object') timings = parsed.timings;
    if (parsed.stop === true) {
      const promptTokens = Number.isFinite(parsed.tokens_evaluated) ? parsed.tokens_evaluated : 0;
      const completionTokens = Number.isFinite(parsed.tokens_predicted) ? parsed.tokens_predicted : 0;
      usage = {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens
      };
      if (parsed.stop_type === 'limit' || parsed.stop_type === 'length') finishReason = 'length';
      else finishReason = 'stop';
      if (usage) yield { type: 'usage', usage };
      break;
    }
  }

  const done = { type: 'done', finishReason, usage, model: responseModel };
  if (timings) done.timings = timings;
  yield done;
}

export default {
  id: 'llamacpp-text',
  kind: 'text',
  name: 'llama.cpp text',
  description: 'llama.cpp text completions with local prompt templates, token counting, and template probing.',
  defaultBaseUrl: 'http://localhost:8080/v1',
  baseUrlPlaceholder: 'http://localhost:8080/v1',
  supportsModelListing: true,
  supportsTokenCounting: true,
  supportsLogprobs: true,
  supportsReasoningPrefill: true,
  supportsReasoningTextPrefill: true,
  requestParameters,
  listModels,

  async *streamText({ config, request, headers, signal, fetchImpl, onActivity }) {
    const baseUrl = validateHttpUrl(config.baseUrl, 'baseUrl');
    let endpoint = `${baseUrl}/completions`;
    const maxCompletion = request.params.max_completion_tokens;
    const body = stripBody({
      ...request.params,
      model: request.model,
      prompt: request.prompt,
      stream: true
    });
    if (body.max_tokens === undefined && Number.isFinite(maxCompletion)) body.max_tokens = maxCompletion;
    const stop = mergedStop(request);
    if (stop.length > 0) body.stop = stop;
    else delete body.stop;
    if (body.max_tokens === undefined) body.max_tokens = DEFAULT_MAX_TOKENS;
    if (request.logprobs > 0) {
      // The completions schema aliases logprobs to n_probs; sending boolean logprobs with top_logprobs returns one probability.
      body.n_probs = Math.min(20, Math.max(1, Math.floor(request.logprobs)));
      delete body.logprobs;
      delete body.top_logprobs;
    }

    const reasoningStart = typeof request.reasoningStart === 'string' ? request.reasoningStart : '';
    const reasoningEnd = typeof request.reasoningEnd === 'string' ? request.reasoningEnd : '';
    const useNativeReasoning = matchingXmlReasoning(reasoningStart, reasoningEnd);
    let endTokenIds = [];
    if (useNativeReasoning) {
      endpoint = `${serverRoot(baseUrl)}/completion`;
      body.n_predict = body.max_tokens ?? DEFAULT_MAX_TOKENS;
      delete body.max_tokens;
      delete body.max_completion_tokens;
      delete body.logprobs;
      delete body.top_logprobs;
      body.n_probs = request.logprobs > 0 ? Math.min(20, Math.max(1, Math.floor(request.logprobs))) : 0;
      try {
        const tokenized = await postJson(
          fetchImpl,
          `${serverRoot(baseUrl)}/tokenize`,
          { content: reasoningEnd, add_special: false },
          config.apiKey,
          signal
        );
        if (Array.isArray(tokenized.tokens)) endTokenIds = tokenized.tokens;
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
      }
    }

    let upstream;
    try {
      upstream = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
        redirect: 'error'
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new Error(describeFetchError(error));
    }

    if (!upstream.ok) {
      const detail = await readErrorBody(upstream);
      throw new Error(upstreamErrorMessage(detail) || `HTTP ${upstream.status}`);
    }

    if (typeof onActivity === 'function') onActivity();
    if (useNativeReasoning) {
      yield* streamNativeReasoningCompletion({
        upstream,
        model: request.model,
        fallbackModel: config.defaultModel || '',
        reasoningEnd,
        endTokenIds,
        onActivity
      });
      return;
    }

    yield* streamOpenAiTextCompletion({
      upstream,
      model: request.model,
      fallbackModel: config.defaultModel || '',
      onActivity
    });
  },

  async applyChatTemplate({ config, messages, addGenerationPrompt, fetchImpl, signal }) {
    const result = await postJson(
      fetchImpl,
      `${serverRoot(config.baseUrl)}/apply-template`,
      {
        messages,
        add_generation_prompt: addGenerationPrompt === true
      },
      config.apiKey,
      signal
    );
    if (typeof result.prompt !== 'string') throw new Error('llama.cpp returned no prompt');
    return result.prompt;
  },

  async getChatTemplateInfo({ config, fetchImpl, signal }) {
    const props = await fetchJson(fetchImpl, `${serverRoot(config.baseUrl)}/props`, {
      method: 'GET',
      headers: authHeaders(config.apiKey, { Accept: 'application/json' }),
      signal
    });
    return {
      source: typeof props.chat_template === 'string' ? props.chat_template : '',
      caps: props.chat_template_caps && typeof props.chat_template_caps === 'object' ? props.chat_template_caps : {},
      model: typeof props.model_path === 'string' ? props.model_path : ''
    };
  },

  async countTokens({ config, text, addSpecial, fetchImpl, signal }) {
    const result = await postJson(
      fetchImpl,
      `${serverRoot(config.baseUrl)}/tokenize`,
      {
        content: text,
        add_special: addSpecial === true
      },
      config.apiKey,
      signal
    );
    if (!Array.isArray(result.tokens)) throw new Error('llama.cpp returned no tokens');
    return result.tokens.length;
  }
};
