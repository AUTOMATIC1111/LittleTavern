// Fixed root so renaming the card does not change tool paths mid-chat; these files are projections of the editor draft.
export const TARGET_ROOT = 'character';

export const CARD_FIELDS = [
  { file: 'name.txt', field: 'name', label: 'Name' },
  { file: 'description.txt', field: 'description', label: 'Description' },
  { file: 'personality.txt', field: 'personality', label: 'Personality' },
  { file: 'scenario.txt', field: 'scenario', label: 'Scenario' },
  { file: 'mes_example.txt', field: 'mes_example', label: 'Example messages' },
  { file: 'system_prompt.txt', field: 'system_prompt', label: 'System prompt' },
  { file: 'post_history_instructions.txt', field: 'post_history_instructions', label: 'Post-history instructions' },
  { file: 'author_note.txt', field: 'author_note', label: "Author's note" },
  { file: 'creator_notes.txt', field: 'creator_notes', label: "Creator's notes" },
  { file: 'creator.txt', field: 'creator', label: 'Author' },
  { file: 'character_version.txt', field: 'character_version', label: 'Version' }
];

const TEXT_FILES = new Map(CARD_FIELDS.map(item => [`${TARGET_ROOT}/${item.file}`, item]));
const SPECIAL_FILES = new Set([`${TARGET_ROOT}/tags.txt`, `${TARGET_ROOT}/lorebook.json`]);
// Greetings number from 1 in editor order; deleting shifts the rest up.
const GREETING_PATTERN = new RegExp(`^${TARGET_ROOT}/greetings/(\\d{1,2})\\.txt$`);
const GREETING_ZERO = new RegExp(`^${TARGET_ROOT}/greetings/0+\\.txt$`);
const FIRST_MES_PATH = `${TARGET_ROOT}/first_mes.txt`;

function greetingStartError() {
  return new Error('Greeting files start at 1. character/greetings/1.txt is the first greeting.');
}

function firstMesMovedError() {
  return new Error('character/first_mes.txt was replaced by character/greetings/1.txt.');
}

export function normalizeText(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n');
}

export function isTargetPath(path) {
  if (TEXT_FILES.has(path) || SPECIAL_FILES.has(path)) return true;
  const match = GREETING_PATTERN.exec(path);
  if (!match) return false;
  const index = Number(match[1]);
  return Number.isInteger(index) && index >= 1 && index <= 99;
}

export function isSourcePath(path) {
  return String(path ?? '').startsWith('source/');
}

export function greetingIndex(path) {
  const match = GREETING_PATTERN.exec(path);
  return match ? Number(match[1]) : null;
}

export function greetingPath(index) {
  return `${TARGET_ROOT}/greetings/${index}.txt`;
}

export function isWritable(state, path) {
  const writable = state?.writable;
  if (!writable || typeof writable !== 'object') return true;
  const item = TEXT_FILES.get(path);
  if (item) return writable[item.field] !== false;
  if (path === `${TARGET_ROOT}/tags.txt`) return writable.tags !== false;
  if (path === `${TARGET_ROOT}/lorebook.json`) return writable.lorebook !== false;
  if (greetingIndex(path) !== null) return writable.greetings !== false;
  return true;
}

function assertWritable(state, path) {
  if (isWritable(state, path)) return;
  throw new Error(`${path} is turned off in the AI Edit settings`);
}

export function fileSize(text) {
  return new TextEncoder().encode(String(text ?? '')).length;
}

function lineCount(text) {
  return normalizeText(text).split('\n').length;
}

function parseTags(value) {
  return normalizeText(value)
    .split(',')
    .map(tag => tag.trim())
    .filter(Boolean);
}

function tagsText(form) {
  return parseTags(form?.tags).join('\n');
}

function finiteInt(value, fallback, min, max) {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(number)));
}

function numberOrNull(input) {
  if (input === null || input === undefined || input === '') return null;
  const number = Number(input);
  return Number.isFinite(number) ? number : null;
}

function greetingEntries(form) {
  return Array.isArray(form?.greetings) ? form.greetings : [];
}

function greetingList(form) {
  return greetingEntries(form).map(entry => String(entry?.text ?? ''));
}

export function normalizeLorebookDraft(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Lorebook must be a JSON object');
  }
  if (value.entries !== undefined && !Array.isArray(value.entries)) {
    throw new Error('Lorebook entries must be an array');
  }
  const entries = [];
  const used = new Set();
  for (const raw of Array.isArray(value.entries) ? value.entries : []) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    let id = Number.isInteger(Number(source.id)) && Number(source.id) > 0 ? Number(source.id) : 0;
    if (!id || used.has(id)) {
      id = 1;
      while (used.has(id)) id += 1;
    }
    used.add(id);
    entries.push({
      id,
      name: String(source.name ?? ''),
      comment: String(source.comment ?? ''),
      keysText: Array.isArray(source.keys) ? source.keys.join(', ') : String(source.keysText ?? ''),
      secondaryKeysText: Array.isArray(source.secondaryKeys) ? source.secondaryKeys.join(', ') : String(source.secondaryKeysText ?? ''),
      content: String(source.content ?? ''),
      enabled: source.enabled !== false,
      constant: Boolean(source.constant),
      position: typeof source.position === 'string' ? source.position : 'before_char',
      depth: numberOrNull(source.depth) ?? 4,
      logic: typeof source.logic === 'string' ? source.logic : 'and-any',
      caseSensitive: typeof source.caseSensitive === 'boolean' ? source.caseSensitive : null
    });
  }
  return {
    name: String(value.name ?? ''),
    description: String(value.description ?? ''),
    scanDepth: numberOrNull(value.scanDepth),
    tokenBudget: numberOrNull(value.tokenBudget),
    recursiveScanning: Boolean(value.recursiveScanning),
    enabled: value.enabled !== false,
    entries
  };
}

function targetContent(state, path) {
  const item = TEXT_FILES.get(path);
  if (item) return normalizeText(state.form?.[item.field]);
  if (path === `${TARGET_ROOT}/tags.txt`) return tagsText(state.form);
  if (path === `${TARGET_ROOT}/lorebook.json`) {
    const book = state.getLorebook();
    return book ? `${JSON.stringify(book, null, 2)}\n` : null;
  }
  const index = greetingIndex(path);
  if (index === null) throw new Error(`Unknown target file: ${path}`);
  const list = greetingList(state.form);
  if (index > list.length) return null;
  return normalizeText(list[index - 1]);
}

export function targetEntries(state) {
  const entries = CARD_FIELDS.map(item => {
    const path = `${TARGET_ROOT}/${item.file}`;
    const content = normalizeText(state.form?.[item.field]);
    return { path, size: fileSize(content), lines: lineCount(content) };
  });
  const tags = tagsText(state.form);
  entries.push({ path: `${TARGET_ROOT}/tags.txt`, size: fileSize(tags), lines: lineCount(tags) });
  greetingList(state.form).forEach((greeting, offset) => {
    const path = greetingPath(offset + 1);
    const content = normalizeText(greeting);
    entries.push({ path, size: fileSize(content), lines: lineCount(content) });
  });
  const book = state.getLorebook();
  if (book) {
    const content = `${JSON.stringify(book, null, 2)}\n`;
    entries.push({ path: `${TARGET_ROOT}/lorebook.json`, size: fileSize(content), lines: lineCount(content) });
  }
  return entries;
}

export function sourceEntries(state) {
  const entries = [];
  for (const source of state.sources ?? []) {
    if (!source?.path || !source.files || typeof source.files !== 'object') continue;
    for (const [relative, content] of Object.entries(source.files)) {
      const path = `${source.path}/${relative}`;
      entries.push({ path, size: fileSize(content), lines: lineCount(content) });
    }
  }
  return entries;
}

export function listEntries(state, scope = '') {
  const prefix = String(scope ?? '').trim();
  const matches = entry => !prefix || entry.path === prefix || entry.path.startsWith(`${prefix.replace(/\/$/, '')}/`);
  return [...targetEntries(state), ...sourceEntries(state)]
    .filter(matches)
    .sort((left, right) => left.path.localeCompare(right.path));
}

export function sourceFileContent(state, path) {
  for (const source of state.sources ?? []) {
    if (!source?.path || !source.files) continue;
    if (!path.startsWith(`${source.path}/`)) continue;
    const relative = path.slice(source.path.length + 1);
    if (Object.prototype.hasOwnProperty.call(source.files, relative)) return normalizeText(source.files[relative]);
  }
  return null;
}

export function readFile(state, path, start = 1, count = 200) {
  let content;
  if (isTargetPath(path)) content = targetContent(state, path);
  else if (isSourcePath(path)) content = sourceFileContent(state, path);
  else if (path === FIRST_MES_PATH) throw firstMesMovedError();
  else if (GREETING_ZERO.test(path)) throw greetingStartError();
  else throw new Error(`Unknown file: ${path}`);
  if (content === null) throw new Error(`File not found: ${path}`);
  const lines = normalizeText(content).split('\n');
  const total = lines.length;
  const first = finiteInt(start, 1, 1, Number.MAX_SAFE_INTEGER);
  if (first > total) throw new Error(`Start line ${first} is past the end of ${path} (${total} lines)`);
  const limit = finiteInt(count, 200, 1, 500);
  const last = Math.min(total, first + limit - 1);
  return {
    path,
    total,
    start: first,
    end: last,
    truncated: last < total,
    text: lines.slice(first - 1, last).map((line, index) => `${first + index}: ${line}`).join('\n')
  };
}

export function searchFiles(state, query, options = {}) {
  const needle = String(query ?? '');
  if (!needle) throw new Error('Search text is required');
  const scope = String(options.path ?? '').trim();
  const caseSensitive = options.caseSensitive === true;
  const contextLines = finiteInt(options.contextLines, 2, 0, 10);
  const limit = finiteInt(options.limit, 50, 1, 50);
  const haystack = caseSensitive ? needle : needle.toLowerCase();
  const results = [];

  for (const entry of listEntries(state, scope)) {
    const content = isTargetPath(entry.path) ? targetContent(state, entry.path) : sourceFileContent(state, entry.path);
    if (content === null) continue;
    const lines = normalizeText(content).split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const candidate = caseSensitive ? line : line.toLowerCase();
      if (!candidate.includes(haystack)) continue;
      const first = Math.max(0, index - contextLines);
      const last = Math.min(lines.length - 1, index + contextLines);
      results.push({
        path: entry.path,
        line: index + 1,
        text: line,
        context: lines.slice(first, last + 1).map((value, offset) => ({
          line: first + offset + 1,
          text: value,
          match: first + offset === index
        }))
      });
      if (results.length >= limit) return { query: needle, results, truncated: true };
    }
  }
  return { query: needle, results, truncated: false };
}

function assertTargetPath(path) {
  if (!isTargetPath(path)) {
    if (isSourcePath(path)) throw new Error(`${path} is read-only`);
    if (path === FIRST_MES_PATH) throw firstMesMovedError();
    if (GREETING_ZERO.test(path)) throw greetingStartError();
    throw new Error(`Unknown target file: ${path}`);
  }
}

const SINGLE_LINE_FIELDS = new Set(['name', 'creator', 'character_version']);

export function writeFile(state, path, content) {
  assertTargetPath(path);
  assertWritable(state, path);
  if (typeof content !== 'string') throw new Error('File content must be a string');
  const text = normalizeText(content);
  const item = TEXT_FILES.get(path);
  if (item) {
    const value = item.field === 'name'
      ? text.trim()
      : SINGLE_LINE_FIELDS.has(item.field)
        ? text.replace(/\s+$/, '')
        : text;
    if (SINGLE_LINE_FIELDS.has(item.field) && value.includes('\n')) {
      throw new Error(`${item.label} must be a single line`);
    }
    if (item.field === 'name' && [...value].length > 100) throw new Error('Name must be at most 100 characters');
    state.form[item.field] = value;
    return;
  }
  if (path === `${TARGET_ROOT}/tags.txt`) {
    state.form.tags = text.split('\n').map(tag => tag.trim()).filter(Boolean).join(', ');
    return;
  }
  if (path === `${TARGET_ROOT}/lorebook.json`) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('Lorebook file must contain valid JSON');
    }
    state.setLorebook(normalizeLorebookDraft(parsed));
    return;
  }
  const index = greetingIndex(path);
  const entries = greetingEntries(state.form);
  if (index > entries.length + 1) {
    throw new Error(`Write ${greetingPath(entries.length + 1)} next to keep greetings in order`);
  }
  if (index === entries.length + 1) {
    const next = entries.map(entry => ({ ...entry }));
    next.push({ text, images: [] });
    state.form.greetings = next;
    return;
  }
  if (!Array.isArray(state.form.greetings)) return;
  const next = entries.map(entry => ({ ...entry }));
  next[index - 1] = { ...next[index - 1], text };
  state.form.greetings = next;
}

export function replaceInFile(state, path, find, replace, all = false) {
  assertTargetPath(path);
  const content = targetContent(state, path);
  if (content === null) throw new Error(`File not found: ${path}`);
  if (typeof find !== 'string' || !find) throw new Error('Text to find is required');
  if (typeof replace !== 'string') throw new Error('Replacement text must be a string');
  const needle = find;
  if (!content.includes(needle)) throw new Error(`Text not found in ${path}`);
  const next = all === true
    ? content.split(needle).join(replace)
    : content.replace(needle, () => replace);
  const count = all === true ? content.split(needle).length - 1 : 1;
  writeFile(state, path, next);
  return count;
}

export function replaceLines(state, path, start, end, content) {
  assertTargetPath(path);
  if (typeof content !== 'string') throw new Error('Replacement text must be a string');
  const existing = targetContent(state, path);
  if (existing === null) throw new Error(`File not found: ${path}`);
  const lines = normalizeText(existing).split('\n');
  const first = Number.isFinite(Number(start)) ? Math.floor(Number(start)) : NaN;
  const last = Number.isFinite(Number(end)) ? Math.floor(Number(end)) : NaN;
  if (!Number.isInteger(first) || first < 1) throw new Error('Start line must be a positive integer');
  if (!Number.isInteger(last) || last < first) throw new Error('End line must be at least the start line');
  if (first > lines.length) throw new Error(`Start line ${first} is past the end of ${path}`);
  const boundedLast = Math.min(last, lines.length);
  const replacement = normalizeText(content).split('\n');
  writeFile(state, path, [...lines.slice(0, first - 1), ...replacement, ...lines.slice(boundedLast)].join('\n'));
  return boundedLast - first + 1;
}

export function deleteFile(state, path) {
  assertTargetPath(path);
  assertWritable(state, path);
  const item = TEXT_FILES.get(path);
  if (item) {
    state.form[item.field] = '';
    return;
  }
  if (path === `${TARGET_ROOT}/tags.txt`) {
    state.form.tags = '';
    return;
  }
  if (path === `${TARGET_ROOT}/lorebook.json`) {
    state.setLorebook(null);
    return;
  }
  throw new Error(`${path} cannot be deleted. Rewrite the greeting instead.`);
}

export function targetProblems(state) {
  const name = String(state.form?.name ?? '').trim();
  const description = String(state.form?.description ?? '').trim();
  const problems = [];
  if (!name) problems.push(`${TARGET_ROOT}/name.txt is empty`);
  if ([...name].length > 100) problems.push(`${TARGET_ROOT}/name.txt is longer than 100 characters`);
  if (!description) problems.push(`${TARGET_ROOT}/description.txt is empty`);
  return problems;
}
