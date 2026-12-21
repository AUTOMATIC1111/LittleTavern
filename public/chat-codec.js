import {
  CHAT_FORMAT,
  CHAT_FORMAT_VERSION,
  chatInvariantErrors,
  normalizeMessage
} from './message-schema.js';
import { isPlainObject } from './primitives.js';

function nonEmptyString(value) {
  return typeof value === 'string' && value ? value : undefined;
}

export function isV2Header(header) {
  return isPlainObject(header)
    && header.format === CHAT_FORMAT
    && header.version === CHAT_FORMAT_VERSION;
}

export function normalizeChatHeader(header) {
  const base = isPlainObject(header) ? { ...header } : {};
  delete base.format;
  delete base.version;
  delete base.user_name;
  delete base.character_name;
  const metadata = isPlainObject(base.chat_metadata) ? base.chat_metadata : {};
  return {
    format: CHAT_FORMAT,
    version: CHAT_FORMAT_VERSION,
    ...base,
    chat_metadata: metadata
  };
}

export function parseChatLines(text) {
  const normalized = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  const lines = normalized.split('\n');
  const entries = [];
  const warnings = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].replace(/\r$/, '');
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (!isPlainObject(record)) throw new Error('Not a JSON object');
      entries.push({ record, lineNumber: index + 1 });
    } catch {
      entries.push({ error: true, lineNumber: index + 1 });
    }
  }
  if (entries.length === 0) return { header: { chat_metadata: {} }, messages: [], warnings };
  let lastValid = -1;
  entries.forEach((entry, index) => {
    if (entry.record) lastValid = index;
  });
  if (lastValid === -1) throw new Error('Chat has no readable header');
  for (let index = 0; index < lastValid; index += 1) {
    if (entries[index].error) {
      throw new Error(`Invalid JSON before the end of the chat at line ${entries[index].lineNumber}`);
    }
  }
  for (let index = lastValid + 1; index < entries.length; index += 1) {
    if (entries[index].error) warnings.push(`Ignored truncated final line ${entries[index].lineNumber}`);
  }
  const header = entries[0].record;
  const messages = entries.slice(1, lastValid + 1).map(entry => entry.record);
  return { header, messages, warnings };
}

export function decodeChatText(text) {
  const parsed = parseChatLines(String(text ?? ''));
  const header = parsed.header;
  const revision = nonEmptyString(header?.chat_metadata?.integrity) ?? null;
  if (!isV2Header(header)) {
    return {
      format: 'legacy',
      header,
      messages: parsed.messages,
      revision,
      warnings: parsed.warnings
    };
  }
  const messages = parsed.messages.map((record, index) => normalizeMessage(record, `messages[${index}]`));
  return {
    format: 'v2',
    version: CHAT_FORMAT_VERSION,
    header,
    messages,
    revision,
    warnings: parsed.warnings
  };
}

export function encodeChatV2(chat) {
  const header = normalizeChatHeader(chat?.header);
  const messages = Array.isArray(chat?.messages) ? chat.messages : [];
  const normalized = messages.map((message, index) => normalizeMessage(message, `messages[${index}]`));
  const chatErrors = chatInvariantErrors(normalized, 'messages', { validateMessages: false });
  if (chatErrors.length > 0) throw new Error(`Invalid v2 chat:\n${chatErrors.join('\n')}`);
  const headerLine = JSON.stringify(header);
  const lines = normalized.map(message => JSON.stringify(message));
  const body = lines.join('\n');
  return {
    header,
    messages: normalized,
    headerLine,
    body,
    text: [headerLine, ...lines].join('\n')
  };
}

