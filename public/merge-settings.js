import { isPlainObject } from './primitives.js';

export const DEFAULT_MERGE_SETTINGS = Object.freeze({
  adjacent: 'merge',
  system: 'user'
});

export const MERGE_ADJACENT_OPTIONS = Object.freeze([
  { id: 'keep', label: 'Keep', description: 'Leaves consecutive messages with the same role as separate messages.' },
  { id: 'merge', label: 'Merge', description: 'Combines consecutive messages with the same role into one message.' }
]);

export const MERGE_SYSTEM_OPTIONS = Object.freeze([
  { id: 'keep', label: 'Keep', description: 'Leaves system messages where they appear in the conversation.' },
  { id: 'top', label: 'Put at top', description: 'Moves system messages that appear after the conversation starts to the beginning.' },
  { id: 'user', label: 'Treat as user message', description: 'Sends system messages that appear after the conversation starts with the user role, wrapped in the System Message text from CNTX > Prompt Overrides.' }
]);

const ADJACENT_IDS = new Set(MERGE_ADJACENT_OPTIONS.map(option => option.id));
const SYSTEM_IDS = new Set(MERGE_SYSTEM_OPTIONS.map(option => option.id));

export function normalizeMergeSettings(input) {
  const source = isPlainObject(input) ? input : {};
  return {
    adjacent: ADJACENT_IDS.has(source.adjacent) ? source.adjacent : DEFAULT_MERGE_SETTINGS.adjacent,
    system: SYSTEM_IDS.has(source.system) ? source.system : DEFAULT_MERGE_SETTINGS.system
  };
}
