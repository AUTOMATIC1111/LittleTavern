import { AUTHOR_NOTE_DEFAULT_DEPTH, AUTHOR_NOTE_DEFAULT_ROLE } from './author-note.js';
import { cloneGreetingImageLists, greetingImageSource, normalizeGreetingImageLists, sameGreetingImageList } from './greetings.js';
import { DEFAULT_MERGE_SETTINGS } from './merge-settings.js';
import { isPlainObject } from './primitives.js';

export const CHARACTER_SORTS = ['name-asc', 'name-desc', 'created-desc', 'created-asc', 'updated-desc', 'updated-asc', 'last-message-desc', 'last-message-asc', 'chats-desc', 'chats-asc', 'random'];

export const CHARACTER_EDIT_FIELDS = [
  'name',
  'creator',
  'character_version',
  'description',
  'personality',
  'scenario',
  'mes_example',
  'greetings',
  'system_prompt',
  'post_history_instructions',
  'author_note',
  'author_note_depth',
  'author_note_role',
  'creator_notes',
  'tags',
  'persona',
  'persona_fields',
  'persona_override',
  'context_override',
  'extensions'
];

function formText(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n');
}

function formExtensions(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? JSON.parse(JSON.stringify(value)) : {};
}

function formGreetings(card) {
  const texts = [
    formText(card?.first_mes),
    ...(Array.isArray(card?.alternate_greetings) ? card.alternate_greetings.map(formText) : [])
  ];
  const images = normalizeGreetingImageLists(greetingImageSource(card), texts.length);
  return texts.map((text, index) => ({ text, images: images[index] ?? [] }));
}

export function cloneCharacterGreetings(greetings) {
  return (Array.isArray(greetings) ? greetings : []).map(entry => ({
    text: String(entry?.text ?? ''),
    images: (Array.isArray(entry?.images) ? entry.images : []).map(image => ({ ...image }))
  }));
}

export function characterGreetingFields(greetings, greetingImages = null) {
  const entries = Array.isArray(greetings) ? greetings : [];
  return {
    first_mes: String(entries[0]?.text ?? ''),
    alternate_greetings: entries.slice(1).map(entry => String(entry?.text ?? '')),
    greeting_images: greetingImages ?? cloneGreetingImageLists(entries.map(entry => entry?.images))
  };
}

function sameGreetingDraftEntry(left, right) {
  return normalizedLineEndings(String(left?.text ?? '')) === normalizedLineEndings(String(right?.text ?? ''))
    && sameGreetingImageList(left?.images, right?.images);
}

function sameGreetingDraftList(left, right) {
  const first = Array.isArray(left) ? left : [];
  const second = Array.isArray(right) ? right : [];
  return first.length === second.length
    && first.every((entry, index) => sameGreetingDraftEntry(entry, second[index]));
}

export function emptyCharacterForm() {
  return {
    name: '',
    creator: '',
    character_version: '',
    description: '',
    personality: '',
    scenario: '',
    mes_example: '',
    greetings: [{ text: '', images: [] }],
    system_prompt: '',
    post_history_instructions: '',
    author_note: '',
    author_note_depth: AUTHOR_NOTE_DEFAULT_DEPTH,
    author_note_role: AUTHOR_NOTE_DEFAULT_ROLE,
    creator_notes: '',
    tags: '',
    persona: false,
    persona_fields: ['description'],
    persona_override: '',
    context_override: '',
    extensions: {}
  };
}

export function characterFormFromCard(card) {
  return {
    name: formText(card?.name),
    creator: formText(card?.creator),
    character_version: formText(card?.character_version),
    description: formText(card?.description),
    personality: formText(card?.personality),
    scenario: formText(card?.scenario),
    mes_example: formText(card?.mes_example),
    greetings: formGreetings(card),
    system_prompt: formText(card?.system_prompt),
    post_history_instructions: formText(card?.post_history_instructions),
    author_note: formText(card?.authorNote?.text),
    author_note_depth: card?.authorNote?.depth ?? AUTHOR_NOTE_DEFAULT_DEPTH,
    author_note_role: card?.authorNote?.role ?? AUTHOR_NOTE_DEFAULT_ROLE,
    creator_notes: formText(card?.creator_notes),
    tags: Array.isArray(card?.tags) ? card.tags.join(', ') : '',
    persona: Boolean(card?.persona),
    persona_fields: Array.isArray(card?.personaFields) ? [...card.personaFields] : ['description'],
    persona_override: card?.personaOverride ?? '',
    context_override: card?.contextOverride ?? '',
    extensions: formExtensions(card?.extensions)
  };
}

export function emptyProviderForm() {
  return {
    id: 'local',
    type: 'generic',
    baseUrl: '',
    apiKey: '',
    defaultModel: '',
    defaultParams: {},
    extraParams: {},
    options: {},
    merge: { ...DEFAULT_MERGE_SETTINGS },
    template: 'alpaca',
    timeoutSeconds: 30,
    clearApiKey: false
  };
}

export function providerParamsChanged(raw, stored) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw || '{}');
    } catch {
      return true;
    }
  }
  if (!isPlainObject(parsed)) return true;
  return JSON.stringify(parsed) !== JSON.stringify(stored || {});
}

function normalizedLineEndings(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : value;
}

export function characterFieldChanged(form, original, field) {
  if (!original) return false;
  const current = form?.[field];
  const previous = original[field];
  if (field === 'extensions') {
    return JSON.stringify(current ?? {}) !== JSON.stringify(previous ?? {});
  }
  if (field === 'greetings') {
    return !sameGreetingDraftList(current, previous);
  }
  if (Array.isArray(current) || Array.isArray(previous)) {
    const left = Array.isArray(current) ? current : [];
    const right = Array.isArray(previous) ? previous : [];
    if (field === 'persona_fields') {
      return [...left].sort().join('\n') !== [...right].sort().join('\n');
    }
    return left.length !== right.length
      || left.some((value, index) => normalizedLineEndings(value) !== normalizedLineEndings(right[index]));
  }
  return normalizedLineEndings(current) !== normalizedLineEndings(previous);
}

export function greetingChanged(greetings, originalGreetings, index) {
  if (!Array.isArray(originalGreetings)) return false;
  const current = Array.isArray(greetings) ? greetings[index] : null;
  const previous = originalGreetings[index] ?? null;
  if (!current) return Boolean(previous);
  if (!previous) return true;
  return !sameGreetingDraftEntry(current, previous);
}

function formGreetingEntries(form) {
  return (Array.isArray(form?.greetings) ? form.greetings : [])
    .map(entry => ({
      text: String(entry?.text ?? ''),
      images: Array.isArray(entry?.images) ? entry.images : []
    }))
    .filter(entry => entry.text.trim() || entry.images.length > 0);
}

export function characterGreetingsChanged(form, original) {
  const next = formGreetingEntries(form);
  const previous = formGreetingEntries(original);
  if (next.length !== previous.length) return true;
  return next.some((entry, index) => (
    normalizedLineEndings(entry.text) !== normalizedLineEndings(previous[index].text)
    || !sameGreetingImageList(entry.images, previous[index].images)
  ));
}
