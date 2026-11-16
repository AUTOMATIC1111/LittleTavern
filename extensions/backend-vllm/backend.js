import { normalizeOpenAiLogprobs, openAiLogprobsRequest } from '../../lib/logprobs.js';

export default {
  id: 'vllm',
  name: 'vLLM',
  description: 'vLLM OpenAI-compatible server.',
  reasoningField: 'reasoning',
  defaultBaseUrl: 'http://localhost:8000/v1',
  baseUrlPlaceholder: 'http://localhost:8000/v1',
  supportsTokenCounting: false,
  supportsLogprobs: true,
  logprobsRequest: openAiLogprobsRequest,
  normalizeLogprobs: normalizeOpenAiLogprobs
};
