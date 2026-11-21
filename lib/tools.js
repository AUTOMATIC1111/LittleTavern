import { loadCharacterSettings, updateCharacterSettings } from './character-settings.js';
import { isPlainObject } from './objects.js';
import { loadSettings, updateSettings } from './settings.js';

const TOOL_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOOL_SELECTION_KEY = /^(?:group|tool):[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_TOOLS = 128;

function filterToolSelection(stored, pattern) {
  const result = {};
  for (const [id, enabled] of Object.entries(stored)) {
    if (pattern.test(id) && typeof enabled === 'boolean') result[id] = enabled;
  }
  return result;
}

function validateToolSelection(input, pattern, messages) {
  if (!isPlainObject(input)) throw new Error(messages.input);
  const entries = Object.entries(input);
  if (entries.length > MAX_TOOLS) throw new Error(`At most ${MAX_TOOLS} ${messages.limit} are supported`);
  const result = {};
  for (const [id, enabled] of entries) {
    if (!pattern.test(id)) throw new Error(`${messages.invalid}: ${id}`);
    if (typeof enabled !== 'boolean') throw new Error(messages.boolean);
    result[id] = enabled;
  }
  return result;
}

export async function loadToolStates(user) {
  const settings = await loadSettings(user);
  return { tools: filterToolSelection(isPlainObject(settings.tools) ? settings.tools : {}, TOOL_ID) };
}

export async function saveToolStates(user, input) {
  const tools = validateToolSelection(input, TOOL_ID, {
    input: 'tools must be an object',
    limit: 'tools',
    invalid: 'Invalid tool id',
    boolean: 'Tool enabled state must be a boolean'
  });
  await updateSettings(user, settings => {
    settings.tools = tools;
  });
  return { tools };
}

export async function loadToolOverrides(user, characterId) {
  const settings = await loadCharacterSettings(user, characterId);
  const core = isPlainObject(settings.tools) ? settings.tools : {};
  return { overrides: filterToolSelection(isPlainObject(core.overrides) ? core.overrides : {}, TOOL_SELECTION_KEY) };
}

export async function saveToolOverrides(user, characterId, input) {
  const overrides = validateToolSelection(input, TOOL_SELECTION_KEY, {
    input: 'overrides must be an object',
    limit: 'tool overrides',
    invalid: 'Invalid tool selection id',
    boolean: 'Tool override state must be a boolean'
  });
  await updateCharacterSettings(user, characterId, settings => {
    const core = isPlainObject(settings.tools) ? settings.tools : {};
    if (Object.keys(overrides).length === 0) delete core.overrides;
    else core.overrides = overrides;
    if (Object.keys(core).length === 0) delete settings.tools;
    else settings.tools = core;
  });
  return { overrides };
}
