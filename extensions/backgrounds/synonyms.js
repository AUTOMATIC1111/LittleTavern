import { normalizeText } from './metadata.js';

const TERM = /^[a-z]+(?: [a-z]+)*$/;

function createRules(words = {}) {
  const singularExceptions = new Set(words.singularExceptions || []);
  const pluralOnly = new Set(words.pluralOnly || []);
  const irregular = new Map(Object.entries(words.irregularPlurals || {}));
  const pluralIrregular = new Map(
    [...irregular].map(([plural, singular]) => [singular, plural])
  );
  return { singularExceptions, pluralOnly, irregular, pluralIrregular };
}

function singularWord(word, rules) {
  if (!word || word.length <= 2) return word;
  if (rules.pluralOnly.has(word) || rules.singularExceptions.has(word)) return word;
  const irregular = rules.irregular.get(word);
  if (irregular) return irregular;
  if (word.endsWith('ics')) return word;
  if (/[^aeiou]ies$/.test(word) && word.length > 4) return word.slice(0, -3) + 'y';
  if (/(ch|sh|x|z|ss)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('oes') && word.length > 3) return word.slice(0, -2);
  if (word.endsWith('s') && !/(ss|us|is|ous)$/.test(word)) return word.slice(0, -1);
  return word;
}

function pluralWord(word, rules) {
  if (!word || word.length <= 2) return word;
  if (rules.pluralOnly.has(word) || rules.singularExceptions.has(word)) return word;
  const irregular = rules.pluralIrregular.get(word);
  if (irregular) return irregular;
  if (word.endsWith('ics')) return word;
  if (/(s|x|z|ch|sh)$/.test(word)) return `${word}es`;
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  if (/[^aeiou]o$/.test(word)) return `${word}es`;
  return `${word}s`;
}

function termVariants(term, rules) {
  const words = term.split(' ');
  const last = words.pop();
  const prefix = words.length ? `${words.join(' ')} ` : '';
  const lemma = singularWord(last, rules);
  const variants = new Set([term, prefix + lemma]);
  variants.add(prefix + pluralWord(lemma, rules));
  if (/[^aeiou]o$/.test(lemma)) variants.add(prefix + `${lemma}s`);
  return [...variants].filter(Boolean);
}

export function createSynonymIndex(groups, words) {
  const rules = createRules(words);
  const normalized = [];
  const termSet = new Set();

  const source = Array.isArray(groups)
    ? groups
    : Object.values(groups && typeof groups === 'object' ? groups : {});

  for (const value of source) {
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
    normalized.push(unique);
    for (const term of unique) termSet.add(term);
  }

  const map = new Map();
  let maxWords = 1;

  for (const unique of normalized) {
    for (const term of unique) {
      for (const variant of termVariants(term, rules)) {
        if (!variant) continue;
        if (variant !== term && termSet.has(variant)) continue;
        let linked = map.get(variant);
        if (!linked) {
          linked = new Set();
          map.set(variant, linked);
        }
        for (const other of unique) if (other !== term) linked.add(other);
        maxWords = Math.max(maxWords, variant.split(' ').length);
      }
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
