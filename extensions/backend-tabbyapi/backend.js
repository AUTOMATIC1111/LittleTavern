import { normalizeOpenAiLogprobs } from '../../lib/logprobs.js';
import { listModels, countTokens } from '../../lib/tabby.js';

function logprobsRequest(count) {
  return { logprobs: count, top_logprobs: count };
}

const PREFILL_FIELDS = {
  reasoning: 'reasoning_content',
  reasoning_text: 'content'
};

function prepareRequest({ body, prefill }) {
  const field = PREFILL_FIELDS[prefill];
  if (field) {
    body.continue_final_message = field;
    // TabbyAPI returns HTTP 422 when continue_final_message is sent without add_generation_prompt false.
    body.add_generation_prompt = false;
  }
  if (body.stream && body.return_progress === undefined) body.return_progress = true;
}

const requestParameters = [
  { name: 'temperature', label: 'Temperature', type: 'number', group: 'Sampling', min: 0, max: 10, step: 0.01, description: 'Controls randomness. Higher values are more random.' },
  { name: 'top_p', label: 'Top P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Nucleus sampling cumulative probability. 1 disables.' },
  { name: 'top_k', label: 'Top K', type: 'integer', group: 'Sampling', min: -1, max: 200, step: 1, description: 'Limit sampling to the K most likely tokens. -1 disables.' },
  { name: 'min_p', label: 'Min P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Minimum probability relative to the most likely token. 0 disables.' },
  { name: 'typical_p', label: 'Typical P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Locally typical sampling probability. 1 disables.' },
  { name: 'top_a', label: 'Top A', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Top A sampling threshold. 0 disables.' },
  { name: 'tfs', label: 'Tail free sampling', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Tail free sampling z value. 1 disables.' },
  { name: 'skew', label: 'Skew', type: 'number', group: 'Sampling', min: -1, max: 1, step: 0.01, description: 'Skew sampling shift. 0 disables.' },
  { name: 'temperature_last', label: 'Temperature last', type: 'boolean', group: 'Sampling', description: 'Apply temperature after other samplers.' },
  { name: 'xtc_probability', label: 'XTC probability', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Chance for XTC token removal. 0 disables.' },
  { name: 'xtc_threshold', label: 'XTC threshold', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Minimum probability threshold for XTC.' },
  { name: 'frequency_penalty', label: 'Frequency penalty', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Penalty based on token frequency. 0 disables.' },
  { name: 'presence_penalty', label: 'Presence penalty', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Penalty based on whether a token appeared. 0 disables.' },
  { name: 'repetition_penalty', label: 'Repetition penalty', type: 'number', group: 'Sampling', min: 0, max: 2, step: 0.01, description: 'Penalty for repeated tokens. 1 disables.' },
  { name: 'penalty_range', label: 'Penalty range', type: 'integer', group: 'Sampling', min: 0, step: 1, description: 'Number of recent tokens considered by repetition penalties.' },
  { name: 'dry_multiplier', label: 'DRY multiplier', type: 'number', group: 'Sampling', min: 0, max: 5, step: 0.01, description: 'DRY repetition penalty multiplier. 0 disables.' },
  { name: 'dry_base', label: 'DRY base', type: 'number', group: 'Sampling', min: 1, max: 5, step: 0.01, description: 'Base value for the DRY repetition penalty.' },
  { name: 'dry_allowed_length', label: 'DRY allowed length', type: 'integer', group: 'Sampling', min: 0, max: 64, step: 1, description: 'Repeating sequences up to this length are not penalized.' },
  { name: 'dry_penalty_last_n', label: 'DRY penalty last N', type: 'integer', group: 'Sampling', min: -1, step: 1, description: 'Tokens scanned for DRY repetition. -1 scans the whole context.' },
  { name: 'mirostat_mode', label: 'Mirostat mode', type: 'enum', group: 'Sampling', options: [{ value: 0, label: 'Disabled' }, { value: 1, label: 'Mirostat' }, { value: 2, label: 'Mirostat 2.0' }] },
  { name: 'mirostat_tau', label: 'Mirostat tau', type: 'number', group: 'Sampling', min: 0, max: 20, step: 0.01, description: 'Mirostat target entropy.' },
  { name: 'mirostat_eta', label: 'Mirostat eta', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Mirostat learning rate.' },
  { name: 'max_tokens', label: 'Max tokens', type: 'integer', group: 'Generation', min: 0, step: 1, description: 'Maximum tokens to generate.' },
  { name: 'min_tokens', label: 'Min tokens', type: 'integer', group: 'Generation', min: 0, step: 1, description: 'Minimum tokens to generate before stopping sequences apply.' },
  { name: 'stop', label: 'Stop sequences', type: 'string-list', group: 'Generation', description: 'One stopping string per line.' },
  { name: 'ban_eos_token', label: 'Ignore EOS', type: 'boolean', group: 'Generation', description: 'Continue generating past end-of-sequence tokens.' },
  { name: 'add_bos_token', label: 'Add BOS token', type: 'boolean', group: 'Generation', description: 'Add a BOS token to the prompt.' },
  { name: 'logit_bias', label: 'Logit bias', type: 'json', group: 'Advanced', description: 'Token or string logit bias object.' },
  { name: 'json_schema', label: 'JSON schema', type: 'json', group: 'Advanced', description: 'JSON schema used to constrain generation.' },
  { name: 'regex_pattern', label: 'Regex pattern', type: 'text', group: 'Advanced', description: 'Regular expression used to constrain generation.' },
  { name: 'grammar_string', label: 'Grammar', type: 'text', group: 'Advanced', description: 'Lark or GBNF grammar for constrained generation.' },
  { name: 'response_format', label: 'Response format', type: 'json', group: 'Advanced', description: 'OpenAI response format object.' },
  { name: 'chat_template_kwargs', label: 'Chat template kwargs', type: 'json', group: 'Advanced', description: 'Extra values passed to the chat template.' },
  { name: 'reasoning_effort', label: 'Reasoning effort', type: 'enum', group: 'Reasoning', options: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], description: 'Reasoning effort passed to the chat template. Supported values depend on the model.' },
  { name: 'enable_thinking', label: 'Enable thinking', type: 'boolean', group: 'Reasoning', description: 'Toggle reasoning for models that support it.' },
  { name: 'reasoning_budget_tokens', label: 'Reasoning token budget', type: 'integer', group: 'Reasoning', min: -1, step: 1, description: 'Cap on reasoning tokens. 0 ends reasoning immediately, negative defers to the server default.' },
  { name: 'parallel_tool_calls', label: 'Parallel tool calls', type: 'boolean', group: 'Advanced', description: 'Allow multiple tool calls in one response.' },
  { name: 'loop_detect', label: 'Loop detection', type: 'boolean', group: 'Advanced', description: 'Stop generation when output starts repeating the same text.' },
  { name: 'cache_salt', label: 'Cache salt', type: 'text', group: 'Advanced', description: 'Tenant salt mixed into prefix cache hashing.' }
];

export default {
  id: 'tabbyapi',
  name: 'TabbyAPI',
  description: 'TabbyAPI OpenAI-compatible server with vision-aware model listing and exact token counting.',
  reasoningField: 'reasoning_content',
  reasoningPlacement: 'all',
  defaultBaseUrl: 'http://localhost:5000/v1',
  baseUrlPlaceholder: 'http://localhost:5000/v1',
  supportsTokenCounting: true,
  supportsModelListing: true,
  supportsLogprobs: true,
  supportsTools: true,
  supportsReasoningPrefill: true,
  supportsReasoningTextPrefill: true,
  requestParameters,
  listModels,
  countTokens,
  logprobsRequest,
  normalizeLogprobs: normalizeOpenAiLogprobs,
  prepareRequest
};
