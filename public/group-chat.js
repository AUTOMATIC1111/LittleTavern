import { closestMatch } from '@tavern/fuzzy';
import { registerTool, registeredTools } from './extension-core/tools.js';
import { groupFromHeader } from './group-header.js';
import { activeSwipeOf, messageIsSystem, messageIsUser } from './message-view.js';
import { parseInlineToolCalls } from './inline-tools.js';
import { displayedRoundSegments } from './round-text.js';

export { GROUP_METADATA_KEY, groupFromHeader, normalizeGroupCharacters } from './group-header.js';

export const speakerToolSchema = {
  name: 'speaker',
  inline: true,
  hidden: true,
  blockBreak: true,
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'Name of the character who starts speaking.'
      }
    },
    required: ['name'],
    additionalProperties: false
  }
};

let activeParticipants = [];

export function setSpeakerParticipants(participants) {
  activeParticipants = Array.isArray(participants)
    ? participants
      .filter(item => item && typeof item === 'object')
      .map(item => ({
        id: String(item.id ?? ''),
        name: String(item.name ?? ''),
        aliases: Array.isArray(item.aliases) ? item.aliases.map(String).filter(Boolean) : []
      }))
      .filter(item => item.id || item.name)
    : [];
}

export function getSpeakerParticipants() {
  return activeParticipants;
}

export function groupFromChat(chat) {
  if (!chat) return null;
  const header = chat.header || chat;
  const group = header ? groupFromHeader(header) : null;
  return group ? { ...group, ref: null } : null;
}

export function normalizeSpeakerName(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function resolveSpeaker(value, participants) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const roster = Array.isArray(participants) ? participants : [];
  const target = normalizeSpeakerName(raw);
  if (!target) return raw ? { id: '', name: raw, raw } : null;

  const normalized = roster.map(participant => {
    const aliases = Array.isArray(participant.aliases)
      ? participant.aliases.map(normalizeSpeakerName).filter(Boolean)
      : [];
    return {
      participant,
      name: normalizeSpeakerName(participant.name),
      id: normalizeSpeakerName(participant.id),
      names: [normalizeSpeakerName(participant.name), ...aliases].filter(Boolean)
    };
  });

  const exactId = normalized.find(item => item.id === target);
  if (exactId) return { id: exactId.participant.id, name: exactId.participant.name, raw };

  const exact = normalized.find(item => item.name === target || item.names.includes(target));
  if (exact) return { id: exact.participant.id, name: exact.participant.name, raw };

  const targetTokens = target.split(' ');
  const tokens = normalized.filter(item => item.names.some(name => {
    const nameTokens = name.split(' ');
    return targetTokens.some(token => nameTokens.includes(token));
  }));
  if (tokens.length === 1) {
    const match = tokens[0];
    return { id: match.participant.id, name: match.participant.name, raw };
  }

  const threshold = target.length < 3 ? 0 : (target.length <= 5 ? 1 : 2);
  const candidates = [];
  for (const item of normalized) {
    const names = item.names.length > 0 ? item.names : [item.name];
    for (const name of names) {
      if (name) candidates.push({ key: name, value: item });
    }
  }
  const best = closestMatch(target, candidates, {
    maxDistance: threshold,
    unique: true,
    identity: entry => entry.value.participant.id
  });
  if (best) {
    return { id: best.value.participant.id, name: best.value.participant.name, raw };
  }

  return { id: '', name: raw, raw };
}

export function speakerValue(value) {
  if (!value) return null;
  if (typeof value === 'string') return { id: '', name: value };
  return value;
}

function plainSpeaker(value, raw) {
  const speaker = speakerValue(value);
  if (!speaker) return null;
  return {
    id: String(speaker.id ?? ''),
    name: String(speaker.name ?? ''),
    raw: String(raw ?? speaker.raw ?? speaker.name ?? '')
  };
}

export function speakerMacroName(value) {
  const raw = String(value ?? '').trim();
  if (!raw.startsWith('{{') || !raw.endsWith('}}')) return '';
  return raw.slice(2, -2).trim().toLowerCase();
}

// Match {{char}} and {{user}} before macro expansion so a rename or markup in a name cannot flip roles.
export function resolveTaggedSpeaker(value, options = {}) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const macro = speakerMacroName(raw);
  if (macro === 'user') {
    const user = speakerValue(options.userSpeaker) || {};
    return {
      id: String(user.id ?? ''),
      name: String(user.name ?? options.userName ?? 'User'),
      raw,
      user: true
    };
  }
  if (macro === 'char') return plainSpeaker(options.characterSpeaker, raw);
  return resolveSpeaker(raw, options.participants);
}

export function speakerTagResolver(options = {}) {
  let characterSpeaker = speakerValue(options.characterSpeaker);
  return value => {
    const resolved = resolveTaggedSpeaker(value, { ...options, characterSpeaker });
    if (resolved && resolved.user !== true && resolved.name) characterSpeaker = resolved;
    return resolved;
  };
}

export function speakerSegmentText(segment) {
  const parts = Array.isArray(segment?.parts) ? segment.parts : [];
  return parts
    .filter(part => part?.type === 'text')
    .map(part => String(part.text ?? ''))
    .join('');
}

function canonicalSpeakerParts(message) {
  const swipe = activeSwipeOf(message);
  if (!swipe) return [];
  const parts = [];
  for (const round of Array.isArray(swipe.rounds) ? swipe.rounds : []) {
    const text = displayedRoundSegments(round).map(segment => segment.text).join('');
    if (text) parts.push(...splitTextOnSpeaker(text));
  }
  return parts;
}

export function messageCharacterSpeaker(message, participants, fallback = null) {
  const rawName = activeSwipeOf(message)?.speaker?.name || message?.name || '';
  const name = String(rawName).trim();
  if (!name) return fallback;
  return resolveSpeaker(name, participants) || fallback;
}

export function sameSpeaker(left, right) {
  if (!left && !right) return true;
  if (!left || !right) return false;
  if (Boolean(left.user) !== Boolean(right.user)) return false;
  if (left.id && right.id) return left.id === right.id;
  return normalizeSpeakerName(left.name) === normalizeSpeakerName(right.name);
}

export function speakerTag(name) {
  return `<speaker>${String(name ?? '').trim()}</speaker>`;
}

export function explicitSpeakerFor(message, participants) {
  const stored = activeSwipeOf(message)?.speaker;
  if (!stored || typeof stored !== 'object') return null;
  const name = String(stored.name ?? '').trim();
  const id = String(stored.id ?? '').trim();
  if (!name && !id) return null;
  const known = Array.isArray(participants)
    ? participants.find(item => item.id === id) || participants.find(item => normalizeSpeakerName(item.name) === normalizeSpeakerName(name))
    : null;
  return known ? { id: known.id, name: known.name, raw: name } : { id: id || '', name: name || id, raw: name };
}

function speakerPartArguments(part) {
  if (typeof part?.arguments === 'string') {
    try {
      return JSON.parse(part.arguments || '{}');
    } catch {
      return null;
    }
  }
  if (part?.arguments && typeof part.arguments === 'object') return part.arguments;
  return null;
}

export function resolveSpeakerPart(part, options = {}) {
  if (part?.type !== 'tool' || part.inline !== true || part.name !== 'speaker') return null;
  return resolveTaggedSpeaker(speakerPartArguments(part)?.name, options);
}

function speakerRefsForMessage(message, participants, options = {}) {
  const parts = canonicalSpeakerParts(message);
  const refs = [];
  speakerSegments(parts, null, participants, {
    userSpeaker: options.userSpeaker,
    userName: options.userName,
    characterSpeaker: options.characterSpeaker,
    events: refs
  });
  if (refs.length > 0) return { refs, fromExplicit: false };
  const explicit = explicitSpeakerFor(message, participants);
  if (explicit) return { refs: [explicit], fromExplicit: true };
  return { refs, fromExplicit: false };
}

export function speakerChain(messages, options = {}) {
  const participants = Array.isArray(options.participants) ? options.participants : [];
  let current = options.initialSpeaker
    || participants[0]
    || null;
  const entries = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || messageIsUser(message) || messageIsSystem(message)) {
      entries.push({ start: null, end: null, speakers: [], active: current });
      continue;
    }
    const { refs, fromExplicit } = speakerRefsForMessage(message, participants, {
      ...options,
      characterSpeaker: messageCharacterSpeaker(message, participants, current)
    });
    // User speakers stay out of the generation chain; a greeting ending on a user turn does not make the user speak next.
    const characterRefs = refs.filter(ref => ref.user !== true);
    const start = current;
    let local = current;
    for (const ref of characterRefs) local = ref;
    const skipped = options.skip?.(message) === true;
    entries.push({
      start,
      first: fromExplicit ? (characterRefs[0] || start) : start,
      end: skipped ? current : local,
      speakers: refs,
      active: skipped ? current : local,
      skipped,
      hasSpeaker: refs.length > 0
    });
    if (!skipped) current = local;
  }
  return entries;
}

export function currentSpeaker(chain, fallback = null) {
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const entry = chain[index];
    if (entry?.end) return entry.end;
  }
  return fallback;
}

function trimTrailingWhitespace(parts) {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (part?.type !== 'text') break;
    const text = String(part.text ?? '').replace(/\s+$/, '');
    if (text) {
      parts[index] = { ...part, text };
      return;
    }
    parts.pop();
  }
}

function hasSegmentContent(parts) {
  return parts.some(part => {
    if (part?.type === 'text') return Boolean(String(part?.text ?? '').trim());
    if (part?.type === 'reasoning') return Boolean(String(part?.text ?? '').trim());
    return part?.type === 'tool' ? part.hidden !== true : true;
  });
}

function hasSpeakingContent(parts) {
  return parts.some(part => {
    if (part?.type === 'text') return Boolean(String(part?.text ?? '').trim());
    if (part?.type === 'reasoning') return false;
    return part?.type === 'tool' ? part.hidden !== true : true;
  });
}

export function speakerSegments(parts, initialSpeaker, participants, options = {}) {
  const list = Array.isArray(parts) ? parts : [];
  const segments = [];
  const events = Array.isArray(options.events) ? options.events : null;
  let current = speakerValue(initialSpeaker) || null;
  const resolve = speakerTagResolver({
    participants,
    userSpeaker: options.userSpeaker,
    userName: options.userName,
    characterSpeaker: speakerValue(options.characterSpeaker)
      || (current && current.user !== true ? current : null)
  });
  let segment = { speaker: current, parts: [], tagged: false };
  let skipLeadingWhitespace = false;
  const finishSegment = () => {
    if (options.preserveWhitespace !== true) trimTrailingWhitespace(segment.parts);
    if (hasSegmentContent(segment.parts)) segments.push(segment);
    segment = { speaker: current, parts: [], tagged: false };
  };
  for (const part of list) {
    if (part?.type === 'tool' && part.inline === true && part.name === 'speaker') {
      const resolved = resolve(speakerPartArguments(part)?.name);
      if (resolved && events) events.push(resolved);
      const same = resolved && sameSpeaker(current, resolved);
      const explicitTag = part.start !== undefined || part.end !== undefined;
      if (resolved) current = resolved;
      if (!same) {
        if (hasSpeakingContent(segment.parts)) {
          finishSegment();
        } else {
          if (options.preserveWhitespace !== true) trimTrailingWhitespace(segment.parts);
          segment.speaker = current;
        }
        if (explicitTag) segment.tagged = true;
      } else {
        if (options.preserveWhitespace !== true) trimTrailingWhitespace(segment.parts);
        segment.speaker = current;
        if (hasSpeakingContent(segment.parts)) {
          const last = segment.parts[segment.parts.length - 1];
          if (last?.type === 'text') last.text += '\n';
          else segment.parts.push({ type: 'text', text: '\n' });
        } else if (explicitTag) {
          segment.tagged = true;
        }
      }
      skipLeadingWhitespace = true;
      continue;
    }
    if (part?.type === 'text') {
      let text = String(part.text ?? '');
      if (skipLeadingWhitespace) {
        text = text.replace(/^\s+/, '');
        skipLeadingWhitespace = false;
      }
      if (!text) continue;
      segment.parts.push({ ...part, text });
      continue;
    }
    skipLeadingWhitespace = false;
    segment.parts.push(part);
  }
  if (options.preserveWhitespace !== true) trimTrailingWhitespace(segment.parts);
  if (hasSegmentContent(segment.parts)) segments.push(segment);
  if (segments.length === 0) segments.push({ speaker: current, parts: [], tagged: false });
  return segments;
}

export function splitTextOnSpeaker(text) {
  const source = String(text ?? '');
  const calls = parseInlineToolCalls(source, new Map([['speaker', speakerToolSchema]]));
  if (calls.length === 0) return [{ type: 'text', text: source, start: 0, end: source.length }];
  const parts = [];
  let cursor = 0;
  for (const call of calls) {
    if (call.start > cursor) parts.push({ type: 'text', text: source.slice(cursor, call.start), start: cursor, end: call.start });
    parts.push({
      type: 'tool',
      inline: true,
      name: 'speaker',
      arguments: JSON.stringify(call.arguments),
      start: call.start,
      end: call.end
    });
    cursor = call.end;
  }
  if (cursor < source.length) parts.push({ type: 'text', text: source.slice(cursor), start: cursor, end: source.length });
  return parts;
}

export function messageSpeakerSegments(message, options = {}) {
  if (!message || messageIsUser(message) || messageIsSystem(message)) {
    return [{ speaker: null, parts: [], message }];
  }
  const participants = Array.isArray(options.participants) ? options.participants : [];
  const initial = options.initialSpeaker || options.initial || options.characterSpeaker || null;
  const parts = Array.isArray(options.parts) ? options.parts : canonicalSpeakerParts(message);
  return speakerSegments(parts, initial, participants, options);
}

function prepareStreamingSpeakerParts(parts, options) {
  const prepared = [];
  const source = Array.isArray(parts) ? parts : [];
  source.forEach((part, index) => {
    if (part?.type === 'tool' && part.inline === true) {
      if (part.name === 'speaker') return;
      if (typeof options.isInlineToolVisible === 'function' && !options.isInlineToolVisible(part)) return;
      prepared.push({ ...part, streamingIndex: index });
      return;
    }
    if (part?.type !== 'text') {
      prepared.push({ ...part, streamingIndex: index });
      return;
    }
    const text = String(part.text ?? '');
    if (!text.includes('<')) {
      prepared.push(part);
      return;
    }
    const pieces = splitTextOnSpeaker(text);
    if (!pieces.some(piece => piece.type === 'tool')) {
      prepared.push(part);
      return;
    }
    for (const piece of pieces) {
      if (piece.type === 'tool') {
        prepared.push({ ...piece, streamingIndex: index });
      } else {
        prepared.push({ type: 'text', text: piece.text, raw: true, blocks: [], draft: '' });
      }
    }
  });
  return prepared;
}

export function streamingSpeakerSegments(parts, initialSpeaker, participants, options = {}) {
  const prepared = prepareStreamingSpeakerParts(parts, options);
  return speakerSegments(prepared, initialSpeaker, participants, options);
}

export function textSpeakerSegments(text, initialSpeaker, participants, options = {}) {
  return speakerSegments(splitTextOnSpeaker(text), initialSpeaker, participants, options);
}

export function projectSpeakerSegment(segment, text, options = {}) {
  const value = String(text ?? '');
  const speaker = segment?.speaker;
  const speakerName = typeof speaker?.name === 'string' ? speaker.name : '';
  if (options.includeNames === true) return value;
  if (options.preserveTags === true && speaker?.user !== true && segment?.tagged && speakerName) {
    return `${speakerTag(speakerName)}\n${value}`;
  }
  return value;
}

function speakerToolResult(args) {
  const resolved = resolveSpeaker(args?.name, activeParticipants);
  return {
    content: resolved?.name ? `Speaker: ${resolved.name}` : '',
    display: '',
    data: resolved ? { id: resolved.id, name: resolved.name, raw: resolved.raw } : null
  };
}

export function registerSpeakerTool() {
  if (registeredTools.some(tool => tool.id === 'speaker' || tool.name === 'speaker')) {
    return () => {};
  }
  return registerTool({
    id: 'speaker',
    name: 'speaker',
    inline: true,
    hidden: true,
    blockBreak: true,
    core: true,
    description: 'Mark which character is speaking. Write <speaker>Character Name</speaker> immediately before that character starts speaking. You only need to write it when the speaker changes. Use one of the character names from the group.',
    summary: 'Mark the character who starts speaking.',
    inlineExample: '<speaker>Ivy</speaker>',
    parameters: speakerToolSchema.parameters,
    preview(args) {
      return speakerToolResult(args);
    },
    execute(args) {
      return speakerToolResult(args);
    }
  });
}
