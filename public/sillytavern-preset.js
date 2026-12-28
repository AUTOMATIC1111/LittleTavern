import { isPlainObject } from './primitives.js';
import { CONTEXT_FORMAT, normalizeContextDocument } from './context.js';

const LEGACY_PROMPTS = [
  ['main_prompt', 'main', 'Main Prompt'],
  ['nsfw_prompt', 'nsfw', 'Auxiliary Prompt'],
  ['jailbreak_prompt', 'jailbreak', 'Post-History Instructions']
];

const LEGACY_PROMPT_FIELDS = ['main_prompt', 'nsfw_prompt', 'jailbreak_prompt', 'impersonation_prompt', 'assistant_prefill'];

const LEGACY_SETTING_FIELDS = [
  'temperature',
  'frequency_penalty',
  'presence_penalty',
  'top_p',
  'top_k',
  'top_a',
  'min_p',
  'repetition_penalty',
  'names_in_completion',
  'prompt_order',
  'openai_max_context',
  'openai_max_tokens',
  'max_context_unlocked'
];

function defaultPrompts() {
  return [
    { identifier: 'main', name: 'Main Prompt', role: 'system', content: "Write {{char}}'s next reply in a fictional chat between {{char}} and {{user}}." },
    { identifier: 'nsfw', name: 'Auxiliary Prompt', role: 'system', content: '' },
    { identifier: 'dialogueExamples', name: 'Chat Examples', marker: true },
    { identifier: 'jailbreak', name: 'Post-History Instructions', role: 'system', content: '' },
    { identifier: 'chatHistory', name: 'Chat History', marker: true },
    { identifier: 'worldInfoAfter', name: 'World Info (after)', marker: true },
    { identifier: 'worldInfoBefore', name: 'World Info (before)', marker: true },
    { identifier: 'charDescription', name: 'Char Description', marker: true },
    { identifier: 'charPersonality', name: 'Char Personality', marker: true },
    { identifier: 'scenario', name: 'Scenario', marker: true },
    { identifier: 'personaDescription', name: 'Persona Description', marker: true }
  ];
}

function defaultPromptOrder() {
  return [{
    character_id: 100000,
    order: [
      { identifier: 'main', enabled: true },
      { identifier: 'worldInfoBefore', enabled: true },
      { identifier: 'personaDescription', enabled: true },
      { identifier: 'charDescription', enabled: true },
      { identifier: 'charPersonality', enabled: true },
      { identifier: 'scenario', enabled: true },
      { identifier: 'nsfw', enabled: true },
      { identifier: 'worldInfoAfter', enabled: true },
      { identifier: 'dialogueExamples', enabled: true },
      { identifier: 'chatHistory', enabled: true },
      { identifier: 'jailbreak', enabled: true }
    ]
  }];
}

function hasModernPrompts(value) {
  return Array.isArray(value.prompts)
    && value.prompts.some(prompt => isPlainObject(prompt) && typeof prompt.identifier === 'string');
}

function normalizeSillyTavernPreset(raw) {
  const modern = hasModernPrompts(raw);
  const prompts = modern ? raw.prompts.map(prompt => (isPlainObject(prompt) ? { ...prompt } : prompt)) : defaultPrompts();
  for (const [field, identifier, name] of LEGACY_PROMPTS) {
    if (typeof raw[field] !== 'string' || !raw[field]) continue;
    const existing = prompts.find(prompt => isPlainObject(prompt) && prompt.identifier === identifier);
    if (existing) existing.content = raw[field];
    else prompts.push({ identifier, name, role: 'system', content: raw[field] });
  }
  const normalized = { ...raw, prompts };
  if (!Array.isArray(raw.prompt_order) || raw.prompt_order.length === 0) {
    if (!modern) normalized.prompt_order = defaultPromptOrder();
  }
  return normalized;
}

const MARKER_FIELDS = {
  charDescription: { field: 'character.description' },
  charPersonality: { field: 'character.personality', format: 'personality_format', placeholder: '{{personality}}' },
  scenario: { field: 'character.scenario', format: 'scenario_format', placeholder: '{{scenario}}' },
  personaDescription: { field: 'persona' },
  dialogueExamples: { field: 'character.mes_example' },
  worldInfoBefore: { field: 'lorebook.before_char', role: 'system', label: 'Lorebooks: Before character' },
  worldInfoAfter: { field: 'lorebook.after_char', role: 'system', label: 'Lorebooks: After character' }
};

function cleanContent(value) {
  return String(value ?? '')
    .replace(/\{\{\/\/[\s\S]*?\}\}/g, '')
    .replace(/\{\{trim\}\}/g, '')
    .trim();
}

function processContent(value) {
  return cleanContent(value)
    .replace(/<BOT>/gi, '{{char}}')
    .replace(/<USER>/gi, '{{user}}');
}

function promptName(prompt) {
  return typeof prompt?.name === 'string' ? prompt.name.trim().slice(0, 120) : '';
}

function commentText(value) {
  const matches = String(value ?? '').match(/\{\{\/\/[\s\S]*?\}\}/g);
  if (!matches) return '';
  return matches
    .map(match => match.slice(4, -2).trim())
    .filter(Boolean)
    .join('\n\n');
}

function formatParts(format, placeholder) {
  const text = String(format ?? '');
  const index = text.indexOf(placeholder);
  if (index === -1) return { before: '', after: '' };
  return {
    before: text.slice(0, index).replace(/\{\{trim\}\}/g, ''),
    after: text.slice(index + placeholder.length).replace(/\{\{trim\}\}/g, '')
  };
}

function roleOf(prompt, fallback = 'system') {
  return prompt?.role === 'system' || prompt?.role === 'user' || prompt?.role === 'assistant'
    ? prompt.role
    : fallback;
}

function promptMap(prompts) {
  const map = new Map();
  prompts.forEach((prompt, index) => {
    if (!isPlainObject(prompt)) return;
    const id = typeof prompt.identifier === 'string' && prompt.identifier ? prompt.identifier : `prompt-${index}`;
    if (!map.has(id)) map.set(id, prompt);
  });
  return map;
}

function scoringContent(value) {
  return cleanContent(value).replace(/\{\{setvar::[\s\S]*?\}\}/gi, '').trim();
}

function chooseOrder(raw, prompts) {
  const orders = Array.isArray(raw.prompt_order)
    ? raw.prompt_order.filter(entry => isPlainObject(entry) && Array.isArray(entry.order))
    : [];
  if (orders.length === 0) {
    return prompts.map(prompt => ({ identifier: prompt.identifier, enabled: prompt.enabled !== false }));
  }

  let best = null;
  let bestScore = -1;
  for (const entry of orders) {
    let score = 0;
    for (const item of entry.order) {
      if (!isPlainObject(item)) continue;
      const prompt = prompts.find(candidate => candidate.identifier === item.identifier);
      if (!prompt || prompt.marker) continue;
      if (scoringContent(prompt.content)) score += 1;
    }
    if (score > bestScore) {
      best = entry.order;
      bestScore = score;
    }
  }
  return best || [];
}

function fieldBlock(prompt, index, raw, enabled = true) {
  const marker = MARKER_FIELDS[prompt.identifier];
  if (!marker) return null;
  let before = '';
  let after = '';
  if (marker.format) {
    const parts = formatParts(raw[marker.format], marker.placeholder);
    before = parts.before;
    after = parts.after;
  }
  return {
    id: `st-${prompt.identifier || index}`,
    kind: 'field',
    enabled,
    role: marker.role || roleOf(prompt, 'user'),
    label: marker.label || promptName(prompt),
    field: marker.field,
    before,
    after,
    text: ''
  };
}

function textBlock(prompt, index, content, enabled = true) {
  if (!content) return null;
  return {
    id: `st-${prompt.identifier || index}`,
    kind: 'text',
    enabled,
    role: roleOf(prompt),
    label: promptName(prompt),
    field: '',
    before: '',
    after: '',
    text: content
  };
}

function commentBlock(prompt, index, raw) {
  const text = commentText(raw);
  if (!text) return null;
  return {
    id: `st-${prompt.identifier || index}`,
    kind: 'comment',
    enabled: true,
    role: roleOf(prompt),
    label: promptName(prompt),
    field: '',
    before: '',
    after: '',
    text
  };
}

export function isSillyTavernPreset(value) {
  if (!isPlainObject(value) || value.format === CONTEXT_FORMAT) return false;
  if (typeof value.spec === 'string' && value.spec.startsWith('chara_card')) return false;
  if (hasModernPrompts(value)) {
    return Array.isArray(value.prompt_order)
      || 'temperature' in value
      || 'openai_max_context' in value
      || 'max_context_unlocked' in value;
  }
  const legacyPromptCount = LEGACY_PROMPT_FIELDS.filter(key => typeof value[key] === 'string').length;
  if (legacyPromptCount === 0) return false;
  return legacyPromptCount > 1 || LEGACY_SETTING_FIELDS.some(key => key in value);
}

export function convertSillyTavernPreset(input) {
  if (!isSillyTavernPreset(input)) throw new Error('Not a SillyTavern preset.');
  const raw = normalizeSillyTavernPreset(input);
  const prompts = raw.prompts.filter(isPlainObject);
  const byIdentifier = promptMap(prompts);
  const order = chooseOrder(raw, prompts);
  const blocks = [];
  let hasChat = false;
  let hasInput = false;

  for (const [index, item] of order.entries()) {
    if (!isPlainObject(item)) continue;
    const prompt = byIdentifier.get(item.identifier);
    if (!prompt) continue;
    const enabled = item.enabled !== false;

    if (prompt.marker) {
      if (prompt.identifier === 'chatHistory') {
        if (hasChat) continue;
        blocks.push({ id: 'st-chat', kind: 'chat', enabled: true, role: 'system', field: '', before: '', after: '', text: '' });
        blocks.push({ id: 'st-input', kind: 'input', enabled: true, role: 'user', field: '', before: '', after: '', text: '' });
        hasChat = true;
        hasInput = true;
        continue;
      }
      if (prompt.identifier === 'input') {
        if (hasInput) continue;
        blocks.push({ id: 'st-input', kind: 'input', enabled: true, role: 'user', field: '', before: '', after: '', text: '' });
        hasInput = true;
        continue;
      }
      const field = fieldBlock(prompt, index, raw, enabled);
      if (field) blocks.push(field);
      continue;
    }

    const block = textBlock(prompt, index, processContent(prompt.content), enabled)
      || commentBlock(prompt, index, prompt.content);
    if (block) blocks.push(block);
  }

  if (!hasChat) {
    blocks.push({ id: 'st-chat', kind: 'chat', enabled: true, role: 'system', field: '', before: '', after: '', text: '' });
  }
  if (!hasInput) {
    blocks.push({ id: 'st-input', kind: 'input', enabled: true, role: 'user', field: '', before: '', after: '', text: '' });
  }

  const assistantPrefill = processContent(raw.assistant_prefill);
  if (assistantPrefill) {
    blocks.push({
      id: 'st-assistant-prefill',
      kind: 'text',
      enabled: true,
      role: 'assistant',
      label: 'Assistant prefill',
      field: '',
      before: '',
      after: '',
      text: assistantPrefill
    });
  }

  const contextPrompts = {};
  const impersonation = processContent(raw.impersonation_prompt);
  if (impersonation) contextPrompts.impersonate = { enabled: true, role: 'user', text: impersonation };

  return normalizeContextDocument({
    blocks,
    prompts: contextPrompts
  });
}

export function parseSillyTavernPreset(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text ?? '').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('Preset is not valid JSON.');
  }
  if (!isSillyTavernPreset(parsed)) throw new Error('Not a SillyTavern preset.');
  return convertSillyTavernPreset(parsed);
}
