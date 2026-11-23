import { isPlainObject } from './primitives.js';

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
  const lines = normalized.split('\n');
  const entries = [];
  const warnings = [];

  for (let index = 0; index < lines.length; index++) {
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

  if (entries.length === 0) throw new Error('Chat file is empty');

  let lastValid = -1;
  entries.forEach((entry, index) => {
    if (entry.record) lastValid = index;
  });

  if (lastValid === -1) throw new Error('Chat has no readable header');

  for (let index = 0; index < lastValid; index++) {
    if (entries[index].error) {
      throw new Error(`Invalid JSON before the end of the chat at line ${entries[index].lineNumber}`);
    }
  }

  for (let index = lastValid + 1; index < entries.length; index++) {
    if (entries[index].error) {
      warnings.push(`Ignored truncated final line ${entries[index].lineNumber}`);
    }
  }

  const header = { ...entries[0].record };
  const data = isPlainObject(header.chat_data) ? header.chat_data : {};
  delete header.chat_data;

  return {
    header,
    messages: entries.slice(1, lastValid + 1).map(entry => entry.record),
    data,
    warnings
  };
}
