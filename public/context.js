import { isPlainObject } from './primitives.js';
import { MacroRun } from './macros.js';

export const CONTEXT_FORMAT = 'littletavern.context';
export const CONTEXT_VERSION = 1;
export const MAX_BLOCK_TEXT = 200000;
export const MAX_BLOCK_LABEL = 120;
export const MAX_LIFECYCLE_TEXT = 50000;
export const MAX_BLOCKS = 200;

const LEGACY_GROUP_PREAMBLE_BLOCK_ID = 'group-preamble';
export const GROUP_CHARACTERS_BLOCK_ID = 'group-characters';
export const GROUP_SPEAKER_BLOCK_ID = 'group-speaker';

export const BLOCK_KINDS = ['text', 'comment', 'field', 'chat', 'input', 'macros', GROUP_CHARACTERS_BLOCK_ID, GROUP_SPEAKER_BLOCK_ID];
export const BLOCK_ROLES = ['system', 'user', 'assistant'];

export const ROLE_OPTIONS = [
  { id: 'system', label: 'System' },
  { id: 'user', label: 'User' },
  { id: 'assistant', label: 'Assistant' }
];

export const INLINE_DEFINITIONS_FIELD_ID = 'inline.definitions';
export const GROUP_FIELD_ID = 'group';

export const FIELD_DEFINITIONS = [
  { id: INLINE_DEFINITIONS_FIELD_ID, label: 'Inline function calling definitions', description: 'Definitions for functions that extensions ask the model to call inline in its reply text.' },
  { id: 'character.description', label: 'Description', description: 'Description text from the character definition.' },
  { id: 'character.personality', label: 'Personality', description: 'Personality text from the character definition.' },
  { id: 'character.scenario', label: 'Scenario', description: 'Scenario text from the character definition.' },
  { id: 'character.system_prompt', label: 'System prompt', description: 'System prompt from the character definition. Omitted when empty.' },
  { id: 'character.mes_example', label: 'Example messages', description: 'Example dialogue from the character definition.' },
  { id: 'character.post_history_instructions', label: 'Post-history instructions', description: 'Instructions from the character definition, sent where this section is placed.' },
  { id: 'lorebook.before_char', label: 'Lorebooks: before character', description: 'Activated lorebook entries placed at this position. Omitted when empty.' },
  { id: 'lorebook.after_char', label: 'Lorebooks: after character', description: 'Activated lorebook entries placed at this position. Omitted when empty.' },
  { id: 'persona', label: 'Persona description', description: 'Renders the persona fields using the character sections, in their order and before/after text.' }
];

export const PERSONA_FIELD_LABELS = {
  description: 'Description',
  personality: 'Personality',
  scenario: 'Scenario',
  mes_example: 'Example messages',
  system_prompt: 'System prompt'
};

export const EMPTY_CONTINUATION_PROMPT = '[The user did not write anything. Continue the scene by writing more as an additional response.]';

export const DEFAULT_SYSTEM_MESSAGE = Object.freeze({
  before: '<System>',
  after: '</System>'
});

export const DEFAULT_LOREBOOK_MESSAGE = Object.freeze({
  before: '',
  after: '',
  role: 'system'
});

export const DEFAULT_GROUP_CHARACTER_ITEM = Object.freeze({
  label: 'Character',
  before: '<Character name="{{char}}">\n',
  after: '\n</Character>\n',
  placeholder: 'Inserted character definition'
});

export const DEFAULT_GROUP_PREAMBLE_TEXT = 'This is a group chat with multiple characters: {{group}}. Only one character speaks at a time. Whenever the speaker changes, write <speaker>Character Name</speaker> immediately before that character\'s speech. You do not need to repeat the tag when the same character continues speaking. Use only the character names listed here. Do not write dialogue or actions for {{user}}.';

export const DEFAULT_GROUP_CHARACTERS_BEFORE = `<Group>\n${DEFAULT_GROUP_PREAMBLE_TEXT}`;

export const DEFAULT_GROUP_CHARACTERS_AFTER = '</Group>';

export const DEFAULT_GROUP_CURRENT_SPEAKER_TEXT = 'Current speaker: {{speaker}}. Use <speaker> macro when it\'s time for another character to speak.';

function groupChatMuted(context) {
  const characters = context?.chat?.characters;
  return !Array.isArray(characters) || characters.length === 0;
}

export const GROUP_CHARACTERS_BLOCK_DEFINITION = Object.freeze({
  id: GROUP_CHARACTERS_BLOCK_ID,
  label: 'Group chat characters',
  description: 'Every group chat character definition, including the chat origin character, with a shared group preamble. Rendered only in group chats.',
  role: 'system',
  text: '',
  before: DEFAULT_GROUP_CHARACTERS_BEFORE,
  after: DEFAULT_GROUP_CHARACTERS_AFTER,
  item: DEFAULT_GROUP_CHARACTER_ITEM,
  itemBefore: DEFAULT_GROUP_CHARACTER_ITEM.before,
  itemAfter: DEFAULT_GROUP_CHARACTER_ITEM.after,
  wrapper: true,
  mergeText: true,
  removable: false,
  place: 'beforeKind',
  beforeKind: 'chat',
  order: 5,
  muted: groupChatMuted
});

export const GROUP_SPEAKER_BLOCK_DEFINITION = Object.freeze({
  id: GROUP_SPEAKER_BLOCK_ID,
  label: 'Group chat current speaker',
  description: 'Reminds the model who spoke last. Placeholder: {{speaker}}. Rendered only in group chats.',
  role: 'system',
  text: DEFAULT_GROUP_CURRENT_SPEAKER_TEXT,
  removable: false,
  place: 'end',
  order: 20,
  muted: groupChatMuted
});

export const DEFAULT_MACRO_DEFINITIONS_MESSAGE = Object.freeze({
  before: [
    '<Macros>',
    'You can include scene macros in your reply. A macro is a plain text tag that changes the scene state.',
    '',
    'Write exactly like this:',
    '{{macro_example}}',
    'Only the macros listed below are available. Write each macro directly in your reply text in the form its example shows. Do not use XML attributes. Prefer the inline macro form over the fallback function form. Use the fallback function form only if you cannot write the inline macro. Only the macros listed below can be written inline. Other function tools are not macros and must be used through the function API when needed. Do not write inline tags for tools that are not listed below. You can write multiple macros one after another. Do not wrap them in backticks or code blocks. Do not explain them.',
    'All other tools cannot be used as macros because their results must be returned to you. Call them as tools.',
    '',
    ''
  ].join('\n'),
  after: '\n</Macros>',
  role: 'system'
});

export const DEFAULT_MACRO_MESSAGE = Object.freeze({
  before: '<Macro>\n',
  after: '\n</Macro>\n'
});

export const MACRO_BLOCK_ID = 'macros';

export const MACRO_BLOCK_DEFINITION = Object.freeze({
  id: MACRO_BLOCK_ID,
  label: 'Macro definitions',
  description: 'Generated inline macro definitions.',
  role: DEFAULT_MACRO_DEFINITIONS_MESSAGE.role,
  text: '',
  before: DEFAULT_MACRO_DEFINITIONS_MESSAGE.before,
  after: DEFAULT_MACRO_DEFINITIONS_MESSAGE.after,
  item: Object.freeze({
    label: 'Macro',
    before: DEFAULT_MACRO_MESSAGE.before,
    after: DEFAULT_MACRO_MESSAGE.after,
    placeholder: 'Inserted macro definition'
  }),
  itemBefore: DEFAULT_MACRO_MESSAGE.before,
  itemAfter: DEFAULT_MACRO_MESSAGE.after,
  wrapper: true,
  mergeText: true,
  removable: false,
  place: 'afterFirst',
  order: 0
});

export const CORE_BLOCK_DEFINITIONS = Object.freeze([MACRO_BLOCK_DEFINITION, GROUP_CHARACTERS_BLOCK_DEFINITION, GROUP_SPEAKER_BLOCK_DEFINITION]);

export function coreBlockDefinition(kind) {
  return CORE_BLOCK_DEFINITIONS.find(block => block.id === kind) || null;
}

export const DEFAULT_LIFECYCLE_PROMPTS = Object.freeze({
  image_prompt_from_image: {
    label: 'Image prompt from image',
    description: 'Used when turning an image into an image generation prompt.',
    role: 'system',
    text: 'Describe this image as a concise image generation prompt. Focus on the character appearance, face, hair, clothing, pose, framing, lighting, and art style. Do not mention emotions, expression, dialogue, or explanations. Output only the prompt.'
  },
  image_prompt_from_character: {
    label: 'Image prompt from character',
    description: 'Used when turning character fields and the first greeting into an image generation prompt.',
    role: 'system',
    text: 'Turn the following character description, personality, scenario, and first greeting into one concise image generation prompt. Describe the character appearance, face, hair, clothing, pose, framing, lighting, and art style. Do not mention emotions, expression, dialogue, or explanations. Output only the prompt.'
  },
  impersonate: {
    label: 'Impersonate',
    description: 'Added when generating a message as the user.',
    role: 'user',
    text: 'Write the next message as the user. Output only the message text, in the user\'s voice and style, without role labels, speaker names, or commentary. Do not write the character\'s reply.'
  },
  impersonate_draft: {
    label: 'Continue user draft',
    description: 'Added when continuing the user\'s unsent draft. The draft is appended after this text.',
    role: 'user',
    text: 'Continue the user\'s unsent draft message exactly from the point where it stops, even if it ends mid-word, mid-sentence, or inside a quote. Output only the continuation, starting with the next character. If the continuation begins a new word, include the required leading space; only omit it when continuing inside a word. Preserve punctuation, whitespace, capitalization, and Markdown formatting. Do not repeat or restate the draft and do not add commentary.'
  },
  continue_character: {
    label: 'Continue character message',
    description: 'Added when continuing a character message.',
    role: 'user',
    text: 'Continue the last message exactly from the point where it stops, even if it ends mid-word, mid-sentence, or inside a quote. Output only the continuation text, starting with the next character. If the continuation begins a new word, include the required leading space; only omit it when continuing inside a word. Preserve punctuation, whitespace, capitalization, and Markdown formatting, and use the same formatting on additional lines where appropriate. Close any open italic or bold span where the formatted text ends, not at the end of the message; for example, close italics before quoted dialogue begins. Do not repeat or restate any part of the last message, do not switch speakers, and do not add commentary.'
  },
  continue_user: {
    label: 'Continue user message',
    description: 'Added when continuing a user message.',
    role: 'user',
    text: 'Continue the user\'s last message exactly from the point where it stops, even if it ends mid-word, mid-sentence, or inside a quote. Output only the continuation of that user message, starting with the next character. If the continuation begins a new word, include the required leading space; only omit it when continuing inside a word. Preserve punctuation, whitespace, capitalization, and Markdown formatting, and use the same formatting on additional lines where appropriate. Close any open italic or bold span where the formatted text ends, not at the end of the message; for example, close italics before quoted dialogue begins. Do not write an assistant reply, do not switch speakers, do not repeat or restate any part of the last message, and do not add commentary.'
  },
  continue_empty: {
    label: 'Empty input',
    description: 'Added when generating with an empty input.',
    role: 'user',
    text: EMPTY_CONTINUATION_PROMPT
  }
});

const FIELD_IDS = new Set(FIELD_DEFINITIONS.map(field => field.id));
const KIND_IDS = new Set(BLOCK_KINDS);
const ROLE_IDS = new Set(BLOCK_ROLES);
const EXTENSION_ID = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9._-]{0,99}$/;
const MAX_EXTENSION_PROMPTS = 32;

export function isExtensionBlockKind(kind) {
  return typeof kind === 'string' && EXTENSION_ID.test(kind);
}

export function blockRequires(block) {
  const declared = typeof block?.requires === 'string' ? block.requires.trim() : '';
  if (declared) return declared;
  const kind = typeof block?.kind === 'string' ? block.kind : '';
  const dot = kind.indexOf('.');
  return dot > 0 ? kind.slice(0, dot) : '';
}

export function contextDepthStates(blocks) {
  const states = new Map();
  if (!Array.isArray(blocks)) return states;
  let afterChat = false;
  let chainStarted = false;
  let previousEnabled = false;
  for (const block of blocks) {
    if (!isPlainObject(block)) continue;
    if (block.kind === 'chat') {
      afterChat = true;
      chainStarted = false;
      previousEnabled = false;
      continue;
    }
    if (!afterChat) continue;
    if (block.kind === 'input') {
      chainStarted = true;
      previousEnabled = false;
      continue;
    }
    if (block.kind === 'comment') continue;
    const available = !chainStarted || previousEnabled;
    chainStarted = true;
    const enabled = available && block.depthEnabled === true;
    states.set(block, {
      available,
      enabled,
      depth: enabled ? normalizeBlockDepth(block.depth) : 0
    });
    previousEnabled = enabled;
  }
  return states;
}

function textValue(value, limit) {
  return typeof value === 'string' ? value.slice(0, limit) : '';
}

export function normalizeBlockDepth(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.round(number));
}

function requiresValue(value) {
  return typeof value === 'string' ? value.trim().slice(0, 100) : '';
}

function uniqueId(value, usedIds) {
  const base = typeof value === 'string' && value.trim() ? value.trim().slice(0, 80) : 'block';
  let candidate = base;
  let counter = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

function defaultPromptEntry(key) {
  const definition = DEFAULT_LIFECYCLE_PROMPTS[key];
  return { enabled: false, role: definition.role, text: definition.text };
}

const DEFAULT_IDENTITY_TEXT = 'You are {{char}}. Stay in character.';

function normalizeSystemMessage(input) {
  const source = isPlainObject(input) ? input : {};
  return {
    before: typeof source.before === 'string' ? source.before.slice(0, MAX_BLOCK_TEXT) : DEFAULT_SYSTEM_MESSAGE.before,
    after: typeof source.after === 'string' ? source.after.slice(0, MAX_BLOCK_TEXT) : DEFAULT_SYSTEM_MESSAGE.after
  };
}

function normalizeLorebookMessage(input) {
  const source = isPlainObject(input) ? input : {};
  return {
    before: typeof source.before === 'string' ? source.before.slice(0, MAX_BLOCK_TEXT) : DEFAULT_LOREBOOK_MESSAGE.before,
    after: typeof source.after === 'string' ? source.after.slice(0, MAX_BLOCK_TEXT) : DEFAULT_LOREBOOK_MESSAGE.after,
    role: ROLE_IDS.has(source.role) ? source.role : DEFAULT_LOREBOOK_MESSAGE.role
  };
}

function legacyGroupCharacterMessage(input) {
  const source = isPlainObject(input) ? input : {};
  return {
    before: typeof source.before === 'string' ? source.before.slice(0, MAX_BLOCK_TEXT) : '',
    after: typeof source.after === 'string' ? source.after.slice(0, MAX_BLOCK_TEXT) : '',
    role: ROLE_IDS.has(source.role) ? source.role : 'system'
  };
}

function legacyGroupPreamble(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return '';
  return trimmed.startsWith('<Group>') ? trimmed : `<Group>\n${trimmed}`;
}

export function createDefaultContext() {
  const prompts = {};
  for (const key of Object.keys(DEFAULT_LIFECYCLE_PROMPTS)) prompts[key] = defaultPromptEntry(key);
  return {
    format: CONTEXT_FORMAT,
    version: CONTEXT_VERSION,
    systemMessage: { ...DEFAULT_SYSTEM_MESSAGE },
    lorebookMessage: { ...DEFAULT_LOREBOOK_MESSAGE },
    blocks: [
      { id: 'identity', kind: 'text', enabled: true, role: 'system', label: '', field: '', before: '', after: '', text: DEFAULT_IDENTITY_TEXT, reasoning: '' },
      { id: MACRO_BLOCK_ID, kind: MACRO_BLOCK_ID, enabled: true, role: MACRO_BLOCK_DEFINITION.role, label: '', field: '', before: MACRO_BLOCK_DEFINITION.before, after: MACRO_BLOCK_DEFINITION.after, text: '', reasoning: '', itemBefore: MACRO_BLOCK_DEFINITION.itemBefore, itemAfter: MACRO_BLOCK_DEFINITION.itemAfter },
      { id: 'inline-definitions', kind: 'field', enabled: true, role: 'system', label: '', field: INLINE_DEFINITIONS_FIELD_ID, before: '', after: '', text: '' },
      { id: 'description', kind: 'field', enabled: true, role: 'user', label: '', field: 'character.description', before: '', after: '', text: '' },
      { id: 'personality', kind: 'field', enabled: true, role: 'user', label: '', field: 'character.personality', before: 'Personality: ', after: '', text: '' },
      { id: 'scenario', kind: 'field', enabled: true, role: 'user', label: '', field: 'character.scenario', before: 'Scenario: ', after: '', text: '' },
      { id: GROUP_CHARACTERS_BLOCK_ID, kind: GROUP_CHARACTERS_BLOCK_ID, enabled: true, role: GROUP_CHARACTERS_BLOCK_DEFINITION.role, label: '', field: '', before: DEFAULT_GROUP_CHARACTERS_BEFORE, after: DEFAULT_GROUP_CHARACTERS_AFTER, text: '', reasoning: '', itemBefore: DEFAULT_GROUP_CHARACTER_ITEM.before, itemAfter: DEFAULT_GROUP_CHARACTER_ITEM.after },
      { id: 'persona', kind: 'field', enabled: true, role: 'user', label: '', field: 'persona', before: '', after: '', text: '' },
      { id: 'example-messages', kind: 'field', enabled: true, role: 'user', label: '', field: 'character.mes_example', before: '', after: '', text: '' },
      { id: 'chat', kind: 'chat', enabled: true, role: 'system', label: '', field: '', before: '', after: '', text: '' },
      { id: 'input', kind: 'input', enabled: true, role: 'user', label: '', field: '', before: '', after: '', text: '' },
      { id: 'card-post-history', kind: 'field', enabled: true, role: 'user', label: '', field: 'character.post_history_instructions', before: '', after: '', text: '' },
      { id: GROUP_SPEAKER_BLOCK_ID, kind: GROUP_SPEAKER_BLOCK_ID, enabled: true, role: GROUP_SPEAKER_BLOCK_DEFINITION.role, label: '', field: '', before: '', after: '', text: DEFAULT_GROUP_CURRENT_SPEAKER_TEXT, reasoning: '' }
    ].map(block => (
      block.kind === 'chat' || block.kind === 'input'
        ? block
        : { depth: 0, depthEnabled: false, ...block }
    )),
    prompts
  };
}

function normalizeBlock(block, usedIds) {
  if (!isPlainObject(block)) return null;
  const requestedKind = typeof block.kind === 'string' ? block.kind : '';
  const kind = KIND_IDS.has(requestedKind) || isExtensionBlockKind(requestedKind) ? requestedKind : 'text';
  const extensionKind = isExtensionBlockKind(kind);
  if (kind === 'field' && block.field === 'character.identity') {
    return normalizeBlock({ ...block, kind: 'text', field: '', before: '', after: '', text: DEFAULT_IDENTITY_TEXT }, usedIds);
  }
  if (kind === 'field' && block.field === 'character.name') return null;
  if (kind === 'field' && block.field === GROUP_FIELD_ID) {
    return normalizeBlock({ ...block, kind: GROUP_CHARACTERS_BLOCK_ID, field: '', role: 'system' }, usedIds);
  }
  const role = kind === 'input' ? 'user' : (ROLE_IDS.has(block.role) ? block.role : 'system');
  const requestedField = typeof block.field === 'string' ? block.field : '';
  const mappedField = requestedField.startsWith('persona.') ? 'persona' : requestedField;
  const field = FIELD_IDS.has(mappedField) ? mappedField : '';
  const inferredRequires = extensionKind ? kind.slice(0, kind.indexOf('.')) : '';
  const normalized = {
    id: uniqueId(block.id, usedIds),
    kind,
    enabled: kind === 'chat' || kind === 'input' || kind === 'comment' ? true : block.enabled !== false,
    role,
    label: textValue(block.label, MAX_BLOCK_LABEL),
    field: kind === 'field' ? (field || 'character.description') : '',
    before: textValue(block.before, MAX_BLOCK_TEXT),
    after: textValue(block.after, MAX_BLOCK_TEXT),
    text: textValue(block.text, MAX_BLOCK_TEXT),
    reasoning: textValue(block.reasoning, MAX_BLOCK_TEXT),
    requires: requiresValue(block.requires) || inferredRequires
  };
  if (kind !== 'chat' && kind !== 'input') {
    normalized.depthEnabled = block.depthEnabled === true;
    normalized.depth = normalizeBlockDepth(block.depth);
  }
  if (kind === 'chat' || kind === 'input') {
    normalized.label = '';
    normalized.text = '';
    normalized.field = '';
    normalized.before = '';
    normalized.after = '';
  }
  if (kind === 'text' || kind === 'comment') {
    normalized.field = '';
    normalized.before = '';
    normalized.after = '';
  }
  if (extensionKind || coreBlockDefinition(kind)?.item) {
    normalized.itemBefore = textValue(block.itemBefore, MAX_BLOCK_TEXT);
    normalized.itemAfter = textValue(block.itemAfter, MAX_BLOCK_TEXT);
  }
  if (kind === MACRO_BLOCK_ID) {
    normalized.field = '';
    normalized.text = '';
    normalized.reasoning = '';
    normalized.itemBefore = textValue(block.itemBefore, MAX_BLOCK_TEXT);
    normalized.itemAfter = textValue(block.itemAfter, MAX_BLOCK_TEXT);
  }
  if (kind !== 'text') normalized.reasoning = '';
  if (extensionKind || coreBlockDefinition(kind)) {
    for (const key of ['text', 'before', 'after', 'itemBefore', 'itemAfter']) {
      if (typeof block[key] !== 'string') delete normalized[key];
    }
  }
  if (extensionKind) normalized.label = '';
  if (kind === 'field') {
    normalized.text = '';
  }
  return normalized;
}

export function normalizeContextDocument(input) {
  const source = isPlainObject(input) ? input : {};
  const legacyGroupCharacters = legacyGroupCharacterMessage(source.groupCharacterMessage);
  let legacyPreamble = null;
  let sourceBlocks = null;
  if (Array.isArray(source.blocks)) {
    sourceBlocks = [];
    for (const block of source.blocks) {
      if (block?.kind === LEGACY_GROUP_PREAMBLE_BLOCK_ID) {
        if (!legacyPreamble) {
          legacyPreamble = {
            text: typeof block.text === 'string' ? block.text : DEFAULT_GROUP_PREAMBLE_TEXT,
            enabled: block.enabled !== false
          };
        }
        continue;
      }
      sourceBlocks.push(block);
    }
  }
  const usedIds = new Set();
  let blocks = [];

  if (sourceBlocks) {
    for (const block of sourceBlocks.slice(0, MAX_BLOCKS)) {
      const normalized = normalizeBlock(block, usedIds);
      if (normalized) blocks.push(normalized);
    }
  } else {
    blocks = createDefaultContext().blocks.map(block => normalizeBlock(block, usedIds));
  }

  let chatIndex = blocks.findIndex(block => block.kind === 'chat');
  if (chatIndex === -1) {
    const inputIndex = blocks.findIndex(block => block.kind === 'input');
    const insertAt = inputIndex === -1 ? blocks.length : inputIndex;
    blocks.splice(insertAt, 0, {
      id: uniqueId('chat', usedIds),
      kind: 'chat',
      enabled: true,
      role: 'system',
      label: '',
      field: '',
      before: '',
      after: '',
      text: '',
      requires: ''
    });
    chatIndex = insertAt;
  }
  blocks = blocks.filter((block, index) => block.kind !== 'chat' || index === chatIndex);
  chatIndex = blocks.findIndex(block => block.kind === 'chat');

  let inputIndex = blocks.findIndex(block => block.kind === 'input');
  if (inputIndex === -1) {
    const insertAt = chatIndex + 1;
    blocks.splice(insertAt, 0, {
      id: uniqueId('input', usedIds),
      kind: 'input',
      enabled: true,
      role: 'user',
      label: '',
      field: '',
      before: '',
      after: '',
      text: '',
      requires: ''
    });
    inputIndex = insertAt;
  }
  blocks = blocks.filter((block, index) => block.kind !== 'input' || index === inputIndex);
  const inputBlock = blocks.find(block => block.kind === 'input');
  if (inputBlock) inputBlock.enabled = true;

  let personaSeen = false;
  let groupCharactersSeen = false;
  blocks = blocks.filter(block => {
    if (block.kind === GROUP_CHARACTERS_BLOCK_ID) {
      if (groupCharactersSeen) return false;
      groupCharactersSeen = true;
      return true;
    }
    if (block.kind !== 'field') return true;
    if (block.field === 'persona') {
      if (personaSeen) return false;
      personaSeen = true;
    }
    return true;
  });

  const legacyPreambleBefore = legacyPreamble ? (legacyPreamble.enabled ? legacyGroupPreamble(legacyPreamble.text) : '') : null;
  const legacyItemBefore = legacyGroupCharacters.before || DEFAULT_GROUP_CHARACTER_ITEM.before;
  const legacyItemAfter = legacyGroupCharacters.after || DEFAULT_GROUP_CHARACTER_ITEM.after;
  const groupCharactersBlock = blocks.find(block => block.kind === GROUP_CHARACTERS_BLOCK_ID);
  if (groupCharactersBlock) {
    const hadItemBefore = typeof groupCharactersBlock.itemBefore === 'string';
    const hadItemAfter = typeof groupCharactersBlock.itemAfter === 'string';
    if (!hadItemBefore || !groupCharactersBlock.itemBefore) groupCharactersBlock.itemBefore = legacyItemBefore;
    if (!hadItemAfter || !groupCharactersBlock.itemAfter) groupCharactersBlock.itemAfter = legacyItemAfter;
    if (!hadItemBefore && !hadItemAfter && legacyGroupCharacters.role !== 'system') {
      groupCharactersBlock.role = legacyGroupCharacters.role;
    }
    if (legacyPreamble) {
      const currentBefore = typeof groupCharactersBlock.before === 'string' ? groupCharactersBlock.before : '';
      groupCharactersBlock.before = [legacyPreambleBefore, currentBefore].filter(Boolean).join('\n\n');
    }
  } else if (legacyGroupCharacters.before || legacyGroupCharacters.after || legacyGroupCharacters.role !== 'system' || legacyPreamble) {
    const insertAt = blocks.findIndex(block => block.kind === 'chat');
    const insertBefore = legacyPreamble
      ? legacyPreambleBefore
      : DEFAULT_GROUP_CHARACTERS_BEFORE;
    blocks.splice(insertAt === -1 ? blocks.length : insertAt, 0, {
      id: uniqueId(GROUP_CHARACTERS_BLOCK_ID, usedIds),
      kind: GROUP_CHARACTERS_BLOCK_ID,
      enabled: true,
      role: legacyGroupCharacters.role,
      label: '',
      field: '',
      before: insertBefore,
      after: DEFAULT_GROUP_CHARACTERS_AFTER,
      text: '',
      itemBefore: legacyItemBefore,
      itemAfter: legacyItemAfter,
      depth: 0,
      depthEnabled: false,
      requires: ''
    });
  }

  const prompts = {};
  const sourcePrompts = isPlainObject(source.prompts) ? source.prompts : {};
  for (const key of Object.keys(DEFAULT_LIFECYCLE_PROMPTS)) {
    const definition = DEFAULT_LIFECYCLE_PROMPTS[key];
    const entry = isPlainObject(sourcePrompts[key]) ? sourcePrompts[key] : {};
    prompts[key] = {
      enabled: entry.enabled === true,
      role: ROLE_IDS.has(entry.role) ? entry.role : definition.role,
      text: typeof entry.text === 'string' ? entry.text.slice(0, MAX_LIFECYCLE_TEXT) : definition.text
    };
  }

  let extensionPrompts = 0;
  for (const [key, entry] of Object.entries(sourcePrompts)) {
    if (Object.prototype.hasOwnProperty.call(prompts, key)) continue;
    if (!EXTENSION_ID.test(key) || extensionPrompts >= MAX_EXTENSION_PROMPTS) continue;
    if (!isPlainObject(entry)) continue;
    prompts[key] = {
      enabled: entry.enabled === true,
      role: ROLE_IDS.has(entry.role) ? entry.role : 'system',
      text: textValue(entry.text, MAX_LIFECYCLE_TEXT)
    };
    if (typeof entry.before === 'string' || typeof entry.after === 'string') {
      prompts[key].before = textValue(entry.before, MAX_LIFECYCLE_TEXT);
      prompts[key].after = textValue(entry.after, MAX_LIFECYCLE_TEXT);
    }
    extensionPrompts += 1;
  }

  return {
    format: CONTEXT_FORMAT,
    version: CONTEXT_VERSION,
    systemMessage: normalizeSystemMessage(source.systemMessage),
    lorebookMessage: normalizeLorebookMessage(source.lorebookMessage),
    blocks,
    prompts
  };
}

export function stripManagedBlockDefaults(context, definitionFor) {
  if (!context || !Array.isArray(context.blocks) || typeof definitionFor !== 'function') return context;
  let changed = false;
  const blocks = context.blocks.map(block => {
    const definition = definitionFor(block?.kind);
    if (!definition) return block;
    const next = { ...block };
    if (typeof definition.text === 'string' && next.text === definition.text) delete next.text;
    if (definition.wrapper) {
      if (typeof definition.before === 'string' && next.before === definition.before) delete next.before;
      if (typeof definition.after === 'string' && next.after === definition.after) delete next.after;
    }
    if (definition.item) {
      if (typeof definition.itemBefore === 'string' && next.itemBefore === definition.itemBefore) delete next.itemBefore;
      if (typeof definition.itemAfter === 'string' && next.itemAfter === definition.itemAfter) delete next.itemAfter;
    }
    if (Object.keys(next).length !== Object.keys(block).length) changed = true;
    return next;
  });
  return changed ? { ...context, blocks } : context;
}

export function serializeContextTemplate(context, name = '') {
  const normalized = normalizeContextDocument(context);
  const template = {
    format: CONTEXT_FORMAT,
    application: 'LittleTavern',
    version: CONTEXT_VERSION,
    systemMessage: normalized.systemMessage,
    lorebookMessage: normalized.lorebookMessage,
    blocks: normalized.blocks,
    prompts: normalized.prompts
  };
  if (typeof name === 'string' && name.trim()) template.name = name.trim().slice(0, 64);
  return template;
}

export function contextTemplateName(text) {
  try {
    const parsed = JSON.parse(String(text ?? ''));
    return typeof parsed?.name === 'string' ? parsed.name.trim().slice(0, 64) : '';
  } catch {
    return '';
  }
}

export function parseContextTemplate(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Template is not valid JSON.');
  }
  if (!isPlainObject(parsed)) throw new Error('Template must be a JSON object.');
  if (parsed.format !== CONTEXT_FORMAT) {
    throw new Error('Not a LittleTavern context template.');
  }
  const version = Number(parsed.version);
  if (!Number.isInteger(version) || version < 1) {
    throw new Error('Template version is missing or invalid.');
  }
  if (version > CONTEXT_VERSION) {
    throw new Error('Template was made by a newer LittleTavern version.');
  }
  return normalizeContextDocument(parsed);
}

export function substitute(text, characterName, userName, run, groupNames) {
  const active = run && typeof run.resolve === 'function'
    ? run
    : new MacroRun({ characterName, userName, groupNames });
  return active.resolve(text);
}

function personaSelected(persona) {
  return Array.isArray(persona?.personaFields) ? persona.personaFields : ['description'];
}

export function buildPersonaText(persona, characterName, userName, run) {
  if (!persona) return '';
  const selected = personaSelected(persona);
  const parts = [];
  for (const [field, label] of Object.entries(PERSONA_FIELD_LABELS)) {
    if (!selected.includes(field)) continue;
    const text = String(persona[field] ?? '').trim();
    if (!text) continue;
    parts.push(`${label}: ${substitute(text, characterName, userName, run)}`);
  }
  if (!parts.length) return '';
  return `User persona (${persona.name || userName}):\n${parts.join('\n\n')}`;
}

export function fieldValue(fieldId, character, userName, persona, run) {
  const name = character?.name || 'Character';
  const systemPrompt = String(character?.system_prompt ?? '');
  switch (fieldId) {
    case 'character.description':
      return String(character?.description ?? '');
    case 'character.personality':
      return String(character?.personality ?? '');
    case 'character.scenario':
      return String(character?.scenario ?? '');
    case 'character.system_prompt':
      return systemPrompt;
    case 'character.mes_example':
      return String(character?.mes_example ?? '');
    case 'character.post_history_instructions':
      return String(character?.post_history_instructions ?? '');
    case 'persona':
      return buildPersonaText(persona, name, userName, run);
    case 'persona.name':
      return String(persona?.name ?? '');
    case 'persona.description':
      return personaSelected(persona).includes('description') ? String(persona?.description ?? '') : '';
    case 'persona.personality':
      return personaSelected(persona).includes('personality') ? String(persona?.personality ?? '') : '';
    case 'persona.scenario':
      return personaSelected(persona).includes('scenario') ? String(persona?.scenario ?? '') : '';
    case 'persona.system_prompt':
      return personaSelected(persona).includes('system_prompt') ? String(persona?.system_prompt ?? '') : '';
    case 'persona.mes_example':
      return personaSelected(persona).includes('mes_example') ? String(persona?.mes_example ?? '') : '';
    case 'persona.post_history_instructions':
      return personaSelected(persona).includes('post_history_instructions') ? String(persona?.post_history_instructions ?? '') : '';
    default:
      return '';
  }
}

export function fieldCategory(fieldId) {
  return String(fieldId ?? '').startsWith('persona') ? 'persona' : 'card';
}

export function personaFieldForCharacterField(fieldId) {
  switch (fieldId) {
    case 'character.system_prompt':
      return 'persona.system_prompt';
    case 'character.description':
      return 'persona.description';
    case 'character.personality':
      return 'persona.personality';
    case 'character.scenario':
      return 'persona.scenario';
    case 'character.mes_example':
      return 'persona.mes_example';
    case 'character.post_history_instructions':
      return 'persona.post_history_instructions';
    default:
      return '';
  }
}
