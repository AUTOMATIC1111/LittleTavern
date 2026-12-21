import { isPlainObject } from './primitives.js';
import { parseChatLines } from './chat-codec.js';

export function isChatJsonlFile(file) {
  const name = String(file?.name ?? '');
  const type = String(file?.type ?? '');
  return /\.jsonl$/i.test(name) || type === 'application/jsonl' || type === 'application/x-ndjson';
}

export function chatNameFromFile(fileName) {
  return String(fileName ?? '').trim().replace(/\.jsonl$/i, '').trim();
}

export function parseChatJsonl(text) {
  const normalized = String(text ?? '').replace(/^\uFEFF/, '');
  if (!normalized.trim()) throw new Error('Chat file is empty');
  const parsed = parseChatLines(text);
  const header = { ...parsed.header };
  const data = isPlainObject(header.chat_data) ? header.chat_data : {};
  delete header.chat_data;
  return {
    header,
    messages: parsed.messages,
    data,
    warnings: parsed.warnings
  };
}
