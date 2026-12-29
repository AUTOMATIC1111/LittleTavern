import { normalizeAvatarCrop, sameAvatarCrop } from './avatar-crop.js';
import { matchGreetingTexts, sameGreetingImageList } from './greetings.js';

const TEXT_FIELDS = [
  { field: 'description', label: 'Description', section: 'Main' },
  { field: 'personality', label: 'Personality', section: 'Main' },
  { field: 'scenario', label: 'Scenario', section: 'Main' },
  { field: 'mes_example', label: 'Example messages', section: 'Main' },
  { field: 'system_prompt', label: 'System prompt', section: 'Overrides' },
  { field: 'post_history_instructions', label: 'Post-history instructions', section: 'Overrides' },
  { field: 'author_note', label: "Author's note", section: 'Overrides' },
  { field: 'author_note_depth', label: "Author's note depth", section: 'Overrides', structural: true, format: value => String(value ?? '') },
  { field: 'author_note_role', label: "Author's note role", section: 'Overrides', structural: true, format: value => String(value ?? '') },
  { field: 'context_override', label: 'Context builder override', section: 'Overrides', structural: true, format: value => String(value ?? '') || 'None' },
  { field: 'name', label: 'Name', section: 'Metadata' },
  { field: 'creator', label: 'Author', section: 'Metadata' },
  { field: 'character_version', label: 'Version', section: 'Metadata' },
  { field: 'creator_notes', label: "Creator's notes", section: 'Metadata' },
  { field: 'persona', label: 'Allow using as persona', section: 'Persona', structural: true, format: value => (value ? 'On' : 'Off') },
  { field: 'persona_override', label: 'Persona override', section: 'Persona', structural: true, format: value => String(value ?? '') || 'None' }
];

const LOREBOOK_SETTINGS = ['name', 'description', 'scanDepth', 'tokenBudget', 'recursiveScanning', 'enabled'];
const LOREBOOK_META = ['name', 'comment', 'keysText', 'secondaryKeysText', 'enabled', 'constant', 'position', 'depth', 'logic', 'caseSensitive'];

function normalizedText(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n');
}

function avatarCropText(value) {
  const crop = normalizeAvatarCrop(value);
  if (!crop) return 'Centered at 1x';
  return `${crop.zoom}x at ${Math.round(crop.x * 100)}% / ${Math.round(crop.y * 100)}%`;
}

function splitLines(value) {
  return normalizedText(value).split('\n');
}

function arraysEqual(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function cloneValue(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function sequenceOps(left, right) {
  const rows = left.length;
  const cols = right.length;
  const table = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1));
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let col = cols - 1; col >= 0; col -= 1) {
      table[row][col] = left[row] === right[col]
        ? table[row + 1][col + 1] + 1
        : Math.max(table[row + 1][col], table[row][col + 1]);
    }
  }
  const ops = [];
  let row = 0;
  let col = 0;
  while (row < rows && col < cols) {
    if (left[row] === right[col]) {
      ops.push({ type: 'same', before: row, after: col });
      row += 1;
      col += 1;
    } else if (table[row + 1][col] >= table[row][col + 1]) {
      ops.push({ type: 'del', before: row });
      row += 1;
    } else {
      ops.push({ type: 'add', after: col });
      col += 1;
    }
  }
  while (row < rows) {
    ops.push({ type: 'del', before: row });
    row += 1;
  }
  while (col < cols) {
    ops.push({ type: 'add', after: col });
    col += 1;
  }
  return ops;
}

function middleOps(left, right) {
  const rows = left.length;
  const cols = right.length;
  if (rows === 0) return right.map((value, index) => ({ type: 'add', after: index }));
  if (cols === 0) return left.map((value, index) => ({ type: 'del', before: index }));
  if (rows * cols > 400000) {
    return [
      ...left.map((value, index) => ({ type: 'del', before: index })),
      ...right.map((value, index) => ({ type: 'add', after: index }))
    ];
  }
  return sequenceOps(left, right);
}

function wordTokens(value) {
  return normalizedText(value).match(/[\p{L}\p{N}_']+|[^\p{L}\p{N}_']+/gu) || [];
}

function pushPart(parts, type, text) {
  const last = parts[parts.length - 1];
  if (last && last.type === type) {
    last.text += text;
    return;
  }
  parts.push({ type, text });
}

function wordParts(before, after) {
  const left = wordTokens(before);
  const right = wordTokens(after);
  const beforeParts = [];
  const afterParts = [];
  for (const op of middleOps(left, right)) {
    if (op.type === 'same') {
      pushPart(beforeParts, 'same', left[op.before]);
      pushPart(afterParts, 'same', right[op.after]);
    } else if (op.type === 'del') {
      pushPart(beforeParts, 'del', left[op.before]);
    } else {
      pushPart(afterParts, 'add', right[op.after]);
    }
  }
  return { beforeParts, afterParts };
}

export function diffLines(before, after) {
  const left = splitLines(before);
  const right = splitLines(after);
  let prefix = 0;
  const shortest = Math.min(left.length, right.length);
  while (prefix < shortest && left[prefix] === right[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < left.length - prefix
    && suffix < right.length - prefix
    && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const ops = [];
  for (let index = 0; index < prefix; index += 1) ops.push({ type: 'same', before: index, after: index });
  const middleLeft = left.slice(prefix, left.length - suffix);
  const middleRight = right.slice(prefix, right.length - suffix);
  for (const op of middleOps(middleLeft, middleRight)) {
    if (op.type === 'add') ops.push({ type: 'add', after: prefix + op.after });
    else if (op.type === 'del') ops.push({ type: 'del', before: prefix + op.before });
    else ops.push({ type: 'same', before: prefix + op.before, after: prefix + op.after });
  }
  for (let index = 0; index < suffix; index += 1) {
    ops.push({ type: 'same', before: left.length - suffix + index, after: right.length - suffix + index });
  }
  return { left, right, ops };
}

function displayLines(before, after, context = 1) {
  const { left, right, ops } = diffLines(before, after);
  const keep = new Set();
  ops.forEach((op, index) => {
    if (op.type === 'same') return;
    for (let offset = index - context; offset <= index + context; offset += 1) {
      if (offset >= 0 && offset < ops.length) keep.add(offset);
    }
  });
  const lines = [];
  let previous = -1;
  ops.forEach((op, index) => {
    if (!keep.has(index)) return;
    if (previous !== -1 && index > previous + 1) lines.push({ type: 'gap', text: '...' });
    lines.push({ type: op.type, text: op.type === 'add' ? right[op.after] : left[op.before] });
    previous = index;
  });
  return lines;
}

function hunksFromOps(left, right, ops) {
  const hunks = [];
  let index = 0;
  while (index < ops.length) {
    if (ops[index].type === 'same') {
      index += 1;
      continue;
    }
    const start = index;
    while (index < ops.length && ops[index].type !== 'same') index += 1;
    const block = ops.slice(start, index);
    const firstDel = block.find(op => op.type === 'del');
    const firstAdd = block.find(op => op.type === 'add');
    const nextSame = ops[index];
    const beforeStart = firstDel ? firstDel.before : (nextSame ? nextSame.before : left.length);
    const afterStart = firstAdd ? firstAdd.after : (nextSame ? nextSame.after : right.length);
    const beforeLines = block.filter(op => op.type === 'del').map(op => left[op.before]);
    const afterLines = block.filter(op => op.type === 'add').map(op => right[op.after]);
    const afterEnd = afterStart + afterLines.length;
    const lines = [];
    if (beforeStart > 0) lines.push({ type: 'same', text: left[beforeStart - 1] });
    const paired = Math.min(beforeLines.length, afterLines.length);
    for (let offset = 0; offset < paired; offset += 1) {
      const parts = wordParts(beforeLines[offset], afterLines[offset]);
      lines.push({ type: 'del', text: beforeLines[offset], parts: parts.beforeParts });
      lines.push({ type: 'add', text: afterLines[offset], parts: parts.afterParts });
    }
    for (let offset = paired; offset < beforeLines.length; offset += 1) {
      lines.push({ type: 'del', text: beforeLines[offset] });
    }
    for (let offset = paired; offset < afterLines.length; offset += 1) {
      lines.push({ type: 'add', text: afterLines[offset] });
    }
    if (afterEnd < right.length) lines.push({ type: 'same', text: right[afterEnd] });
    hunks.push({
      key: `${afterStart}:${afterEnd}`,
      lines,
      action: { type: 'text', afterStart, afterEnd, beforeLines, afterLines }
    });
  }
  return hunks;
}

function textGroup(key, label, section, before, after, target) {
  const diff = diffLines(before, after);
  const hunks = hunksFromOps(diff.left, diff.right, diff.ops);
  if (hunks.length === 0) return null;
  return { key, label, section, target, hunks };
}

function structuralGroup(key, label, section, lines, revert, note = '') {
  return { key, label, section, lines, revert, note };
}

function greetingEntries(source) {
  return Array.isArray(source?.greetings) ? source.greetings : [];
}

function greetingList(source) {
  return greetingEntries(source).map(entry => String(entry?.text ?? ''));
}

function greetingImagesOf(source) {
  return greetingEntries(source).map(entry => cloneValue(Array.isArray(entry?.images) ? entry.images : []));
}

function greetingText(form, index) {
  return String(greetingEntries(form)[index]?.text ?? '');
}

function setGreetingText(form, index, value) {
  const entry = greetingEntries(form)[index];
  if (entry) entry.text = value;
}

function previewLines(text, type) {
  const lines = splitLines(text);
  return lines.map(line => ({ type, text: line }));
}

function greetingGroups(form, original) {
  const before = greetingList(original);
  const after = greetingList(form);
  const beforeImages = greetingImagesOf(original);
  if (arraysEqual(before, after)) return [];
  const beforeSorted = [...before].sort();
  const afterSorted = [...after].sort();
  if (arraysEqual(beforeSorted, afterSorted)) {
    return [{
      key: 'greetings:order',
      section: 'Greetings',
      label: 'Greeting order',
      note: 'Greetings were reordered.',
      lines: [],
      revert: { type: 'greetings-order' }
    }];
  }

  const groups = [];
  let beforeIndex = 0;
  let afterIndex = 0;

  const flush = (beforeEnd, afterEnd) => {
    const beforeCount = beforeEnd - beforeIndex;
    const afterCount = afterEnd - afterIndex;
    const paired = Math.min(beforeCount, afterCount);
    for (let offset = 0; offset < paired; offset += 1) {
      const leftIndex = beforeIndex + offset;
      const rightIndex = afterIndex + offset;
      const group = textGroup(
        `greeting:${rightIndex}`,
        `Greeting ${rightIndex + 1}`,
        'Greetings',
        before[leftIndex],
        after[rightIndex],
        { kind: 'greeting', index: rightIndex }
      );
      if (group) groups.push(group);
    }
    for (let offset = paired; offset < beforeCount; offset += 1) {
      const leftIndex = beforeIndex + offset;
      groups.push(structuralGroup(
        `greeting-removed:${leftIndex}`,
        `Greeting ${leftIndex + 1}`,
        'Greetings',
        previewLines(before[leftIndex], 'del'),
        {
          type: 'greeting-remove',
          index: afterIndex + paired,
          earlierRemoved: before.slice(beforeIndex + paired, leftIndex),
          text: before[leftIndex],
          images: beforeImages[leftIndex] || []
        },
        'Removed'
      ));
    }
    for (let offset = paired; offset < afterCount; offset += 1) {
      const rightIndex = afterIndex + offset;
      groups.push(structuralGroup(
        `greeting-added:${rightIndex}`,
        `Greeting ${rightIndex + 1}`,
        'Greetings',
        previewLines(after[rightIndex], 'add'),
        { type: 'greeting-add', index: rightIndex },
        'Added'
      ));
    }
    beforeIndex = beforeEnd;
    afterIndex = afterEnd;
  };

  for (const op of sequenceOps(before, after)) {
    if (op.type !== 'same') continue;
    flush(op.before, op.after);
    beforeIndex = op.before + 1;
    afterIndex = op.after + 1;
  }
  flush(before.length, after.length);
  return groups;
}

function greetingTextSimilarity(left, right) {
  const first = String(left ?? '');
  const second = String(right ?? '');
  if (first === second) return 1;
  const limit = Math.min(first.length, second.length);
  if (limit === 0) return 0;
  let prefix = 0;
  while (prefix < limit && first[prefix] === second[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < limit - prefix
    && first[first.length - 1 - suffix] === second[second.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return (prefix + suffix) / Math.max(first.length, second.length);
}

function greetingAlignment(before, after) {
  const { pairs, unmatchedPrevious, unmatchedNext } = matchGreetingTexts(
    before.map(entry => String(entry?.text ?? '')),
    after.map(entry => String(entry?.text ?? ''))
  );
  const aligned = pairs.map(pair => ({ before: pair.previous, after: pair.next }));
  const candidates = [];
  for (const beforeIndex of unmatchedPrevious) {
    for (const afterIndex of unmatchedNext) {
      const left = before[beforeIndex];
      const right = after[afterIndex];
      candidates.push({
        before: beforeIndex,
        after: afterIndex,
        similarity: greetingTextSimilarity(left?.text, right?.text),
        imagesMatch: sameGreetingImageList(left?.images, right?.images),
        distance: Math.abs(beforeIndex - afterIndex)
      });
    }
  }
  candidates.sort((left, right) => (
    right.similarity - left.similarity
    || Number(right.imagesMatch) - Number(left.imagesMatch)
    || left.distance - right.distance
    || left.before - right.before
    || left.after - right.after
  ));
  const usedBefore = new Set();
  const usedAfter = new Set();
  for (const candidate of candidates) {
    if (usedBefore.has(candidate.before) || usedAfter.has(candidate.after)) continue;
    usedBefore.add(candidate.before);
    usedAfter.add(candidate.after);
    aligned.push({ before: candidate.before, after: candidate.after });
  }
  return {
    pairs: aligned,
    added: unmatchedNext.filter(index => !usedAfter.has(index))
  };
}

function greetingImageSummary(images) {
  const count = images.length;
  const noun = `${count} image${count === 1 ? '' : 's'}`;
  const fullsize = images.filter(image => image?.fullsize === true).length;
  const hidden = images.filter(image => image?.modelVisible !== true).length;
  const flags = [];
  if (fullsize > 0) flags.push(`${fullsize} full size`);
  if (hidden > 0) flags.push(`${hidden} hidden from model`);
  return flags.length > 0 ? `${noun} (${flags.join(', ')})` : noun;
}

function greetingImageGroup(form, original) {
  const beforeTexts = greetingList(original);
  const afterTexts = greetingList(form);
  const before = greetingImagesOf(original);
  const after = greetingImagesOf(form);
  const { pairs, added } = greetingAlignment(
    beforeTexts.map((text, index) => ({ text, images: before[index] })),
    afterTexts.map((text, index) => ({ text, images: after[index] }))
  );
  const changes = new Map();
  for (const pair of pairs) {
    const left = before[pair.before] || [];
    const right = after[pair.after] || [];
    if (sameGreetingImageList(left, right)) continue;
    changes.set(pair.after, { left, right });
  }
  for (const index of added) {
    const right = after[index] || [];
    if (right.length === 0) continue;
    changes.set(index, { left: [], right });
  }
  if (changes.size === 0) return null;
  const lines = [];
  const targets = [];
  for (const index of [...changes.keys()].sort((left, right) => left - right)) {
    const { left, right } = changes.get(index);
    const leftText = `Greeting ${index + 1}: ${greetingImageSummary(left)}`;
    const rightText = `Greeting ${index + 1}: ${greetingImageSummary(right)}`;
    if (leftText === rightText) {
      lines.push({ type: 'add', text: `Greeting ${index + 1}: image references changed` });
    } else {
      lines.push({ type: 'del', text: leftText });
      lines.push({ type: 'add', text: rightText });
    }
    targets.push({ index, images: cloneValue(left) });
  }
  return structuralGroup(
    'greeting-images',
    'Greeting images',
    'Greetings',
    lines,
    { type: 'greeting-images', targets },
    'Greeting images or flags changed.'
  );
}

function parseTags(value) {
  return String(value ?? '')
    .split(',')
    .map(tag => tag.trim())
    .filter(Boolean);
}

function tagGroups(form, original) {
  const before = [...new Set(parseTags(original.tags))];
  const after = [...new Set(parseTags(form.tags))];
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const hunks = [];
  before.forEach((tag, index) => {
    if (afterSet.has(tag)) return;
    hunks.push({
      key: `tag-removed:${tag}`,
      lines: [{ type: 'del', text: tag }],
      action: { type: 'tag-remove', tag, index }
    });
  });
  after.forEach(tag => {
    if (beforeSet.has(tag)) return;
    hunks.push({
      key: `tag-added:${tag}`,
      lines: [{ type: 'add', text: tag }],
      action: { type: 'tag-add', tag }
    });
  });
  if (hunks.length > 0) {
    return [{ key: 'tags', label: 'Tags', section: 'Metadata', hunks }];
  }
  if (String(form.tags ?? '') === String(original.tags ?? '')) return [];
  return [structuralGroup(
    'tags',
    'Tags',
    'Metadata',
    displayLines(String(original.tags ?? ''), String(form.tags ?? '')),
    { type: 'field', field: 'tags' },
    'Formatting changed.'
  )];
}

function personaFieldGroups(form, original) {
  const before = Array.isArray(original.persona_fields) ? [...original.persona_fields] : [];
  const after = Array.isArray(form.persona_fields) ? [...form.persona_fields] : [];
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const hunks = [];
  before.forEach((value, index) => {
    if (afterSet.has(value)) return;
    hunks.push({
      key: `persona-field-removed:${value}`,
      lines: [{ type: 'del', text: value }],
      action: { type: 'persona-field-remove', value, index }
    });
  });
  after.forEach(value => {
    if (beforeSet.has(value)) return;
    hunks.push({
      key: `persona-field-added:${value}`,
      lines: [{ type: 'add', text: value }],
      action: { type: 'persona-field-add', value }
    });
  });
  if (hunks.length > 0) {
    return [{ key: 'persona_fields', label: 'Persona fields', section: 'Persona', hunks }];
  }
  if (arraysEqual(before, after)) return [];
  return [structuralGroup(
    'persona_fields',
    'Persona fields',
    'Persona',
    displayLines(before.join('\n'), after.join('\n')),
    { type: 'field', field: 'persona_fields' },
    'Order changed.'
  )];
}

function lorebookSettings(book) {
  const value = {};
  for (const key of LOREBOOK_SETTINGS) value[key] = book?.[key] ?? null;
  return value;
}

function lorebookMeta(entry) {
  const value = {};
  for (const key of LOREBOOK_META) value[key] = entry?.[key] ?? null;
  return value;
}

function lorebookValue(value) {
  if (value === null || value === undefined) return '(none)';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function bookLines(book, type) {
  const lines = previewLines(JSON.stringify(lorebookSettings(book), null, 2), type);
  const entries = Array.isArray(book?.entries) ? book.entries : [];
  lines.push({ type, text: `Entries: ${entries.length}` });
  for (const entry of entries) lines.push({ type, text: `- ${entry.name || 'Untitled'}` });
  return lines;
}

function entryLines(entry, type) {
  const lines = [];
  if (entry.keysText) lines.push({ type, text: `Keys: ${entry.keysText}` });
  lines.push(...previewLines(entry.content || '', type));
  return lines;
}

function metaLines(before, after) {
  const lines = [];
  for (const key of LOREBOOK_META) {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
    lines.push({ type: 'del', text: `${key}: ${lorebookValue(before[key])}` });
    lines.push({ type: 'add', text: `${key}: ${lorebookValue(after[key])}` });
  }
  return lines;
}

function entryGroups(lorebook, original) {
  const groups = [];
  const beforeEntries = Array.isArray(original?.entries) ? original.entries : [];
  const afterEntries = Array.isArray(lorebook?.entries) ? lorebook.entries : [];
  const beforeById = new Map(beforeEntries.map(entry => [String(entry.id), entry]));
  const afterById = new Map(afterEntries.map(entry => [String(entry.id), entry]));

  for (const entry of afterEntries) {
    const key = String(entry.id);
    const before = beforeById.get(key);
    if (!before) {
      groups.push(structuralGroup(
        `lorebook-entry-added:${key}`,
        `Entry: ${entry.name || 'Untitled'}`,
        'Lorebook',
        entryLines(entry, 'add'),
        { type: 'lorebook-entry-add', id: entry.id },
        'Added'
      ));
      continue;
    }
    const content = textGroup(
      `lorebook-entry:${key}`,
      `Entry: ${entry.name || before.name || 'Untitled'}`,
      'Lorebook',
      before.content || '',
      entry.content || '',
      { kind: 'entry', id: entry.id }
    );
    const metaBefore = lorebookMeta(before);
    const metaAfter = lorebookMeta(entry);
    const settingsChanged = LOREBOOK_META.some(field => JSON.stringify(metaBefore[field]) !== JSON.stringify(metaAfter[field]));
    if (content) groups.push(content);
    if (settingsChanged) {
      groups.push(structuralGroup(
        `lorebook-entry-settings:${key}`,
        `Entry: ${entry.name || before.name || 'Untitled'}`,
        'Lorebook',
        metaLines(metaBefore, metaAfter),
        { type: 'lorebook-entry-settings', id: entry.id, before: cloneValue(metaBefore) },
        'Settings changed.'
      ));
    }
  }

  for (const entry of beforeEntries) {
    const key = String(entry.id);
    if (afterById.has(key)) continue;
    groups.push(structuralGroup(
      `lorebook-entry-removed:${key}`,
      `Entry: ${entry.name || 'Untitled'}`,
      'Lorebook',
      entryLines(entry, 'del'),
      { type: 'lorebook-entry-remove', entry: cloneValue(entry), index: beforeEntries.indexOf(entry) },
      'Removed'
    ));
  }

  const commonBefore = beforeEntries.map(entry => String(entry.id)).filter(id => afterById.has(id));
  const commonAfter = afterEntries.map(entry => String(entry.id)).filter(id => beforeById.has(id));
  if (!arraysEqual(commonBefore, commonAfter)) {
    groups.push(structuralGroup(
      'lorebook-order',
      'Entry order',
      'Lorebook',
      [],
      { type: 'lorebook-order' },
      'Entries were reordered.'
    ));
  }
  return groups;
}

function lorebookGroups(lorebook, original) {
  if (!lorebook && !original) return [];
  if (!lorebook) {
    return [structuralGroup(
      'lorebook-removed',
      'Lorebook',
      'Lorebook',
      bookLines(original, 'del'),
      { type: 'lorebook-remove', book: cloneValue(original) },
      'Removed'
    )];
  }
  if (!original) {
    return [structuralGroup(
      'lorebook-added',
      'Lorebook',
      'Lorebook',
      bookLines(lorebook, 'add'),
      { type: 'lorebook-add' },
      'Added'
    )];
  }

  const groups = [];
  const before = lorebookSettings(original);
  const after = lorebookSettings(lorebook);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    groups.push(structuralGroup(
      'lorebook-settings',
      'Lorebook settings',
      'Lorebook',
      displayLines(JSON.stringify(before, null, 2), JSON.stringify(after, null, 2)),
      { type: 'lorebook-settings', before }
    ));
  }
  groups.push(...entryGroups(lorebook, original));
  return groups;
}

export function collectCharacterChanges(context) {
  const form = context.form;
  const original = context.original;
  if (!form || !original) return [];
  const groups = [];

  if (context.avatarPendingFile || context.avatarRemovePending) {
    const line = context.avatarRemovePending
      ? { type: 'del', text: 'Avatar removed' }
      : { type: 'add', text: 'New avatar selected' };
    groups.push(structuralGroup('avatar', 'Avatar', 'Avatar', [line], { type: 'avatar' }));
  }

  if (!sameAvatarCrop(context.avatarCrop, context.avatarCropOriginal)) {
    groups.push(structuralGroup(
      'avatar-crop',
      'Avatar crop',
      'Avatar',
      [
        { type: 'del', text: avatarCropText(context.avatarCropOriginal) },
        { type: 'add', text: avatarCropText(context.avatarCrop) }
      ],
      { type: 'avatar-crop' }
    ));
  }

  for (const item of TEXT_FIELDS) {
    if (item.structural) {
      const before = item.format(original[item.field]);
      const after = item.format(form[item.field]);
      if (before === after) continue;
      groups.push(structuralGroup(
        `field:${item.field}`,
        item.label,
        item.section,
        displayLines(before, after),
        { type: 'field', field: item.field }
      ));
      continue;
    }
    const group = textGroup(
      `field:${item.field}`,
      item.label,
      item.section,
      original[item.field],
      form[item.field],
      { kind: 'field', field: item.field }
    );
    if (group) groups.push(group);
  }

  groups.push(...greetingGroups(form, original));
  const greetingImageGroupEntry = greetingImageGroup(form, original);
  if (greetingImageGroupEntry) groups.push(greetingImageGroupEntry);
  groups.push(...tagGroups(form, original));
  groups.push(...personaFieldGroups(form, original));
  groups.push(...lorebookGroups(context.lorebook, context.lorebookOriginal));

  if (JSON.stringify(original.extensions ?? {}) !== JSON.stringify(form.extensions ?? {})) {
    groups.push(structuralGroup(
      'extensions',
      'Card extensions',
      'Metadata',
      [],
      { type: 'field', field: 'extensions' },
      'Extension fields changed.'
    ));
  }

  const sectionOrder = ['Avatar', 'Main', 'Greetings', 'Overrides', 'Lorebook', 'Metadata', 'Persona'];
  return groups.sort((left, right) => sectionOrder.indexOf(left.section) - sectionOrder.indexOf(right.section));
}

function replaceTextRange(target, action, context) {
  let text;
  if (target.kind === 'field') text = context.form[target.field];
  else if (target.kind === 'greeting') text = greetingText(context.form, target.index);
  else if (target.kind === 'entry') {
    const entry = context.lorebook?.entries?.find(item => String(item.id) === String(target.id));
    if (!entry) return false;
    text = entry.content;
  } else return false;

  const lines = splitLines(text);
  const current = lines.slice(action.afterStart, action.afterEnd);
  if (!arraysEqual(current, action.afterLines)) return false;
  const next = [
    ...lines.slice(0, action.afterStart),
    ...action.beforeLines,
    ...lines.slice(action.afterEnd)
  ];
  const value = next.join('\n');
  if (target.kind === 'field') context.form[target.field] = value;
  else if (target.kind === 'greeting') setGreetingText(context.form, target.index, value);
  else {
    const entry = context.lorebook?.entries?.find(item => String(item.id) === String(target.id));
    if (!entry) return false;
    entry.content = value;
  }
  return true;
}

function revertField(action, context) {
  if (!Object.prototype.hasOwnProperty.call(context.original, action.field)) return false;
  const value = context.original[action.field];
  context.form[action.field] = Array.isArray(value)
    ? [...value]
    : value && typeof value === 'object'
      ? cloneValue(value)
      : value;
  return true;
}

function revertGreeting(action, context) {
  const entries = greetingEntries(context.form).map(entry => cloneValue(entry));
  if (action.type === 'greeting-add') {
    if (action.index < 0 || action.index >= entries.length) return false;
    entries.splice(action.index, 1);
    context.form.greetings = entries;
    return true;
  }
  if (action.type === 'greeting-remove') {
    const list = entries.map(entry => String(entry?.text ?? ''));
    const base = Number.isInteger(action.index) ? action.index : 0;
    const earlier = Array.isArray(action.earlierRemoved) ? action.earlierRemoved : [];
    const restored = earlier.filter(text => list.includes(text)).length;
    const index = Math.min(base + restored, entries.length);
    entries.splice(index, 0, {
      text: String(action.text ?? ''),
      images: cloneValue(Array.isArray(action.images) ? action.images : [])
    });
    context.form.greetings = entries;
    return true;
  }
  if (action.type === 'greetings-order') {
    const originalEntries = greetingEntries(context.original);
    const originalList = originalEntries.map(entry => String(entry?.text ?? ''));
    const currentList = entries.map(entry => String(entry?.text ?? ''));
    const { pairs } = matchGreetingTexts(originalList, currentList);
    const reordered = originalEntries.map(entry => cloneValue(entry));
    for (const pair of pairs) {
      reordered[pair.previous] = {
        ...cloneValue(entries[pair.next] || {}),
        text: originalList[pair.previous]
      };
    }
    context.form.greetings = reordered;
    return true;
  }
  return false;
}

function revertTag(action, context) {
  const tags = parseTags(context.form.tags);
  if (action.type === 'tag-add') {
    if (!tags.includes(action.tag)) return false;
    context.form.tags = tags.filter(tag => tag !== action.tag).join(', ');
    return true;
  }
  if (action.type === 'tag-remove') {
    const index = Math.min(Number.isInteger(action.index) ? action.index : tags.length, tags.length);
    tags.splice(index, 0, action.tag);
    context.form.tags = tags.join(', ');
    return true;
  }
  return false;
}

function revertPersonaField(action, context) {
  const fields = Array.isArray(context.form.persona_fields) ? [...context.form.persona_fields] : [];
  if (action.type === 'persona-field-add') {
    const index = fields.indexOf(action.value);
    if (index === -1) return false;
    fields.splice(index, 1);
    context.form.persona_fields = fields;
    return true;
  }
  if (action.type === 'persona-field-remove') {
    const index = Math.min(Number.isInteger(action.index) ? action.index : fields.length, fields.length);
    fields.splice(index, 0, action.value);
    context.form.persona_fields = fields;
    return true;
  }
  return false;
}

function revertLorebook(action, context) {
  if (action.type === 'lorebook-add') {
    context.setLorebook(null);
    return true;
  }
  if (action.type === 'lorebook-remove') {
    context.setLorebook(cloneValue(action.book));
    return true;
  }
  if (action.type === 'lorebook-settings') {
    if (!context.lorebook) return false;
    for (const key of LOREBOOK_SETTINGS) context.lorebook[key] = action.before[key];
    return true;
  }
  if (action.type === 'lorebook-entry-add') {
    const book = context.lorebook;
    if (!book || !Array.isArray(book.entries)) return false;
    const index = book.entries.findIndex(entry => String(entry.id) === String(action.id));
    if (index === -1) return false;
    book.entries.splice(index, 1);
    return true;
  }
  if (action.type === 'lorebook-entry-remove') {
    const book = context.lorebook;
    if (!book || !Array.isArray(book.entries)) return false;
    const value = cloneValue(action.entry);
    const originalEntries = Array.isArray(context.lorebookOriginal?.entries) ? context.lorebookOriginal.entries : [];
    const order = new Map(originalEntries.map((entry, index) => [String(entry.id), index]));
    const wanted = order.get(String(action.entry?.id));
    let index = Number.isInteger(action.index) ? Math.min(action.index, book.entries.length) : book.entries.length;
    if (wanted !== undefined) {
      const after = book.entries.findIndex(entry => {
        const current = order.get(String(entry?.id));
        return current !== undefined && current > wanted;
      });
      index = after === -1 ? book.entries.length : after;
    }
    book.entries.splice(index, 0, value);
    return true;
  }
  if (action.type === 'lorebook-entry-settings') {
    const entry = context.lorebook?.entries?.find(item => String(item.id) === String(action.id));
    if (!entry) return false;
    for (const key of LOREBOOK_META) entry[key] = action.before[key];
    return true;
  }
  if (action.type === 'lorebook-order') {
    const book = context.lorebook;
    const original = context.lorebookOriginal;
    if (!book || !Array.isArray(book.entries) || !Array.isArray(original?.entries)) return false;
    const order = new Map(original.entries.map((entry, index) => [String(entry.id), index]));
    const ordered = [...book.entries].sort((left, right) => {
      const leftOrder = order.has(String(left.id)) ? order.get(String(left.id)) : Number.MAX_SAFE_INTEGER;
      const rightOrder = order.has(String(right.id)) ? order.get(String(right.id)) : Number.MAX_SAFE_INTEGER;
      return leftOrder - rightOrder;
    });
    book.entries.splice(0, book.entries.length, ...ordered);
    return true;
  }
  return false;
}

export function revertCharacterChange(group, hunk, context) {
  const action = hunk ? hunk.action : group?.revert;
  if (!action) return false;
  if (action.type === 'text') {
    if (!group?.target) return false;
    return replaceTextRange(group.target, action, context);
  }
  if (action.type === 'field') return revertField(action, context);
  if (action.type === 'avatar-crop') {
    if (typeof context.setAvatarCrop !== 'function') return false;
    context.setAvatarCrop(context.avatarCropOriginal ?? null);
    return true;
  }
  if (action.type === 'greeting-add' || action.type === 'greeting-remove' || action.type === 'greetings-order') {
    return revertGreeting(action, context);
  }
  if (action.type === 'greeting-images') {
    const entries = greetingEntries(context.form).map(entry => cloneValue(entry));
    for (const target of Array.isArray(action.targets) ? action.targets : []) {
      const index = target?.index;
      if (!Number.isInteger(index) || index < 0 || index >= entries.length) continue;
      entries[index] = {
        ...entries[index],
        images: cloneValue(Array.isArray(target.images) ? target.images : [])
      };
    }
    context.form.greetings = entries;
    return true;
  }
  if (action.type === 'tag-add' || action.type === 'tag-remove') return revertTag(action, context);
  if (action.type === 'persona-field-add' || action.type === 'persona-field-remove') return revertPersonaField(action, context);
  if (action.type.startsWith('lorebook')) return revertLorebook(action, context);
  return false;
}
