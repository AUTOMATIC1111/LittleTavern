import {
  EMPTY_CONTINUATION_PROMPT,
  buildPersonaText,
  fieldCategory,
  fieldValue,
  normalizeContextDocument,
  personaFieldForCharacterField,
  substitute
} from './context.js';

export { EMPTY_CONTINUATION_PROMPT } from './context.js';

const MERGE_ROLES = new Set(['system', 'user', 'assistant']);

function messageImageUrls(message, imageUrls) {
  if (!(imageUrls instanceof Map)) return [];
  const images = Array.isArray(message?.extra?.images) ? message.extra.images : [];
  const urls = [];
  for (const image of images) {
    if (!image || image.modelVisible !== true) continue;
    const url = imageUrls.get(image.id);
    if (typeof url === 'string' && url) urls.push(url);
  }
  return urls;
}

function imageParts(urls) {
  return urls.map(url => ({ type: 'image_url', image_url: { url } }));
}

function promptContent(message, text, imageUrls) {
  const urls = messageImageUrls(message, imageUrls);
  if (urls.length === 0) return text;
  const parts = [];
  if (text) parts.push({ type: 'text', text });
  parts.push(...imageParts(urls));
  return parts;
}

function imageMessage(message, imageUrls) {
  const urls = messageImageUrls(message, imageUrls);
  if (urls.length === 0) return null;
  return { role: 'user', content: imageParts(urls) };
}

export function buildPrompt(character, userName, messages, persona, options = {}) {
  return buildPromptWithSegments(character, userName, messages, persona, options).messages;
}

export function buildPromptWithSegments(character, userName, messages, persona, options = {}) {
  return options.layout
    ? buildLayoutPrompt(character, userName, messages, persona, options)
    : buildLegacyPrompt(character, userName, messages, persona, options);
}

function buildLegacyPrompt(character, userName, messages, persona, options) {
  const name = character?.name || 'Character';

  const systemParts = [];
  if (character?.system_prompt) {
    systemParts.push({ category: 'card', text: substitute(character.system_prompt, name, userName) });
  } else {
    systemParts.push({ category: 'system', text: `You are ${name}. Stay in character.` });
  }
  if (character?.description) {
    systemParts.push({ category: 'card', text: substitute(character.description, name, userName) });
  }
  if (character?.personality) {
    systemParts.push({ category: 'card', text: `Personality: ${substitute(character.personality, name, userName)}` });
  }
  if (character?.scenario) {
    systemParts.push({ category: 'card', text: `Scenario: ${substitute(character.scenario, name, userName)}` });
  }
  const personaPart = buildPersonaText(persona, name, userName);
  if (personaPart) systemParts.push({ category: 'persona', text: personaPart });

  const postHistoryParts = [];
  if (character?.post_history_instructions) {
    postHistoryParts.push({ category: 'card', text: substitute(character.post_history_instructions, name, userName) });
  }
  if (persona) {
    const selected = Array.isArray(persona.personaFields) ? persona.personaFields : ['description'];
    const personaPostHistory = String(persona.post_history_instructions ?? '').trim();
    if (selected.includes('post_history_instructions') && personaPostHistory) {
      postHistoryParts.push({ category: 'persona', text: substitute(personaPostHistory, name, userName) });
    }
  }

  const history = [];
  const segments = systemParts.map(part => ({ ...part }));
  for (const message of messages || []) {
    if (message?.is_system) continue;
    if (typeof message?.mes !== 'string') continue;
    const parts = Array.isArray(message.extra?.parts) ? message.extra.parts : [];
    if (!message.is_user && parts.length > 0) {
      expandPartsMessage(message, parts, name, userName, history, segments, options.imageUrls);
      continue;
    }
    const content = substitute(message.mes, name, userName);
    const mapped = {
      role: message.is_user ? 'user' : 'assistant',
      content: message.is_user ? promptContent(message, content, options.imageUrls) : content
    };
    const reasoning = message.extra?.reasoning;
    if (!message.is_user && typeof reasoning === 'string' && reasoning.trim()) {
      const reasoningText = substitute(reasoning, name, userName);
      mapped.reasoning_content = reasoningText;
      segments.push({ category: 'reasoning', text: reasoningText });
    }
    segments.push({ category: message.is_user ? 'user' : 'character', text: content });
    history.push(mapped);
    if (!message.is_user) {
      const images = imageMessage(message, options.imageUrls);
      if (images) history.push(images);
    }
  }

  const prompt = [
    { role: 'system', content: systemParts.map(part => part.text).join('\n\n') },
    ...history
  ];

  for (const part of postHistoryParts) {
    prompt.push({ role: 'system', content: part.text });
    segments.push(part);
  }

  if (options.continuation) {
    prompt.push({ role: 'user', content: EMPTY_CONTINUATION_PROMPT });
    segments.push({ category: 'continuation', text: EMPTY_CONTINUATION_PROMPT });
  }

  appendMessages(prompt, segments, options.append);

  return { messages: prompt, segments };
}

function buildLayoutPrompt(character, userName, messages, persona, options) {
  const layout = normalizeContextDocument(options.layout);
  const name = character?.name || 'Character';
  const list = Array.isArray(messages) ? messages : [];
  const inputIndex = Number.isInteger(options.inputIndex) && options.inputIndex >= 0 && options.inputIndex < list.length
    ? options.inputIndex
    : -1;
  const rendered = [];
  const segments = [];

  for (const block of layout.blocks) {
    if (block.enabled === false) continue;
    if (block.kind === 'comment') continue;

    if (block.kind === 'chat') {
      appendHistory(list, inputIndex, name, userName, rendered, segments, options.imageUrls);
      continue;
    }

    if (block.kind === 'input') {
      appendInput(list, inputIndex, name, userName, rendered, segments, options.imageUrls);
      continue;
    }

    if (block.kind === 'field') {
      const raw = block.field === 'persona'
        ? renderPersonaContent(layout, character, userName, persona)
        : fieldValue(block.field, character, userName, persona);
      if (!raw || !raw.trim()) continue;
      const content = substitute(`${block.before}${raw}${block.after}`, name, userName);
      if (!content.trim()) continue;
      pushRendered(rendered, { role: block.role, content }, true);
      segments.push({ category: fieldCategory(block.field), text: content });
      continue;
    }

    const content = substitute(block.text, name, userName);
    if (!content.trim()) continue;
    pushRendered(rendered, { role: block.role, content }, true);
    segments.push({ category: roleCategory(block.role), text: content });
  }

  appendMessagesToRendered(rendered, segments, options.append);

  return { messages: wrapLooseSystemMessages(mergeRendered(rendered, layout.merge), layout.systemMessage), segments };
}

function renderPersonaContent(layout, character, userName, persona) {
  if (!persona) return '';
  const name = character?.name || 'Character';
  const parts = [];
  for (const block of layout.blocks) {
    if (block.enabled === false || block.kind !== 'field') continue;
    const personaField = personaFieldForCharacterField(block.field);
    if (!personaField) continue;
    const raw = fieldValue(personaField, character, userName, persona);
    if (!raw || !raw.trim()) continue;
    const content = substitute(`${block.before}${raw}${block.after}`, name, userName);
    if (!content.trim()) continue;
    parts.push(content);
  }
  return parts.join('\n\n');
}

function appendMessages(prompt, segments, append) {
  for (const item of append || []) {
    const text = typeof item?.text === 'string' ? item.text : '';
    if (!text.trim()) continue;
    const role = MERGE_ROLES.has(item.role) ? item.role : 'user';
    prompt.push({ role, content: text });
    segments.push({ category: item.category || 'extension', text });
  }
}

function appendMessagesToRendered(rendered, segments, append) {
  for (const item of append || []) {
    const text = typeof item?.text === 'string' ? item.text : '';
    if (!text.trim()) continue;
    const role = MERGE_ROLES.has(item.role) ? item.role : 'user';
    pushRendered(rendered, { role, content: text }, true);
    segments.push({ category: item.category || 'extension', text });
  }
}

function appendHistory(messages, inputIndex, name, userName, rendered, segments, imageUrls) {
  for (let index = 0; index < messages.length; index += 1) {
    if (index === inputIndex) continue;
    const message = messages[index];
    if (message?.is_system) continue;
    if (typeof message?.mes !== 'string') continue;

    const parts = Array.isArray(message.extra?.parts) ? message.extra.parts : [];
    if (!message.is_user && parts.length > 0) {
      const expanded = [];
      expandPartsMessage(message, parts, name, userName, expanded, segments, imageUrls);
      for (const entry of expanded) pushRendered(rendered, entry, false);
      continue;
    }

    const content = substitute(message.mes, name, userName);
    const mapped = {
      role: message.is_user ? 'user' : 'assistant',
      content: message.is_user ? promptContent(message, content, imageUrls) : content
    };
    const reasoning = message.extra?.reasoning;
    if (!message.is_user && typeof reasoning === 'string' && reasoning.trim()) {
      const reasoningText = substitute(reasoning, name, userName);
      mapped.reasoning_content = reasoningText;
      segments.push({ category: 'reasoning', text: reasoningText });
    }
    segments.push({ category: message.is_user ? 'user' : 'character', text: content });
    pushRendered(rendered, mapped, !mapped.reasoning_content);
    if (!message.is_user) {
      const images = imageMessage(message, imageUrls);
      if (images) pushRendered(rendered, images, false);
    }
  }
}

function appendInput(messages, inputIndex, name, userName, rendered, segments, imageUrls) {
  if (inputIndex < 0) return;
  const message = messages[inputIndex];
  if (!message || message.is_user !== true || message.is_system) return;
  if (typeof message.mes !== 'string' || !message.mes.trim()) return;
  const content = substitute(message.mes, name, userName);
  if (!content.trim()) return;
  pushRendered(rendered, { role: 'user', content: promptContent(message, content, imageUrls) }, true);
  segments.push({ category: 'user', text: content });
}

function pushRendered(rendered, message, mergeable) {
  rendered.push({ message, mergeable });
}

function roleCategory(role) {
  if (role === 'user') return 'user';
  if (role === 'assistant') return 'character';
  return 'system';
}

function mergeRendered(rendered, mode) {
  if (mode === 'off') return rendered.map(item => item.message);
  let items = mergeAdjacent(rendered);
  if (mode === 'strict') items = mergeStrict(items);
  return items.map(item => item.message);
}

function mergeAdjacent(items) {
  const output = [];
  for (const item of items) {
    const last = output[output.length - 1];
    if (last && canMerge(last, item)) {
      output[output.length - 1] = {
        message: {
          ...last.message,
          content: `${last.message.content}\n\n${item.message.content}`
        },
        mergeable: true
      };
    } else {
      output.push(item);
    }
  }
  return output;
}

function mergeStrict(items) {
  const systems = items.filter(item => item.message.role === 'system');
  if (systems.length === 0) return mergeAdjacent(items);
  if (systems.some(item => typeof item.message.content !== 'string')) return mergeAdjacent(items);
  if (systems.length === 1 && items[0]?.message.role === 'system') return items;
  const content = systems.map(item => item.message.content).join('\n\n');
  const rest = items.filter(item => item.message.role !== 'system');
  return mergeAdjacent([
    { message: { role: 'system', content }, mergeable: true },
    ...rest
  ]);
}

function canMerge(left, right) {
  if (!left.mergeable || !right.mergeable) return false;
  if (left.message.role !== right.message.role) return false;
  if (!MERGE_ROLES.has(left.message.role)) return false;
  if (typeof left.message.content !== 'string' || typeof right.message.content !== 'string') return false;
  if (left.message.reasoning_content || right.message.reasoning_content) return false;
  return true;
}

function wrapLooseSystemMessages(messages, systemMessage) {
  const before = String(systemMessage?.before ?? '');
  const after = String(systemMessage?.after ?? '');
  let seenNonSystem = false;
  return messages.map(message => {
    if (message?.role !== 'system') {
      seenNonSystem = true;
      return message;
    }
    if (!seenNonSystem) return message;
    if (typeof message.content !== 'string') return message;
    return {
      ...message,
      role: 'user',
      content: `${before}${message.content}${after}`
    };
  });
}

function toolResultText(part) {
  if (typeof part?.result === 'string' && part.result.trim()) return part.result;
  if (typeof part?.display === 'string' && part.display.trim()) return part.display;
  if (typeof part?.error === 'string' && part.error.trim()) return `Error: ${part.error}`;
  return '';
}

function expandPartsMessage(message, parts, name, userName, history, segments, imageUrls) {
  let text = '';
  let reasoning = '';
  let imagesPending = messageImageUrls(message, imageUrls).length > 0;

  const flush = (toolCalls = null) => {
    if (!text && !reasoning && !toolCalls) return;
    const mapped = { role: 'assistant', content: text || (toolCalls ? null : '') };
    if (reasoning) mapped.reasoning_content = reasoning;
    if (toolCalls) mapped.tool_calls = toolCalls;
    history.push(mapped);
    text = '';
    reasoning = '';
  };

  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;

    if (part.type === 'reasoning') {
      const value = String(part.text ?? '');
      if (!value.trim()) continue;
      const replaced = substitute(value, name, userName);
      reasoning = reasoning ? `${reasoning}\n\n${replaced}` : replaced;
      segments.push({ category: 'reasoning', text: replaced });
      continue;
    }

    if (part.type === 'text') {
      const value = String(part.text ?? '');
      if (!value.trim()) continue;
      const replaced = substitute(value, name, userName);
      text = text ? `${text}\n\n${replaced}` : replaced;
      segments.push({ category: 'character', text: replaced });
      continue;
    }

    if (part.type === 'tool') {
      const callName = typeof part.name === 'string' ? part.name : '';
      if (!callName) continue;
      const callId = typeof part.callId === 'string' && part.callId
        ? part.callId
        : `call-${history.length}-${segments.length}`;
      const args = typeof part.arguments === 'string'
        ? part.arguments
        : JSON.stringify(part.arguments ?? {});
      flush([{ id: callId, type: 'function', function: { name: callName, arguments: args } }]);
      const result = substitute(toolResultText(part), name, userName);
      history.push({ role: 'tool', tool_call_id: callId, content: result });
      segments.push({ category: 'tool-call', text: `${callName}(${args})` });
      segments.push({ category: 'tool', text: result });
    }
  }

  flush();

  if (imagesPending) {
    const images = imageMessage(message, imageUrls);
    if (images) history.push(images);
  }
}
