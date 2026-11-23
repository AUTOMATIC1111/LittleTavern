import { reactive } from 'vue';

export const STORAGE_KEY = 'authorsNote';
export const CHAT_NOTE_MAX_TEXT = 20000;
export const CHAT_NOTE_DEFAULT_DEPTH = 4;
export const CHAT_NOTE_MAX_DEPTH = 1000;
export const CHAT_NOTE_DEFAULT_ROLE = 'system';

export const CHAT_NOTE_ROLE_OPTIONS = [
  { id: 'system', label: 'System' },
  { id: 'user', label: 'User' },
  { id: 'assistant', label: 'Assistant' }
];

export const CHAT_NOTE_MODE_OPTIONS = [
  { id: 'chat', label: "Chat's" },
  { id: 'character', label: "Character's" },
  { id: 'both', label: 'Both' }
];

export const CHAT_NOTE_MODE_IDS = CHAT_NOTE_MODE_OPTIONS.map(mode => mode.id);
export const CHAT_NOTE_ROLE_IDS = CHAT_NOTE_ROLE_OPTIONS.map(role => role.id);

export function normalizeChatNoteDepth(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return CHAT_NOTE_DEFAULT_DEPTH;
  return Math.min(CHAT_NOTE_MAX_DEPTH, Math.max(0, Math.round(number)));
}

export function normalizeChatNoteRole(value) {
  return CHAT_NOTE_ROLE_IDS.includes(value) ? value : CHAT_NOTE_DEFAULT_ROLE;
}

export function normalizeChatNote(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const text = typeof source.text === 'string' ? source.text.slice(0, CHAT_NOTE_MAX_TEXT) : '';
  const mode = CHAT_NOTE_MODE_IDS.includes(source.mode) ? source.mode : '';
  return {
    text,
    mode,
    depth: normalizeChatNoteDepth(source.depth),
    role: normalizeChatNoteRole(source.role)
  };
}

export function characterAuthorNoteText(card) {
  const note = card?.authorNote;
  if (!note || note.enabled === false) return '';
  return typeof note.text === 'string' ? note.text : '';
}

export function effectiveNoteMode(note, characterText) {
  if (!characterText.trim()) return 'chat';
  if (CHAT_NOTE_MODE_IDS.includes(note.mode)) return note.mode;
  if (!note.text.trim()) return 'character';
  return 'chat';
}

export function chatAuthorNotePlan(chatMetadata, character) {
  const note = normalizeChatNote(chatMetadata?.[STORAGE_KEY]);
  const characterText = characterAuthorNoteText(character);
  const mode = effectiveNoteMode(note, characterText);
  const notes = [];
  if ((mode === 'chat' || mode === 'both') && note.text.trim()) {
    notes.push({ text: note.text, depth: note.depth, role: note.role });
  }
  return { mode, notes, suppressCharacter: mode === 'chat' };
}

function sameChat(left, right) {
  return Boolean(left && right
    && left.characterId === right.characterId
    && left.name === right.name
    && Boolean(left.draft) === Boolean(right.draft));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function wordCount(text) {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export async function setup(api) {
  const emptyNote = { text: '', mode: '', depth: CHAT_NOTE_DEFAULT_DEPTH, role: CHAT_NOTE_DEFAULT_ROLE };
  const state = reactive({ ...emptyNote, extra: {}, ready: false });
  let saveChain = Promise.resolve();
  let lastSaved = JSON.stringify(emptyNote);
  let loadSeq = 0;

  function currentNote() {
    return { text: state.text, mode: state.mode, depth: state.depth, role: state.role };
  }

  function applyNote(note) {
    state.text = note.text;
    state.mode = note.mode;
    state.depth = note.depth;
    state.role = note.role;
  }

  async function load() {
    const chat = api.chat.get();
    const seq = ++loadSeq;
    applyNote(normalizeChatNote(null));
    state.extra = {};
    state.ready = false;
    lastSaved = JSON.stringify(emptyNote);
    if (!chat || chat.draft) {
      state.ready = true;
      return;
    }
    try {
      const data = await api.chat.data();
      if (seq !== loadSeq) return;
      state.extra = isPlainObject(data) ? data : {};
      const note = normalizeChatNote(state.extra[STORAGE_KEY]);
      applyNote(note);
      lastSaved = JSON.stringify(note);
    } catch (error) {
      if (seq === loadSeq) api.ui.notify(error.message);
    } finally {
      if (seq === loadSeq) state.ready = true;
    }
  }

  function reset() {
    loadSeq += 1;
    applyNote(normalizeChatNote(null));
    state.extra = {};
    state.ready = false;
    lastSaved = JSON.stringify(emptyNote);
  }

  function queueSave() {
    const chat = api.chat.get();
    if (!chat || chat.draft) return saveChain;
    const note = currentNote();
    const signature = JSON.stringify(note);
    if (signature === lastSaved) return saveChain;
    saveChain = saveChain
      .then(async () => {
        if (!sameChat(chat, api.chat.get())) return;
        const data = { ...(isPlainObject(state.extra) ? state.extra : {}), [STORAGE_KEY]: note };
        const saved = await api.chat.setData(data);
        if (sameChat(chat, api.chat.get())) {
          state.extra = isPlainObject(saved) ? saved : data;
          lastSaved = signature;
        }
      })
      .catch(error => {
        console.error('Author note save failed', error);
        api.ui.notify(error.message);
      });
    return saveChain;
  }

  async function flush() {
    await saveChain;
    await queueSave();
    await saveChain;
  }

  const PushChoice = {
    props: {
      modelValue: { type: String, default: '' },
      options: { type: Array, default: () => [] },
      label: { type: String, default: '' }
    },
    emits: ['update:modelValue'],
    template: `
      <div class="action-button-placement" role="group" :aria-label="label">
        <button
          v-for="option in options"
          :key="option.id"
          type="button"
          class="action-placement-button"
          :class="{ active: option.id === modelValue }"
          :aria-pressed="option.id === modelValue"
          @click="choose(option.id)"
        >{{ option.label }}</button>
      </div>
    `,
    methods: {
      choose(id) {
        if (id !== this.modelValue) this.$emit('update:modelValue', id);
      }
    }
  };

  const AuthorsNotePanel = {
    components: { PushChoice },
    template: `
      <div class="panel-body authors-note-body">
        <div v-if="hasCharacterNote" class="authors-note-choice">
          <span class="authors-note-label">Use note:</span>
          <push-choice :model-value="mode" :options="modes" label="Which author note to use" @update:model-value="chooseMode"></push-choice>
        </div>
        <div class="authors-note-editor">
          <div class="authors-note-head">
            <span class="authors-note-label">{{ chatLabel }}</span>
            <span v-if="words" class="authors-note-count">{{ words }} words</span>
          </div>
          <textarea
            v-autosize
            v-model="chatText"
            rows="4"
            class="authors-note-input"
            placeholder="Write an author's note for this chat"
            aria-label="Chat author's note"
            @blur="save"
          ></textarea>
          <div class="author-note-controls">
            <div class="context-role-group" role="group" aria-label="Chat author's note role">
              <button
                v-for="role in roles"
                :key="role.id"
                type="button"
                class="context-role-button"
                :class="{ active: noteRole === role.id }"
                :aria-pressed="noteRole === role.id"
                @click="chooseRole(role.id)"
              >{{ role.label }}</button>
            </div>
            <span class="author-note-depth-label">at depth</span>
            <input
              v-model.number="noteDepth"
              class="author-note-depth"
              type="number"
              min="0"
              max="1000"
              step="1"
              aria-label="Chat author's note depth"
              @change="save"
              @blur="save"
            >
          </div>
        </div>
        <div v-if="showCharacter" class="authors-note-static">
          <div class="authors-note-head">
            <span class="authors-note-label">Character's note</span>
            <span class="authors-note-count">{{ characterName }}</span>
          </div>
          <div class="authors-note-static-text">{{ characterText }}</div>
        </div>
      </div>
    `,
    computed: {
      chatText: {
        get() {
          return state.text;
        },
        set(value) {
          state.text = String(value).slice(0, CHAT_NOTE_MAX_TEXT);
        }
      },
      noteDepth: {
        get() {
          return state.depth;
        },
        set(value) {
          state.depth = normalizeChatNoteDepth(value);
        }
      },
      noteRole() {
        return normalizeChatNoteRole(state.role);
      },
      characterText() {
        return characterAuthorNoteText(api.chat.character());
      },
      characterName() {
        return api.chat.character()?.name || '';
      },
      hasCharacterNote() {
        return Boolean(this.characterText.trim());
      },
      chatLabel() {
        return this.hasCharacterNote ? "Chat's note" : 'Note';
      },
      mode() {
        return effectiveNoteMode({ text: state.text, mode: state.mode }, this.characterText);
      },
      showCharacter() {
        return this.hasCharacterNote && this.mode !== 'chat';
      },
      modes() {
        return CHAT_NOTE_MODE_OPTIONS;
      },
      roles() {
        return CHAT_NOTE_ROLE_OPTIONS;
      },
      words() {
        return wordCount(state.text);
      }
    },
    methods: {
      save() {
        queueSave();
      },
      chooseMode(value) {
        state.mode = value;
        queueSave();
      },
      chooseRole(value) {
        state.role = normalizeChatNoteRole(value);
        queueSave();
      }
    }
  };

  const disposers = [
    api.ui.registerSidebarTab({
      id: 'authors-note',
      label: "Author's Note",
      icon: 'icon-authors-note',
      component: AuthorsNotePanel,
      order: 20,
      when: () => Boolean(api.chat.get())
    }),
    api.prompt.registerAuthorNote(context => chatAuthorNotePlan({ [STORAGE_KEY]: currentNote() }, context.character)),
    api.chat.registerFlush({ id: 'authors-note.flush', flush }),
    api.events.on('chatOpened', () => load()),
    api.events.on('chatClosed', () => reset()),
    api.events.on('messagesChanged', () => {
      const chat = api.chat.get();
      if (chat && !chat.draft) queueSave();
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
