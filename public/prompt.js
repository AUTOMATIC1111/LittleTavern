const PERSONA_FIELD_LABELS = {
  description: 'Description',
  personality: 'Personality',
  scenario: 'Scenario',
  mes_example: 'Example messages',
  system_prompt: 'System prompt',
  post_history_instructions: 'Post-history instructions'
};

export const EMPTY_CONTINUATION_PROMPT = '[The user did not write anything. Continue the scene by writing more as an additional response.]';

export function buildPrompt(character, userName, messages, persona, options = {}) {
  const name = character?.name || 'Character';

  const systemParts = [];
  if (character?.system_prompt) {
    systemParts.push(substitute(character.system_prompt, name, userName));
  } else {
    systemParts.push(`You are ${name}. Stay in character.`);
  }
  if (character?.description) systemParts.push(substitute(character.description, name, userName));
  if (character?.personality) systemParts.push(`Personality: ${substitute(character.personality, name, userName)}`);
  if (character?.scenario) systemParts.push(`Scenario: ${substitute(character.scenario, name, userName)}`);
  if (character?.post_history_instructions) systemParts.push(substitute(character.post_history_instructions, name, userName));
  const personaPart = buildPersonaPart(persona, name, userName);
  if (personaPart) systemParts.push(personaPart);

  const history = [];
  for (const message of messages || []) {
    if (message?.is_system) continue;
    if (typeof message?.mes !== 'string') continue;
    const mapped = {
      role: message.is_user ? 'user' : 'assistant',
      content: substitute(message.mes, name, userName)
    };
    const reasoning = message.extra?.reasoning;
    if (!message.is_user && typeof reasoning === 'string' && reasoning.trim()) {
      mapped.reasoning_content = substitute(reasoning, name, userName);
    }
    history.push(mapped);
  }

  const prompt = [
    { role: 'system', content: systemParts.join('\n\n') },
    ...history
  ];

  if (options.continuation) {
    prompt.push({ role: 'user', content: EMPTY_CONTINUATION_PROMPT });
  }

  return prompt;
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
