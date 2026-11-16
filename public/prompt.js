const PERSONA_FIELD_LABELS = {
  description: 'Description',
  personality: 'Personality',
  scenario: 'Scenario',
  mes_example: 'Example messages',
  system_prompt: 'System prompt'
};

export const EMPTY_CONTINUATION_PROMPT = '[The user did not write anything. Continue the scene by writing more as an additional response.]';

export function buildPrompt(character, userName, messages, persona, options = {}) {
  return buildPromptWithSegments(character, userName, messages, persona, options).messages;
}

export function buildPromptWithSegments(character, userName, messages, persona, options = {}) {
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
  const personaPart = buildPersonaPart(persona, name, userName);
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
      expandPartsMessage(message, parts, name, userName, history, segments);
      continue;
    }
    const content = substitute(message.mes, name, userName);
    const mapped = {
      role: message.is_user ? 'user' : 'assistant',
      content
    };
    const reasoning = message.extra?.reasoning;
    if (!message.is_user && typeof reasoning === 'string' && reasoning.trim()) {
      const reasoningText = substitute(reasoning, name, userName);
      mapped.reasoning_content = reasoningText;
      segments.push({ category: 'reasoning', text: reasoningText });
    }
    segments.push({ category: message.is_user ? 'user' : 'character', text: content });
    history.push(mapped);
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

  return { messages: prompt, segments };
}

function toolResultText(part) {
  if (typeof part?.result === 'string' && part.result.trim()) return part.result;
  if (typeof part?.display === 'string' && part.display.trim()) return part.display;
  if (typeof part?.error === 'string' && part.error.trim()) return `Error: ${part.error}`;
  return '';
}

function expandPartsMessage(message, parts, name, userName, history, segments) {
  let text = '';
  let reasoning = '';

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
}

function buildPersonaPart(persona, characterName, userName) {
  if (!persona) return '';
  const selected = Array.isArray(persona.personaFields) ? persona.personaFields : ['description'];
  const parts = [];
  for (const [field, label] of Object.entries(PERSONA_FIELD_LABELS)) {
    if (!selected.includes(field)) continue;
    const text = String(persona[field] ?? '').trim();
    if (!text) continue;
    parts.push(`${label}: ${substitute(text, characterName, userName)}`);
  }
  if (!parts.length) return '';
  return `User persona (${persona.name || userName}):\n${parts.join('\n\n')}`;
}

function substitute(text, characterName, userName) {
  return String(text ?? '')
    .replace(/\{\{char\}\}/gi, characterName)
    .replace(/\{\{user\}\}/gi, userName);
}
