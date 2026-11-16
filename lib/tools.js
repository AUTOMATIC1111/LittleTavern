import { loadSettings, saveSettings } from './settings.js';

const TOOL_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_TOOLS = 128;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export async function loadToolStates(user) {
  const settings = await loadSettings(user);
  const stored = isPlainObject(settings.tools) ? settings.tools : {};
  const tools = {};
  for (const [id, enabled] of Object.entries(stored)) {
    if (TOOL_ID.test(id) && typeof enabled === 'boolean') tools[id] = enabled;
  }
  return { tools };
}

export async function saveToolStates(user, input) {
  if (!isPlainObject(input)) throw new Error('tools must be an object');
  const entries = Object.entries(input);
  if (entries.length > MAX_TOOLS) throw new Error(`At most ${MAX_TOOLS} tools are supported`);

  const tools = {};
  for (const [id, enabled] of entries) {
    if (!TOOL_ID.test(id)) throw new Error(`Invalid tool id: ${id}`);
    if (typeof enabled !== 'boolean') throw new Error('Tool enabled state must be a boolean');
    tools[id] = enabled;
  }

  const settings = await loadSettings(user);
  settings.tools = tools;
  await saveSettings(user, settings);
  return { tools };
}
