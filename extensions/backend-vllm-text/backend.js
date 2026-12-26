import { streamOpenAiTextCompletion } from '../../lib/openai-text.js';
import { describeFetchError, upstreamErrorMessage, validateHttpUrl } from '../../lib/net.js';
import { genericBackend } from '../../lib/backends.js';
import { tokenize, detokenize, countTokens } from '../../lib/vllm.js';

const DEFAULT_MAX_TOKENS = 1024;

const requestParameters = [
  { name: 'temperature', label: 'Temperature', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Controls randomness. Higher values are more random.' },
  { name: 'top_p', label: 'Top P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Nucleus sampling cumulative probability. 1 disables.' },
  { name: 'top_k', label: 'Top K', type: 'integer', group: 'Sampling', min: -1, step: 1, description: 'Limit sampling to the K most likely tokens. -1 or 0 disables.' },
  { name: 'min_p', label: 'Min P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Minimum probability relative to the most likely token. 0 disables.' },
  { name: 'repetition_penalty', label: 'Repetition penalty', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Penalty for repeated tokens. 1 disables.' },
  { name: 'presence_penalty', label: 'Presence penalty', type: 'number', group: 'Sampling', min: -2, max: 2, step: 0.01, description: 'Penalty based on whether a token appeared. 0 disables.' },
  { name: 'frequency_penalty', label: 'Frequency penalty', type: 'number', group: 'Sampling', min: -2, max: 2, step: 0.01, description: 'Penalty based on token frequency. 0 disables.' },
  { name: 'seed', label: 'Seed', type: 'integer', group: 'Sampling', min: 0, max: 2147483647, step: 1, description: 'Best-effort deterministic sampling seed.' },
  { name: 'max_tokens', label: 'Max tokens', type: 'integer', group: 'Generation', min: 1, step: 1, description: 'Maximum tokens to generate. Defaults to 1024 when unset.' },
  { name: 'stop', label: 'Stop sequences', type: 'string-list', group: 'Generation', description: 'One stopping string per line. Template stop sequences are added automatically.' },
  { name: 'add_special_tokens', label: 'Add special tokens', type: 'boolean', group: 'Generation', description: 'Include special tokens when tokenizing the prompt. Leave unset to use the vLLM default.' },
  { name: 'ignore_eos', label: 'Ignore EOS', type: 'boolean', group: 'Generation', description: 'Continue generating past end-of-sequence tokens.' },
  { name: 'logit_bias', label: 'Logit bias', type: 'json', group: 'Advanced', description: 'Token or string logit bias object.' },
  { name: 'chat_template_kwargs', label: 'Chat template kwargs', type: 'json', group: 'Advanced', description: 'Values passed to the chat template during probing, such as {"enable_thinking": false} for Qwen3.' }
];

function stripBody(body) {
  delete body.messages;
  delete body.tools;
  delete body.tool_choice;
  delete body.parallel_tool_calls;
  delete body.max_completion_tokens;
  delete body.chat_template_kwargs;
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

function sameTokenIds(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export default {
  id: 'vllm-text',
  kind: 'text',
  name: 'vLLM text',
  description: 'vLLM text completions with token counting and prompt template probing.',
  defaultBaseUrl: 'http://localhost:8000/v1',
  baseUrlPlaceholder: 'http://localhost:8000/v1',
  supportsModelListing: true,
  supportsTokenCounting: true,
  supportsLogprobs: true,
  supportsReasoningPrefill: true,
  supportsReasoningTextPrefill: true,
  requestParameters,
  listModels: genericBackend.listModels,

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
    // vLLM completions default max_tokens to 16 and omit usage unless stream_options asks for it.
    if (body.max_tokens === undefined) body.max_tokens = DEFAULT_MAX_TOKENS;
    body.stream_options = { include_usage: true };
    if (request.logprobs > 0) body.logprobs = Math.min(20, Math.max(1, Math.floor(request.logprobs)));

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
    const tokenizeBody = {
      messages,
      add_generation_prompt: addGenerationPrompt === true
    };
    if (typeof config.defaultModel === 'string' && config.defaultModel) {
      tokenizeBody.model = config.defaultModel;
    }
    const chatTemplateKwargs = config?.defaultParams?.chat_template_kwargs;
    if (chatTemplateKwargs && typeof chatTemplateKwargs === 'object' && !Array.isArray(chatTemplateKwargs)) {
      tokenizeBody.chat_template_kwargs = chatTemplateKwargs;
    }

    const tokenized = await tokenize({ config, body: tokenizeBody, fetchImpl, signal });
    if (!Array.isArray(tokenized?.tokens)) throw new Error('vLLM returned no tokens for the chat template');

    const detokenizeBody = { tokens: tokenized.tokens };
    if (typeof config.defaultModel === 'string' && config.defaultModel) {
      detokenizeBody.model = config.defaultModel;
    }
    const detokenized = await detokenize({ config, body: detokenizeBody, fetchImpl, signal });
    if (typeof detokenized?.prompt !== 'string') throw new Error('vLLM returned no prompt from detokenization');

    const roundTrip = await tokenize({
      config,
      body: {
        ...(typeof config.defaultModel === 'string' && config.defaultModel ? { model: config.defaultModel } : {}),
        prompt: detokenized.prompt,
        add_special_tokens: false
      },
      fetchImpl,
      signal
    });
    if (!Array.isArray(roundTrip?.tokens)) throw new Error('vLLM returned no tokens while verifying the chat template');
    if (!sameTokenIds(tokenized.tokens, roundTrip.tokens)) {
      throw new Error('vLLM chat template could not be represented as plain text');
    }

    return detokenized.prompt;
  },

  async getChatTemplateInfo({ config, fetchImpl, signal }) {
    const models = await genericBackend.listModels({ config, fetchImpl, signal });
    return { source: '', caps: {}, model: models[0]?.id || '' };
  },

  countTokens
};
