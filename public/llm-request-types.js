import { isPlainObject } from './primitives.js';

const REQUEST_TYPE_ID = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const MAX_DESCRIPTION = 200;

export const CORE_LLM_REQUEST_TYPES = Object.freeze({
  chat: Object.freeze({ description: 'Generates the assistant reply in a chat.' }),
  'image-prompt': Object.freeze({ description: 'Writes an image generation prompt from chat context or a reference image.' })
});

export function isLlmRequestTypeId(value) {
  return typeof value === 'string' && REQUEST_TYPE_ID.test(value);
}

function normalizeDescription(value) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text || text.length > MAX_DESCRIPTION) return '';
  return text;
}

export function normalizeLlmRequestTypes(value) {
  if (!isPlainObject(value)) return {};

  const types = {};
  for (const [id, entry] of Object.entries(value)) {
    if (!isLlmRequestTypeId(id) || !isPlainObject(entry)) continue;
    const description = normalizeDescription(entry.description);
    if (!description) continue;
    types[id] = { description };
  }
  return types;
}

export function requireLlmRequestType(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('llmRequestType is required');
  }
  const id = value.trim();
  if (!isLlmRequestTypeId(id)) throw new Error(`Invalid llmRequestType: ${id}`);
  return id;
}
