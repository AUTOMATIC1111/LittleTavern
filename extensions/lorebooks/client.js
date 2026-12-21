import { reactive } from 'vue';
import { tabSlot } from '@tavern/tabs';
import { activeSwipeOf } from '@tavern/message-view';
import {
  countLorebookTokens,
  exportSillyTavernLorebook,
  importSillyTavernLorebook,
  lorebookPositionLabel
} from '@tavern/lorebook';

const BASE = '/api/extensions/lorebooks';
const CHARACTER_BOOK_ID = 'character';

export const lorebooksChatTab = tabSlot();

export const libraryState = reactive({
  books: [],
  loaded: false,
  loading: false,
  error: ''
});

export const chatState = reactive({
  key: '',
  loaded: false,
  enabled: [],
  disabled: [],
  saving: false,
  error: ''
});

export const editorSession = reactive({
  openKey: '',
  bookId: '',
  isNew: false,
  dirty: false
});

const POSITION_OPTIONS = [
  { id: 'before_char', label: 'Before character' },
  { id: 'after_char', label: 'After character' },
  { id: '2', label: "Before author's note" },
  { id: '3', label: "After author's note" },
  { id: 'depth:system', label: 'At depth (system)' },
  { id: 'depth:user', label: 'At depth (user)' },
  { id: 'depth:assistant', label: 'At depth (assistant)' },
  { id: '5', label: 'Before example messages' },
  { id: '6', label: 'After example messages' },
  { id: '7', label: 'Outlet' },
  { id: '', label: 'Default' }
];

const LOGIC_OPTIONS = [
  { id: 'and-any', label: 'And any' },
  { id: 'and-all', label: 'And all' },
  { id: 'not-all', label: 'Not all' },
  { id: 'not-any', label: 'Not any' }
];

const RECURSIVE_OPTIONS = [
  { id: true, label: 'Enabled' },
  { id: false, label: 'Disabled' }
];

let runtimeState = null;
let libraryPromise = null;
let chatLoadSeq = 0;
let chatLoadPromise = null;
let chatLoadPromiseKey = '';
let chatSaveChain = Promise.resolve();
let pendingDraftSelection = null;

function cloneJson(value) {
  return value === null || value === undefined ? null : JSON.parse(JSON.stringify(value));
}

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function apiChat() {
  return runtimeState?.api?.chat || null;
}

function reportError(message) {
  if (runtimeState?.api?.ui?.toast) runtimeState.api.ui.toast.error(message, 'Lorebooks');
  else if (runtimeState?.api?.ui?.notify) runtimeState.api.ui.notify(message);
}

function nextEntryId(entries) {
  const used = new Set(entries.map(entry => Number(entry?.id)).filter(Number.isFinite));
  let id = 1;
  while (used.has(id)) id += 1;
  return id;
}

function newEntry(entries) {
  return {
    id: nextEntryId(entries),
    name: '',
    comment: '',
    keysText: '',
    secondaryKeysText: '',
    content: '',
    enabled: true,
    constant: false,
    position: 'before_char',
    depth: 4,
    logic: 'and-any',
    caseSensitive: null
  };
}

function newBookDraft(name, enabled = false) {
  return {
    name,
    description: '',
    scanDepth: null,
    tokenBudget: null,
    recursiveScanning: false,
    enabled,
    entries: [newEntry([])]
  };
}

function splitKeys(value) {
  return String(value ?? '').split(',').map(item => item.trim()).filter(Boolean);
}

function lorebookOrderValue(entry) {
  const value = entry?.insertionOrder;
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function sortEntries(entries) {
  const ordered = [];
  const unordered = [];
  entries.forEach((entry, index) => {
    const order = lorebookOrderValue(entry);
    if (order === null) unordered.push({ entry, index });
    else ordered.push({ entry, index, order });
  });
  ordered.sort((left, right) => left.order - right.order || left.index - right.index);
  return [...ordered.map(item => item.entry), ...unordered.map(item => item.entry)];
}

function entryDraft(entry) {
  const source = plainObject(entry) ? entry : {};
  const secondaryKeys = source.selective === false || !Array.isArray(source.secondaryKeys) ? [] : source.secondaryKeys;
  return {
    id: source.id,
    name: String(source.name ?? ''),
    comment: String(source.comment ?? ''),
    keysText: Array.isArray(source.keys) ? source.keys.join(', ') : '',
    secondaryKeysText: secondaryKeys.join(', '),
    content: String(source.content ?? ''),
    enabled: source.enabled !== false,
    constant: Boolean(source.constant),
    position: source.position ?? 'before_char',
    depth: source.depth ?? 4,
    logic: source.logic ?? 'and-any',
    caseSensitive: typeof source.caseSensitive === 'boolean' ? source.caseSensitive : null
  };
}

function bookDraft(value) {
  if (!plainObject(value)) return null;
  const entries = Array.isArray(value.entries) ? sortEntries(value.entries) : [];
  return {
    name: String(value.name ?? ''),
    description: String(value.description ?? ''),
    scanDepth: value.scanDepth ?? null,
    tokenBudget: value.tokenBudget ?? null,
    recursiveScanning: Boolean(value.recursiveScanning),
    enabled: value.enabled !== false,
    entries: entries.map(entryDraft)
  };
}

function entryPayload(entry) {
  const payload = { ...entry };
  delete payload.keysText;
  delete payload.secondaryKeysText;
  payload.keys = splitKeys(entry.keysText);
  payload.secondaryKeys = splitKeys(entry.secondaryKeysText);
  return payload;
}

function bookPayload(value) {
  if (!value) return null;
  return {
    name: value.name ?? '',
    description: value.description ?? '',
    scanDepth: value.scanDepth ?? null,
    tokenBudget: value.tokenBudget ?? null,
    recursiveScanning: Boolean(value.recursiveScanning),
    enabled: value.enabled !== false,
    entries: Array.isArray(value.entries) ? value.entries.map(entryPayload) : []
  };
}

function bookSignature(value) {
  return JSON.stringify(bookPayload(value));
}

function safeFileName(value) {
  const base = String(value || '').trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').slice(0, 64);
  return base || 'lorebook';
}

function downloadJson(fileName, value) {
  const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function requestJson(routePath, options = {}) {
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
  const response = await fetch(`${BASE}${routePath}`, { ...options, headers });
  const type = response.headers.get('content-type') || '';
  const data = type.includes('application/json') ? await response.json().catch(() => null) : null;
  if (!response.ok) throw new Error(data?.error || response.statusText || 'Request failed');
  return data;
}

function replaceLibraryBook(book) {
  if (!book?.id) return;
  const index = libraryState.books.findIndex(item => item.id === book.id);
  if (index === -1) libraryState.books.push(book);
  else libraryState.books.splice(index, 1, book);
}

function removeLibraryBook(id) {
  const index = libraryState.books.findIndex(item => item.id === id);
  if (index !== -1) libraryState.books.splice(index, 1);
}

export function ensureLibrary(force = false) {
  if (libraryState.loaded && !force) return Promise.resolve(libraryState.books);
  if (libraryPromise) return libraryPromise;
  libraryState.loading = true;
  libraryState.error = '';
  libraryPromise = (async () => {
    try {
      const data = await requestJson('/books');
      libraryState.books = Array.isArray(data?.books) ? data.books : [];
      libraryState.loaded = true;
      libraryState.error = '';
      return libraryState.books;
    } catch (error) {
      libraryState.error = error.message;
      libraryState.loaded = true;
      throw error;
    } finally {
      libraryState.loading = false;
      libraryPromise = null;
    }
  })();
  return libraryPromise;
}

function currentChatKey(chat) {
  if (!chat) return '';
  const source = chat.groupSource;
  const characterId = source?.characterId || chat.characterId || '';
  const chatName = source?.chatName || chat.name || '';
  return [characterId, chatName, chat.draft ? 'draft' : 'saved'].join('\n');
}

function cleanIdList(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(item => String(item ?? '').trim()).filter(Boolean))];
}

export function normalizeChatSelection(value) {
  const source = plainObject(value) ? value : {};
  const enabled = cleanIdList(source.enabled);
  const disabled = cleanIdList(source.disabled).filter(id => !enabled.includes(id));
  return { enabled, disabled };
}

function characterBookDefault() {
  const book = apiChat()?.character?.()?.lorebook;
  if (!book) return null;
  return book.enabled !== false;
}

export function pruneChatSelection(value, books, characterDefault) {
  const normalized = normalizeChatSelection(value);
  const defaults = new Map();
  for (const book of Array.isArray(books) ? books : []) {
    if (book && typeof book.id === 'string' && book.id) defaults.set(book.id, book.enabled !== false);
  }
  if (characterDefault === true || characterDefault === false) defaults.set(CHARACTER_BOOK_ID, characterDefault);
  const enabled = [];
  for (const id of normalized.enabled) {
    const fallback = defaults.get(id);
    if (fallback === undefined) continue;
    if (fallback === false) enabled.push(id);
  }
  const enabledSet = new Set(enabled);
  const disabled = [];
  for (const id of normalized.disabled) {
    const fallback = defaults.get(id);
    if (fallback === undefined || enabledSet.has(id)) continue;
    if (fallback === true) disabled.push(id);
  }
  return { enabled, disabled };
}

function currentSelection() {
  return { enabled: [...chatState.enabled], disabled: [...chatState.disabled] };
}

function applyChatSelection(selection) {
  chatState.enabled = [...selection.enabled];
  chatState.disabled = [...selection.disabled];
}

function effectiveBookEnabled(book, selection) {
  if (selection.enabled.includes(book.id)) return true;
  if (selection.disabled.includes(book.id)) return false;
  return book.enabled !== false;
}

function effectiveCharacterEnabled(selection, characterDefault) {
  if (selection.enabled.includes(CHARACTER_BOOK_ID)) return true;
  if (selection.disabled.includes(CHARACTER_BOOK_ID)) return false;
  return characterDefault === true;
}

export function resetChatSelection() {
  chatLoadSeq += 1;
  chatLoadPromise = null;
  chatLoadPromiseKey = '';
  pendingDraftSelection = null;
  chatState.key = '';
  chatState.loaded = false;
  chatState.error = '';
  applyChatSelection(normalizeChatSelection({}));
}

export function refreshChatSelection(force = false) {
  const chat = apiChat()?.get?.() ?? null;
  if (!chat) {
    resetChatSelection();
    return Promise.resolve();
  }
  const key = currentChatKey(chat);
  if (!force && chatState.key === key && chatState.loaded) return Promise.resolve();
  if (chatLoadPromise && chatLoadPromiseKey === key) return chatLoadPromise;
  const seq = ++chatLoadSeq;
  const changedKey = chatState.key !== key;
  chatState.key = key;
  chatState.error = '';
  if (changedKey || force) chatState.loaded = false;
  if (chat.draft) {
    applyChatSelection(normalizeChatSelection({}));
    chatState.loaded = true;
    return Promise.resolve();
  }
  const promise = (async () => {
    try {
      const data = await apiChat().data();
      if (seq !== chatLoadSeq) return;
      const current = apiChat().get();
      if (currentChatKey(current) !== key) return;
      const selection = normalizeChatSelection(data);
      applyChatSelection(libraryState.loaded ? pruneChatSelection(selection, libraryState.books, characterBookDefault()) : selection);
      chatState.loaded = true;
    } catch (error) {
      if (seq !== chatLoadSeq) return;
      const current = apiChat().get();
      if (currentChatKey(current) !== key) return;
      applyChatSelection(normalizeChatSelection({}));
      chatState.error = error.message;
      chatState.loaded = true;
    } finally {
      if (chatLoadPromise === promise) {
        chatLoadPromise = null;
        chatLoadPromiseKey = '';
      }
    }
  })();
  chatLoadPromise = promise;
  chatLoadPromiseKey = key;
  return promise;
}

function queueChatSave() {
  const chat = apiChat()?.get?.() ?? null;
  if (!chat) return chatSaveChain;
  const selection = pruneChatSelection(currentSelection(), libraryState.books, characterBookDefault());
  applyChatSelection(selection);
  const snapshot = { enabled: [...selection.enabled], disabled: [...selection.disabled] };
  if (chat.draft) {
    pendingDraftSelection = snapshot;
    return chatSaveChain;
  }
  const key = currentChatKey(chat);
  chatState.saving = true;
  chatSaveChain = chatSaveChain.then(async () => {
    const current = apiChat().get();
    if (!current || current.draft || currentChatKey(current) !== key) return;
    await apiChat().setData(snapshot);
  }).catch(error => {
    console.error('Lorebook chat selection save failed', error);
    chatState.error = error.message;
    reportError(error.message);
  }).finally(() => {
    chatState.saving = false;
  });
  return chatSaveChain;
}

async function provideLorebooks(context) {
  let books = [];
  try {
    books = await ensureLibrary();
  } catch {
    books = libraryState.books || [];
  }
  const chat = context?.chat || apiChat()?.get?.() || null;
  if (!chat) return { books: [], characterBookEnabled: true };
  const key = currentChatKey(chat);
  if (chatState.key !== key || !chatState.loaded) {
    if (apiChat()?.get && currentChatKey(apiChat().get()) === key) await refreshChatSelection();
  }
  const matched = chatState.key === key;
  const base = matched ? currentSelection() : normalizeChatSelection({});
  const contextCharacterBook = context?.character?.lorebook;
  const characterDefault = contextCharacterBook
    ? contextCharacterBook.enabled !== false
    : characterBookDefault();
  const selection = pruneChatSelection(base, books, characterDefault);
  if (matched && (selection.enabled.join('\n') !== chatState.enabled.join('\n')
    || selection.disabled.join('\n') !== chatState.disabled.join('\n'))) {
    applyChatSelection(selection);
  }
  const active = (books || []).filter(book => effectiveBookEnabled(book, selection))
    .map(book => ({ ...cloneJson(book), enabled: true }));
  return {
    books: active,
    characterBookEnabled: effectiveCharacterEnabled(selection, characterDefault)
  };
}

export const LorebookEditor = {
  name: 'LorebookEditor',
  props: {
    lorebook: { type: Object, default: null },
    original: { type: Object, default: null },
    maxContextDepth: { type: Number, default: 4 }
  },
  emits: ['create'],
  data() {
    return {
      positionOptions: POSITION_OPTIONS,
      logicOptions: LOGIC_OPTIONS,
      recursiveOptions: RECURSIVE_OPTIONS
    };
  },
  computed: {
    reorderedEntryIds() {
      const saved = this.original?.entries;
      const current = this.lorebook?.entries;
      if (!Array.isArray(saved) || !Array.isArray(current) || saved.length !== current.length) return new Set();
      const savedIndex = new Map(saved.map((entry, index) => [String(entry.id), index]));
      if (!current.every(entry => savedIndex.has(String(entry.id)))) return new Set();
      const changed = new Set();
      current.forEach((entry, index) => {
        if (savedIndex.get(String(entry.id)) !== index) changed.add(String(entry.id));
      });
      return changed;
    },
    bookChanged() {
      const current = this.lorebook;
      const saved = this.original;
      if (!current || !saved) return Boolean(current) !== Boolean(saved);
      return current.name !== saved.name
        || current.description !== saved.description
        || current.scanDepth !== saved.scanDepth
        || current.tokenBudget !== saved.tokenBudget
        || current.enabled !== saved.enabled
        || current.recursiveScanning !== saved.recursiveScanning;
    }
  },
  methods: {
    isDepthPosition(entry) {
      return typeof entry?.position === 'string' && entry.position.startsWith('depth:');
    },
    caseTitle(entry) {
      if (entry.caseSensitive === true) return 'Case sensitive: On. Click to turn off.';
      if (entry.caseSensitive === false) return 'Case sensitive: Off. Click to turn on.';
      return 'Case sensitive: Default. Click to turn on.';
    },
    cycleCase(entry) {
      entry.caseSensitive = entry.caseSensitive === true ? false : true;
    },
    entryChanged(entry) {
      if (!this.original || !entry) return false;
      if (this.reorderedEntryIds.has(String(entry.id))) return true;
      const saved = this.original.entries.find(item => String(item.id) === String(entry.id));
      if (!saved) return true;
      return JSON.stringify(entry) !== JSON.stringify(saved);
    },
    addEntry() {
      if (!this.lorebook) {
        this.$emit('create', newBookDraft('', true));
        return;
      }
      this.lorebook.entries.push(newEntry(this.lorebook.entries));
    },
    deleteEntry(entry) {
      if (!this.lorebook) return;
      const index = this.lorebook.entries.findIndex(item => item === entry);
      if (index === -1) return;
      this.lorebook.entries.splice(index, 1);
    },
    reorderEntries({ from, to }) {
      if (!this.lorebook) return;
      let target = to;
      if (target > from) target -= 1;
      const [entry] = this.lorebook.entries.splice(from, 1);
      this.lorebook.entries.splice(target, 0, entry);
    }
  },
  template: `
    <div class="lorebook-editor">
      <template v-if="lorebook">
        <article class="context-prompt lorebook-book" :class="{ 'changed-field': bookChanged }">
          <div class="context-handle">
            <toggle-pill
              :model-value="lorebook.enabled !== false"
              title-on="On by default for chats. Click to turn off."
              title-off="Off by default for chats. Click to turn on."
              @update:model-value="lorebook.enabled = $event"
            ></toggle-pill>
          </div>
          <div class="context-prompt-main">
            <div class="lorebook-book-row">
              <input v-model.trim="lorebook.name" type="text" class="lorebook-book-name" placeholder="Lorebook name" aria-label="Lorebook name" title="Name shown for this lorebook in editors and exports">
              <slot name="book-actions"></slot>
            </div>
            <textarea v-autosize v-model="lorebook.description" rows="1" class="lorebook-book-description" placeholder="Description" aria-label="Lorebook description" title="Optional description of this lorebook"></textarea>
            <div class="lorebook-meta lorebook-book-meta">
              <label class="lorebook-field">
                <span>Scan depth</span>
                <input v-model.number="lorebook.scanDepth" type="number" min="0" step="1" aria-label="Scan depth" title="How many recent messages are scanned for keys. Leave blank to use the default.">
              </label>
              <label class="lorebook-field" title="Maximum approximate tokens that keyword-activated entries can add to the prompt. Entries are included in order while they fit. Constant entries are always included and do not count against the budget. Leave blank for no limit.">
                <span>Token budget</span>
                <input v-model.number="lorebook.tokenBudget" type="number" min="0" step="1" aria-label="Token budget">
              </label>
              <div class="lorebook-field lorebook-recursive-field">
                <span>Recursive scanning</span>
                <segmented-control
                  :model-value="lorebook.recursiveScanning === true"
                  :options="recursiveOptions"
                  label="Recursive scanning"
                  title="Allow activated entries to trigger other entries through their content."
                  small
                  @update:model-value="lorebook.recursiveScanning = $event"
                ></segmented-control>
              </div>
            </div>
          </div>
        </article>
        <reorderable-list
          :items="lorebook.entries"
          item-selector=".lorebook-entry"
          class="lorebook-entry-list"
          @reorder="reorderEntries"
        >
          <template #default="{ draggingIndex, wouldMove, start, end }">
            <article v-for="(entry, index) in lorebook.entries" :key="entry.id ?? index" class="context-block lorebook-entry" :class="{ disabled: entry.enabled === false, 'changed-field': entryChanged(entry), 'is-dragging': wouldMove && draggingIndex === index }">
              <div class="context-handle has-toggle">
                <span class="drag-handle context-drag-handle" draggable="true" title="Drag to reorder" aria-label="Drag to reorder" @dragstart="start(index, $event)" @dragend="end">⋮⋮</span>
                <toggle-pill
                  :model-value="entry.enabled !== false"
                  title-on="Disable entry"
                  title-off="Enable entry"
                  @update:model-value="entry.enabled = $event"
                ></toggle-pill>
              </div>
              <div class="context-block-main lorebook-entry-main">
                <div class="lorebook-entry-head">
                  <input v-model.trim="entry.comment" type="text" class="lorebook-title-input" placeholder="Entry title or memo" aria-label="Entry title" title="Entry title or memo. Not sent to the model.">
                  <select v-model="entry.position" class="lorebook-head-select" aria-label="Position" title="Position: where this entry is inserted relative to the prompt">
                    <option v-for="option in positionOptions" :key="option.id" :value="option.id">{{ option.label }}</option>
                  </select>
                  <input v-if="isDepthPosition(entry)" v-model.number="entry.depth" type="number" min="0" step="1" class="lorebook-depth-input" placeholder="Depth" aria-label="Depth" title="Insertion depth in messages from the end of the chat">
                  <span v-if="isDepthPosition(entry) && entry.depth > maxContextDepth" class="muted lorebook-depth-hint">using {{ maxContextDepth }}</span>
                  <button type="button" class="lorebook-option-button" :class="{ active: entry.constant }" :aria-pressed="entry.constant" title="Constant: always insert this entry regardless of keys" @click="entry.constant = !entry.constant">Constant</button>
                  <icon-button
                    icon="icon-delete"
                    label="Delete entry"
                    class="is-bordered is-danger lorebook-remove"
                    @click="deleteEntry(entry)"
                  ></icon-button>
                </div>
                <div v-show="!entry.constant" class="lorebook-keys-row">
                  <input v-model="entry.keysText" type="text" placeholder="Primary keys (comma separated)" aria-label="Primary keys" title="Comma-separated words that activate this entry. Empty means it never triggers unless Constant.">
                  <select v-model="entry.logic" class="lorebook-logic-select" aria-label="Key logic" title="How secondary keys combine with primary keys">
                    <option v-for="option in logicOptions" :key="option.id" :value="option.id">{{ option.label }}</option>
                  </select>
                  <input v-model="entry.secondaryKeysText" type="text" placeholder="Secondary keys (optional filter)" aria-label="Secondary keys" title="Comma-separated filter keys. Empty means no secondary filtering.">
                  <button type="button" class="lorebook-option-button" :class="{ active: entry.caseSensitive === true, unset: entry.caseSensitive === null }" :aria-pressed="entry.caseSensitive === true" :title="caseTitle(entry)" @click="cycleCase(entry)">Cc</button>
                </div>
                <textarea v-autosize v-model="entry.content" rows="3" class="lorebook-content-input" placeholder="Content inserted when this entry activates" aria-label="Entry content" title="Text inserted into the prompt when this entry activates"></textarea>
              </div>
            </article>
            <div class="context-add-row">
              <button type="button" class="btn btn-dashed context-add-block" title="Add a new lorebook entry" @click="addEntry">+ Entry</button>
            </div>
          </template>
        </reorderable-list>
      </template>
      <template v-else>
        <slot name="empty">
          <div class="lorebook-empty">
            <p class="muted">No lorebook.</p>
            <button type="button" class="btn btn-secondary" title="Create a lorebook with one entry" @click="addEntry">Add lorebook</button>
          </div>
        </slot>
      </template>
    </div>
  `
};

const CharacterLorebookEditor = {
  name: 'CharacterLorebookEditor',
  components: { LorebookEditor },
  props: {
    lorebook: { type: Object, default: null },
    original: { type: Object, default: null },
    setLorebook: { type: Function, required: true },
    maxContextDepth: { type: Number, default: 4 }
  },
  data() {
    return {
      busy: false,
      selectedLibraryBookName: ''
    };
  },
  computed: {
    libraryBooks() {
      return libraryState.books;
    },
    libraryPickerSourceKey() {
      return this.libraryBooks.map(book => `${book.id}:${book.name || ''}`).join('|');
    },
    canImportSelectedBook() {
      return Boolean(this.selectedLibraryBookName)
        && this.libraryBooks.some(book => (book.name || 'Untitled lorebook') === this.selectedLibraryBookName);
    }
  },
  watch: {
    libraryBooks() {
      if (this.selectedLibraryBookName
        && !this.libraryBooks.some(book => (book.name || 'Untitled lorebook') === this.selectedLibraryBookName)) {
        this.selectedLibraryBookName = '';
      }
    }
  },
  mounted() {
    ensureLibrary().catch(() => {});
  },
  methods: {
    createBook(book) {
      this.setLorebook(book);
    },
    createNewBook() {
      this.setLorebook(newBookDraft('', true));
    },
    deleteBook() {
      this.setLorebook(null);
    },
    loadLibraryOptions() {
      return {
        options: this.libraryBooks.map(book => {
          const label = book.name || 'Untitled lorebook';
          return { value: label, label, description: this.bookDescription(book) };
        })
      };
    },
    bookDescription(book) {
      return String(book?.description || '').trim() || 'No description';
    },
    triggerImport() {
      if (this.busy) return;
      this.$refs.lorebookImportInput?.click();
    },
    async importFile(event) {
      const input = event.target;
      const file = input.files?.[0] ?? null;
      input.value = '';
      if (!file || this.busy) return;
      this.busy = true;
      try {
        const imported = importSillyTavernLorebook(await file.text(), file.name);
        this.setLorebook({ ...bookDraft(imported), enabled: true });
      } catch (error) {
        reportError(error.message);
      } finally {
        this.busy = false;
      }
    },
    importFromLibrary() {
      if (!this.canImportSelectedBook) return;
      const book = this.libraryBooks.find(item => (item.name || 'Untitled lorebook') === this.selectedLibraryBookName);
      if (!book) return;
      this.setLorebook({ ...cloneJson(bookDraft(book)), enabled: true });
    },
    async sendToLibrary() {
      if (!this.lorebook || this.busy) return;
      this.busy = true;
      try {
        const data = await requestJson('/books', {
          method: 'POST',
          body: JSON.stringify({ book: bookPayload(this.lorebook) })
        });
        replaceLibraryBook(data.book);
        runtimeState?.api?.ui?.toast?.info(`Added "${data.book.name || 'Untitled lorebook'}" to lorebooks.`, 'Lorebooks');
      } catch (error) {
        reportError(error.message);
      } finally {
        this.busy = false;
      }
    }
  },
  template: `
    <div class="lorebook-character-editor">
      <lorebook-editor
        :lorebook="lorebook"
        :original="original"
        :max-context-depth="maxContextDepth"
        @create="createBook"
      >
        <template #book-actions>
          <icon-button
            icon="icon-export"
            label="Send to library"
            class="is-bordered lorebook-send-library"
            :disabled="busy"
            @click="sendToLibrary"
          ></icon-button>
          <icon-button
            icon="icon-delete"
            label="Delete lorebook"
            class="is-bordered is-danger lorebook-remove"
            @click="deleteBook"
          ></icon-button>
        </template>
        <template #empty>
          <div class="lorebook-empty">
            <p class="muted">No lorebook.</p>
            <div class="lorebook-add-options">
              <button
                type="button"
                class="btn btn-secondary lorebook-add-option"
                :disabled="busy"
                @click="createNewBook"
              >Create new lorebook</button>
              <button
                type="button"
                class="btn btn-secondary lorebook-add-option"
                :disabled="busy"
                @click="triggerImport"
              >Import from JSON</button>
              <div v-if="libraryBooks.length" class="lorebook-library-import-row">
                <button
                  type="button"
                  class="btn btn-secondary lorebook-add-option"
                  :disabled="busy || !canImportSelectedBook"
                  @click="importFromLibrary"
                >Import from library:</button>
                <editable-picker
                  v-model="selectedLibraryBookName"
                  :load-options="loadLibraryOptions"
                  :source-key="libraryPickerSourceKey"
                  :show-refresh="false"
                  :disabled="busy"
                  placeholder="Choose a lorebook..."
                  input-label="Import from library"
                  class="lorebook-library-picker"
                ></editable-picker>
              </div>
            </div>
          </div>
        </template>
      </lorebook-editor>
      <input ref="lorebookImportInput" type="file" accept="application/json,.json" class="hidden" @change="importFile">
    </div>
  `
};

export const LorebookTempEditor = {
  name: 'LorebookTempEditor',
  components: { LorebookEditor },
  props: {
    book: { type: Object, default: null }
  },
  data() {
    const draft = this.book ? bookDraft(this.book) : newBookDraft('', false);
    return {
      bookId: this.book?.id || '',
      draft,
      baseline: cloneJson(draft),
      busy: false,
      error: '',
      maxContextDepth: 4
    };
  },
  computed: {
    hasChanges() {
      if (!this.draft) return false;
      return bookSignature(this.draft) !== bookSignature(this.baseline);
    },
    displayName() {
      return String(this.draft?.name || '').trim() || 'Untitled lorebook';
    },
    entryCount() {
      return Array.isArray(this.draft?.entries) ? this.draft.entries.length : 0;
    },
    tokenModel() {
      try {
        return runtimeState?.api?.providers?.activeModel?.('chat') || '';
      } catch {
        return '';
      }
    },
    constantTokens() {
      const entries = Array.isArray(this.draft?.entries) ? this.draft.entries : [];
      const model = this.tokenModel;
      return entries.reduce((total, entry) => {
        if (entry?.enabled === false || entry?.constant !== true) return total;
        return total + countLorebookTokens(entry?.content, model);
      }, 0);
    },
    variableTokens() {
      const entries = Array.isArray(this.draft?.entries) ? this.draft.entries : [];
      const model = this.tokenModel;
      return entries.reduce((total, entry) => {
        if (entry?.enabled === false || entry?.constant === true) return total;
        return total + countLorebookTokens(entry?.content, model);
      }, 0);
    },
    summaryEntries() {
      return this.entryCount === 1 ? '1 entry' : `${this.entryCount} entries`;
    },
    constantTokenLabel() {
      return `${this.constantTokens} ${this.constantTokens === 1 ? 'constant token' : 'constant tokens'}`;
    },
    variableTokenLabel() {
      return `${this.variableTokens} ${this.variableTokens === 1 ? 'variable token' : 'variable tokens'}`;
    }
  },
  watch: {
    hasChanges(value) {
      editorSession.dirty = value;
    }
  },
  mounted() {
    const settings = runtimeState?.api?.ui?.getUiSettings?.() || {};
    const depth = Number(settings.maxContextDepth);
    if (Number.isFinite(depth) && depth > 0) this.maxContextDepth = Math.round(depth);
    editorSession.bookId = this.bookId;
    editorSession.isNew = !this.bookId;
    editorSession.dirty = this.hasChanges;
  },
  methods: {
    loadSaved(book) {
      const draft = bookDraft(book);
      this.bookId = book.id;
      this.draft = draft;
      this.baseline = cloneJson(draft);
      this.error = '';
      editorSession.bookId = book.id;
      editorSession.isNew = false;
      editorSession.openKey = `lorebooks:${book.id}`;
      editorSession.dirty = false;
    },
    revertBook() {
      this.draft = cloneJson(this.baseline);
      this.error = '';
    },
    async applyBook() {
      if (!this.draft || !this.hasChanges || this.busy) return;
      this.busy = true;
      this.error = '';
      try {
        const data = this.bookId
          ? await requestJson(`/books/${encodeURIComponent(this.bookId)}`, {
            method: 'PUT',
            body: JSON.stringify({ book: bookPayload(this.draft) })
          })
          : await requestJson('/books', {
            method: 'POST',
            body: JSON.stringify({ book: bookPayload(this.draft) })
          });
        replaceLibraryBook(data.book);
        this.loadSaved(data.book);
      } catch (error) {
        this.error = error.message;
      } finally {
        this.busy = false;
      }
    }
  },
  template: `
    <div class="tab-scroll lorebook-temp-editor">
      <p v-if="error" class="error">{{ error }}</p>
      <header class="settings-head lorebook-temp-head">
        <div class="lorebook-temp-title">
          <h2>{{ displayName }}</h2>
          <p class="lorebook-temp-summary">
            <span>{{ summaryEntries }}</span>
            <span aria-hidden="true"> · </span>
            <span title="These tokens are always inserted into context.">{{ constantTokenLabel }}</span>
            <span aria-hidden="true"> · </span>
            <span title="These tokens are inserted into context depending on scanned text.">{{ variableTokenLabel }}</span>
          </p>
        </div>
        <div class="editor-actions">
          <button type="button" class="btn btn-ghost" :disabled="busy || !hasChanges" @click="revertBook">Revert</button>
          <button type="button" class="btn btn-primary" :disabled="busy || !hasChanges" @click="applyBook">Apply</button>
        </div>
      </header>
      <lorebook-editor :lorebook="draft" :original="baseline" :max-context-depth="maxContextDepth"></lorebook-editor>
    </div>
  `
};

export const LorebooksChatPanel = {
  name: 'LorebooksChatPanel',
  data() {
    return {
      busy: false,
      actionError: ''
    };
  },
  computed: {
    editor() {
      return editorSession;
    },
    libraryBooks() {
      return libraryState.books;
    },
    libraryLoaded() {
      return libraryState.loaded;
    },
    ready() {
      return chatState.loaded && Boolean(apiChat()?.get?.());
    },
    loaded() {
      return this.libraryLoaded;
    },
    error() {
      return this.actionError || chatState.error || libraryState.error;
    },
    characterBook() {
      if (!apiChat()?.get?.()) return null;
      return apiChat()?.character?.()?.lorebook || null;
    },
    hasCharacterBook() {
      return Boolean(this.characterBook);
    },
    characterDefault() {
      if (!this.characterBook) return null;
      return this.characterBook.enabled !== false;
    },
    characterName() {
      const chat = apiChat()?.get?.();
      return chat?.characterName || 'Character';
    },
    characterLabel() {
      return this.characterBook?.name || 'Character lorebook';
    },
    prunedSelection() {
      return pruneChatSelection(currentSelection(), this.libraryBooks, this.characterDefault);
    },
    hasOverrides() {
      return this.prunedSelection.enabled.length > 0 || this.prunedSelection.disabled.length > 0;
    },
    characterChecked() {
      return effectiveCharacterEnabled(chatState, this.characterDefault);
    },
    enabledCount() {
      if (!this.ready) return 0;
      let count = 0;
      if (this.hasCharacterBook && effectiveCharacterEnabled(chatState, this.characterDefault)) count += 1;
      for (const book of this.libraryBooks) {
        if (effectiveBookEnabled(book, chatState)) count += 1;
      }
      return count;
    },
    enabledLabel() {
      if (this.enabledCount === 0) return 'None enabled';
      return `${this.enabledCount} enabled`;
    }
  },
  methods: {
    isBookChecked(book) {
      return effectiveBookEnabled(book, chatState);
    },
    bookDescription(book) {
      return String(book?.description || '').trim() || 'No description';
    },
    bookCheckboxTitle(book) {
      const checked = effectiveBookEnabled(book, chatState);
      const fallback = book.enabled !== false ? 'on' : 'off';
      return `${checked ? 'Included in' : 'Excluded from'} this chat. Click to ${checked ? 'exclude it from' : 'include it in'} this chat. Default for chats: ${fallback}.`;
    },
    characterCheckboxTitle() {
      const checked = effectiveCharacterEnabled(chatState, this.characterDefault);
      const fallback = this.characterDefault ? 'on' : 'off';
      return `${checked ? 'Included in' : 'Excluded from'} this chat. Click to ${checked ? 'exclude it from' : 'include it in'} this chat. Default for chats: ${fallback}.`;
    },
    toggleCharacter() {
      if (!this.ready || !this.hasCharacterBook) return;
      const fallback = this.characterDefault === true;
      const selection = currentSelection();
      const next = !effectiveCharacterEnabled(selection, fallback);
      selection.enabled = selection.enabled.filter(id => id !== CHARACTER_BOOK_ID);
      selection.disabled = selection.disabled.filter(id => id !== CHARACTER_BOOK_ID);
      if (next !== fallback) {
        if (next) selection.enabled.push(CHARACTER_BOOK_ID);
        else selection.disabled.push(CHARACTER_BOOK_ID);
      }
      applyChatSelection(pruneChatSelection(selection, this.libraryBooks, this.characterDefault));
      queueChatSave();
    },
    toggleBook(book) {
      if (!this.ready || !book) return;
      const selection = currentSelection();
      const next = !effectiveBookEnabled(book, selection);
      const fallback = book.enabled !== false;
      selection.enabled = selection.enabled.filter(id => id !== book.id);
      selection.disabled = selection.disabled.filter(id => id !== book.id);
      if (next !== fallback) {
        if (next) selection.enabled.push(book.id);
        else selection.disabled.push(book.id);
      }
      applyChatSelection(pruneChatSelection(selection, this.libraryBooks, this.characterDefault));
      queueChatSave();
    },
    resetOverrides() {
      const selection = currentSelection();
      selection.enabled = [];
      selection.disabled = [];
      applyChatSelection(pruneChatSelection(selection, this.libraryBooks, this.characterDefault));
      queueChatSave();
    },
    async openCharacterBook() {
      if (!this.hasCharacterBook) return;
      editorSession.openKey = 'character';
      try {
        await runtimeState?.api?.ui?.openCharacterTab?.('lorebook');
      } catch (error) {
        reportError(error.message);
      }
    },
    openNewBook() {
      const key = 'lorebooks:new';
      if (editorSession.openKey === key) {
        runtimeState?.api?.ui?.focusTemporaryTab?.();
        return;
      }
      const handle = runtimeState?.api?.ui?.openTemporaryTab?.({
        label: 'Lorebook',
        icon: 'icon-char-lorebook',
        component: LorebookTempEditor,
        props: { book: null },
        dirty: () => editorSession.dirty,
        discardMessage: 'Discard unsaved lorebook changes?'
      });
      if (!handle) return;
      editorSession.openKey = key;
      editorSession.bookId = '';
      editorSession.isNew = true;
      editorSession.dirty = false;
    },
    openBook(book) {
      if (!book) return;
      const key = `lorebooks:${book.id}`;
      if (editorSession.openKey === key) {
        runtimeState?.api?.ui?.focusTemporaryTab?.();
        return;
      }
      const handle = runtimeState?.api?.ui?.openTemporaryTab?.({
        label: 'Lorebook',
        icon: 'icon-char-lorebook',
        component: LorebookTempEditor,
        props: { book: cloneJson(book) },
        dirty: () => editorSession.dirty,
        discardMessage: 'Discard unsaved lorebook changes?'
      });
      if (!handle) return;
      editorSession.openKey = key;
      editorSession.bookId = book.id;
      editorSession.isNew = false;
      editorSession.dirty = false;
    },
    triggerImport() {
      if (this.busy) return;
      this.$refs.lorebookImportInput?.click();
    },
    async importFile(event) {
      const input = event.target;
      const file = input.files?.[0] ?? null;
      input.value = '';
      if (!file || this.busy) return;
      this.busy = true;
      this.actionError = '';
      try {
        const data = await requestJson('/import', {
          method: 'POST',
          body: JSON.stringify({ text: await file.text(), fileName: file.name })
        });
        replaceLibraryBook(data.book);
      } catch (error) {
        this.actionError = error.message;
        reportError(error.message);
      } finally {
        this.busy = false;
      }
    },
    async renameBook(book) {
      if (!book || this.busy) return;
      const input = window.prompt('Rename lorebook', book.name || '');
      if (input === null) return;
      const name = input.trim();
      if (!name || name === book.name) return;
      this.busy = true;
      this.actionError = '';
      try {
        const data = await requestJson(`/books/${encodeURIComponent(book.id)}`, {
          method: 'PUT',
          body: JSON.stringify({ book: { ...book, name } })
        });
        replaceLibraryBook(data.book);
      } catch (error) {
        this.actionError = error.message;
        reportError(error.message);
      } finally {
        this.busy = false;
      }
    },
    async deleteBook(book) {
      if (!book || this.busy) return;
      if (!window.confirm(`Delete lorebook "${book.name || 'Untitled lorebook'}" permanently? This cannot be undone.`)) return;
      this.busy = true;
      this.actionError = '';
      try {
        await requestJson(`/books/${encodeURIComponent(book.id)}`, { method: 'DELETE' });
        removeLibraryBook(book.id);
      } catch (error) {
        this.actionError = error.message;
        reportError(error.message);
      } finally {
        this.busy = false;
      }
    },
    exportBook(book) {
      if (!book) return;
      const exported = exportSillyTavernLorebook(book, book.name || 'Lorebook');
      downloadJson(`${safeFileName(book.name || 'lorebook')}.json`, exported);
    }
  },
  template: `
    <div class="lorebook-chat-panel">
      <header class="panel-header lorebook-panel-header">
        <span class="lorebook-enabled-count">{{ enabledLabel }}</span>
        <div class="panel-actions lorebook-panel-actions">
          <button
            v-if="hasOverrides"
            type="button"
            class="btn btn-ghost btn-sm"
            :disabled="!ready"
            title="Clear this chat's lorebook changes and use the defaults"
            @click="resetOverrides"
          >Use defaults</button>
          <input ref="lorebookImportInput" type="file" accept="application/json,.json" class="hidden" @change="importFile">
          <icon-button
            icon="icon-chat-import"
            label="Import lorebook"
            :disabled="busy"
            @click="triggerImport"
          ></icon-button>
        </div>
      </header>
      <div class="panel-body lorebook-chat-body">
        <p v-if="error" class="error">{{ error }}</p>
        <p v-if="!loaded" class="muted lorebook-loading">Loading lorebooks...</p>
        <template v-else>
          <div class="new-chat-row">
            <button
              type="button"
              class="selectable list-item chat-item new-chat-item btn-dashed lorebook-new-item"
              :class="{ active: editor.openKey === 'lorebooks:new' }"
              title="Create a new lorebook"
              @click="openNewBook"
            >
              <span class="lorebook-checkbox-input lorebook-checkbox-placeholder" aria-hidden="true"></span>
              <span class="lorebook-item-text">
                <span class="item-title">New lorebook</span>
                <span class="chat-preview">Create a blank lorebook</span>
              </span>
            </button>
          </div>
          <div v-if="hasCharacterBook" class="chat-item-row lorebook-row lorebook-character-row">
            <div
              class="selectable list-item chat-item lorebook-item"
              :class="{ active: editor.openKey === 'character' }"
              role="button"
              tabindex="0"
              title="Edit character lorebook"
              @click="openCharacterBook"
              @keydown.enter.prevent="openCharacterBook"
              @keydown.space.prevent="openCharacterBook"
            >
              <input
                type="checkbox"
                class="lorebook-checkbox-input"
                :checked="characterChecked"
                :disabled="!ready"
                :title="characterCheckboxTitle()"
                :aria-label="characterLabel + ' in this chat'"
                @click.stop
                @keydown.stop
                @change="toggleCharacter"
              >
              <span class="lorebook-item-text">
                <span class="item-title">{{ characterLabel }}</span>
                <span class="chat-preview">({{ characterName }}'s lorebook)</span>
              </span>
            </div>
          </div>
          <template v-if="libraryBooks.length">
            <div class="list lorebook-list">
              <div v-for="book in libraryBooks" :key="book.id" class="chat-item-row lorebook-row">
                <div
                  class="selectable list-item chat-item lorebook-item"
                  :class="{ active: editor.openKey === 'lorebooks:' + book.id }"
                  role="button"
                  tabindex="0"
                  :title="'Edit ' + (book.name || 'Untitled lorebook')"
                  @click="openBook(book)"
                  @keydown.enter.prevent="openBook(book)"
                  @keydown.space.prevent="openBook(book)"
                >
                  <input
                    type="checkbox"
                    class="lorebook-checkbox-input"
                    :checked="isBookChecked(book)"
                    :disabled="!ready"
                    :title="bookCheckboxTitle(book)"
                    :aria-label="(book.name || 'Untitled lorebook') + ' in this chat'"
                    @click.stop
                    @keydown.stop
                    @change="toggleBook(book)"
                  >
                  <span class="lorebook-item-text">
                    <span class="item-title">{{ book.name || 'Untitled lorebook' }}</span>
                    <span class="chat-preview">{{ bookDescription(book) }}</span>
                  </span>
                </div>
                <div class="chat-item-actions">
                  <icon-button
                    icon="icon-rename"
                    label="Rename lorebook"
                    class="is-sm chat-action"
                    :disabled="busy"
                    @click="renameBook(book)"
                  ></icon-button>
                  <icon-button
                    icon="icon-export"
                    label="Export lorebook"
                    class="is-sm chat-action"
                    @click="exportBook(book)"
                  ></icon-button>
                  <icon-button
                    icon="icon-delete"
                    label="Delete lorebook"
                    class="is-sm chat-action"
                    :disabled="busy"
                    @click="deleteBook(book)"
                  ></icon-button>
                </div>
              </div>
            </div>
          </template>
          <empty-state v-else icon="icon-char-lorebook">No lorebooks yet.</empty-state>
        </template>
      </div>
    </div>
  `
};

const LorebookTab = {
  props: ['lorebook', 'characterName', 'index'],
  computed: {
    entries() {
      return Array.isArray(this.lorebook?.entries) ? this.lorebook.entries : [];
    },
    bookTitle() {
      if (!this.lorebook) return 'No lorebook';
      const name = this.lorebook.name || 'Lorebook';
      return this.lorebook.enabled === false ? `${name} (disabled)` : name;
    },
    constantEntries() {
      return this.entries.filter(entry => entry.constant === true);
    },
    keyedEntries() {
      return this.entries.filter(entry => entry.constant !== true);
    },
    bookCount() {
      return Array.isArray(this.lorebook?.books) ? this.lorebook.books.length : 0;
    }
  },
  methods: {
    entryTitle(entry) {
      return entry.comment || entry.name || `Entry ${entry.id ?? ''}`.trim();
    },
    positionLabel(entry) {
      return lorebookPositionLabel(entry.position, entry.depth, entry.role);
    }
  },
  template: `
    <div class="tab-scroll lorebook-tab">
      <header class="lorebook-tab-head">
        <h2>{{ bookTitle }}</h2>
        <p>{{ characterName }} · {{ entries.length === 1 ? '1 entry added' : entries.length + ' entries added' }}<template v-if="bookCount > 1"> · {{ bookCount }} books</template><template v-if="lorebook && lorebook.totalTokens !== undefined"> · {{ lorebook.totalTokens }} tokens</template></p>
      </header>
      <template v-if="entries.length">
        <details v-if="constantEntries.length" class="lorebook-tab-group">
          <summary class="section-heading">Always on ({{ constantEntries.length }})</summary>
          <div class="lorebook-tab-list">
            <article v-for="(entry, entryIndex) in constantEntries" :key="entry.id ?? entryIndex" class="ui-card lorebook-tab-entry">
              <header class="lorebook-tab-entry-head">
                <span class="lorebook-tab-entry-title">{{ entryTitle(entry) }}</span>
                <span v-if="entry.bookName" class="lorebook-tab-entry-meta">{{ entry.bookName }}</span>
                <span class="lorebook-tab-entry-meta">{{ positionLabel(entry) }}</span>
                <span class="lorebook-tab-entry-meta">{{ entry.tokens }} tokens</span>
                <span v-if="entry.matchedKeys && entry.matchedKeys.length" class="lorebook-tab-entry-meta">Words: {{ entry.matchedKeys.join(', ') }}</span>
                <span v-if="entry.matchedSecondaryKeys && entry.matchedSecondaryKeys.length" class="lorebook-tab-entry-meta">Filter: {{ entry.matchedSecondaryKeys.join(', ') }}</span>
              </header>
              <pre class="lorebook-tab-content">{{ entry.content }}</pre>
            </article>
          </div>
        </details>
        <details v-if="keyedEntries.length" class="lorebook-tab-group" open>
          <summary class="section-heading">Triggered by keys ({{ keyedEntries.length }})</summary>
          <div class="lorebook-tab-list">
            <article v-for="(entry, entryIndex) in keyedEntries" :key="entry.id ?? entryIndex" class="ui-card lorebook-tab-entry">
              <header class="lorebook-tab-entry-head">
                <span class="lorebook-tab-entry-title">{{ entryTitle(entry) }}</span>
                <span v-if="entry.bookName" class="lorebook-tab-entry-meta">{{ entry.bookName }}</span>
                <span class="lorebook-tab-entry-meta">{{ positionLabel(entry) }}</span>
                <span class="lorebook-tab-entry-meta">{{ entry.tokens }} tokens</span>
                <span v-if="entry.matchedKeys && entry.matchedKeys.length" class="lorebook-tab-entry-meta">Words: {{ entry.matchedKeys.join(', ') }}</span>
                <span v-if="entry.matchedSecondaryKeys && entry.matchedSecondaryKeys.length" class="lorebook-tab-entry-meta">Filter: {{ entry.matchedSecondaryKeys.join(', ') }}</span>
              </header>
              <pre class="lorebook-tab-content">{{ entry.content }}</pre>
            </article>
          </div>
        </details>
      </template>
      <p v-else class="lorebook-tab-empty">No lorebook entries were added for this message.</p>
    </div>
  `
};

export async function setup(api) {
  runtimeState = { api };
  lorebooksChatTab.provide({ component: LorebooksChatPanel });
  ensureLibrary().catch(() => {});

  const LorebookButton = {
    props: ['message', 'index'],
    computed: {
      busy() {
        return api.activity.busy.value;
      }
    },
    methods: {
      async show() {
        if (this.busy) return;
        api.activity.begin('lorebooks');
        try {
          const context = await api.context.forMessage(this.index);
          api.ui.openTemporaryTab({
            label: 'Lorebook',
            icon: 'icon-char-lorebook',
            component: LorebookTab,
            props: {
              lorebook: context.lorebook || null,
              characterName: context.characterName,
              index: this.index
            }
          });
        } catch (error) {
          api.ui.notify(error.message);
        } finally {
          api.activity.end('lorebooks');
        }
      }
    },
    template: `
      <button
        type="button"
        class="message-action"
        title="Show added lorebook entries"
        aria-label="Show added lorebook entries"
        :disabled="busy"
        @click="show"
      >
        <span class="icon icon-char-lorebook" aria-hidden="true"></span>
      </button>
    `
  };

  const disposers = [
    api.messages.registerExtensionState('lorebooks', { dropOnTruncate: true }),
    api.prompt.registerLorebookSource({
      id: 'lorebooks.global',
      order: 10,
      provide: provideLorebooks
    }),
    api.messages.registerFinalizer(({ generationExtra }) => {
      if (!Array.isArray(generationExtra?.lorebookKeywords)) return null;
      return { extra: { lorebooks: { hasEntries: generationExtra.lorebookKeywords.length > 0 } } };
    }),
    api.chat.registerFlush({
      id: 'lorebooks.flush',
      async flush() {
        await chatSaveChain;
      }
    }),
    api.ui.registerAnchor({
      anchor: 'character.lorebook',
      id: 'lorebooks.editor',
      component: CharacterLorebookEditor
    }),
    api.ui.registerActionButton({
      id: 'lorebooks.message',
      component: LorebookButton,
      scope: 'message',
      menu: false,
      label: 'Lorebook',
      description: 'Shows which lorebook entries were activated for this message.',
      icon: 'icon-char-lorebook',
      order: 50,
      when: ({ message }) => activeSwipeOf(message)?.extensions?.lorebooks?.hasEntries === true
    }),
    api.events.on('chatOpened', () => {
      pendingDraftSelection = null;
      refreshChatSelection(true);
    }),
    api.events.on('chatClosed', () => {
      resetChatSelection();
    }),
    api.events.on('temporaryTabClosed', () => {
      editorSession.openKey = '';
      editorSession.bookId = '';
      editorSession.isNew = false;
      editorSession.dirty = false;
    }),
    api.events.on('messagesChanged', () => {
      const chat = apiChat()?.get?.() ?? null;
      if (!chat) return;
      const nextKey = currentChatKey(chat);
      if (nextKey === chatState.key) return;
      const previousKey = chatState.key;
      const pending = previousKey.endsWith('\ndraft') && nextKey.endsWith('\nsaved')
        ? pendingDraftSelection
        : null;
      pendingDraftSelection = null;
      refreshChatSelection(true).then(() => {
        if (!pending || chatState.key !== nextKey) return;
        applyChatSelection(pruneChatSelection(pending, libraryState.books, characterBookDefault()));
        queueChatSave();
      });
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
    resetChatSelection();
    libraryState.books = [];
    libraryState.loaded = false;
    libraryState.loading = false;
    libraryState.error = '';
    editorSession.openKey = '';
    editorSession.bookId = '';
    editorSession.isNew = false;
    editorSession.dirty = false;
    runtimeState = null;
  };
}
