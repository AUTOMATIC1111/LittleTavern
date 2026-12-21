export const EMOTION_LABEL = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function speakerMacroName(value) {
  const raw = String(value ?? '').trim();
  if (!raw.startsWith('{{') || !raw.endsWith('}}')) return '';
  return raw.slice(2, -2).trim().toLowerCase();
}

export const DEFAULT_EMOTIONS = [
  ['admiration', 'looking up, star-shaped pupils, open mouth, blush'],
  ['amusement', 'grin, laughing, closed eyes, open mouth'],
  ['anger', 'angry, furrowed brow, anger vein, clenched teeth, glaring'],
  ['annoyance', 'annoyed, frown, pout, rolling eyes'],
  ['approval', 'thumbs up, smile, closed eyes'],
  ['caring', 'light smile, closed eyes, head tilt, blush'],
  ['confusion', 'confused, wavy mouth, sweatdrop, head tilt'],
  ['curiosity', 'curious, raised eyebrow, head tilt'],
  ['desire', 'half-closed eyes, parted lips, blush, seductive smile'],
  ['disappointment', 'disappointed, light frown, looking down, sad'],
  ['disapproval', 'unamused, raised eyebrow, frown, rolling eyes'],
  ['disgust', 'disgust, grimace, furrowed brow'],
  ['embarrassment', 'blush, embarrassed, averting eyes, sweatdrop'],
  ['excitement', 'excited, open mouth, smile, sparkling eyes'],
  ['fear', 'scared, wide-eyed, trembling, sweat'],
  ['gratitude', 'smile, closed eyes, blush'],
  ['grief', 'crying, streaming tears, sad, despair, frown'],
  ['joy', 'happy, smile, open mouth, closed eyes'],
  ['love', 'heart, heart-shaped pupils, blush, light smile'],
  ['nervousness', 'nervous, sweatdrop, nervous sweating, wavy mouth'],
  ['optimism', 'smile, looking up, sparkling eyes, open mouth'],
  ['pride', 'smug, smirk, closed eyes'],
  ['realization', 'surprised, wide-eyed, open mouth, !, +_+'],
  ['relief', 'light smile, closed eyes, sigh'],
  ['remorse', 'sad, looking down, covering own mouth'],
  ['sadness', 'sad, tears, frown, looking down'],
  ['surprise', 'surprised, wide-eyed, open mouth, raised eyebrows'],
  ['neutral', 'expressionless, closed mouth']
];

export const DEFAULT_EMOTIONS_TEXT = DEFAULT_EMOTIONS
  .map(([label, phrase]) => `${label}: ${phrase}`)
  .join('\n');

export function normalizeEmotionLabel(value) {
  const label = String(value ?? '').trim().toLowerCase();
  return EMOTION_LABEL.test(label) ? label : '';
}

export function parseEmotionConfig(text) {
  const emotions = [];
  const seen = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const separator = trimmed.indexOf(':');
    const label = normalizeEmotionLabel(separator === -1 ? trimmed : trimmed.slice(0, separator));
    if (!label || seen.has(label)) continue;
    const phrase = separator === -1 ? '' : trimmed.slice(separator + 1).trim();
    emotions.push({ label, phrase: phrase || label });
    seen.add(label);
  }
  return emotions;
}

export function emotionLabelList(text) {
  return parseEmotionConfig(text).map(item => item.label).join(', ');
}

export function composeEmotionPrompt(base, phrase, label = '') {
  const prefix = String(base ?? '').trim();
  const addition = String(phrase ?? '').trim() || String(label ?? '').trim();
  if (!prefix) return addition;
  if (!addition) return prefix;
  return `${prefix.replace(/[,\s]+$/, '')}, ${addition}`;
}

export function emotionStateEntries(extensions) {
  if (!extensions || typeof extensions !== 'object' || Array.isArray(extensions)) return [];
  return Array.isArray(extensions.emotions) ? extensions.emotions : [];
}

export function applyEmotionLabel(extensions, options = {}) {
  const current = extensions && typeof extensions === 'object' && !Array.isArray(extensions)
    ? { ...extensions }
    : {};
  const existing = emotionStateEntries(current).map(item => (
    item && typeof item === 'object' && !Array.isArray(item) ? { ...item } : item
  ));
  const fallback = existing[existing.length - 1] || null;
  const speakerId = typeof options.speakerId === 'string' && options.speakerId
    ? options.speakerId
    : (typeof fallback?.id === 'string' ? fallback.id : '');
  const speakerName = typeof options.speakerName === 'string' && options.speakerName
    ? options.speakerName
    : (typeof fallback?.name === 'string' && fallback.name ? fallback.name : 'Character');
  const label = normalizeEmotionLabel(options.label);
  let next = existing.filter(item => !(speakerId && item?.id === speakerId));
  if (!speakerId && label) next = existing.filter(item => item?.source !== 'user');
  if (label) {
    next.push({
      id: speakerId || 'message',
      name: speakerName,
      label,
      source: 'user'
    });
  }
  if (next.length > 0) current.emotions = next;
  else delete current.emotions;
  return current;
}

export function emotionEventsFromText(text, options = {}) {
  const byName = new Map();
  const byId = new Map();
  if (options.characterId && options.characterName) {
    byName.set(options.characterName, options.characterId);
    byId.set(options.characterId, options.characterName);
  }
  for (const character of Array.isArray(options.characters) ? options.characters : []) {
    if (!character?.id || !character?.name) continue;
    byName.set(character.name, character.id);
    byId.set(character.id, character.name);
  }
  const speakerName = String(options.speaker?.name ?? '').trim();
  const fallbackId = options.speaker?.id
    || byName.get(speakerName)
    || options.characterId
    || '';
  const events = [];
  let current = fallbackId
    ? { id: fallbackId, name: byId.get(fallbackId) || speakerName }
    : null;
  let lastCharacter = current;
  const pattern = /<(speaker|emotion)>\s*([^<]*?)\s*<\/\1>/gi;
  let match;
  while ((match = pattern.exec(String(text ?? '')))) {
    if (match[1].toLowerCase() === 'speaker') {
      const rawName = match[2].trim();
      const macro = speakerMacroName(rawName);
      if (macro === 'user') {
        current = null;
        continue;
      }
      if (macro === 'char') {
        current = lastCharacter;
        continue;
      }
      const id = byName.get(rawName) || '';
      if (id) {
        current = { id, name: byId.get(id) || rawName };
        lastCharacter = current;
      } else if (rawName) {
        current = { id: '', name: rawName };
      }
      continue;
    }
    const label = normalizeEmotionLabel(match[2]);
    if (!label || !current?.id) continue;
    events.push({ id: current.id, name: current.name, label });
  }
  return events;
}

export function emotionFromText(text) {
  const pattern = /<emotion>\s*([^<]+?)\s*<\/emotion>/gi;
  let found = '';
  let match;
  while ((match = pattern.exec(String(text ?? '')))) {
    const label = normalizeEmotionLabel(match[1]);
    if (label) found = label;
  }
  return found;
}

function emotionFromToolPart(part) {
  if (!part || part.type !== 'tool' || part.name !== 'emotion') return '';
  let args = null;
  try {
    args = JSON.parse(part.arguments || '{}');
  } catch {
    return '';
  }
  return normalizeEmotionLabel(args?.emotion ?? args?.label ?? args?.name);
}

export function emotionFromParts(parts) {
  if (!Array.isArray(parts) || parts.length === 0) return '';
  const text = parts
    .filter(part => part?.type === 'text')
    .map(part => String(part.text ?? ''))
    .join('');
  const fromText = emotionFromText(text);
  if (fromText) return fromText;
  let fromPart = '';
  for (const part of parts) {
    const label = emotionFromToolPart(part);
    if (label) fromPart = label;
  }
  return fromPart;
}

const emotionLabelSources = new Set();

export function registerEmotionLabelSource(source) {
  if (typeof source !== 'function') throw new Error('Emotion label source must be a function');
  emotionLabelSources.add(source);
  return () => {
    emotionLabelSources.delete(source);
  };
}

export async function resolveEmotionLabels(characterId = '') {
  const labels = new Set();
  for (const source of [...emotionLabelSources]) {
    try {
      const values = await source(characterId);
      for (const value of Array.isArray(values) ? values : []) {
        const label = normalizeEmotionLabel(value);
        if (label) labels.add(label);
      }
    } catch {}
  }
  return [...labels];
}
