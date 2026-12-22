import { fetchJson } from '../../lib/model-catalog.js';
import { streamOpenAiTextCompletion } from '../../lib/openai-text.js';
import { describeFetchError, upstreamErrorMessage, validateHttpUrl } from '../../lib/net.js';
import { applyTemplate, authHeaders, countTokens, listModels, serverRoot } from '../../lib/tabby.js';

const DEFAULT_MAX_TOKENS = 1024;

const requestParameters = [
  { name: 'temperature', label: 'Temperature', type: 'number', group: 'Sampling', min: 0, max: 10, step: 0.01, description: 'Controls randomness. Higher values are more random.' },
  { name: 'top_p', label: 'Top P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Nucleus sampling cumulative probability. 1 disables.' },
  { name: 'top_k', label: 'Top K', type: 'integer', group: 'Sampling', min: -1, max: 200, step: 1, description: 'Limit sampling to the K most likely tokens. -1 disables.' },
  { name: 'min_p', label: 'Min P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Minimum probability relative to the most likely token. 0 disables.' },
  { name: 'typical_p', label: 'Typical P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Locally typical sampling probability. 1 disables.' },
  { name: 'xtc_probability', label: 'XTC probability', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Chance for XTC token removal. 0 disables.' },
  { name: 'xtc_threshold', label: 'XTC threshold', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Minimum probability threshold for XTC.' },
  { name: 'frequency_penalty', label: 'Frequency penalty', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Penalty based on token frequency. 0 disables.' },
  { name: 'presence_penalty', label: 'Presence penalty', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Penalty based on whether a token appeared. 0 disables.' },
  { name: 'repetition_penalty', label: 'Repetition penalty', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Penalty for repeated tokens. 1 disables.' },
  { name: 'dry_multiplier', label: 'DRY multiplier', type: 'number', group: 'Sampling', min: 0, max: 5, step: 0.01, description: 'DRY repetition penalty multiplier. 0 disables.' },
  { name: 'dry_base', label: 'DRY base', type: 'number', group: 'Sampling', min: 1, max: 5, step: 0.01, description: 'Base value for the DRY repetition penalty.' },
  { name: 'dry_allowed_length', label: 'DRY allowed length', type: 'integer', group: 'Sampling', min: 0, max: 64, step: 1, description: 'Repeating sequences up to this length are not penalized.' },
  { name: 'dry_penalty_last_n', label: 'DRY penalty last N', type: 'integer', group: 'Sampling', min: -1, step: 1, description: 'Tokens scanned for DRY repetition. -1 scans the whole context.' },
  { name: 'mirostat_mode', label: 'Mirostat mode', type: 'enum', group: 'Sampling', options: [{ value: 0, label: 'Disabled' }, { value: 1, label: 'Mirostat' }, { value: 2, label: 'Mirostat 2.0' }] },
  { name: 'mirostat_tau', label: 'Mirostat tau', type: 'number', group: 'Sampling', min: 0, max: 20, step: 0.01, description: 'Mirostat target entropy.' },
  { name: 'mirostat_eta', label: 'Mirostat eta', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Mirostat learning rate.' },
  { name: 'max_tokens', label: 'Max tokens', type: 'integer', group: 'Generation', min: 0, step: 1, description: 'Maximum tokens to generate. Defaults to 1024 when unset.' },
  { name: 'min_tokens', label: 'Min tokens', type: 'integer', group: 'Generation', min: 0, step: 1, description: 'Minimum tokens to generate before stopping sequences apply.' },
  { name: 'stop', label: 'Stop sequences', type: 'string-list', group: 'Generation', description: 'One stopping string per line. Template stop sequences are added automatically.' },
  { name: 'ban_eos_token', label: 'Ignore EOS', type: 'boolean', group: 'Generation', description: 'Continue generating past end-of-sequence tokens.' },
  { name: 'add_bos_token', label: 'Add BOS token', type: 'boolean', group: 'Generation', description: 'Add a BOS token to the prompt.' },
  { name: 'logit_bias', label: 'Logit bias', type: 'json', group: 'Advanced', description: 'Token or string logit bias object.' },
  { name: 'json_schema', label: 'JSON schema', type: 'json', group: 'Advanced', description: 'JSON schema used to constrain generation.' },
  { name: 'regex_pattern', label: 'Regex pattern', type: 'text', group: 'Advanced', description: 'Regular expression used to constrain generation.' },
  { name: 'grammar_string', label: 'Grammar', type: 'text', group: 'Advanced', description: 'Lark or GBNF grammar for constrained generation.' },
  { name: 'response_format', label: 'Response format', type: 'json', group: 'Advanced', description: 'OpenAI response format object.' },
  { name: 'chat_template_kwargs', label: 'Chat template kwargs', type: 'json', group: 'Advanced', description: 'Values passed to the chat template during probing, such as {"enable_thinking": false}.' },
  { name: 'loop_detect', label: 'Loop detection', type: 'boolean', group: 'Advanced', description: 'Stop generation when output starts repeating the same text.' }
];

function stripBody(body) {
  delete body.messages;
  delete body.tools;
  delete body.tool_choice;
  delete body.parallel_tool_calls;
  delete body.stream_options;
  delete body.max_completion_tokens;
  delete body.chat_template_kwargs;
  delete body.template_vars;
  delete body.reasoning_effort;
  delete body.enable_thinking;
  delete body.reasoning_budget_tokens;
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

export default {
  id: 'tabbyapi-text',
  kind: 'text',
  name: 'TabbyAPI text',
  description: 'TabbyAPI text completions with prompt template probing and token counting.',
  defaultBaseUrl: 'http://localhost:5000/v1',
  baseUrlPlaceholder: 'http://localhost:5000/v1',
  supportsModelListing: true,
  supportsTokenCounting: true,
  supportsLogprobs: true,
  supportsReasoningPrefill: true,
  supportsReasoningTextPrefill: true,
  requestParameters,
  listModels,

  async *streamText({ config, request, headers, signal, fetchImpl, onActivity }) {
    const endpoint = `${validateHttpUrl(config.baseUrl, 'baseUrl')}/completions`;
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
    body.stream_options = { include_usage: true };
    if (request.logprobs > 0) {
      body.logprobs = Math.min(20, Math.max(1, Math.floor(request.logprobs)));
      body.top_logprobs = body.logprobs;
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
    yield* streamOpenAiTextCompletion({
      upstream,
      model: request.model,
      fallbackModel: config.defaultModel || '',
      onActivity
    });
  },

  async applyChatTemplate({ config, messages, addGenerationPrompt, fetchImpl, signal }) {
    return await applyTemplate({ config, messages, addGenerationPrompt, fetchImpl, signal });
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

  countTokens
};
