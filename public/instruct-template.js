import { isPlainObject } from './primitives.js';

export const NAMES_BEHAVIOR = ['none', 'force', 'always'];
export const MAX_INSTRUCT_NAME = 100;
export const MAX_INSTRUCT_SEQUENCE = 4000;
export const MAX_INSTRUCT_REGEX = 512;

export const INSTRUCT_TEMPLATE_DEFAULTS = Object.freeze({
  input_sequence: '',
  input_suffix: '',
  output_sequence: '',
  output_suffix: '',
  system_sequence: '',
  system_suffix: '',
  last_system_sequence: '',
  first_input_sequence: '',
  last_input_sequence: '',
  first_output_sequence: '',
  last_output_sequence: '',
  story_string_prefix: '',
  story_string_suffix: '',
  reasoning_start: '',
  reasoning_end: '',
  include_past_reasoning: false,
  stop_sequence: '',
  wrap: true,
  macro: true,
  names_behavior: 'force',
  system_same_as_user: false,
  sequences_as_stop_strings: true,
  user_alignment_message: '',
  activation_regex: '',
  skip_examples: false,
  user_continuation_unsupported: false
});

export const INSTRUCT_TEMPLATE_FIELDS = Object.freeze([
  'input_sequence',
  'input_suffix',
  'output_sequence',
  'output_suffix',
  'system_sequence',
  'system_suffix',
  'last_system_sequence',
  'first_input_sequence',
  'last_input_sequence',
  'first_output_sequence',
  'last_output_sequence',
  'story_string_prefix',
  'story_string_suffix',
  'reasoning_start',
  'reasoning_end',
  'stop_sequence',
  'user_alignment_message',
  'activation_regex'
]);

const BOOLEAN_FIELDS = [
  'wrap',
  'macro',
  'system_same_as_user',
  'sequences_as_stop_strings',
  'skip_examples',
  'include_past_reasoning',
  'user_continuation_unsupported'
];

const REMOVED_FIELDS = new Set([
  'enabled',
  'preset',
  'bind_to_context',
  'derived',
  'separator_sequence',
  'names',
  'names_force_groups',
  'system_sequence_prefix',
  'system_sequence_suffix'
]);

function text(value, maxLength = MAX_INSTRUCT_SEQUENCE) {
  return String(value ?? '').slice(0, maxLength);
}

function nameValue(value, fallback) {
  const name = String(value ?? '').trim() || String(fallback ?? '').trim() || 'Template';
  return name.slice(0, MAX_INSTRUCT_NAME);
}

function migrate(source) {
  const result = { ...source };
  if (result.separator_sequence !== undefined) {
    if (!result.output_suffix) result.output_suffix = result.separator_sequence;
    delete result.separator_sequence;
  }
  if (result.after_assistant_system) {
    result.output_suffix = `${result.output_suffix || ''}${result.after_assistant_system}`;
  }
  delete result.after_assistant_system;
  if (result.names !== undefined || result.names_force_groups !== undefined) {
    const names = result.names === true;
    const forceGroups = result.names_force_groups === true;
    result.names_behavior = names ? 'always' : (forceGroups ? 'force' : 'none');
    delete result.names;
    delete result.names_force_groups;
  }
  delete result.system_sequence_prefix;
  delete result.system_sequence_suffix;
  return result;
}

export function isInstructTemplate(value) {
  if (!isPlainObject(value)) return false;
  if (typeof value.name !== 'string' || !value.name.trim()) return false;
  return typeof value.input_sequence === 'string' && typeof value.output_sequence === 'string';
}

export function extractInstructTemplate(value, fileName = '') {
  if (!isPlainObject(value)) throw new Error('Template must be an object');
  const fallback = String(fileName || '').replace(/\.json$/i, '').trim();
  if (isInstructTemplate(value)) {
    return normalizeInstructTemplate(value, fallback);
  }
  if (isInstructTemplate(value.instruct)) {
    return normalizeInstructTemplate(value.instruct, fallback);
  }
  throw new Error('No instruct template found');
}

export function normalizeInstructTemplate(value, fallbackName = '') {
  const source = migrate(isPlainObject(value) ? value : {});
  const result = {
    ...INSTRUCT_TEMPLATE_DEFAULTS,
    name: nameValue(source.name, fallbackName)
  };

  for (const field of INSTRUCT_TEMPLATE_FIELDS) {
    const maxLength = field === 'activation_regex' ? MAX_INSTRUCT_REGEX : MAX_INSTRUCT_SEQUENCE;
    result[field] = text(source[field], maxLength);
  }
  for (const field of BOOLEAN_FIELDS) {
    result[field] = typeof source[field] === 'boolean'
      ? source[field]
      : INSTRUCT_TEMPLATE_DEFAULTS[field] === true;
  }
  result.names_behavior = NAMES_BEHAVIOR.includes(source.names_behavior)
    ? source.names_behavior
    : INSTRUCT_TEMPLATE_DEFAULTS.names_behavior;

  for (const [key, entry] of Object.entries(source)) {
    if (key === 'name' || key in result || REMOVED_FIELDS.has(key)) continue;
    if (key.startsWith('_') || key === 'constructor' || key === 'prototype') continue;
    result[key] = entry;
  }

  return result;
}

export function serializeInstructTemplate(value) {
  const template = normalizeInstructTemplate(value);
  const result = { ...template };
  for (const key of REMOVED_FIELDS) delete result[key];
  return result;
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(part => part && (part.type === 'text' || part.type === 'input_text') && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n');
}

function messageRole(message) {
  const role = typeof message?.role === 'string' ? message.role.trim() : '';
  if (role === 'developer') return 'system';
  if (role === 'assistant' || role === 'system' || role === 'user') return role;
  return 'user';
}

function messageName(message, role, options) {
  if (typeof message?.name === 'string' && message.name.trim()) return message.name.trim();
  if (role === 'assistant') return String(options.charName || 'Assistant').trim() || 'Assistant';
  if (role === 'user') return String(options.userName || 'User').trim() || 'User';
  return 'System';
}

function substitute(textValue, name, options) {
  if (!textValue) return '';
  return textValue
    .replace(/\{\{name\}\}/gi, name)
    .replace(/\{\{char\}\}/gi, options.charName || name)
    .replace(/\{\{user\}\}/gi, options.userName || name);
}

function includeName(role, template, options) {
  if (role === 'system') return false;
  if (template.names_behavior === 'always') return true;
  if (template.names_behavior !== 'force') return false;
  return role === 'assistant' && (options.group === true || options.forceAvatar === true);
}

function replaceMacros(value, name, template, options) {
  return template.macro ? substitute(value, name, options) : value;
}

function pushPart(parts, text, role, template) {
  if (!text) return;
  parts.push({ text, role, template });
}

function wrapMessageParts(textValue, role, name, template, options, sequenceRole = role, omitSuffix = false, pastReasoning = '') {
  let prefix = '';
  let suffix = '';
  if (sequenceRole === 'system') {
    const useUser = template.system_same_as_user;
    prefix = useUser ? template.input_sequence : template.system_sequence;
    suffix = useUser ? template.input_suffix : template.system_suffix;
  } else if (sequenceRole === 'assistant') {
    prefix = template.output_sequence;
    suffix = template.output_suffix;
  } else {
    prefix = options.lastUser && template.last_input_sequence
      ? template.last_input_sequence
      : template.input_sequence;
    suffix = template.input_suffix;
  }
  prefix = replaceMacros(prefix, name, template, options);
  suffix = replaceMacros(suffix, name, template, options);
  const reasoningStart = template.reasoning_start || '';
  const reasoningEnd = template.reasoning_end || '';
  if (pastReasoning && sequenceRole === 'assistant') {
    if (reasoningEnd && prefix.endsWith(reasoningEnd)) {
      prefix = `${prefix.slice(0, -reasoningEnd.length)}${pastReasoning}${reasoningEnd}`;
    } else {
      textValue = withPastReasoning(textValue, pastReasoning, template);
    }
  } else if (!pastReasoning
    && sequenceRole === 'assistant'
    && matchingXmlReasoning(reasoningStart, reasoningEnd)
    && !prefix.includes(reasoningStart + reasoningEnd)) {
    prefix += reasoningStart + reasoningEnd;
  }
  if (omitSuffix) suffix = '';
  else if (!suffix && template.wrap) suffix = '\n';
  const content = includeName(role, template, options) ? `${name}: ${textValue}` : textValue;
  const separator = template.wrap ? '\n' : '';
  const body = content + suffix;
  const parts = [];
  if (prefix) {
    pushPart(parts, prefix, sequenceRole, true);
    if (body) pushPart(parts, separator, sequenceRole, true);
  }
  pushPart(parts, content, role, false);
  pushPart(parts, suffix, sequenceRole, true);
  return parts;
}

function matchingXmlReasoning(start, end) {
  const match = String(end || '').match(/^<\/([a-zA-Z][\w-]*)>$/);
  return Boolean(match && start === `<${match[1]}>`);
}

function withPastReasoning(content, reasoning, template) {
  const start = template.reasoning_start || '';
  const end = template.reasoning_end || '';
  if (start || end) return `${start}${reasoning}${end}${content}`;
  if (!content) return reasoning;
  return reasoning.endsWith('\n') ? `${reasoning}${content}` : `${reasoning}\n${content}`;
}

function generationPrefixParts(template, name, options, outputEndsWithNewline = false) {
  let sequence = replaceMacros(template.last_output_sequence || template.output_sequence, name, template, options);
  if (!sequence) return [];
  const reasoningStart = template.reasoning_start || '';
  const reasoningEnd = template.reasoning_end || '';
  if (matchingXmlReasoning(reasoningStart, reasoningEnd)
    && !sequence.endsWith(reasoningStart)
    && !sequence.includes(reasoningStart + reasoningEnd)) {
    sequence += reasoningStart;
  }
  const leading = template.wrap && !outputEndsWithNewline ? '\n' : '';
  const trailing = template.wrap ? '\n' : '';
  const withName = includeName('assistant', template, options);
  let textValue;
  if (withName) {
    const between = template.wrap ? '\n' : '';
    textValue = `${leading}${sequence}${between}${name}:`;
    if (template.wrap) textValue = textValue.trimEnd();
  } else {
    textValue = `${leading}${sequence}${trailing}`;
  }
  return textValue ? [{ text: textValue, role: 'assistant', template: true }] : [];
}

function partsText(parts) {
  return parts.map(part => part.text).join('');
}

function sectionsFor(parts) {
  return parts.map(part => ({
    text: part.text,
    role: part.role,
    template: part.template === true
  }));
}

export function instructPromptNames(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const assistant = list.find(message => message?.role === 'assistant'
    && typeof message.name === 'string' && message.name.trim());
  const user = list.find(message => message?.role === 'user'
    && typeof message.name === 'string' && message.name.trim());
  return {
    charName: assistant ? assistant.name.trim() : '',
    userName: user ? user.name.trim() : ''
  };
}

function mergeRoleEntries(entries, template, options) {
  const result = [];
  for (const entry of entries) {
    const last = result[result.length - 1];
    if (last
      && last.mergeable !== false
      && entry.mergeable !== false
      && last.role === entry.role
      && (last.name === entry.name || !includeName(entry.role, template, options))) {
      last.content = [last.content, entry.content].filter(Boolean).join('\n\n');
      last.reasoning = [last.reasoning, entry.reasoning].filter(Boolean).join('\n\n');
      last.hasToolCalls = last.hasToolCalls === true || entry.hasToolCalls === true;
      continue;
    }
    result.push({ ...entry });
  }
  return result;
}

export function renderInstructPrompt(messages, value, options = {}) {
  return renderInstructPromptSections(messages, value, options).text;
}

export function renderInstructPromptSections(messages, value, options = {}) {
  const template = normalizeInstructTemplate(value);
  const list = Array.isArray(messages) ? messages : [];
  const context = {
    charName: String(options.charName || '').trim(),
    userName: String(options.userName || '').trim(),
    group: options.group === true,
    impersonate: options.impersonate === true,
    forceAvatar: options.forceAvatar === true,
    continuation: options.continuation === true
  };

  const prepared = [];
  for (const message of list) {
    if (!isPlainObject(message)) continue;
    const role = messageRole(message);
    if (role === 'tool') continue;
    const content = messageText(message.content);
    const name = messageName(message, role, context);
    const reasoning = typeof message.reasoning_content === 'string'
      ? message.reasoning_content
      : (typeof message.reasoning === 'string' ? message.reasoning : '');
    const hasToolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
    prepared.push({ role, content, name, reasoning, hasToolCalls, mergeable: message.mergeable });
  }

  const merged = options.mergeAdjacent === false ? prepared : mergeRoleEntries(prepared, template, context);
  let index = 0;
  const leading = [];
  while (index < merged.length && merged[index].role === 'system') {
    leading.push(merged[index]);
    index += 1;
  }

  const parts = [];
  if (leading.length > 0) {
    const storyText = leading.map(item => item.content).filter(Boolean).join('\n');
    let story = storyText;
    if (template.user_alignment_message) {
      story = story ? `${story}\n${template.user_alignment_message}` : template.user_alignment_message;
    }
    const prefix = replaceMacros(template.story_string_prefix || template.system_sequence, context.charName || 'System', template, context);
    const suffix = replaceMacros(template.story_string_suffix || template.system_suffix, context.charName || 'System', template, context);
    const separator = template.wrap ? '\n' : '';
    if (prefix) {
      pushPart(parts, prefix, 'system', true);
      pushPart(parts, separator, 'system', true);
    }
    pushPart(parts, story, 'system', false);
    pushPart(parts, suffix, 'system', true);
  }

  const userIndexes = merged
    .map((item, itemIndex) => (item.role === 'user' ? itemIndex : -1))
    .filter(itemIndex => itemIndex >= 0);
  const lastUser = userIndexes.length > 0 ? userIndexes[userIndexes.length - 1] : -1;
  const lastIndex = merged.length - 1;
  const openLast = context.continuation && lastIndex >= index;

  for (let itemIndex = index; itemIndex < merged.length; itemIndex += 1) {
    const item = merged[itemIndex];
    const isLastUser = item.role === 'user' && itemIndex === lastUser;
    const open = openLast && itemIndex === lastIndex;
    const includeReasoning = item.role === 'assistant'
      && item.hasToolCalls !== true
      && item.reasoning
      && (open || template.include_past_reasoning === true);
    const pastReasoning = includeReasoning ? item.reasoning : '';
    if (open) {
      parts.push(...wrapMessageParts(item.content, item.role, item.name, template, {
        ...context,
        lastUser: isLastUser
      }, item.role, true, pastReasoning));
      continue;
    }
    if (item.role === 'system' && !template.last_system_sequence) {
      parts.push(...wrapMessageParts(item.content, item.role, item.name, template, context));
      continue;
    }
    parts.push(...wrapMessageParts(item.content, item.role, item.name, template, {
      ...context,
      lastUser: isLastUser
    }, item.role, false, pastReasoning));
  }

  if (!context.continuation) {
    parts.push(...generationPrefixParts(
      template,
      context.charName || 'Assistant',
      context,
      partsText(parts).endsWith('\n')
    ));
  }

  return { text: partsText(parts), sections: sectionsFor(parts) };
}

export function deriveInstructStops(value, options = {}) {
  const template = normalizeInstructTemplate(value);
  const context = {
    charName: String(options.charName || '').trim() || 'Assistant',
    userName: String(options.userName || '').trim() || 'User',
    group: options.group === true,
    impersonate: options.impersonate === true
  };
  const result = [];
  const add = sequence => {
    if (!sequence || !sequence.trim()) return;
    const wrapped = template.wrap ? `\n${sequence}` : sequence;
    const stop = template.macro ? substitute(wrapped, context.charName, context) : wrapped;
    if (!result.includes(stop)) result.push(stop);
  };

  const addLines = sequence => {
    if (typeof sequence !== 'string') return;
    for (const part of sequence.split('\n')) add(part);
  };

  addLines(template.stop_sequence);
  if (template.sequences_as_stop_strings) {
    const sequences = [
      template.input_sequence,
      template.output_sequence,
      template.last_output_sequence,
      template.system_sequence,
      template.last_system_sequence
    ];
    for (const sequence of sequences) addLines(sequence);
  }
  return result;
}

export function emptyInstructTemplate(name) {
  return normalizeInstructTemplate({
    ...INSTRUCT_TEMPLATE_DEFAULTS,
    name
  });
}

export function matchInstructActivationRegex(pattern, model) {
  const source = String(pattern ?? '').trim();
  const target = String(model ?? '').trim();
  if (!source || !target) return null;
  let regex;
  try {
    regex = new RegExp(source, 'i');
  } catch {
    return null;
  }
  return regex.exec(target);
}

export function findInstructTemplateForModel(entries, model, activeId = '') {
  const target = String(model ?? '').trim();
  if (!target || !Array.isArray(entries)) return null;
  const active = entries.find(entry => entry?.id === activeId);
  if (active && matchInstructActivationRegex(active.template?.activation_regex, target)) return null;

  let best = null;
  let bestMatchLength = -1;
  let bestPatternLength = -1;
  for (const entry of entries) {
    if (!entry?.template) continue;
    const pattern = String(entry.template.activation_regex ?? '').trim();
    const match = matchInstructActivationRegex(pattern, target);
    if (!match) continue;
    const matchLength = match[0].length;
    const patternLength = pattern.length;
    if (matchLength > bestMatchLength
      || (matchLength === bestMatchLength && patternLength > bestPatternLength)) {
      best = entry;
      bestMatchLength = matchLength;
      bestPatternLength = patternLength;
    }
  }
  return best;
}

function builtin(id, name, overrides) {
  return normalizeInstructTemplate({ name, ...overrides });
}

export const BUILTIN_INSTRUCT_TEMPLATES = Object.freeze([
  {
    id: 'alpaca',
    template: builtin('alpaca', 'Alpaca', {
      input_sequence: '### Instruction:',
      input_suffix: '\n\n',
      output_sequence: '### Response:',
      output_suffix: '\n\n',
      system_sequence: '### Input:',
      system_suffix: '\n\n',
      story_string_prefix: '### Input:',
      story_string_suffix: '\n\n',
      stop_sequence: '',
      wrap: true,
      macro: true,
      names_behavior: 'force',
      sequences_as_stop_strings: true
    })
  }
]);
