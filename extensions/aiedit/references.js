import { messageSpeakerSegments, speakerSegmentText } from '@tavern/group-chat';
import { messageDisplayText, messageIsAssistant, messageIsSystem, messageIsUser, messageSpeakerOf } from '@tavern/message-view';
import { CARD_FIELDS, normalizeText } from './workspace.js';

export const SOURCE_LIMIT = 60000;

export function messageText(message, strip = null) {
  const value = messageDisplayText(message);
  return strip ? strip(value) : value;
}

export function messageSegments(message, participants, strip = null, options = {}) {
  if (!message) return [];
  const roster = Array.isArray(participants) ? participants : [];
  if (!messageIsAssistant(message)) {
    const name = messageIsUser(message)
      ? String(message.name || 'User')
      : messageIsSystem(message)
        ? 'Narrator'
        : String(message.name || roster[0]?.name || 'Character');
    const text = messageText(message, strip);
    return text.trim() ? [{ speaker: name, text }] : [];
  }

  const fallbackName = String(messageSpeakerOf(message)?.name || message.name || roster[0]?.name || 'Character');
  const speaker = messageSpeakerOf(message) || { id: '', name: fallbackName };
  const characterSpeaker = speaker.name ? speaker : { id: '', name: fallbackName };
  const segments = messageSpeakerSegments(message, {
    participants: roster,
    initialSpeaker: characterSpeaker,
    characterSpeaker,
    userName: String(options.userName || 'User'),
    preserveWhitespace: false
  });
  const output = [];
  for (const segment of segments) {
    const text = speakerSegmentText(segment);
    const clean = strip ? strip(text) : text;
    if (!clean.trim()) continue;
    output.push({ speaker: String(segment.speaker?.name || fallbackName), text: clean });
  }
  return output;
}

export function formatChat(entries, options = {}) {
  const includeSystem = options.includeSystem !== false;
  const strip = typeof options.strip === 'function' ? options.strip : null;
  const participants = Array.isArray(options.participants) ? options.participants : [];
  const lines = [];
  for (const entry of entries) {
    const message = entry.message;
    if (!message) continue;
    if (messageIsSystem(message) && !includeSystem) continue;
    const segments = messageSegments(message, participants, strip, { userName: options.userName });
    for (const segment of segments) {
      const text = normalizeText(segment.text).trim();
      if (!text) continue;
      const body = text.replace(/\n/g, '\n   ');
      lines.push(`[${entry.index}] ${segment.speaker}: ${body}`);
    }
  }
  return lines.join('\n');
}

function truncateLines(body, meta, limit) {
  const header = `${meta}\n\n`;
  if (header.length + body.length <= limit) return { content: `${header}${body}`, omitted: 0 };
  const notice = 'Earlier chat lines were omitted to fit the source limit.\n\n';
  const available = Math.max(0, limit - header.length - notice.length);
  const lines = body.split('\n');
  const kept = [];
  let size = 0;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    const cost = line.length + (kept.length > 0 ? 1 : 0);
    if (size + cost > available) break;
    kept.push(line);
    size += cost;
  }
  kept.reverse();
  const content = `${header}${notice}${kept.join('\n')}`;
  return { content, omitted: lines.length - kept.length };
}

export function chatParticipants(chat, owner) {
  const group = Array.isArray(chat?.group?.characters) ? chat.group.characters : [];
  const seen = new Set();
  const participants = [];
  for (const item of group) {
    const id = String(item?.id ?? '').trim();
    const name = String(item?.name ?? '').trim() || id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    participants.push({ id, name });
  }
  if (owner?.id && !seen.has(String(owner.id))) {
    participants.unshift({ id: String(owner.id), name: owner.name || String(owner.id) });
  }
  return participants;
}

const CARD_TEXT = {
  author_note: card => card?.authorNote?.text
};

export function characterCardFiles(card) {
  const files = {};
  for (const item of CARD_FIELDS) {
    const read = CARD_TEXT[item.field];
    files[item.file] = normalizeText(read ? read(card) : card?.[item.field]);
  }
  files['tags.txt'] = Array.isArray(card?.tags) ? card.tags.join('\n') : '';
  const greetings = [card?.first_mes ?? '', ...(Array.isArray(card?.alternate_greetings) ? card.alternate_greetings : [])];
  greetings.forEach((greeting, index) => {
    files[`greetings/${index + 1}.txt`] = normalizeText(greeting);
  });
  if (card?.lorebook) files['lorebook.json'] = `${JSON.stringify(card.lorebook, null, 2)}\n`;
  return files;
}

function sanitizeSegment(value) {
  return String(value ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function hashText(value) {
  let hash = 5381;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) + hash + value.charCodeAt(index)) | 0;
  }
  return (hash >>> 0).toString(36);
}

export function sourcePathForCharacter(characterId, fallback = '') {
  const id = String(characterId ?? '').trim();
  const raw = (id && sanitizeSegment(id)) || sanitizeSegment(fallback) || 'character';
  const segment = raw.length > 48 ? `${raw.slice(0, 40)}-${hashText(raw)}` : raw;
  return `source/${segment}`;
}

export function nextChatFile(path, sources = []) {
  const used = new Set();
  for (const source of sources) {
    if (!source || source.path !== path) continue;
    for (const file of Object.keys(source.files ?? {})) {
      if (/^chat(?:-\d+)?\.txt$/.test(file)) used.add(file);
    }
  }
  if (!used.has('chat.txt')) return 'chat.txt';
  let index = 2;
  while (used.has(`chat-${index}.txt`)) index += 1;
  return `chat-${index}.txt`;
}

function textLabel(value) {
  const name = String(value ?? '').trim();
  if (!name) return 'Pasted text';
  return name.replace(/\.[^.]+$/, '').trim() || name;
}

function sanitizeFileName(value) {
  const raw = String(value ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').trim();
  if (!raw || raw === '.' || raw === '..') return 'text.txt';
  return raw.slice(0, 80);
}

function textSourcePath(label, sources) {
  const raw = sanitizeSegment(label) || 'text';
  const base = raw.length > 48 ? `${raw.slice(0, 40)}-${hashText(raw)}` : raw;
  const used = new Set();
  for (const source of Array.isArray(sources) ? sources : []) {
    if (source?.kind === 'plaintext' && source.path) used.add(String(source.path).toLowerCase());
  }
  let path = `source/text/${base}`;
  let index = 2;
  while (used.has(path.toLowerCase())) {
    path = `source/text/${base}-${index}`;
    index += 1;
  }
  return path;
}

function truncateText(value, limit) {
  const content = normalizeText(value);
  const budget = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : SOURCE_LIMIT;
  if (content.length <= budget) return { content, omitted: 0 };
  const notice = '\n\n[Text was truncated to fit the source limit.]';
  if (budget <= notice.length) return { content: content.slice(0, budget), omitted: content.length - budget };
  const kept = content.slice(0, budget - notice.length);
  return { content: `${kept}${notice}`, omitted: content.length - kept.length };
}

export function textSourceKey(id) {
  return `text\u0000${String(id ?? '')}`;
}

export function buildTextSource(options = {}) {
  const value = normalizeText(options.content).replace(/^\uFEFF/, '');
  if (!value.trim()) throw new Error('Text is empty.');
  if (value.includes('\u0000')) throw new Error('Only plain text can be attached.');
  const fileName = sanitizeFileName(options.fileName || 'text.txt');
  const label = String(options.label ?? '').trim() || textLabel(options.fileName);
  const path = options.path || textSourcePath(label, options.sources);
  const truncated = truncateText(value, options.maxChars);
  const id = String(options.id || path);
  return {
    key: textSourceKey(id),
    kind: 'plaintext',
    id,
    label,
    path,
    fileName,
    chatCharacterId: '',
    characterId: '',
    characterName: '',
    chatName: '',
    chatFile: '',
    messageCount: 0,
    omitted: 0,
    omittedChars: truncated.omitted,
    includeCharacters: false,
    capturedAt: new Date().toISOString(),
    files: { [fileName]: truncated.content }
  };
}

function uniqueFolder(name, used) {
  const base = sanitizeSegment(name) || 'character';
  if (!used.has(base.toLowerCase())) {
    used.add(base.toLowerCase());
    return base;
  }
  let index = 2;
  while (used.has(`${base} ${index}`.toLowerCase())) index += 1;
  used.add(`${base} ${index}`.toLowerCase());
  return `${base} ${index}`;
}

export function sourceKey(characterId, chatName) {
  return `${String(characterId ?? '')}\u0000${String(chatName ?? '')}`;
}

export function buildSource(options) {
  const owner = options.owner ?? { id: '', name: '' };
  const participants = chatParticipants(options.chat, owner);
  const entries = (Array.isArray(options.chat?.messages) ? options.chat.messages : [])
    .map((message, index) => ({ message, index }));
  const strip = typeof options.strip === 'function' ? options.strip : null;
  const body = formatChat(entries, { participants, includeSystem: true, strip, userName: options.userName });
  const meta = [
    `Chat: ${options.chatName || 'Chat'}`,
    `Character: ${owner.name || owner.id || 'Unknown'}`
  ];
  if (participants.length > 1) meta.push(`Participants: ${participants.map(item => item.name).join(', ')}`);
  const limit = Number.isFinite(Number(options.maxChars)) && Number(options.maxChars) > 0
    ? Math.floor(Number(options.maxChars))
    : SOURCE_LIMIT;
  const truncated = truncateLines(body, meta.join('\n'), limit);
  const chatFile = String(options.chatFile || 'chat.txt');
  const files = { [chatFile]: truncated.content };
  const includeCharacters = options.includeCharacters !== false;
  if (includeCharacters) {
    const used = new Set();
    const cards = options.cards ?? new Map();
    for (const participant of participants) {
      const card = cards.get(String(participant.id)) ?? cards.get(participant.id) ?? null;
      if (!card) continue;
      const isOwner = String(participant.id) === String(owner.id);
      const folder = isOwner ? '' : `characters/${uniqueFolder(participant.name, used)}/`;
      for (const [file, content] of Object.entries(characterCardFiles(card))) {
        files[`${folder}${file}`] = content;
      }
    }
  }

  const label = String(options.label || owner.name || 'Chat').trim() || 'Chat';
  const chatCharacterId = String(options.chatCharacterId ?? owner.id ?? '');
  return {
    key: sourceKey(String(owner.id || chatCharacterId || ''), options.chatName),
    label,
    path: options.path || sourcePathForCharacter(owner.id, label),
    chatCharacterId,
    characterId: String(owner.id ?? ''),
    characterName: String(owner.name ?? ''),
    chatName: String(options.chatName ?? ''),
    chatFile,
    messageCount: entries.length,
    omitted: truncated.omitted,
    includeCharacters,
    capturedAt: new Date().toISOString(),
    files
  };
}

export function buildCharacterSource(options) {
  const character = options.character ?? {};
  const label = String(options.label || character.name || character.id || 'Character').trim() || 'Character';
  return {
    key: sourceKey(character.id, ''),
    label,
    path: options.path || sourcePathForCharacter(character.id, label),
    chatCharacterId: '',
    characterId: String(character.id ?? ''),
    characterName: String(character.name ?? ''),
    chatName: '',
    chatFile: '',
    messageCount: 0,
    omitted: 0,
    includeCharacters: true,
    capturedAt: new Date().toISOString(),
    files: characterCardFiles(character)
  };
}

export function normalizeSources(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(source => (
      source
      && typeof source === 'object'
      && typeof source.path === 'string'
      && source.path.startsWith('source/')
      && source.files
      && typeof source.files === 'object'
    ))
    .map(source => {
      const files = Object.fromEntries(
        Object.entries(source.files).filter(([file, content]) => typeof file === 'string' && typeof content === 'string')
      );
      if (source.kind === 'plaintext') {
        const path = String(source.path);
        const keys = Object.keys(files);
        const fileName = keys.includes(String(source.fileName ?? ''))
          ? String(source.fileName)
          : (keys[0] || 'text.txt');
        const id = String(source.id || path);
        return {
          key: textSourceKey(id),
          kind: 'plaintext',
          id,
          label: String(source.label ?? 'Pasted text'),
          path,
          fileName,
          chatCharacterId: '',
          characterId: '',
          characterName: '',
          chatName: '',
          chatFile: '',
          messageCount: 0,
          omitted: 0,
          omittedChars: Number(source.omittedChars) || 0,
          includeCharacters: false,
          capturedAt: String(source.capturedAt ?? ''),
          files
        };
      }
      return {
        key: sourceKey(
          String(source.characterId || source.chatCharacterId || ''),
          source.chatName ? String(source.chatName) : ''
        ),
        label: String(source.label ?? 'Chat'),
        path: String(source.path),
        chatCharacterId: String(source.chatCharacterId ?? source.characterId ?? ''),
        characterId: String(source.characterId ?? ''),
        characterName: String(source.characterName ?? ''),
        chatName: String(source.chatName ?? ''),
        chatFile: String(source.chatFile ?? (source.chatName
          ? (Object.keys(source.files ?? {}).find(file => /^chat(?:-\d+)?\.txt$/.test(file)) || 'chat.txt')
          : '')),
        messageCount: Number(source.messageCount) || 0,
        omitted: Number(source.omitted) || 0,
        includeCharacters: source.includeCharacters !== false,
        capturedAt: String(source.capturedAt ?? ''),
        files
      };
    });
}
