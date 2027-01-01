import { speakerTagResolver, splitTextOnSpeaker } from '@tavern/group-chat';
import {
  messageDisplayText,
  messageExtensionValue,
  messageIsSystem,
  messageIsUser,
  messageRenderParts,
  messageSpeakerOf
} from '@tavern/message-view';

export function hashText(value) {
  let hash = 2166136261;
  const text = String(value ?? '');
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function messageText(message) {
  return messageDisplayText(message);
}

export function messageKey(message, index) {
  return `${index}:${message?.activeSwipeId || ''}:${hashText(messageText(message))}`;
}

function decodeEntities(value) {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, ' ')
    .replace(/&gt;/gi, ' ');
}

// Kokoro has no hyphen token, so fancy dashes become spaced plain hyphens before streaming.
export function normalizeDashes(value) {
  return String(value ?? '')
    .replace(/\s*[\u2010-\u2015\u2212\u2E3A\u2E3B\uFE58\uFE63\uFF0D]\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanSpeech(value) {
  const text = String(value ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`[^`]*`/g, ' ')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/<speaker\b[^>]*>[\s\S]*?<\/speaker>/gi, ' ')
    .replace(/<\/?speaker\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\{\{[^}]*\}\}/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s{0,3}[-+*]\s+/gm, '')
    .replace(/[*_~`#]/g, '');
  return decodeEntities(text).replace(/\s+/g, ' ').trim();
}

export function isSpeakable(message, stripInline = null) {
  if (!message || messageIsUser(message) || messageIsSystem(message)) return false;
  if (messageExtensionValue(message, 'notes')?.note === true) return false;
  const text = stripInline ? stripInline(messageText(message)) : messageText(message);
  return cleanSpeech(text).length > 0;
}

function speakerName(part) {
  let value = part?.arguments;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  return typeof value.name === 'string' ? value.name.trim() : '';
}

export function groupParticipants(header) {
  const group = header?.chat_metadata?.group;
  const characters = Array.isArray(group?.characters) ? group.characters : [];
  return characters
    .map(item => ({
      id: typeof item?.id === 'string' ? item.id : '',
      name: typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : ''
    }))
    .filter(item => item.id);
}

export function speakerSegments(message, participants = [], defaultSpeaker = null, options = {}) {
  const resolveExact = name => participants.find(item => item.name.toLowerCase() === name.toLowerCase()) || null;
  const storedSpeaker = messageSpeakerOf(message);
  const stored = storedSpeaker && storedSpeaker.id
    ? { ...storedSpeaker }
    : (storedSpeaker && storedSpeaker.name && participants.some(item => item.name.toLowerCase() === storedSpeaker.name.toLowerCase())
      ? { ...storedSpeaker }
      : null);
  const named = typeof message?.name === 'string' ? resolveExact(message.name) || { name: message.name } : null;
  let base = stored || (participants.length === 1 ? { ...participants[0] } : null) || named || storedSpeaker;
  if (base && !base.id && base.name) base = resolveExact(base.name) || base;
  if (base && !base.id && participants.length === 0 && defaultSpeaker) {
    base = { ...defaultSpeaker, ...base };
  }
  if (!base && participants.length === 0) base = defaultSpeaker;

  const resolve = speakerTagResolver({
    participants,
    userName: options.userName,
    characterSpeaker: base && base.user !== true ? base : null
  });

  const rendered = messageRenderParts(message);
  const parts = Array.isArray(rendered) && rendered.length > 0
    ? rendered.filter(part => part?.type === 'text' || part?.type === 'tool')
    : splitTextOnSpeaker(messageText(message));
  const expanded = [];
  for (const part of parts) {
    if (part?.type === 'text' && typeof part.text === 'string') {
      for (const piece of splitTextOnSpeaker(part.text)) {
        if (piece.type === 'text') expanded.push({ type: 'text', text: piece.text });
        else expanded.push({ type: 'tool', name: 'speaker', arguments: piece.arguments });
      }
    } else {
      expanded.push(part);
    }
  }

  const segments = [];
  let current = base;
  let buffer = '';
  const flush = () => {
    const text = buffer.trim();
    if (text) segments.push({ speaker: current, text });
    buffer = '';
  };

  for (const part of expanded) {
    if (part?.type === 'tool' && part?.name === 'speaker') {
      flush();
      const name = speakerName(part);
      if (name) current = resolve(name) || current;
      continue;
    }
    if (part?.type === 'tool') {
      const text = typeof options.inlineSpeechText === 'function' ? options.inlineSpeechText(part) : '';
      if (typeof text === 'string' && text) buffer += text;
      continue;
    }
    if (part?.type === 'text' && typeof part.text === 'string') {
      buffer += `${part.text}\n`;
    }
  }

  flush();
  if (segments.length === 0) return [{ speaker: base, text: messageText(message) }];
  return segments;
}

export function speakableSegments(message, participants, defaultSpeaker, options = {}) {
  return speakerSegments(message, participants, defaultSpeaker, options)
    .map(segment => {
      let text = segment.text;
      if (options.stripInline) text = options.stripInline(text);
      text = cleanSpeech(text);
      if (options.maxChars) text = text.slice(0, options.maxChars);
      return { ...segment, text };
    })
    .filter(segment => segment.text.length > 0);
}

const QUOTE_PAIRS = new Map([
  ['"', '"'],
  ['“', '”'],
  ['„', '“'],
  ['«', '»']
]);

function opensQuote(text, index) {
  if (!QUOTE_PAIRS.has(text[index])) return false;
  const before = index > 0 ? text[index - 1] : '';
  if (before && !/[\s([{<—–-]/.test(before)) return false;
  const after = text[index + 1];
  if (!after) return false;
  return text[index] === '«' || !/\s/.test(after);
}

function hasWords(text) {
  return /[\p{L}\p{N}]/u.test(text);
}

export function quotePieces(value) {
  const text = String(value ?? '');
  const pieces = [];
  let carry = '';

  const add = (span, quoted) => {
    const trimmed = span.trim();
    if (!trimmed) return;
    if (!hasWords(trimmed)) {
      if (quoted) return;
      if (pieces.length) pieces[pieces.length - 1].text += trimmed;
      else carry += trimmed;
      return;
    }
    pieces.push({ text: `${carry}${trimmed}`, quoted });
    carry = '';
  };

  let index = 0;
  let plainStart = 0;
  while (index < text.length) {
    if (!opensQuote(text, index)) {
      index += 1;
      continue;
    }
    const close = QUOTE_PAIRS.get(text[index]);
    const closeAt = text.indexOf(close, index + 1);
    const end = closeAt === -1 ? text.length : closeAt + 1;
    add(text.slice(plainStart, index), false);
    add(text.slice(index, end), true);
    index = end;
    plainStart = end;
  }
  add(text.slice(plainStart), false);

  const merged = [];
  for (const piece of pieces) {
    const previous = merged[merged.length - 1];
    if (previous && previous.quoted === piece.quoted) previous.text = `${previous.text} ${piece.text}`;
    else merged.push({ ...piece });
  }
  return merged;
}
