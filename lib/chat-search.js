import { groupRefMetadata } from './group-chats.js';
import { listArchivedChatFiles, listChatNames, loadChatSearchEntry } from './storage.js';

const MAX_TERMS = 8;
const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 110;

function queryTerms(query) {
  return String(query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_TERMS);
}

function matchesTerms(text, terms) {
  const lower = text.toLowerCase();
  return terms.every(term => lower.includes(term));
}

function snippetFor(text, terms) {
  const lower = text.toLowerCase();
  let index = -1;
  let length = 0;
  for (const term of terms) {
    const at = lower.indexOf(term);
    if (at === -1) continue;
    if (index === -1 || at < index) {
      index = at;
      length = term.length;
    }
  }
  if (index === -1) return '';
  const start = Math.max(0, index - SNIPPET_BEFORE);
  const end = Math.min(text.length, index + length + SNIPPET_AFTER);
  const slice = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${slice}${end < text.length ? '…' : ''}`;
}

async function chatTexts(user, character, chatName, archived) {
  const entry = await loadChatSearchEntry(user, character, chatName, { archived });
  const ref = groupRefMetadata(entry.header);
  if (!ref) return entry.texts;
  for (const mode of [archived, !archived]) {
    try {
      return (await loadChatSearchEntry(user, ref.characterId, ref.chatName, { archived: mode })).texts;
    } catch {}
  }
  return entry.texts;
}

async function chatNames(user, character, archived) {
  if (archived) return (await listArchivedChatFiles(user, character)).map(chat => chat.name);
  return listChatNames(user, character);
}

export async function searchChats(user, character, query, { archived = false } = {}) {
  const terms = queryTerms(query);
  if (terms.length === 0) return [];
  const names = await chatNames(user, character, archived);
  const results = [];
  for (const name of names) {
    const lowerName = name.toLowerCase();
    const nameMatched = terms.every(term => lowerName.includes(term));
    let texts;
    try {
      texts = await chatTexts(user, character, name, archived);
    } catch {
      if (nameMatched) results.push({ name, matches: 0, snippet: '' });
      continue;
    }
    let matches = 0;
    let snippet = '';
    let firstIndex = -1;
    for (let index = 0; index < texts.length; index += 1) {
      const text = texts[index];
      if (!text || !matchesTerms(text, terms)) continue;
      matches += 1;
      if (firstIndex === -1) {
        firstIndex = index;
        snippet = snippetFor(text, terms);
      }
    }
    if (nameMatched || matches > 0) {
      results.push({
        name,
        matches,
        snippet,
        ...(firstIndex === -1 ? {} : { firstIndex })
      });
    }
  }
  return results;
}
