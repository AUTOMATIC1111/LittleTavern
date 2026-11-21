import { isPlainObject } from './primitives.js';

export const AUTHOR_NOTE_MAX_TEXT = 20000;
export const AUTHOR_NOTE_DEFAULT_DEPTH = 4;
export const AUTHOR_NOTE_MAX_DEPTH = 1000;
export const AUTHOR_NOTE_ROLES = ['system', 'user', 'assistant'];
export const AUTHOR_NOTE_DEFAULT_ROLE = 'system';

export function normalizeAuthorNoteDepth(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return AUTHOR_NOTE_DEFAULT_DEPTH;
  return Math.min(AUTHOR_NOTE_MAX_DEPTH, Math.max(0, Math.round(number)));
}

export function normalizeAuthorNoteRole(value) {
  return AUTHOR_NOTE_ROLES.includes(value) ? value : AUTHOR_NOTE_DEFAULT_ROLE;
}

export function normalizeAuthorNote(value) {
  const source = isPlainObject(value) ? value : {};
  const text = typeof source.text === 'string'
    ? source.text
    : typeof source.prompt === 'string' ? source.prompt : '';
  return {
    enabled: source.enabled !== false,
    text: text.slice(0, AUTHOR_NOTE_MAX_TEXT),
    depth: normalizeAuthorNoteDepth(source.depth),
    role: normalizeAuthorNoteRole(source.role)
  };
}

export function normalizeDepthPrompt(value) {
  if (!isPlainObject(value)) return null;
  const prompt = typeof value.prompt === 'string'
    ? value.prompt
    : typeof value.text === 'string' ? value.text : '';
  return {
    prompt: prompt.slice(0, AUTHOR_NOTE_MAX_TEXT),
    depth: normalizeAuthorNoteDepth(value.depth),
    role: normalizeAuthorNoteRole(value.role)
  };
}

export function depthPromptFromAuthorNote(value) {
  const note = normalizeAuthorNote(value);
  return {
    prompt: note.text,
    depth: note.depth,
    role: note.role
  };
}

export function authorNoteFromCard(card) {
  if (isPlainObject(card?.authorNote)) return normalizeAuthorNote(card.authorNote);
  const depthPrompt = normalizeDepthPrompt(card?.extensions?.depth_prompt);
  if (!depthPrompt) return null;
  return {
    enabled: true,
    text: depthPrompt.prompt,
    depth: depthPrompt.depth,
    role: depthPrompt.role
  };
}

export function authorNoteText(note) {
  if (!note || note.enabled === false) return '';
  return String(note.text ?? '').trim() ? String(note.text) : '';
}
