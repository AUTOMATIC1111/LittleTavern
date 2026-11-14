export function buildPrompt(character, userName, messages) {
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

  const history = [];
  for (const message of messages || []) {
    if (message?.is_system) continue;
    if (typeof message?.mes !== 'string') continue;
    history.push({
      role: message.is_user ? 'user' : 'assistant',
      content: substitute(message.mes, name, userName)
    });
  }

  return [
    { role: 'system', content: systemParts.join('\n\n') },
    ...history
  ];
}

function substitute(text, characterName, userName) {
  return String(text ?? '')
    .replace(/\{\{char\}\}/gi, characterName)
    .replace(/\{\{user\}\}/gi, userName);
}
