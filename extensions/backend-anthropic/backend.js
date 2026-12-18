import { createHash } from 'node:crypto';
import {
  applyAnthropicHeaders,
  anthropicEndpoint,
  buildAnthropicBody,
  countAnthropicTokens,
  listAnthropicModels,
  translateAnthropicResponse
} from '../../lib/anthropic.js';

const requestParameters = [
  { name: 'temperature', label: 'Temperature', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Controls randomness. Higher values are more random.' },
  { name: 'top_p', label: 'Top P', type: 'number', group: 'Sampling', min: 0, max: 1, step: 0.01, description: 'Nucleus sampling cumulative probability. 1 disables.' },
  { name: 'top_k', label: 'Top K', type: 'integer', group: 'Sampling', min: 0, step: 1, description: 'Limit sampling to the K most likely tokens. 0 disables.' },
  { name: 'max_tokens', label: 'Max tokens', type: 'integer', group: 'Generation', min: 1, step: 1, description: 'Maximum tokens to generate. Defaults to 4096 when unset.' },
  { name: 'stop', label: 'Stop sequences', type: 'string-list', group: 'Generation', description: 'One stopping string per line.' },
  { name: 'reasoning_effort', label: 'Reasoning effort', type: 'enum', group: 'Reasoning', options: ['none', 'low', 'medium', 'high', 'max'], description: 'Maps to Anthropic output configuration. none disables extended thinking.' },
  { name: 'thinking', label: 'Thinking', type: 'json', group: 'Reasoning', description: 'Anthropic extended thinking object, for example {"type":"enabled","budget_tokens":4096}. Overrides reasoning effort.' },
  { name: 'output_config', label: 'Output config', type: 'json', group: 'Reasoning', description: 'Anthropic output configuration object, for example {"effort":"high"}. Overrides reasoning effort.' }
];

const connectionOptions = [
  {
    name: 'opencodeSession',
    label: 'OpenCode session headers',
    type: 'boolean',
    default: false,
    description: 'Send x-opencode-session with a stable conversation id for OpenCode Go and Zen Anthropic endpoints.'
  }
];

function sessionId(messages) {
  const anchor = Array.isArray(messages)
    ? (messages.find(message => message && message.role !== 'system' && message.role !== 'tool') ?? messages[0])
    : null;
  const source = anchor ? JSON.stringify([anchor.role, anchor.content]) : 'default';
  return `tavern-${createHash('sha256').update(source).digest('hex').slice(0, 32)}`;
}

function requestHeaders({ config, messages }) {
  if (config.options?.opencodeSession !== true) return null;
  return {
    'User-Agent': 'LittleTavern/0.1.0',
    'x-opencode-session': sessionId(messages)
  };
}

function prepareRequest({ config, body, headers, request }) {
  const converted = buildAnthropicBody(body);
  for (const key of Object.keys(body)) delete body[key];
  Object.assign(body, converted);

  request.url = anthropicEndpoint(config.baseUrl, 'messages');
  applyAnthropicHeaders(headers, config);
}

async function request({ config, model, url, headers, body, fetchImpl, signal }) {
  const upstream = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
    redirect: 'error'
  });
  return translateAnthropicResponse(upstream, config.defaultModel || model);
}

export default {
  id: 'anthropic',
  name: 'Anthropic',
  description: 'Anthropic Messages API and compatible endpoints.',
  reasoningField: 'none',
  reasoningPlacement: 'none',
  defaultBaseUrl: 'https://api.anthropic.com',
  baseUrlPlaceholder: 'https://api.anthropic.com',
  apiKeyPlaceholder: 'sk-ant-...',
  supportsTokenCounting: true,
  supportsModelListing: true,
  supportsLogprobs: false,
  requiresApiKey: false,
  reasoningSignatures: true,
  requestParameters,
  connectionOptions,
  requestHeaders,
  prepareRequest,
  request,
  listModels: listAnthropicModels,
  countTokens: countAnthropicTokens
};
