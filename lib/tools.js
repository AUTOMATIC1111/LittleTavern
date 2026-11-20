import { loadCharacterSettings, updateCharacterSettings } from './character-settings.js';
import { isPlainObject } from './objects.js';
import { loadSettings, updateSettings } from './settings.js';

const TOOL_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOOL_SELECTION_KEY = /^(?:group|tool):[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_TOOLS = 128;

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

  await updateSettings(user, settings => {
    settings.tools = tools;
  });
  return { tools };
}

export async function loadToolOverrides(user, characterId) {
  const settings = await loadCharacterSettings(user, characterId);
  const core = isPlainObject(settings.tools) ? settings.tools : {};
  const stored = isPlainObject(core.overrides) ? core.overrides : {};
  const overrides = {};
  for (const [id, enabled] of Object.entries(stored)) {
    if (TOOL_SELECTION_KEY.test(id) && typeof enabled === 'boolean') overrides[id] = enabled;
  }
  return { overrides };
}

export async function saveToolOverrides(user, characterId, input) {
  if (!isPlainObject(input)) throw new Error('overrides must be an object');
  const entries = Object.entries(input);
  if (entries.length > MAX_TOOLS) throw new Error(`At most ${MAX_TOOLS} tool overrides are supported`);

  const overrides = {};
  for (const [id, enabled] of entries) {
    if (!TOOL_SELECTION_KEY.test(id)) throw new Error(`Invalid tool selection id: ${id}`);
    if (typeof enabled !== 'boolean') throw new Error('Tool override state must be a boolean');
    overrides[id] = enabled;
  }

  await updateCharacterSettings(user, characterId, settings => {
    const core = isPlainObject(settings.tools) ? settings.tools : {};
    if (entries.length === 0) delete core.overrides;
    else core.overrides = overrides;
    if (Object.keys(core).length === 0) delete settings.tools;
    else settings.tools = core;
  });
  return { overrides };
}
