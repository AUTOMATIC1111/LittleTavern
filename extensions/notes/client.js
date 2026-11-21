import { reactive } from 'vue';

const SOURCE = 'note';
const PANEL_TAB_ID = 'notes.panel';
const FLUSH_ID = 'notes.flush';
const BODY_ID = 'notes.body';
const ACTION_ID = 'notes.add';
const PROMPT_ID = 'notes.prompt';

let noteCounter = 0;

export function newNoteId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  noteCounter += 1;
  return `note-${Date.now().toString(36)}-${noteCounter.toString(36)}`;
}

export function isNote(message) {
  return Boolean(message && message.extra && message.extra.note === true);
}

export function noteKey(message, index) {
  const id = message?.extra?.noteId;
  if (typeof id === 'string' && id) return id;
  const date = message?.send_date;
  if (typeof date === 'string' && date) return `date:${date}`;
  return `index:${index}`;
}

export function createNoteMessage(name, noteId = newNoteId(), sendDate = new Date().toISOString()) {
  return {
    name: typeof name === 'string' && name ? name : 'User',
    is_user: true,
    is_system: false,
    send_date: sendDate,
    mes: '',
    extra: { note: true, ghosted: true, noteId }
  };
}

export function setup(api) {
  const state = reactive({ notes: [] });
  const drafts = reactive({});
  const editors = new Map();
  let sourceSeq = 0;
  let pendingFocusKey = '';
  let saveChain = Promise.resolve();

  function ensureDraft(key, message) {
    if (!drafts[key]) {
      drafts[key] = {
        text: typeof message?.mes === 'string' ? message.mes : '',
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
      if ((messages[index].mes || '') === text) {
        draft.dirty = false;
        return;
      }
      const next = messages.map((message, messageIndex) => (
        messageIndex === index ? { ...message, mes: text } : message
      ));
      try {
        await api.messages.replace(next, { source: SOURCE, scroll: false });
      } catch (error) {
        if (drafts[key] === draft) draft.dirty = true;
        api.ui.notify(error.message);
        return;
      }
      if (drafts[key] !== draft) return;
      if (draft.text === text) draft.dirty = false;
    }
  }

  function queueSave(key) {
    saveChain = saveChain
      .then(() => saveNow(key))
      .catch(error => {
        console.error(`Note save failed for ${key}`, error);
      });
    return saveChain;
  }

  async function flushAll() {
    await saveChain;
    const keys = Object.keys(drafts).filter(key => drafts[key].dirty);
    for (const key of keys) await queueSave(key);
    await saveChain;
  }

  function queueDelete(key, fallbackIndex) {
    saveChain = saveChain
      .then(async () => {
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
      })
      .catch(error => {
        console.error(`Note delete failed for ${key}`, error);
      });
    return saveChain;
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
      <div class="message-note-wrap" :class="{ 'note-trash-hidden': hideTrash }">
        <div
          ref="editor"
          class="message-note"
          contenteditable="plaintext-only"
          spellcheck="false"
          role="textbox"
          aria-label="Note"
          @input="onInput"
          @focus="onFocus"
          @blur="onBlur"
        ></div>
        <button type="button" class="icon-button note-delete" title="Delete note" aria-label="Delete note" @click.stop="remove">
          <span class="icon icon-delete" aria-hidden="true"></span>
        </button>
      </div>
    `,
    data() {
      return { focused: false, sourceId: 0 };
    },
    computed: {
      noteKey() {
        return noteKey(this.message, this.index);
      },
      hideTrash() {
        return api.ui.getUiSettings().hideMessageButtons !== false;
      }
    },
    watch: {
      'message.mes'() {
        this.syncFromMessage();
      }
    },
    mounted() {
      this.sourceId = ++sourceSeq;
      const draft = ensureDraft(this.noteKey, this.message);
      if (typeof this.message?.mes === 'string' && !draft.dirty) draft.text = this.message.mes;
      writeText(this.$refs.editor, draft.text);
      editors.set(this.sourceId, {
        key: this.noteKey,
        element: this.$refs.editor,
        focused: false,
        sourceId: this.sourceId
      });
      if (this.surface !== 'panel' && pendingFocusKey === this.noteKey) {
        pendingFocusKey = '';
        setTimeout(() => {
          if (this.$refs.editor) this.$refs.editor.focus();
        }, 0);
      }
    },
    beforeUnmount() {
      editors.delete(this.sourceId);
    },
    methods: {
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
      syncFromMessage() {
        const draft = drafts[this.noteKey];
        if (!draft || draft.dirty) return;
        if (focusedKey(this.noteKey)) return;
        const text = typeof this.message?.mes === 'string' ? this.message.mes : '';
        if (draft.text === text) return;
        draft.text = text;
        syncEditorsFromDraft(this.noteKey);
      },
      async remove() {
        queueSave(this.noteKey);
        await queueDelete(this.noteKey, this.index);
      }
    }
  };

  const NotesPanel = {
    components: { NoteEditor },
    template: `
      <div class="notes-panel">
        <header class="panel-header">
          <div>
            <h2>Notes</h2>
            <p class="muted">{{ notes.length }} total</p>
          </div>
        </header>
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
        const note = createNoteMessage(chat.userName || chat.characterName || 'User');
        pendingFocusKey = note.extra.noteId;
        api.activity.begin('notes');
        try {
          await api.messages.replace([...api.messages.get(), note], { source: SOURCE, scroll: true });
        } catch (error) {
          if (pendingFocusKey === note.extra.noteId) pendingFocusKey = '';
          api.ui.notify(error.message);
        } finally {
          api.activity.end('notes');
        }
      }
    }
  };

  const disposers = [
    api.ui.registerActionButton({
      id: ACTION_ID,
      component: AddNoteButton,
      scope: 'last',
      menu: true,
      defaultPlacement: 'chatboxMenu',
      label: 'Add note',
      icon: 'icon-notes',
      order: 45
    }),
    api.ui.registerMessageBody({
      id: BODY_ID,
      when: message => isNote(message),
      component: NoteEditor,
      order: 20
    }),
    api.ui.registerRightSidebarTab({
      id: PANEL_TAB_ID,
      label: 'Notes',
      icon: 'icon-notes',
      component: NotesPanel,
      order: 10,
      when: () => state.notes.length > 0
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
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
    for (const key of Object.keys(drafts)) delete drafts[key];
    editors.clear();
    state.notes = [];
  };
}
