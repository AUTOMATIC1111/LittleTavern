export function normalizeKey(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function objectAliases(objects) {
  const map = new Map();
  const primary = [];
  const examples = [];
  for (const object of Array.isArray(objects) ? objects : []) {
    if (!object || typeof object.id !== 'string' || !object.id) continue;
    primary.push([object.id, object.id]);
    if (typeof object.desc === 'string') primary.push([object.desc, object.id]);
    for (const alias of Array.isArray(object.aliases) ? object.aliases : []) {
      if (typeof alias === 'string') examples.push([alias, object.id]);
    }
  }
  for (const [alias, id] of primary) {
    const key = normalizeKey(alias);
    if (key && !map.has(key)) map.set(key, id);
  }
  for (const [alias, id] of examples) {
    const key = normalizeKey(alias);
    if (key && !map.has(key)) map.set(key, id);
  }
  return map;
}

function editDistance(left, right) {
  if (left === right) return 0;
  if (!left) return right.length;
  if (!right) return left.length;
  const rows = Array.from({ length: left.length + 1 }, () => Array.from({ length: right.length + 1 }, () => 0));
  for (let row = 0; row <= left.length; row += 1) rows[row][0] = row;
  for (let column = 0; column <= right.length; column += 1) rows[0][column] = column;
  for (let row = 1; row <= left.length; row += 1) {
    for (let column = 1; column <= right.length; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      let value = Math.min(
        rows[row - 1][column] + 1,
        rows[row][column - 1] + 1,
        rows[row - 1][column - 1] + cost
      );
      if (
        row > 1
        && column > 1
        && left[row - 1] === right[column - 2]
        && left[row - 2] === right[column - 1]
      ) {
        value = Math.min(value, rows[row - 2][column - 2] + 1);
      }
      rows[row][column] = value;
    }
  }
  return rows[left.length][right.length];
}

function objectMatch(candidate, aliases) {
  const key = normalizeKey(candidate);
  if (!key) return '';
  const exact = aliases.get(key);
  if (exact) return exact;
  const threshold = key.length < 3 ? 0 : (key.length <= 5 ? 1 : 2);
  if (threshold === 0) return '';

  let bestDistance = Infinity;
  const best = new Set();
  for (const [alias, id] of aliases) {
    const distance = editDistance(key, alias);
    if (distance > threshold) continue;
    if (distance < bestDistance) {
      bestDistance = distance;
      best.clear();
      best.add(id);
    } else if (distance === bestDistance) {
      best.add(id);
    }
  }
  return best.size === 1 ? [...best][0] : '';
}

function closestObject(candidate, aliases) {
  const key = normalizeKey(candidate);
  if (!key || aliases.size === 0) return '';
  let bestDistance = Infinity;
  const best = new Set();
  for (const [alias, id] of aliases) {
    const distance = editDistance(key, alias);
    if (distance < bestDistance) {
      bestDistance = distance;
      best.clear();
      best.add(id);
    } else if (distance === bestDistance) {
      best.add(id);
    }
  }
  return best.size > 0 ? [...best][0] : '';
}

function explicitTags(tags) {
  return tags.length > 0 && tags.every(tag => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(tag));
}

function looksLikeObjectId(value) {
  return /^[a-z][a-z0-9-]*$/.test(String(value ?? '').trim());
}

function splitTagList(value) {
  return String(value ?? '')
    .split(/[,;]/)
    .map(tag => tag.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
}

function parseMetadataLine(line, aliases) {
  let text = line.trim();
  if (!text) return null;
  if (isTitle(text) || isFooter(text)) return null;
  if ((text.startsWith('[') && text.endsWith(']')) || (text.startsWith('(') && text.endsWith(')'))) {
    text = text.slice(1, -1).trim();
  }

  const colon = text.indexOf(':');
  if (colon !== -1) {
    const candidate = text.slice(0, colon).trim();
    if (!candidate) return null;
    const type = aliases.get(normalizeKey(candidate)) || '';
    if (!type && !looksLikeObjectId(candidate)) return null;
    return {
      type,
      tags: splitTagList(text.slice(colon + 1)),
      candidate
    };
  }

  const pipe = text.indexOf('|');
  if (pipe !== -1) {
    const candidate = text.slice(0, pipe).trim();
    if (!candidate) return null;
    const type = aliases.get(normalizeKey(candidate)) || '';
    if (!type && !looksLikeObjectId(candidate)) return null;
    return {
      type,
      tags: splitTagList(text.slice(pipe + 1)),
      candidate
    };
  }

  const type = aliases.get(normalizeKey(text));
  if (type) return { type, tags: [], candidate: text };

  const pieces = splitTagList(text);
  if (pieces.length > 1) {
    const exact = aliases.get(normalizeKey(pieces[0])) || '';
    const matched = exact || (looksLikeObjectId(pieces[0]) ? objectMatch(pieces[0], aliases) : '');
    if (matched && explicitTags(pieces.slice(1))) {
      return {
        type: matched,
        tags: pieces.slice(1),
        candidate: pieces[0]
      };
    }
  }

  return null;
}

function isFooter(line) {
  return /^footer\s*:/i.test(line);
}

function footerText(line) {
  return line.replace(/^footer\s*:/i, '').trim();
}

function isTitle(line) {
  return /^#(?:\s+|$)/.test(line);
}

function titleText(line) {
  return line.replace(/^#(?:\s+|$)/, '').trim();
}

export function parseArtifact(raw, aliases) {
  const lines = String(raw ?? '').replace(/\r\n?/g, '\n').split('\n');
  let cursor = 0;
  while (cursor < lines.length && !lines[cursor].trim()) cursor += 1;

  let type = '';
  let tags = [];
  let candidate = '';
  if (cursor < lines.length) {
    const metadata = parseMetadataLine(lines[cursor], aliases);
    if (metadata) {
      const matched = metadata.type || objectMatch(metadata.candidate, aliases);
      if (matched || explicitTags(metadata.tags)) {
        type = matched;
        tags = metadata.tags;
        candidate = metadata.candidate;
        cursor += 1;
      }
    }
  }

  while (cursor < lines.length && !lines[cursor].trim()) cursor += 1;

  let header = '';
  if (cursor < lines.length && isTitle(lines[cursor])) {
    header = titleText(lines[cursor]);
    cursor += 1;
  }

  while (cursor < lines.length && !lines[cursor].trim()) cursor += 1;

  let end = lines.length - 1;
  while (end >= cursor && !lines[end].trim()) end -= 1;

  let footer = '';
  if (end >= cursor && isFooter(lines[end])) {
    footer = footerText(lines[end]);
    end -= 1;
  }

  while (end >= cursor && !lines[end].trim()) end -= 1;

  const body = lines.slice(cursor, end + 1).join('\n');
  return { type, tags, header, body, footer, candidate };
}

function tagCandidates(tag, synonyms) {
  const key = normalizeKey(tag);
  const tokens = new Set();
  if (!key) return tokens;
  tokens.add(key);
  for (const part of key.split('-')) {
    if (part.length >= 3) tokens.add(part);
  }
  const aliases = Array.isArray(synonyms?.[key]) ? synonyms[key] : [];
  for (const alias of aliases) {
    const value = normalizeKey(alias);
    if (value) tokens.add(value);
  }
  for (const part of key.split('-')) {
    const partAliases = Array.isArray(synonyms?.[part]) ? synonyms[part] : [];
    for (const alias of partAliases) {
      const value = normalizeKey(alias);
      if (value) tokens.add(value);
    }
  }
  return tokens;
}

function hashText(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function skinTags(value) {
  if (Array.isArray(value)) return value.map(tag => normalizeKey(tag)).filter(Boolean);
  return String(value ?? '')
    .split(',')
    .map(tag => normalizeKey(tag))
    .filter(Boolean);
}

function nameTokens(className) {
  return className
    .split('-')
    .map(token => normalizeKey(token))
    .filter(token => token.length >= 3 && !/^\d+$/.test(token));
}

export function createArtifactResolver(objects, skins, tagSynonyms = {}) {
  const types = new Set((Array.isArray(objects) ? objects : []).map(object => object.id));
  const byType = new Map();

  for (const skin of Array.isArray(skins) ? skins : []) {
    const className = String(skin?.className ?? '');
    const type = String(skin?.type ?? '');
    if (!className || !type) continue;
    const explicitTags = new Set(skinTags(skin.tags));
    const tokens = new Set([...explicitTags, ...nameTokens(className)]);
    let entry = byType.get(type);
    if (!entry) {
      entry = { skins: [], presence: new Map() };
      byType.set(type, entry);
    }
    entry.skins.push({ className, type, explicitTags, nameTokens: new Set(nameTokens(className)) });
    for (const token of tokens) entry.presence.set(token, (entry.presence.get(token) || 0) + 1);
  }

  for (const entry of byType.values()) {
    entry.skins.sort((left, right) => left.className.localeCompare(right.className));
    entry.count = entry.skins.length;
  }

  const fallbackObjects = (Array.isArray(objects) ? objects : [])
    .filter(object => object?.fallback === true && byType.has(object.id));
  const fallbackAliases = new Map();
  for (const object of fallbackObjects) {
    for (const [alias, id] of objectAliases([object])) {
      if (!fallbackAliases.has(alias)) fallbackAliases.set(alias, id);
    }
  }
  const firstFallback = fallbackObjects[0]?.id || '';

  function weight(entry, token) {
    const count = entry.presence.get(token) || 0;
    if (!count) return 0;
    return Math.log((entry.count + 2) / (count + 1)) + 0.25;
  }

  function resolve(parsed, seed = '') {
    let type = typeof parsed?.type === 'string' && byType.has(parsed.type) ? parsed.type : '';
    if (!type) type = closestObject(parsed?.candidate, fallbackAliases) || firstFallback;
    if (!type || !byType.has(type)) return '';
    const entry = byType.get(type);
    if (!entry || entry.skins.length === 0) return '';

    const requested = new Set();
    for (const tag of Array.isArray(parsed?.tags) ? parsed.tags : []) {
      for (const token of tagCandidates(tag, tagSynonyms)) requested.add(token);
    }

    const scores = entry.skins.map(skin => {
      let score = skin.className.startsWith(`${type}-`) ? 0.4 : 0;
      for (const token of requested) {
        if (skin.explicitTags.has(token)) score += weight(entry, token);
        else if (skin.nameTokens.has(token)) score += weight(entry, token) * 0.65;
      }
      return { className: skin.className, score };
    });

    const best = Math.max(...scores.map(item => item.score));
    const candidates = scores.filter(item => Math.abs(item.score - best) < 1e-9);
    const index = hashText(`${type}\n${seed}`) % candidates.length;
    return candidates[index].className;
  }

  return { resolve, types };
}

export function describeArtifactObjects(objects) {
  const groups = new Map();
  for (const object of Array.isArray(objects) ? objects : []) {
    const family = object.family || 'object';
    if (!groups.has(family)) groups.set(family, []);
    groups.get(family).push(object);
  }
  return [...groups.entries()]
    .map(([family, list]) => {
      const names = list.map(object => {
        const label = object.desc && normalizeKey(object.desc) !== object.id
          ? `${object.id} (${object.desc})`
          : object.id;
        return label;
      });
      return `${family}: ${names.join(', ')}`;
    })
    .join('\n');
}

export function describeArtifactTags(skins) {
  const tags = new Set();
  for (const skin of Array.isArray(skins) ? skins : []) {
    for (const tag of skinTags(skin?.tags)) tags.add(tag);
  }
  return [...tags].sort((left, right) => left.localeCompare(right)).join(', ');
}
