import { messageToolParts } from '@tavern/message-view';

const MAX_ID_LENGTH = 32;
const MAX_VALUE_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 240;
const MAX_SVG_LENGTH = 20000;

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function chatKey(chat) {
  if (!chat) return '';
  const character = typeof chat.characterId === 'string' && chat.characterId
    ? chat.characterId
    : String(chat.characterName || '');
  const name = String(chat.name || '');
  if (!character && !name) return '';
  return `${character}::${name}`;
}

export function normalizeId(emoji) {
  const id = String(emoji ?? '').trim();
  if (!id) throw new Error('Stat emoji id is required');
  if (id.length > MAX_ID_LENGTH) throw new Error('Stat emoji id is too long');
  if (/[\u0000-\u001f]/.test(id)) throw new Error('Stat emoji id contains control characters');
  return id;
}

export function normalizeValue(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Stat value must be a finite number');
    return String(value);
  }
  const text = String(value ?? '').trim();
  if (!text) throw new Error('Stat value is required');
  return text.slice(0, MAX_VALUE_LENGTH);
}

export function normalizeDescription(description) {
  return String(description ?? '').trim().slice(0, MAX_DESCRIPTION_LENGTH);
}

export function normalizeSvg(svg) {
  if (svg === undefined || svg === null) return '';
  const text = String(svg).trim();
  if (!text) return '';
  if (text.length > MAX_SVG_LENGTH) throw new Error('Stat SVG is too large');
  const opening = text.match(/^<svg\b[^>]*>/i);
  if (!opening) throw new Error('Stat SVG must start with an <svg> element');
  if (!/\bxmlns\s*=/.test(opening[0])) {
    return text.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return text;
}

export function svgUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function snapshotFromMap(map) {
  return Object.values(map)
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
    .map(stat => ({
      emoji: stat.emoji,
      value: String(stat.value ?? ''),
      description: stat.description || '',
      svg: stat.svg || '',
      order: Number(stat.order) || 0
    }));
}

export function mapFromSnapshot(snapshot) {
  const map = {};
  for (const stat of Array.isArray(snapshot) ? snapshot : []) map[stat.emoji] = { ...stat };
  return map;
}

export function nextOrder(map) {
  let order = 0;
  for (const stat of Object.values(map)) {
    const value = Number(stat?.order);
    if (Number.isFinite(value) && value >= order) order = value + 1;
  }
  return order;
}

function toolArguments(part) {
  try {
    const value = JSON.parse(part?.arguments);
    return isPlainObject(value) ? value : {};
  } catch {
    return {};
  }
}

function resultText(part) {
  return String(part?.result || part?.display || '').trim();
}

function valueAfterEmoji(text, emoji) {
  if (emoji && text.startsWith(emoji)) return text.slice(emoji.length).trim();
  return text;
}

function registration(part) {
  const text = resultText(part);
  if (!/registered$/i.test(text)) return null;

  let emoji;
  try {
    emoji = normalizeId(toolArguments(part).emoji);
  } catch {
    return null;
  }
  if (/already registered$/i.test(text)) return { emoji, registered: false };

  const args = toolArguments(part);
  let value;
  try {
    value = normalizeValue(valueAfterEmoji(text, emoji).replace(/\s*registered$/i, '').trim() || args.value);
  } catch {
    return null;
  }

  let svg = '';
  try {
    svg = normalizeSvg(args.svg);
  } catch {}

  return {
    emoji,
    registered: true,
    value,
    description: normalizeDescription(args.description),
    svg
  };
}

function unregistration(part) {
  const text = resultText(part);
  if (!/unregistered$/i.test(text)) return null;

  let emoji;
  try {
    emoji = normalizeId(toolArguments(part).emoji);
  } catch {
    return null;
  }

  return { emoji };
}

function statChange(part) {
  const args = toolArguments(part);
  let emoji;
  try {
    emoji = normalizeId(args.emoji);
  } catch {
    return null;
  }

  const text = resultText(part);
  let value;
  try {
    value = normalizeValue(valueAfterEmoji(text, emoji) || args.value);
  } catch {
    return null;
  }

  return { emoji, value };
}

export function deriveStats(messages) {
  const map = {};
  const rows = [];
  const changes = {};

  const list = Array.isArray(messages) ? messages : [];
  for (let messageIndex = 0; messageIndex < list.length; messageIndex += 1) {
    let visible = false;
    const parts = messageToolParts(list[messageIndex]);

    for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
      const part = parts[partIndex];
      if (!part || part.type !== 'tool' || part.error) continue;

      if (part.name === 'register_stat') {
        const entry = registration(part);
        if (!entry || !entry.registered || map[entry.emoji]) continue;
        map[entry.emoji] = {
          emoji: entry.emoji,
          value: entry.value,
          description: entry.description,
          svg: entry.svg,
          order: nextOrder(map)
        };
        visible = true;
        continue;
      }

      if (part.name === 'unregister_stat') {
        const entry = unregistration(part);
        if (!entry) continue;
        if (!isPlainObject(map[entry.emoji])) continue;
        delete map[entry.emoji];
        visible = true;
        continue;
      }

      if (part.name === 'set_stat') {
        const entry = statChange(part);
        if (!entry) continue;
        const stat = map[entry.emoji];
        if (!isPlainObject(stat)) continue;
        visible = true;
        if (stat.value === entry.value) continue;
        const previousValue = stat.value;
        stat.value = entry.value;
        changes[part.callId || `${messageIndex}:${partIndex}`] = {
          emoji: entry.emoji,
          previousValue,
          value: entry.value,
          description: stat.description || '',
          svg: stat.svg || ''
        };
      }
    }

    rows.push({ visible, stats: snapshotFromMap(map) });
  }

  return { rows, changes, snapshot: snapshotFromMap(map), map };
}
