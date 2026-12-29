import { computed, reactive, watch } from 'vue';
import { swipeExtensionValue } from '@tavern/message-view';

export const STORAGE_KEY = 'bookquotes';
export const QUEUE_SIZE = 2;
export const SELECTION_CACHE_LIMIT = 32;
export const BLOCK_ID = 'bookquotes.instruction';
export const STYLE_BLOCK_ID = 'bookquotes.style';

export const DEFAULT_INSTRUCTION = `<Style>
A block of published fiction excerpts may be included later in <Passage> tags as a style reference. If it is, the response is expected to be written in the same style. If it is not, ignore this and the other instructions inside these <Style> tags.

Write the reply in the same literary voice as those excerpts. Read the excerpts first and identify their actual prose qualities, whatever they are: spare or lush, colloquial or formal, funny or solemn, blunt or lyrical, detached or deeply interior, hurried or unhurried. Then reproduce those qualities in your reply.

Pay attention to:
- sentence rhythm and the mix of long and short sentences;
- paragraph shape and pacing;
- diction and vocabulary;
- imagery and sensory habits;
- narrative distance and interiority;
- dialogue rhythm and tags;
- transitions, rhetorical habits, and emotional temperature.

Do not default to a dry, restrained, or generic tone unless the excerpts themselves are dry, restrained, or generic. Do not write a generic fantasy reply and then sprinkle in one borrowed image. Write the whole reply as if the same author had drafted this scene in their own voice.

Keep the scene, characters, events, and established facts exactly as they are in the chat and character card. The excerpts are a voice, not a plot. Do not reuse their characters, places, events, names, or distinctive phrasing, and do not mention the excerpts or this instruction in the reply. Do not reproduce sentences verbatim. If a source detail would change the story, leave it out.

Preserve the tense, person, and point of view of the ongoing chat. Do not switch between past and present tense or between first, second, and third person.

The excerpts should only influence how you write, not what you write.
</Style>
`;

export const DEFAULT_PASSAGE_NOTE = 'The excerpts below are for voice and inspiration only. Read them before writing the reply. Before drafting, identify what actually sets these specific excerpts apart: their exact cadence, diction, emotional temperature, and imagery. Do not use generic style labels. Then reason about how this voice should shape the text: sentence rhythm, paragraph openings, imagery, and dialogue. Let those qualities shape your prose. Do not borrow their events, characters, or wording.';

export const DEFAULT_BLOCK_BEFORE = '<Style>\n';
export const DEFAULT_BLOCK_AFTER = '</Style>\n';

export const DEFAULT_PASSAGE_BEFORE = '<Passage>\n';
export const DEFAULT_PASSAGE_AFTER = '</Passage>\n';

export const DEFAULT_COUNT = 2;
export const MIN_COUNT = 0;
export const MAX_COUNT = 8;
export const DEFAULT_TOTAL_WORDS = 360;
export const MIN_TOTAL_WORDS = 40;
export const MAX_TOTAL_WORDS = 2000;
export const DEFAULT_BOOKS_PER_AUTHOR = 0;
export const MAX_BOOKS_PER_AUTHOR = 50;
export const DEFAULT_SKIP_PERCENT = 5;
export const MIN_SKIP_PERCENT = 0;
export const MAX_SKIP_PERCENT = 50;
const MAX_AUTHORS = 500;

export const PANEL_TEMPLATE = `
      <div class="settings-options bookquotes-settings">
        <section class="ui-card bookquotes-authors-card">
          <header class="bookquotes-authors-head">
            <span class="bookquotes-title">Authors</span>
            <span class="spacer"></span>
            <button v-if="selectedAuthors.length" type="button" class="btn btn-ghost btn-sm" @click="clearAuthors">Clear</button>
            <button type="button" class="btn btn-ghost btn-sm" :disabled="state.loading" @click="reload">{{ state.loading ? 'Refreshing...' : 'Refresh' }}</button>
          </header>
          <div class="bookquotes-selected">
            <span class="bookquotes-selected-count">{{ selectedAuthors.length }} selected</span>
            <button
              v-for="name in selectedAuthors"
              :key="name"
              type="button"
              class="bookquotes-chip"
              :title="'Remove ' + name"
              @click="toggleAuthor(name)"
            >
              <span class="bookquotes-chip-name">{{ name }}</span>
              <span class="bookquotes-chip-remove" aria-hidden="true">&times;</span>
            </button>
          </div>
          <input v-model="state.filter" type="search" class="bookquotes-filter" placeholder="Filter authors" aria-label="Filter authors">
          <p v-if="state.error" class="bookquotes-error">{{ state.error }}</p>
          <p v-if="state.loading && state.authors.length === 0" class="bookquotes-note">Reading books...</p>
          <p v-else-if="!state.loading && !state.error && state.authors.length === 0" class="bookquotes-note">No books found{{ state.root ? ' in ' + state.root : '' }}.</p>
          <p v-else-if="state.authors.length > 0 && filteredAuthors.length === 0" class="bookquotes-note">No authors match the filter.</p>
          <div v-if="filteredAuthors.length > 0" class="bookquotes-author-list" role="group" aria-label="Authors">
            <label
              v-for="author in filteredAuthors"
              :key="author.name"
              class="bookquotes-author"
              :class="{ checked: isSelected(author.name) }"
            >
              <input type="checkbox" :checked="isSelected(author.name)" @change="toggleAuthor(author.name)">
              <span class="bookquotes-author-name">{{ author.name }}</span>
              <span class="bookquotes-author-books">{{ author.books }}</span>
            </label>
          </div>
          <p class="bookquotes-guide">
            To add your own books, use <code class="bookquotes-path">{{ state.root || 'extensions/bookquotes/books' }}</code>.
            Put <code>.txt</code> files in one folder per author (<code>Author/Book.txt</code>), or place a
            <code>.zip</code> archive with <code>Author/Book.txt</code> entries in the books folder, then press Refresh.
          </p>
        </section>
        <settings-fields :settings="settings" :fields="settingFields"></settings-fields>
        <div class="bookquotes-preview-section">
          <div class="bookquotes-actions">
            <button type="button" class="btn btn-primary" :disabled="selectedAuthors.length === 0 || state.previewing || settings.draft.count < 1" @click="preview">Preview passages</button>
            <span v-if="state.previewing" class="bookquotes-status">Reading...</span>
            <span v-else-if="state.selectionError" class="bookquotes-error">{{ state.selectionError }}</span>
          </div>
          <p v-if="state.previewError" class="bookquotes-error">{{ state.previewError }}</p>
          <div v-if="state.preview.length > 0" class="bookquotes-preview">
            <div v-for="(passage, index) in state.preview" :key="index" class="bookquotes-passage">
              <div class="bookquotes-passage-meta">{{ passage.author }} · {{ passage.title }}</div>
              <div class="bookquotes-passage-text">{{ passage.text }}</div>
            </div>
          </div>
        </div>
      </div>
    `;

function clampInteger(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function normalizeAuthors(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const name = entry.trim().slice(0, 120);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    result.push(name);
    if (result.length >= MAX_AUTHORS) break;
  }
  return result;
}

export function normalizeBookquotesSettings(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const count = clampInteger(source.count, MIN_COUNT, MAX_COUNT, DEFAULT_COUNT);
  return {
    authors: normalizeAuthors(source.authors),
    count,
    wordsTotal: clampInteger(source.wordsTotal, MIN_TOTAL_WORDS, MAX_TOTAL_WORDS, DEFAULT_TOTAL_WORDS),
    booksPerAuthor: clampInteger(source.booksPerAuthor, 0, MAX_BOOKS_PER_AUTHOR, DEFAULT_BOOKS_PER_AUTHOR),
    skipPercent: clampInteger(source.skipPercent, MIN_SKIP_PERCENT, MAX_SKIP_PERCENT, DEFAULT_SKIP_PERCENT)
  };
}

export function cleanPassageText(value) {
  return String(value ?? '')
    .replace(/<\/?(?:book_passages|passage|passages)\b[^>]*>/gi, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function guardMacroText(value) {
  return String(value ?? '').replace(/\{(?=\{)/g, `{\u2060`);
}

export function fillPassagePlaceholders(value, passage) {
  return String(value ?? '')
    .replaceAll('{{author}}', String(passage?.author ?? ''))
    .replaceAll('{{book}}', String(passage?.title ?? ''));
}

export function buildPassageBlock(passages, before = DEFAULT_PASSAGE_BEFORE, after = DEFAULT_PASSAGE_AFTER) {
  const prefix = typeof before === 'string' ? before : DEFAULT_PASSAGE_BEFORE;
  const suffix = typeof after === 'string' ? after : DEFAULT_PASSAGE_AFTER;
  return (Array.isArray(passages) ? passages : []).map(passage => {
    const text = guardMacroText(cleanPassageText(passage?.text)).trim();
    if (!text) return '';
    const itemBefore = fillPassagePlaceholders(prefix, passage);
    const itemAfter = fillPassagePlaceholders(suffix, passage);
    const separator = itemAfter.startsWith('\n') ? '' : '\n';
    const block = `${itemBefore}${text}${separator}${itemAfter}`;
    return block.endsWith('\n') ? block : `${block}\n`;
  }).join('');
}

export function selectionKey(chat, signature) {
  if (!chat) return '';
  return [
    chat.characterId || '',
    chat.name || '',
    chat.revision ?? '',
    signature
  ].join('\u0000');
}

export function renderKey(chat) {
  if (!chat) return '';
  return [
    chat.characterId || '',
    chat.name || '',
    chat.revision ?? ''
  ].join('\u0000');
}

export function settingsSignature(settings) {
  const authors = normalizeAuthors(settings?.authors);
  return [
    authors.join('\u0001'),
    settings?.count ?? '',
    settings?.wordsTotal ?? '',
    settings?.booksPerAuthor ?? '',
    settings?.skipPercent ?? ''
  ].join('|');
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, { cache: 'no-store', ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || response.statusText || 'Request failed');
  return data;
}

function extensionPath(suffix) {
  return `/api/extensions/${STORAGE_KEY}${suffix}`;
}

function selectionBody(settings) {
  return {
    authors: normalizeAuthors(settings.authors),
    count: settings.count,
    words: settings.wordsTotal,
    booksPerAuthor: settings.booksPerAuthor,
    skipPercent: settings.skipPercent
  };
}

export async function setup(api, extension) {
  const settings = await api.settings.define({
    id: extension.id,
    defaults: {
      authors: [],
      count: DEFAULT_COUNT,
      wordsTotal: DEFAULT_TOTAL_WORDS,
      booksPerAuthor: DEFAULT_BOOKS_PER_AUTHOR,
      skipPercent: DEFAULT_SKIP_PERCENT
    },
    normalize: normalizeBookquotesSettings,
    fields: [
      {
        path: 'authors',
        label: 'Authors',
        type: 'text',
        coerce: normalizeAuthors,
        show: () => false,
        canPin: false,
        order: 20
      },
      {
        path: 'count',
        label: 'Passage count',
        type: 'integer',
        min: MIN_COUNT,
        max: MAX_COUNT,
        step: 1,
        order: 30
      },
      {
        path: 'wordsTotal',
        label: 'Words total',
        type: 'integer',
        min: MIN_TOTAL_WORDS,
        max: MAX_TOTAL_WORDS,
        step: 20,
        description: 'Shared by every passage in the reply.',
        tooltip: 'Each passage gets at least 12 words, so a higher passage count can exceed this total.',
        order: 31
      },
      {
        path: 'booksPerAuthor',
        label: 'Unique books per author',
        type: 'integer',
        min: 0,
        max: MAX_BOOKS_PER_AUTHOR,
        step: 1,
        description: '0 uses every book. A higher value limits each author to that many random books per selection.',
        order: 32
      },
      {
        path: 'skipPercent',
        label: 'Skip start and end',
        type: 'integer',
        min: MIN_SKIP_PERCENT,
        max: MAX_SKIP_PERCENT,
        step: 1,
        unit: '%',
        description: 'Excludes this share of the book at the start and end, in bytes.',
        order: 33
      }
    ]
  });

  const state = reactive({
    authors: [],
    root: '',
    loading: false,
    error: '',
    selectionError: '',
    filter: '',
    preview: [],
    previewing: false,
    previewError: ''
  });

  const selections = new Map();
  const queue = [];
  let pendingRender = null;
  let queueSignature = '';
  let queueSeq = 0;
  let filling = null;
  let disposed = false;
  let previewSeq = 0;

  function currentSignature() {
    return settingsSignature(settings.applied);
  }

  function clearSelectionState() {
    queueSeq += 1;
    queue.length = 0;
    selections.clear();
    state.selectionError = '';
    queueSignature = currentSignature();
  }

  async function loadAuthors(refresh = false) {
    state.loading = true;
    state.error = '';
    try {
      const data = await requestJson(extensionPath(`/authors${refresh ? '?refresh=1' : ''}`));
      if (disposed) return;
      state.authors = Array.isArray(data?.authors) ? data.authors : [];
      state.root = typeof data?.root === 'string' ? data.root : '';
    } catch (error) {
      if (disposed) return;
      state.authors = [];
      state.error = error.message;
    } finally {
      if (!disposed) state.loading = false;
    }
  }

  async function requestSelection() {
    const applied = settings.applied;
    const body = selectionBody(applied);
    if (body.authors.length === 0 || body.count <= 0) return null;
    const signature = settingsSignature(applied);
    const data = await requestJson(extensionPath('/passages'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return {
      signature,
      passages: Array.isArray(data?.passages) ? data.passages : []
    };
  }

  function fillQueue() {
    if (disposed) return Promise.resolve();
    if (filling) return filling;
    const seq = queueSeq;
    filling = (async () => {
      try {
        while (!disposed && seq === queueSeq && queue.length < QUEUE_SIZE) {
          const item = await requestSelection();
          if (disposed || seq !== queueSeq) return;
          if (!item || item.signature !== currentSignature()) return;
          if (item.passages.length === 0) return;
          state.selectionError = '';
          queue.push(item);
        }
      } catch (error) {
        if (seq === queueSeq) state.selectionError = error.message;
      }
    })().finally(() => {
      filling = null;
      if (!disposed && seq !== queueSeq) fillQueue().catch(() => {});
    });
    return filling;
  }

  async function ensureQueueReady() {
    if (disposed) return;
    if (normalizeAuthors(settings.applied.authors).length === 0) return;
    if (settings.applied.count <= 0) return;
    for (let attempt = 0; attempt < 2 && !disposed; attempt += 1) {
      if (queueSignature !== currentSignature()) clearSelectionState();
      if (queue.length > 0) return;
      await fillQueue();
      if (queue.length > 0 || state.selectionError) return;
    }
  }

  function hasPassageSelection(chat) {
    if (!chat) return false;
    if (normalizeAuthors(settings.applied.authors).length === 0) return false;
    if (settings.applied.count <= 0) return false;
    const signature = currentSignature();
    if (queueSignature !== signature) return false;
    if (queue.length > 0) return true;
    return selections.has(selectionKey(chat, signature));
  }

  function recordedPassageText(context) {
    const text = swipeExtensionValue(context?.targetMessage, 'bookquotes')?.text;
    return typeof text === 'string' && text.trim() ? text : '';
  }

  function hasPromptPassages(context) {
    if (context?.inspect && recordedPassageText(context)) return true;
    return hasPassageSelection(context?.chat);
  }

  function passagesInactiveReason() {
    if (normalizeAuthors(settings.applied.authors).length === 0) return 'No authors selected';
    if (settings.applied.count <= 0) return 'Passage count is 0';
    return '';
  }

  function selectedPassages(chat) {
    if (!chat) return [];
    if (normalizeAuthors(settings.applied.authors).length === 0) return [];
    if (settings.applied.count <= 0) return [];
    const signature = currentSignature();
    if (queueSignature !== signature) {
      clearSelectionState();
      fillQueue().catch(() => {});
      return [];
    }
    const key = selectionKey(chat, signature);
    const cached = selections.get(key);
    if (cached) return cached;
    const item = queue.shift();
    if (!item) {
      fillQueue().catch(() => {});
      return [];
    }
    const picked = item.passages.slice(0, settings.applied.count);
    if (picked.length === 0) {
      fillQueue().catch(() => {});
      return [];
    }
    if (selections.size >= SELECTION_CACHE_LIMIT) selections.delete(selections.keys().next().value);
    selections.set(key, picked);
    fillQueue().catch(() => {});
    return picked;
  }

  function renderPassages(context, block) {
    const inspect = context?.inspect === true;
    if (inspect) {
      const recorded = recordedPassageText(context);
      if (recorded) return recorded;
    }
    const passages = selectedPassages(context?.chat);
    if (passages.length === 0) return '';
    const itemBefore = typeof block?.itemBefore === 'string' ? block.itemBefore : DEFAULT_PASSAGE_BEFORE;
    const itemAfter = typeof block?.itemAfter === 'string' ? block.itemAfter : DEFAULT_PASSAGE_AFTER;
    const passagesText = buildPassageBlock(passages, itemBefore, itemAfter);
    if (!passagesText) return '';
    const text = String(block?.text ?? '').trim();
    const before = typeof block?.before === 'string' ? block.before : `${DEFAULT_BLOCK_BEFORE}${DEFAULT_PASSAGE_NOTE}\n`;
    const after = typeof block?.after === 'string' ? block.after : DEFAULT_BLOCK_AFTER;
    const body = text ? `${text}\n${passagesText}` : passagesText;
    const output = `${before}${body}${after}`;
    if (!inspect && context?.chat) {
      const key = renderKey(context.chat);
      if (key) pendingRender = { key, text: output };
    }
    return output;
  }

  const stopWatchingCount = watch(() => settings.draft.count, value => {
    if (Number(value) > 0) return;
    state.preview = [];
    state.previewError = '';
  });

  function isSelected(name) {
    return normalizeAuthors(settings.draft.authors).includes(name);
  }

  function setAuthors(next) {
    settings.setValue('authors', normalizeAuthors(next));
  }

  function toggleAuthor(name) {
    const current = normalizeAuthors(settings.draft.authors);
    setAuthors(current.includes(name)
      ? current.filter(author => author !== name)
      : [...current, name]);
  }

  function clearAuthors() {
    setAuthors([]);
  }

  function reload() {
    requestJson(extensionPath('/refresh'), { method: 'POST' })
      .catch(() => {})
      .finally(() => {
        loadAuthors(true);
        clearSelectionState();
        fillQueue().catch(() => {});
      });
  }

  async function preview() {
    const authors = normalizeAuthors(settings.draft.authors);
    if (authors.length === 0 || state.previewing) return;
    if (Number(settings.draft.count) <= 0) {
      state.preview = [];
      state.previewError = '';
      return;
    }
    const seq = ++previewSeq;
    state.previewing = true;
    state.previewError = '';
    try {
      const data = await requestJson(extensionPath('/passages'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(selectionBody(settings.draft))
      });
      if (seq !== previewSeq) return;
      state.preview = Array.isArray(data?.passages) ? data.passages : [];
    } catch (error) {
      if (seq !== previewSeq) return;
      state.preview = [];
      state.previewError = error.message;
    } finally {
      if (seq === previewSeq) state.previewing = false;
    }
  }

  const BookquotesPanel = {
    setup() {
      const selectedAuthors = computed(() => normalizeAuthors(settings.draft.authors));
      const filteredAuthors = computed(() => {
        const query = state.filter.trim().toLowerCase();
        if (!query) return state.authors;
        return state.authors.filter(author => author.name.toLowerCase().includes(query));
      });
      const settingFields = computed(() => settings.fields.filter(field => field.path !== 'authors'));
      return {
        settings,
        state,
        selectedAuthors,
        filteredAuthors,
        settingFields,
        isSelected,
        toggleAuthor,
        clearAuthors,
        reload,
        preview
      };
    },
    template: PANEL_TEMPLATE
  };

  const disposers = [
    api.messages.registerExtensionState('bookquotes', { dropOnTruncate: true }),
    api.context.registerBlock({
      id: STYLE_BLOCK_ID,
      label: 'Bookquotes style instruction',
      description: 'Placed by the Bookquotes extension.',
      text: DEFAULT_INSTRUCTION,
      role: 'system',
      place: 'start',
      requires: 'bookquotes',
      removable: false,
      modes: ['generation'],
      include: context => hasPromptPassages(context),
      inactive: passagesInactiveReason,
      order: 35
    }),
    api.context.registerBlock({
      id: BLOCK_ID,
      label: 'Bookquotes passages',
      description: 'Placed by the Bookquotes extension.',
      text: '',
      before: `${DEFAULT_BLOCK_BEFORE}${DEFAULT_PASSAGE_NOTE}\n`,
      after: DEFAULT_BLOCK_AFTER,
      role: 'system',
      place: 'beforeInput',
      requires: 'bookquotes',
      wrapper: true,
      mergeText: true,
      removable: false,
      item: {
        label: 'Passage',
        before: DEFAULT_PASSAGE_BEFORE,
        after: DEFAULT_PASSAGE_AFTER,
        placeholder: 'Inserted passage text, verbatim',
        tooltip: 'Supports {{author}} and {{book}} placeholders.'
      },
      modes: ['generation'],
      include: context => hasPromptPassages(context),
      inactive: passagesInactiveReason,
      render: renderPassages,
      order: 36
    }),
    api.ui.registerSettingsPanel({
      extension,
      component: BookquotesPanel,
      settings,
      order: 35
    }),
    api.chat.registerFlush({ id: 'bookquotes.flush', flush: ensureQueueReady }),
    api.events.on('generationStarted', () => {
      pendingRender = null;
    }),
    api.messages.registerFinalizer(({ chat }) => {
      if (!chat || !pendingRender) return null;
      if (pendingRender.key !== renderKey(chat)) return null;
      const text = pendingRender.text;
      pendingRender = null;
      return { extra: { bookquotes: { text } } };
    }),
    stopWatchingCount,
    settings.dispose
  ];

  let lastSignature = currentSignature();
  queueSignature = lastSignature;

  const afterSettingsChange = () => {
    const nextSignature = currentSignature();
    if (nextSignature === lastSignature) return;
    lastSignature = nextSignature;
    clearSelectionState();
    fillQueue().catch(() => {});
  };

  const originalApply = settings.apply;
  const originalCommitPath = settings.commitPath;
  settings.apply = async () => {
    const result = await originalApply();
    afterSettingsChange();
    return result;
  };
  settings.commitPath = async path => {
    const result = await originalCommitPath(path);
    afterSettingsChange();
    return result;
  };

  await Promise.all([loadAuthors(), fillQueue()]);

  return () => {
    disposed = true;
    queueSeq += 1;
    previewSeq += 1;
    for (const dispose of disposers) dispose();
  };
}
