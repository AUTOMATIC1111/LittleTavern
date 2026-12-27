import { reactive } from 'vue';
import { tabSlot } from '@tavern/tabs';
import { applyMessageBlockEdit } from '@tavern/message-edit';
import { createMessage, withMessageExtension } from '@tavern/message-schema';
import {
  messageDate,
  messageDisplayText,
  messageExtensionValue
} from '@tavern/message-view';

const SOURCE = 'note';
const FLUSH_ID = 'notes.flush';
const BODY_ID = 'notes.body';
const ACTION_ID = 'notes.add';
const PROMPT_ID = 'notes.prompt';
export const notesTab = tabSlot();

export const NOTE_STYLES = [
  { name: 'Deep Peeling Corner (True Polygon Cut)', cls: 'note-style-deep-peeling-corner' },
  { name: 'Thermal Paper Receipt', cls: 'note-style-thermal-paper-receipt' },
  { name: '3x5 Ruled Index Card', cls: 'note-style-3x5-ruled-index-card' },
  { name: 'Yellow Legal Pad Sheet', cls: 'note-style-yellow-legal-pad-sheet' },
  { name: 'Engineering Graph Paper', cls: 'note-style-engineering-graph-paper' },
  { name: 'Airmail Par Avion Envelope', cls: 'note-style-airmail-par-avion-envelope' },
  { name: 'Dymo Embossed Plastic Label Tape', cls: 'note-style-dymo-embossed-plastic-label-tape' },
  { name: 'Dymo Embossed Plastic Label Tape (Red)', cls: 'note-style-dymo-embossed-plastic-label-tape-red' },
  { name: 'Vintage Luggage / Shipping Tag', cls: 'note-style-vintage-luggage-shipping-tag' },
  { name: 'Library Book Checkout Slip', cls: 'note-style-library-book-checkout-slip' },
  { name: 'Wooden Signpost Plank', cls: 'note-style-wooden-signpost-plank' },
  { name: 'Corkboard Pinned Card', cls: 'note-style-corkboard-pinned-card' },
  { name: 'School Slate Chalkboard', cls: 'note-style-school-slate-chalkboard' },
  { name: 'Stitched Saddle Leather Patch', cls: 'note-style-stitched-saddle-leather-patch' },
  { name: 'Enamel Cast-Iron Street Sign', cls: 'note-style-enamel-cast-iron-street-sign' },
  { name: 'Industrial Hazard Caution Plate', cls: 'note-style-industrial-hazard-caution-plate' },
  { name: 'E-Ink Reader Panel', cls: 'note-style-e-ink-reader-panel' },
  { name: '90s Pager Housing', cls: 'note-style-90s-pager-housing' },
  { name: 'Oscilloscope Graticule Screen', cls: 'note-style-oscilloscope-graticule-screen' },
  { name: 'Felt Letterboard', cls: 'note-style-felt-letterboard' },
  { name: 'Cassette Tape Label Sticker', cls: 'note-style-cassette-tape-label-sticker' },
  { name: 'Spiral Notebook Page', cls: 'note-style-spiral-notebook-page' },
  { name: 'Retro Green CRT / VFD Display', cls: 'note-style-retro-green-crt-vfd-display' },
  { name: 'Torn Masking Tape Strip', cls: 'note-style-torn-masking-tape-strip' },
  { name: 'Rolled Parchment Scroll', cls: 'note-style-rolled-parchment-scroll' },
  { name: 'Anodized Aluminum Asset Tag', cls: 'note-style-anodized-aluminum-asset-tag' },
  { name: 'Architectural Blueprint Vellum', cls: 'note-style-architectural-blueprint-vellum' },
  { name: 'Engraved Brushed Brass Plaque', cls: 'note-style-engraved-brushed-brass-plaque' },
  { name: 'Victorian Cast-Iron & Gilt Parlor Plaque', cls: 'note-style-victorian-cast-iron-gilt-parlor-plaque' },
  { name: 'Torn Spiral Notebook Page', cls: 'note-style-torn-spiral-notebook-page' },
  { name: 'Framed Slate Chalkboard Tablet', cls: 'note-style-framed-slate-chalkboard-tablet' },
  { name: 'Riveted Stainless Steel Data Plate', cls: 'note-style-riveted-stainless-steel-data-plate' },
  { name: 'Stitched Saddle-Leather Bookmark', cls: 'note-style-stitched-saddle-leather-bookmark' },
  { name: 'Porcelain Enamel Drawer Label', cls: 'note-style-porcelain-enamel-drawer-label' },
  { name: 'Glossy Dry-Erase Whiteboard Strip', cls: 'note-style-glossy-dry-erase-whiteboard-strip' },
  { name: 'Iridescent Prism Glass', cls: 'note-style-iridescent-prism-glass' }
];

export const DEFAULT_STYLE_NAME = NOTE_STYLES[0].name;

const STYLE_BY_NAME = new Map(NOTE_STYLES.map(style => [style.name, style]));

export function styleByName(name) {
  return typeof name === 'string' ? STYLE_BY_NAME.get(name) || null : null;
}

export function normalizeDefaultStyle(name) {
  const style = styleByName(name);
  return style ? style.name : DEFAULT_STYLE_NAME;
}

export function styleClassFor(name, defaultName) {
  const style = styleByName(name) || styleByName(defaultName) || STYLE_BY_NAME.get(DEFAULT_STYLE_NAME);
  return style.cls;
}

export function displayStyleName(name, defaultName) {
  const style = styleByName(name) || styleByName(defaultName) || STYLE_BY_NAME.get(DEFAULT_STYLE_NAME);
  return style.name;
}

export function noteStyleId(style) {
  return style.cls.replace(/^note-style-/, '');
}

const noteStyles = new Map();

export function ensureNoteStyle(name) {
  const style = styleByName(name);
  if (!style || typeof document === 'undefined') return Promise.resolve();
  const id = noteStyleId(style);
  if (noteStyles.has(id)) return noteStyles.get(id);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL(`./styles/${encodeURIComponent(id)}.css`, import.meta.url).href;
  const loading = new Promise((resolve, reject) => {
    link.onload = () => resolve();
    link.onerror = () => {
      noteStyles.delete(id);
      if (link.parentNode) link.parentNode.removeChild(link);
      reject(new Error(`Failed to load note style ${id}`));
    };
  });
  noteStyles.set(id, loading);
  document.head.appendChild(link);
  return loading;
}

function ensureAllNoteStyles() {
  for (const style of NOTE_STYLES) {
    ensureNoteStyle(style.name).catch(error => console.error(error));
  }
}

let noteCounter = 0;

export function newNoteId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  noteCounter += 1;
  return `note-${Date.now().toString(36)}-${noteCounter.toString(36)}`;
}

function noteExtension(message) {
  const value = messageExtensionValue(message, 'notes');
  return value && typeof value === 'object' ? value : {};
}

export function isNote(message) {
  return noteExtension(message)?.note === true;
}

export function noteKey(message, index) {
  const id = noteExtension(message)?.noteId;
  if (typeof id === 'string' && id) return id;
  const date = messageDate(message);
  if (typeof date === 'string' && date) return `date:${date}`;
  return `index:${index}`;
}

export function noteStyleOf(message) {
  return noteExtension(message)?.noteStyle || '';
}

export function noteText(message) {
  return messageDisplayText(message);
}

function noteIdOf(message) {
  return noteExtension(message)?.noteId || '';
}

export function createCanonicalNoteMessage(name, noteId = newNoteId(), createdAt = new Date().toISOString()) {
  const swipeId = `sw_${noteId}`;
  return createMessage({
    id: noteId,
    role: 'user',
    name: typeof name === 'string' && name ? name : 'User',
    createdAt,
    activeSwipeId: swipeId,
    swipes: [{
      id: swipeId,
      createdAt,
      rounds: [{
        segments: [{
          id: `seg_${noteId}`,
          type: 'text',
          raw: ''
        }]
      }]
    }],
    extensions: {
      notes: { note: true, noteId },
      'message-ghost': { ghosted: true }
    }
  });
}

function withCanonicalNoteExtensions(message, patch) {
  const notes = { ...noteExtension(message) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete notes[key];
    else notes[key] = value;
  }
  return withMessageExtension(message, 'notes', Object.keys(notes).length > 0 ? notes : undefined);
}

function withNoteText(message, text) {
  return applyMessageBlockEdit(message, { roundIndex: 0, text }).message;
}

function withNoteStyle(message, name) {
  return withCanonicalNoteExtensions(message, { noteStyle: name });
}

export async function setup(api, extension) {
  let baseData = {};
  let initialDefaultStyle = DEFAULT_STYLE_NAME;

  try {
    const stored = await api.storage.get(extension.id);
    baseData = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    if (typeof baseData.defaultNoteStyle === 'string') {
      initialDefaultStyle = normalizeDefaultStyle(baseData.defaultNoteStyle);
    }
  } catch (error) {
    console.error('Failed to load note settings', error);
  }

  const NoteStyleGrid = {
    props: {
      value: { type: String, default: '' },
      field: { type: Object, default: null },
      settings: { type: Object, default: null }
    },
    emits: ['update:modelValue'],
    computed: {
      styles() {
        return NOTE_STYLES;
      },
      selectedName() {
        return this.value;
      }
    },
    mounted() {
      ensureAllNoteStyles();
    },
    methods: {
      choose(name) {
        this.$emit('update:modelValue', name);
      }
    },
    template: `
      <div class="notes-settings">
        <p class="settings-panel-current">Currently selected: {{ selectedName }}</p>
        <div class="note-style-grid">
          <div
            v-for="item in styles"
            :key="item.cls"
            class="note-style-choice"
            :class="{ selected: item.name === selectedName }"
            role="button"
            tabindex="0"
            :aria-pressed="item.name === selectedName ? 'true' : 'false'"
            @click="choose(item.name)"
            @keydown.enter.prevent="choose(item.name)"
            @keydown.space.prevent="choose(item.name)"
          >
            <div class="message-note" :class="item.cls">
              <div class="message-note-inner">{{ item.name }}</div>
            </div>
          </div>
        </div>
      </div>
    `
  };

  const NoteStyleSelect = {
    props: {
      value: { type: String, default: '' },
      field: { type: Object, default: null },
      settings: { type: Object, default: null }
    },
    emits: ['update:modelValue'],
    computed: {
      styles() {
        return NOTE_STYLES;
      }
    },
    methods: {
      choose(event) {
        this.$emit('update:modelValue', event.target.value);
      }
    },
    template: `
      <select :value="value" aria-label="Default note style" @change="choose">
        <option v-for="item in styles" :key="item.cls" :value="item.name">{{ item.name }}</option>
      </select>
    `
  };

  const settingsState = await api.settings.define({
    id: extension.id,
    defaults: { defaultStyle: initialDefaultStyle },
    normalize: value => ({ defaultStyle: normalizeDefaultStyle(value.defaultStyle) }),
    fields: [
      {
        path: 'defaultStyle',
        label: 'Default note style',
        type: 'custom',
        panelControl: NoteStyleGrid,
        quickControl: NoteStyleSelect
      }
    ],
    async save(value) {
      baseData = { ...baseData, defaultNoteStyle: value.defaultStyle };
      await api.storage.set(extension.id, baseData);
    }
  });
  const settings = settingsState.applied;

  const state = reactive({ notes: [] });
  const drafts = reactive({});
  const editors = new Map();
  let sourceSeq = 0;
  let pendingFocusKey = '';
  let saveChain = Promise.resolve();

  function ensureDraft(key, message) {
    if (!drafts[key]) {
      drafts[key] = {
        text: noteText(message),
        dirty: false
      };
    }
    return drafts[key];
  }

  function findNoteIndex(messages, key) {
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index];
      if (isNote(message) && noteKey(message, index) === key) return index;
    }
    return -1;
  }

  function readText(element) {
    if (!element) return '';
    return typeof element.innerText === 'string' ? element.innerText : element.textContent || '';
  }

  function writeText(element, text) {
    if (!element) return;
    if (readText(element) === text) return;
    if (typeof element.innerText === 'string') element.innerText = text;
    else element.textContent = text;
  }

  function focusedKey(key) {
    for (const entry of editors.values()) {
      if (entry.key === key && entry.focused) return true;
    }
    return false;
  }

  function syncOtherEditors(key, sourceId, text) {
    for (const entry of editors.values()) {
      if (entry.key !== key || entry.sourceId === sourceId) continue;
      writeText(entry.element, text);
    }
  }

  function syncEditorsFromDraft(key) {
    const draft = drafts[key];
    if (!draft) return;
    for (const entry of editors.values()) {
      if (entry.key === key) writeText(entry.element, draft.text);
    }
  }

  async function saveNow(key) {
    const draft = drafts[key];
    if (!draft) return;
    while (draft.dirty) {
      const text = draft.text;
      const messages = api.messages.get();
      const index = findNoteIndex(messages, key);
      if (index < 0) {
        draft.dirty = false;
        return;
      }
      if (noteText(messages[index]) === text) {
        draft.dirty = false;
        return;
      }
      try {
        const updated = withNoteText(messages[index], text);
        await api.messages.update(index, updated, { source: SOURCE, scroll: false });
      } catch (error) {
        if (drafts[key] === draft) draft.dirty = true;
        api.ui.notify(error.message);
        return;
      }
      if (drafts[key] !== draft) return;
      if (draft.text === text) draft.dirty = false;
    }
  }

  function queueTask(task) {
    saveChain = saveChain
      .then(task)
      .catch(error => {
        console.error('Note action failed', error);
      });
    return saveChain;
  }

  function queueSave(key) {
    return queueTask(() => saveNow(key));
  }

  async function flushAll() {
    await saveChain;
    const keys = Object.keys(drafts).filter(key => drafts[key].dirty);
    for (const key of keys) await queueSave(key);
    await saveChain;
  }

  function queueDelete(key, fallbackIndex) {
    return queueTask(async () => {
      const messages = api.messages.get();
      let index = findNoteIndex(messages, key);
      if (index < 0) {
        const fallback = messages[fallbackIndex];
        if (fallback && isNote(fallback) && noteKey(fallback, fallbackIndex) === key) index = fallbackIndex;
      }
      if (index < 0) return;
      try {
        await api.messages.remove(index, { source: SOURCE, scroll: false });
      } catch (error) {
        api.ui.notify(error.message);
      }
    });
  }

  function queueStyle(key, name) {
    return queueTask(async () => {
      const messages = api.messages.get();
      const index = findNoteIndex(messages, key);
      if (index < 0) return;
      const message = messages[index];
      if (noteStyleOf(message) === name) return;
      const updated = withNoteStyle(message, name);
      try {
        await api.messages.update(index, updated, { source: SOURCE, scroll: false });
      } catch (error) {
        api.ui.notify(error.message);
      }
    });
  }

  function pruneDrafts(messages) {
    const present = new Set();
    (Array.isArray(messages) ? messages : []).forEach((message, index) => {
      if (isNote(message)) present.add(noteKey(message, index));
    });
    for (const key of Object.keys(drafts)) {
      if (!present.has(key)) delete drafts[key];
    }
  }

  function noteEntries(messages) {
    const result = [];
    (Array.isArray(messages) ? messages : []).forEach((message, index) => {
      if (!isNote(message)) return;
      result.push({ key: noteKey(message, index), message, index });
    });
    return result;
  }

  function refreshNotes(messages) {
    state.notes = noteEntries(messages);
  }

  const NoteEditor = {
    props: ['message', 'index', 'surface'],
    template: `
      <div class="message-note-slot">
        <div class="message-note-wrap" :class="{ 'note-trash-hidden': hideActions }">
          <teleport to="body" :disabled="surface !== 'panel'">
            <div
              v-if="styleMenuOpen"
              ref="styleMenu"
              class="note-style-menu"
              :class="{ 'note-style-menu-floating': surface === 'panel' }"
              :style="surface === 'panel' ? panelMenuStyle : null"
              @click.stop
            >
              <div class="note-style-menu-grid">
                <div
                  v-for="item in styles"
                  :key="item.cls"
                  class="note-style-choice"
                  :class="{ selected: item.name === selectedStyleName }"
                  role="button"
                  tabindex="0"
                  :aria-pressed="item.name === selectedStyleName ? 'true' : 'false'"
                  @click="chooseStyle(item.name)"
                  @keydown.enter.prevent="chooseStyle(item.name)"
                  @keydown.space.prevent="chooseStyle(item.name)"
                >
                  <div class="message-note" :class="item.cls">
                    <div class="message-note-inner">{{ item.name }}</div>
                  </div>
                </div>
              </div>
            </div>
          </teleport>
          <div class="message-note" :class="styleClass">
            <div
              ref="editor"
              class="message-note-inner"
              contenteditable="plaintext-only"
              spellcheck="false"
              role="textbox"
              aria-label="Note"
              @input="onInput"
              @focus="onFocus"
              @blur="onBlur"
            ></div>
          </div>
          <icon-button
            icon="icon-note-style"
            label="Change note style"
            class="note-style-button"
            @click.stop="toggleStyleMenu"
          ></icon-button>
          <icon-button icon="icon-delete" label="Delete note" class="note-delete" @click.stop="remove"></icon-button>
        </div>
      </div>
    `,
    data() {
      return { focused: false, sourceId: 0, styleMenuOpen: false, panelMenuStyle: {} };
    },
    computed: {
      noteKey() {
        return noteKey(this.message, this.index);
      },
      hideActions() {
        return api.ui.getUiSettings().hideMessageButtons !== false;
      },
      styles() {
        return NOTE_STYLES;
      },
      styleClass() {
        return styleClassFor(noteStyleOf(this.message), settings.defaultStyle);
      },
      selectedStyleName() {
        return displayStyleName(noteStyleOf(this.message), settings.defaultStyle);
      },
      messageText() {
        return noteText(this.message);
      }
    },
    watch: {
      messageText() {
        this.syncFromMessage();
      },
      selectedStyleName() {
        this.loadStyle();
      }
    },
    mounted() {
      this.loadStyle();
      this.sourceId = ++sourceSeq;
      const draft = ensureDraft(this.noteKey, this.message);
      if (!draft.dirty) draft.text = noteText(this.message);
      writeText(this.$refs.editor, draft.text);
      editors.set(this.sourceId, {
        key: this.noteKey,
        element: this.$refs.editor,
        focused: false,
        sourceId: this.sourceId
      });
      this.outsideClick = event => {
        if (!this.styleMenuOpen) return;
        if (this.$el.contains(event.target)) return;
        if (this.$refs.styleMenu && this.$refs.styleMenu.contains(event.target)) return;
        this.styleMenuOpen = false;
      };
      this.escapeKey = event => {
        if (event.key === 'Escape') this.styleMenuOpen = false;
      };
      document.addEventListener('pointerdown', this.outsideClick, true);
      document.addEventListener('keydown', this.escapeKey);
      if (this.surface !== 'panel' && pendingFocusKey === this.noteKey) {
        pendingFocusKey = '';
        setTimeout(() => {
          if (this.$refs.editor) this.$refs.editor.focus();
        }, 0);
      }
    },
    beforeUnmount() {
      if (this.focused) queueSave(this.noteKey);
      editors.delete(this.sourceId);
      document.removeEventListener('pointerdown', this.outsideClick, true);
      document.removeEventListener('keydown', this.escapeKey);
    },
    methods: {
      loadStyle() {
        ensureNoteStyle(this.selectedStyleName).catch(error => console.error(error));
      },
      onInput() {
        const draft = ensureDraft(this.noteKey, this.message);
        const text = readText(this.$refs.editor);
        draft.text = text;
        draft.dirty = true;
        syncOtherEditors(this.noteKey, this.sourceId, text);
      },
      onFocus() {
        this.focused = true;
        const entry = editors.get(this.sourceId);
        if (entry) entry.focused = true;
        const draft = ensureDraft(this.noteKey, this.message);
        writeText(this.$refs.editor, draft.text);
      },
      onBlur() {
        this.focused = false;
        const entry = editors.get(this.sourceId);
        if (entry) entry.focused = false;
        queueSave(this.noteKey);
      },
      toggleStyleMenu() {
        if (this.styleMenuOpen) {
          this.styleMenuOpen = false;
          return;
        }
        if (this.surface === 'panel') this.panelMenuStyle = this.panelMenuPosition();
        ensureAllNoteStyles();
        this.styleMenuOpen = true;
      },
      panelMenuPosition() {
        const note = this.$el.querySelector('.message-note');
        const noteRect = note ? note.getBoundingClientRect() : this.$el.getBoundingClientRect();
        const aside = this.$el.closest('.extension-right-sidebar');
        const asideLeft = aside ? aside.getBoundingClientRect().left : window.innerWidth;
        const main = document.querySelector('.main-pane');
        const mainLeft = main ? main.getBoundingClientRect().left : 0;
        const gap = 12;
        const left = mainLeft + gap;
        const top = Math.max(8, noteRect.top);
        return {
          position: 'fixed',
          left: `${left}px`,
          top: `${top}px`,
          width: `${Math.max(280, asideLeft - left - gap)}px`,
          bottom: 'auto',
          right: 'auto'
        };
      },
      async chooseStyle(name) {
        this.styleMenuOpen = false;
        await queueStyle(this.noteKey, name);
      },
      syncFromMessage() {
        const draft = drafts[this.noteKey];
        if (!draft || draft.dirty) return;
        if (focusedKey(this.noteKey)) return;
        const text = noteText(this.message);
        if (draft.text === text) return;
        draft.text = text;
        syncEditorsFromDraft(this.noteKey);
      },
      async remove() {
        const draft = drafts[this.noteKey];
        if (draft) draft.dirty = false;
        await queueDelete(this.noteKey, this.index);
      }
    }
  };

  const NotesPanel = {
    components: { NoteEditor },
    template: `
      <div class="notes-panel">
        <div class="panel-body notes-panel-body">
          <note-editor
            v-for="item in notes"
            :key="item.key"
            :message="item.message"
            :index="item.index"
            surface="panel"
          ></note-editor>
        </div>
      </div>
    `,
    computed: {
      notes() {
        return state.notes;
      }
    }
  };

  const AddNoteButton = {
    template: `
      <button
        type="button"
        class="message-action notes-add-button"
        title="Add note"
        aria-label="Add note"
        :disabled="disabled"
        @click.stop="add"
      >
        <span class="icon icon-notes" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      disabled() {
        return api.activity.busy.value || Boolean(api.chat.blocker()) || !api.chat.get();
      }
    },
    methods: {
      async add() {
        if (this.disabled) return;
        await flushAll();
        const chat = api.chat.get();
        if (!chat) return;
        const messages = api.messages.get();
        const note = createCanonicalNoteMessage(chat.userName || chat.characterName || 'User');
        pendingFocusKey = noteIdOf(note);
        api.activity.begin('notes');
        try {
          await api.messages.replace([...messages, note], { source: SOURCE, scroll: true });
        } catch (error) {
          if (pendingFocusKey === noteIdOf(note)) pendingFocusKey = '';
          api.ui.notify(error.message);
        } finally {
          api.activity.end('notes');
        }
      }
    }
  };

  notesTab.provide({ component: NotesPanel, when: () => state.notes.length > 0 });

  const disposers = [
    api.ui.registerActionButton({
      id: ACTION_ID,
      component: AddNoteButton,
      scope: 'last',
      menu: true,
      defaultPlacement: 'chatboxMenu',
      label: 'Add note',
      description: 'Adds a paper note to the chat.',
      icon: 'icon-notes',
      order: 160
    }),
    api.ui.registerMessageBody({
      id: BODY_ID,
      when: message => isNote(message),
      component: NoteEditor,
      order: 20
    }),
    api.ui.registerSettingsPanel({
      extension,
      settings: settingsState,
      order: 40
    }),
    api.chat.registerFlush({ id: FLUSH_ID, flush: flushAll }),
    api.prompt.registerTransform({
      id: PROMPT_ID,
      order: 30,
      apply(messages) {
        return messages.filter(message => !isNote(message));
      }
    }),
    api.events.on('chatOpened', payload => {
      const messages = payload?.messages || api.messages.get();
      refreshNotes(messages);
      for (const key of Object.keys(drafts)) delete drafts[key];
      pruneDrafts(messages);
    }),
    api.events.on('chatClosed', () => {
      refreshNotes([]);
      for (const key of Object.keys(drafts)) delete drafts[key];
    }),
    api.events.on('messagesChanged', payload => {
      const messages = payload?.messages || api.messages.get();
      refreshNotes(messages);
      pruneDrafts(messages);
    }),
    settingsState.dispose
  ];

  return () => {
    for (const dispose of disposers) dispose();
    for (const key of Object.keys(drafts)) delete drafts[key];
    editors.clear();
    state.notes = [];
  };
}
