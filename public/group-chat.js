import { closestMatch } from '@tavern/fuzzy';
import { registerTool, registeredTools } from './extension-core/tools.js';
import { parseInlineToolCalls } from './inline-tools.js';

export const GROUP_METADATA_KEY = 'group';
export const GROUP_REF_METADATA_KEY = 'group_ref';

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

function normalizeGroupCharacters(value) {
  const list = Array.isArray(value?.characters) ? value.characters : [];
  const seen = new Set();
  const characters = [];
  for (const item of list) {
    const id = String(item?.id ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    characters.push({ id, name: String(item?.name ?? '').trim() || id });
  }
  return characters;
}

export function groupFromHeader(header) {
  const value = header?.chat_metadata?.[GROUP_METADATA_KEY];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const characters = normalizeGroupCharacters(value);
  return characters.length > 1 ? { characters } : null;
}

export function groupRefFromHeader(header) {
  const value = header?.chat_metadata?.[GROUP_REF_METADATA_KEY];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const characterId = String(value.characterId ?? '').trim();
  const chatName = String(value.chatName ?? '').trim();
  if (!characterId || !chatName) return null;
  return {
    characterId,
    chatName,
    characterName: String(value.characterName ?? '').trim() || characterId
  };
}

export function groupFromChat(chat) {
  const ref = groupRefFromHeader({ chat_metadata: { [GROUP_REF_METADATA_KEY]: chat?.groupRef } });
  if (ref) return { ref, characters: [] };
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

function speakerValue(value) {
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

export function messageCharacterSpeaker(message, participants, fallback = null) {
  const name = String(message?.name ?? '').trim();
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

export function selectedSwipeInfo(message) {
  const index = Number.isInteger(message?.swipe_id) ? message.swipe_id : 0;
  return Array.isArray(message?.swipe_info) ? message.swipe_info[index] || null : null;
}

export function explicitSpeakerFor(message, participants) {
  const info = selectedSwipeInfo(message);
  const stored = info?.extra?.speaker;
  if (stored && typeof stored === 'object') {
    const name = String(stored.name ?? '').trim();
    const id = String(stored.id ?? '').trim();
    if (name || id) {
      const known = Array.isArray(participants)
        ? participants.find(item => item.id === id) || participants.find(item => normalizeSpeakerName(item.name) === normalizeSpeakerName(name))
        : null;
      return known ? { id: known.id, name: known.name, raw: name } : { id: id || '', name: name || id, raw: name };
    }
  }
  return null;
}

function callsForText(text) {
  return parseInlineToolCalls(String(text ?? ''), new Map([['speaker', speakerToolSchema]]));
}

function speakerRefsForMessage(message, participants, options = {}) {
  const parts = Array.isArray(message?.extra?.parts) ? message.extra.parts : null;
  const refs = [];
  const resolve = speakerTagResolver({
    participants,
    userSpeaker: options.userSpeaker,
    userName: options.userName,
    characterSpeaker: options.characterSpeaker
  });
  if (parts && parts.length > 0) {
    const text = parts
      .filter(part => part?.type === 'text')
      .map(part => String(part.text ?? ''))
      .join('');
    for (const call of callsForText(text)) {
      const resolved = resolve(call.arguments?.name);
      if (resolved) refs.push(resolved);
    }
    if (refs.length === 0) {
      for (const part of parts) {
        if (part?.type !== 'tool' || part.inline !== true || part.name !== 'speaker') continue;
        let args = null;
        try {
          args = JSON.parse(part.arguments || '{}');
        } catch {}
        const resolved = resolve(args?.name);
        if (resolved) refs.push(resolved);
      }
    }
  } else {
    for (const call of callsForText(message?.mes)) {
      const resolved = resolve(call.arguments?.name);
      if (resolved) refs.push(resolved);
    }
  }
  if (refs.length === 0) {
    const explicit = explicitSpeakerFor(message, participants);
    if (explicit) refs.push(explicit);
    return { refs, fromExplicit: Boolean(explicit) };
  }
  return { refs, fromExplicit: false };
}

export function speakerChain(messages, options = {}) {
  const participants = Array.isArray(options.participants) ? options.participants : [];
  let current = options.initialSpeaker
    || participants[0]
    || null;
  const entries = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || message.is_user || message.is_system) {
      entries.push({ start: null, end: null, speakers: [], active: current });
      continue;
    }
    const { refs, fromExplicit } = speakerRefsForMessage(message, participants, {
      ...options,
      characterSpeaker: messageCharacterSpeaker(message, participants, current)
    });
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
  let current = speakerValue(initialSpeaker) || null;
  const resolve = speakerTagResolver({
    participants,
    userSpeaker: options.userSpeaker,
    userName: options.userName,
    characterSpeaker: speakerValue(options.characterSpeaker)
      || (current && current.user !== true ? current : null)
  });
  let segment = { speaker: current, parts: [] };
  let skipLeadingWhitespace = false;
  const finishSegment = () => {
    trimTrailingWhitespace(segment.parts);
    if (hasSegmentContent(segment.parts)) segments.push(segment);
    segment = { speaker: current, parts: [] };
  };
  for (const part of list) {
    if (part?.type === 'tool' && part.inline === true && part.name === 'speaker') {
      let args = null;
      try {
        args = JSON.parse(part.arguments || '{}');
      } catch {}
      const resolved = resolve(args?.name);
      const same = resolved && sameSpeaker(current, resolved);
      if (resolved) current = resolved;
      if (!same) {
        if (hasSpeakingContent(segment.parts)) {
          finishSegment();
        } else {
          trimTrailingWhitespace(segment.parts);
          segment.speaker = current;
        }
      } else {
        trimTrailingWhitespace(segment.parts);
        segment.speaker = current;
        if (hasSpeakingContent(segment.parts)) {
          const last = segment.parts[segment.parts.length - 1];
          if (last?.type === 'text') last.text += '\n';
          else segment.parts.push({ type: 'text', text: '\n' });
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
  trimTrailingWhitespace(segment.parts);
  if (hasSegmentContent(segment.parts)) segments.push(segment);
  if (segments.length === 0) segments.push({ speaker: current, parts: [] });
  return segments;
}

export function splitTextOnSpeaker(text) {
  const source = String(text ?? '');
  const calls = callsForText(source);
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
  if (!message || message.is_user || message.is_system) {
    return [{ speaker: null, parts: [], message }];
  }
  const participants = Array.isArray(options.participants) ? options.participants : [];
  const initial = options.initialSpeaker || options.initial || options.characterSpeaker || null;
  const parts = Array.isArray(options.parts)
    ? options.parts
    : (Array.isArray(message.extra?.parts) && message.extra.parts.length > 0
      ? message.extra.parts
      : splitTextOnSpeaker(message.mes));
  return speakerSegments(parts, initial, participants, options);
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
      const resolved = resolveSpeaker(args?.name, activeParticipants);
      return {
        content: resolved?.name ? `Speaker: ${resolved.name}` : '',
        display: '',
        data: resolved ? { id: resolved.id, name: resolved.name, raw: resolved.raw } : null
      };
    },
    execute(args) {
      const resolved = resolveSpeaker(args?.name, activeParticipants);
      return {
        content: resolved?.name ? `Speaker: ${resolved.name}` : '',
        display: '',
        data: resolved ? { id: resolved.id, name: resolved.name, raw: resolved.raw } : null
      };
    }
  });
}
