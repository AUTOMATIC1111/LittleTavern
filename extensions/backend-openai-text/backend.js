import { fetchOpenAiModels, normalizeOpenAiModel } from '../../lib/model-catalog.js';
import { streamOpenAiTextCompletion } from '../../lib/openai-text.js';
import { describeFetchError, upstreamErrorMessage, validateHttpUrl } from '../../lib/net.js';

const DEFAULT_MAX_TOKENS = 1024;

const requestParameters = [
  { name: 'temperature', label: 'Temperature', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Controls randomness. Higher values are more random.' },
  { name: 'top_p', label: 'Top P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Nucleus sampling cumulative probability. 1 disables.' },
  { name: 'frequency_penalty', label: 'Frequency penalty', type: 'number', group: 'Sampling', min: -2, max: 2, step: 0.01, description: 'Penalty based on token frequency. 0 disables.' },
  { name: 'presence_penalty', label: 'Presence penalty', type: 'number', group: 'Sampling', min: -2, max: 2, step: 0.01, description: 'Penalty based on whether a token appeared. 0 disables.' },
  { name: 'seed', label: 'Seed', type: 'integer', group: 'Sampling', min: 0, max: 2147483647, step: 1, description: 'Best-effort deterministic sampling seed.' },
  { name: 'max_tokens', label: 'Max tokens', type: 'integer', group: 'Generation', min: 1, step: 1, description: 'Maximum tokens to generate. Defaults to 1024 when unset.' },
  { name: 'stop', label: 'Stop sequences', type: 'string-list', group: 'Generation', description: 'One stopping string per line. Template stop sequences are added automatically.' },
  { name: 'logprobs', label: 'Logprobs', type: 'integer', group: 'Generation', min: 0, max: 5, step: 1, description: 'Return the top N token alternatives. 0 disables.' },
  { name: 'echo', label: 'Echo prompt', type: 'boolean', group: 'Generation', description: 'Include the prompt in the completion text.' },
  { name: 'suffix', label: 'Suffix', type: 'text', group: 'Generation', description: 'Inserted text after the completion for fill-in-the-middle use.' },
  { name: 'n', label: 'Choices', type: 'integer', group: 'Generation', min: 1, max: 8, step: 1, description: 'How many completions to request. Only the first is shown.' },
  { name: 'best_of', label: 'Best of', type: 'integer', group: 'Generation', min: 1, max: 20, step: 1, description: 'Server-side candidates to sample from.' },
  { name: 'logit_bias', label: 'Logit bias', type: 'json', group: 'Advanced', description: 'Token or string logit bias object.' },
  { name: 'user', label: 'User', type: 'string', group: 'Advanced', description: 'Optional caller identifier.' }
];

function stripBody(body) {
  delete body.messages;
  delete body.tools;
  delete body.tool_choice;
  delete body.parallel_tool_calls;
  delete body.stream_options;
  delete body.max_completion_tokens;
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
  id: 'openai-text',
  kind: 'text',
  name: 'OpenAI-compatible text',
  description: 'Any OpenAI-compatible text completions API using /v1/completions.',
  defaultBaseUrl: '',
  baseUrlPlaceholder: 'https://api.openai.com/v1',
  supportsModelListing: true,
  supportsTokenCounting: false,
  supportsLogprobs: true,
  supportsReasoningPrefill: true,
  supportsReasoningTextPrefill: true,
  requestParameters,

  async listModels({ config, fetchImpl, signal }) {
    const items = await fetchOpenAiModels({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      fetchImpl,
      signal
    });
    return items.map(normalizeOpenAiModel).filter(Boolean);
  },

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
    if (request.logprobs > 0) body.logprobs = Math.min(5, Math.max(1, Math.floor(request.logprobs)));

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
  }
};
