import { normalizeOpenAiLogprobs, openAiLogprobsRequest } from '../../lib/logprobs.js';
import { genericBackend } from '../../lib/backends.js';
import { countTokens } from '../../lib/vllm.js';

const parameterOverrides = {
  max_tokens: {
    name: 'max_tokens',
    label: 'Max tokens',
    type: 'integer',
    group: 'Generation',
    min: 1,
    step: 1,
    description: 'Maximum tokens to generate. vLLM leaves this unlimited by default, which runs to the full model context.'
  },
  reasoning_effort: {
    name: 'reasoning_effort',
    label: 'Reasoning effort',
    type: 'enum',
    group: 'Reasoning',
    options: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    description: 'Effort level accepted by reasoning models. Supported values vary by model.'
  }
};

const extraParameters = [
  { name: 'top_k', label: 'Top K', type: 'integer', group: 'Sampling', min: -1, step: 1, description: 'Limit sampling to the K most likely tokens. -1 or 0 disables.' },
  { name: 'min_p', label: 'Min P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Minimum probability relative to the most likely token. 0 disables.' },
  { name: 'repetition_penalty', label: 'Repetition penalty', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Penalty for repeated tokens. 1 disables.' },
  { name: 'thinking_token_budget', label: 'Thinking token budget', type: 'integer', group: 'Reasoning', min: 0, step: 1, description: 'Cap on thinking tokens for models that support it. 0 disables the cap.' },
  { name: 'include_reasoning', label: 'Include reasoning', type: 'boolean', group: 'Reasoning', description: 'Return the model reasoning in responses. Disabling hides it without stopping the model from thinking.' },
  { name: 'chat_template_kwargs', label: 'Chat template kwargs', type: 'json', group: 'Advanced', description: 'Values passed to the chat template, such as {"enable_thinking": false} for Qwen3.' }
];

const requestParameters = [
  ...genericBackend.requestParameters.map(parameter => parameterOverrides[parameter.name] || parameter),
  ...extraParameters
];

function prepareRequest({ body, prefill }) {
  if (!prefill) return;
  body.continue_final_message = true;
  // vLLM defaults add_generation_prompt to true and rejects continue_final_message unless it is false.
  body.add_generation_prompt = false;
}

export default {
  id: 'vllm',
  name: 'vLLM',
  description: 'vLLM OpenAI-compatible server with token counting.',
  reasoningField: 'reasoning',
  defaultBaseUrl: 'http://localhost:8000/v1',
  baseUrlPlaceholder: 'http://localhost:8000/v1',
  supportsTokenCounting: true,
  supportsModelListing: true,
  supportsLogprobs: true,
  supportsTools: true,
  supportsReasoningPrefill: false,
  supportsReasoningTextPrefill: true,
  requestParameters,
  listModels: genericBackend.listModels,
  countTokens,
  logprobsRequest: openAiLogprobsRequest,
  normalizeLogprobs: normalizeOpenAiLogprobs,
  prepareRequest
};
