import { fetchJson, fetchOpenAiModels, normalizeOpenAiModel } from '../../lib/model-catalog.js';
import { normalizeOpenAiLogprobs, openAiLogprobsRequest } from '../../lib/logprobs.js';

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
  { name: 'max_tokens', label: 'Max tokens', type: 'integer', group: 'Generation', min: -1, step: 1, description: 'Maximum tokens to generate. -1 means no limit.' },
  { name: 'n_keep', label: 'Keep tokens', type: 'integer', group: 'Generation', min: -1, step: 1, description: 'Prompt tokens retained during context shifting. -1 keeps all.' },
  { name: 'stop', label: 'Stop sequences', type: 'string-list', group: 'Generation', description: 'One stopping string per line.' },
  { name: 'ignore_eos', label: 'Ignore EOS', type: 'boolean', group: 'Generation', description: 'Continue generating past end-of-stream tokens.' },
  { name: 'cache_prompt', label: 'Cache prompt', type: 'boolean', group: 'Generation', description: 'Reuse cached prompt prefixes when possible.' },
  { name: 'min_keep', label: 'Minimum keep', type: 'integer', group: 'Generation', min: 0, max: 100, step: 1, description: 'Force samplers to keep at least this many tokens.' },
  { name: 'n_probs', label: 'Token probabilities', type: 'integer', group: 'Generation', min: 0, max: 20, step: 1, description: 'Return the top N token probabilities. 0 disables.' },
  { name: 'timings_per_token', label: 'Timings per token', type: 'boolean', group: 'Generation', description: 'Include per-token timing details in responses.' },
  { name: 'samplers', label: 'Sampler order', type: 'string-list', group: 'Advanced', description: 'One sampler name per line: penalties, dry, top_n_sigma, top_k, typ_p, top_p, min_p, xtc, temperature.' },
  { name: 'grammar', label: 'Grammar', type: 'text', group: 'Advanced', description: 'BNF-like grammar for constrained generation.' },
  { name: 'json_schema', label: 'JSON schema', type: 'json', group: 'Advanced', description: 'JSON schema used to constrain generation.' },
  { name: 'response_format', label: 'Response format', type: 'json', group: 'Advanced', description: 'OpenAI response format object.' },
  { name: 'logit_bias', label: 'Logit bias', type: 'json', group: 'Advanced', description: 'Token or string logit bias object.' },
  { name: 'chat_template_kwargs', label: 'Chat template kwargs', type: 'json', group: 'Advanced', description: 'Extra values passed to the chat template.' },
  { name: 'reasoning_effort', label: 'Reasoning effort', type: 'enum', group: 'Advanced', options: ['none', 'default', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
  { name: 'reasoning_format', label: 'Reasoning format', type: 'enum', group: 'Advanced', options: ['auto', 'none', 'deepseek', 'deepseek-legacy'] },
  { name: 'parallel_tool_calls', label: 'Parallel tool calls', type: 'boolean', group: 'Advanced', description: 'Allow multiple tool calls when supported by the template.' },
  { name: 'backend_sampling', label: 'Backend sampling', type: 'boolean', group: 'Advanced', description: 'Enable experimental backend sampling.' },
  { name: 'post_sampling_probs', label: 'Post-sampling probabilities', type: 'boolean', group: 'Advanced', description: 'Return probabilities after applying the sampler chain.' },
  { name: 'lora', label: 'LoRA adapters', type: 'json', group: 'Advanced', description: 'Array of LoRA adapter objects with id and scale.' }
];

const connectionOptions = [
  {
    name: 'allowToolsLogprobs',
    label: 'Allow tools and logprobs together',
    type: 'boolean',
    default: false,
    description: 'llama.cpp rejects requests that combine tools with logprobs. Enable only if your server supports it.'
  }
];

const PREFILL_FIELDS = {
  reasoning: 'reasoning_content',
  reasoning_text: 'content'
};

function prepareRequest({ config, body, prefill }) {
  const field = PREFILL_FIELDS[prefill];
  if (field) {
    body.continue_final_message = field;
    // Server default add_generation_prompt is true; continue_final_message requires pairing it with false.
    body.add_generation_prompt = false;
  }
  // return_progress rides on empty stream chunks as prompt_progress; users can still turn it off via extra parameters.
  if (body.stream && body.return_progress === undefined) body.return_progress = true;
  if (config.options?.allowToolsLogprobs === true) return;

  const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
  const hasLogprobs = body.logprobs !== undefined || body.top_logprobs !== undefined;
  // llama.cpp rejects requests that combine tools with logprobs, so strip logprobs unless the option overrides it.
  if (!hasTools || !hasLogprobs) return;

  delete body.logprobs;
  delete body.top_logprobs;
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
  supportsLogprobs: true,
  supportsReasoningPrefill: true,
  supportsReasoningTextPrefill: true,
  requestParameters,
  connectionOptions,
  listModels,
  logprobsRequest: openAiLogprobsRequest,
  normalizeLogprobs: normalizeOpenAiLogprobs,
  prepareRequest,

  async countTokens({ config, text, messages, addSpecial, fetchImpl, signal }) {
    const root = serverRoot(config.baseUrl);
    let content = text;
    let special = addSpecial;

    if (Array.isArray(messages)) {
      const template = await postJson(fetchImpl, `${root}/apply-template`, { messages }, config.apiKey, signal);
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
    }, config.apiKey, signal);

    if (!Array.isArray(result.tokens)) {
      throw new Error('llama.cpp returned no tokens');
    }

    return result.tokens.length;
  }
};
