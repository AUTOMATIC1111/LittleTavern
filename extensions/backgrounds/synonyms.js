import { normalizeText } from './metadata.js';

const TERM = /^[a-z]+(?: [a-z]+)*$/;

export function createSynonymIndex(groups) {
  const map = new Map();
  let maxWords = 1;

  for (const value of Array.isArray(groups) ? groups : []) {
    if (!Array.isArray(value)) continue;
    const terms = [];
    for (const item of value) {
      const term = normalizeText(item);
      if (!term || term.length < 2 || !TERM.test(term)) continue;
      if (term.split(' ').length > 4) continue;
      terms.push(term);
    }
    const unique = [...new Set(terms)];
    if (unique.length < 2) continue;
    for (const term of unique) {
      let linked = map.get(term);
      if (!linked) {
        linked = new Set();
        map.set(term, linked);
      }
      for (const other of unique) if (other !== term) linked.add(other);
      maxWords = Math.max(maxWords, term.split(' ').length);
    }
  }

  const terms = [...map.keys()].sort((left, right) => {
    const leftWords = left.split(' ').length;
    const rightWords = right.split(' ').length;
    return rightWords - leftWords || right.length - left.length;
  });

  return { map, terms, maxWords };
}

export function expandText(value, index) {
  const text = String(value ?? '');
  if (!index?.map?.size) return text;
  const normalized = normalizeText(text);
  if (!normalized) return text;

  const words = normalized.split(' ');
  const added = new Set();

  for (let start = 0; start < words.length; start += 1) {
    const limit = Math.min(index.maxWords, words.length - start);
    for (let size = limit; size >= 1; size -= 1) {
      const phrase = words.slice(start, start + size).join(' ');
      const linked = index.map.get(phrase);
      if (!linked) continue;
      for (const term of linked) added.add(term);
      start += size - 1;
      break;
    }
  }

  if (!added.size) return text;
  return `${text} ${[...added].join(' ')}`;
}
