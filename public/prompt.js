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
