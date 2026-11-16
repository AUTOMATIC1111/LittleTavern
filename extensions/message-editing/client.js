import { reactive } from 'vue';

function reasoningOf(message) {
  const extra = message?.extra;
  if (!extra) return '';
  if (typeof extra.reasoning === 'string') return extra.reasoning;
  if (typeof extra.reasoning_content === 'string') return extra.reasoning_content;
  return '';
}

function clone(messages) {
  return JSON.parse(JSON.stringify(messages));
}

function updateMessageParts(parts, draft, reasoningDraft, updateText, updateReasoning) {
  if (!Array.isArray(parts)) return null;

  let textApplied = false;
  let reasoningApplied = false;
  const next = [];

  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text') {
      if (!updateText) {
        next.push(part);
        continue;
      }
      if (textApplied) continue;
      textApplied = true;
      next.push({ ...part, text: draft });
      continue;
    }
    if (part.type === 'reasoning') {
      if (!updateReasoning) {
        next.push(part);
        continue;
      }
      if (reasoningApplied) continue;
      reasoningApplied = true;
      next.push({ ...part, text: reasoningDraft });
      continue;
    }
    next.push(part);
  }

  if (updateText && !textApplied && draft) next.push({ type: 'text', text: draft });
  if (updateReasoning && !reasoningApplied && reasoningDraft) next.unshift({ type: 'reasoning', text: reasoningDraft });

  return next;
}

function sizeEditor(element) {
  const current = element.offsetHeight;
  const content = element.scrollHeight;
  if (content > current) {
    element.style.height = `${content}px`;
    return;
  }
  element.style.height = 'auto';
  element.style.height = `${element.scrollHeight}px`;
}

export function setup(api) {
  const state = reactive({
    index: null,
    draft: '',
    reasoningDraft: '',
    saving: false
  });

  let savePromise = null;
  let restoreBottomOnMount = false;

  function restoreEditorScroll(element) {
    if (!restoreBottomOnMount) return;
    requestAnimationFrame(() => {
      if (!restoreBottomOnMount) return;
      restoreBottomOnMount = false;
      const container = element.closest('.messages');
      if (container) container.scrollTop = container.scrollHeight;
    });
  }

  function isEditing(index) {
    return state.index === index;
  }

  function beginEditing(index) {
    if (state.index !== null || api.activity.isBusy()) return;
    const messages = api.messages.get();
    const message = messages[index];
    if (!message) return;
    const container = document.querySelector('.messages');
    const atBottom = container
      ? container.scrollHeight - container.scrollTop - container.clientHeight <= 8
      : false;
    restoreBottomOnMount = atBottom && index === messages.length - 1;
    state.index = index;
    state.draft = message.mes || '';
    state.reasoningDraft = reasoningOf(message);
    state.saving = false;
    savePromise = null;
    api.activity.begin('message-editing');
  }

  function cancelEditing() {
    const wasEditing = state.index !== null;
    state.index = null;
    state.draft = '';
    state.reasoningDraft = '';
    state.saving = false;
    restoreBottomOnMount = false;
    if (wasEditing) api.activity.end('message-editing');
  }

  async function saveEditing() {
    if (state.index === null) return true;
    if (savePromise) return savePromise;
    const promise = performSave();
    savePromise = promise;
    try {
      return await promise;
    } finally {
      if (savePromise === promise) savePromise = null;
    }
  }

  async function performSave() {
    if (state.index === null) return true;
    const index = state.index;
    const messages = api.messages.get();
    const message = messages[index];
    if (!message) {
      cancelEditing();
      return true;
    }

    const originalReasoning = reasoningOf(message);
    if (state.draft === (message.mes || '') && state.reasoningDraft === originalReasoning) {
      cancelEditing();
      return true;
    }

    const updated = { ...message, mes: state.draft };
    if (Array.isArray(message.swipes) && typeof message.swipe_id === 'number' && typeof message.swipes[message.swipe_id] === 'string') {
      updated.swipes = [...message.swipes];
      updated.swipes[message.swipe_id] = state.draft;
    }

    const textChanged = state.draft !== (message.mes || '');
    const reasoningChanged = state.reasoningDraft !== originalReasoning;
    const hasParts = Array.isArray(message.extra?.parts) && message.extra.parts.length > 0;

    if (reasoningChanged) {
      updated.extra = { ...(message.extra || {}), reasoning: state.reasoningDraft };
      if (Array.isArray(updated.swipes) && typeof updated.swipe_id === 'number' && updated.swipe_id >= 0) {
        const info = Array.isArray(updated.swipe_info) ? [...updated.swipe_info] : [];
        while (info.length <= updated.swipe_id) info.push({});
        const current = info[updated.swipe_id] && typeof info[updated.swipe_id] === 'object' ? info[updated.swipe_id] : {};
        info[updated.swipe_id] = {
          ...current,
          extra: { ...(current.extra || {}), reasoning: state.reasoningDraft }
        };
        updated.swipe_info = info;
      }
    }

    if (hasParts && (textChanged || reasoningChanged)) {
      const parts = updateMessageParts(message.extra.parts, state.draft, state.reasoningDraft, textChanged, reasoningChanged);
      if (parts) {
        updated.extra = { ...(updated.extra || message.extra || {}), parts };
        if (Array.isArray(updated.swipe_info) && typeof updated.swipe_id === 'number' && updated.swipe_id >= 0) {
          const info = [...updated.swipe_info];
          const current = info[updated.swipe_id];
          if (current && typeof current === 'object') {
            info[updated.swipe_id] = {
              ...current,
              extra: { ...(current.extra || {}), parts: clone(parts) }
            };
            updated.swipe_info = info;
          }
        }
      }
    }

    const nextMessages = messages.map((item, itemIndex) => (itemIndex === index ? updated : item));

    state.saving = true;
    try {
      await api.messages.replace(nextMessages, { source: 'edit' });
      cancelEditing();
      return true;
    } catch (error) {
      api.ui.notify(error.message);
      if (error.status === 409) cancelEditing();
      return false;
    } finally {
      state.saving = false;
    }
  }

  async function startEditing(index) {
    if (api.activity.isBusy() && state.index === null) return;
    if (state.index === index) return;
    if (state.index !== null) {
      const saved = await saveEditing();
      if (!saved) return;
    }
    beginEditing(index);
  }

  async function deleteMessage(index) {
    if (state.index === index) {
      cancelEditing();
    } else if (state.index !== null) {
      const saved = await saveEditing();
      if (!saved) return;
    }
    try {
      await api.messages.remove(index, { source: 'delete' });
    } catch (error) {
      api.ui.notify(error.message);
    }
  }

  const MessageActions = {
    props: ['message', 'index'],
    template: `
      <button v-if="!editing" type="button" class="message-action" title="Edit message" aria-label="Edit message" data-message-edit :disabled="busy" @click="edit">
        <span class="icon icon-edit" aria-hidden="true"></span>
      </button>
      <button v-else type="button" class="message-action active" title="Save edit" aria-label="Save edit" data-message-edit :disabled="saving" @click="save">
        <span class="icon icon-edit" aria-hidden="true"></span>
      </button>
      <button v-if="editing" type="button" class="message-action" title="Cancel edit" aria-label="Cancel edit" :disabled="saving" @click="cancel">
        <span class="icon icon-close" aria-hidden="true"></span>
      </button>
      <button v-if="!editing" type="button" class="message-action" title="Delete message" aria-label="Delete message" data-message-delete :disabled="busy" @click="remove">
        <span class="icon icon-trash" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      editing() {
        return isEditing(this.index);
      },
      saving() {
        return state.saving;
      },
      busy() {
        return api.activity.busy.value && state.index === null;
      }
    },
    methods: {
      edit() {
        startEditing(this.index);
      },
      save() {
        saveEditing();
      },
      cancel() {
        cancelEditing();
      },
      remove() {
        deleteMessage(this.index);
      }
    }
  };

  const MessageEditor = {
    props: ['message', 'index'],
    template: `<textarea class="message-edit-input" :value="draft" :disabled="saving" @input="onInput" aria-label="Edit message"></textarea>`,
    computed: {
      draft() {
        return state.draft;
      },
      saving() {
        return state.saving;
      }
    },
    mounted() {
      this.$nextTick(() => {
        this.$el.focus({ preventScroll: true });
        this.resize();
        restoreEditorScroll(this.$el);
      });
    },
    updated() {
      this.$nextTick(() => this.resize());
    },
    methods: {
      onInput(event) {
        state.draft = event.target.value;
      },
      resize() {
        sizeEditor(this.$el);
      }
    }
  };

  const ReasoningEditor = {
    props: ['message', 'index'],
    template: `<textarea class="reasoning-edit-input" :value="draft" :disabled="saving" @input="onInput" aria-label="Edit reasoning"></textarea>`,
    computed: {
      draft() {
        return state.reasoningDraft;
      },
      saving() {
        return state.saving;
      }
    },
    mounted() {
      this.$nextTick(() => {
        this.resize();
        restoreEditorScroll(this.$el);
      });
    },
    updated() {
      this.$nextTick(() => this.resize());
    },
    methods: {
      onInput(event) {
        state.reasoningDraft = event.target.value;
      },
      resize() {
        sizeEditor(this.$el);
      }
    }
  };

  const disposers = [
    api.ui.registerAnchor({ anchor: 'message.actions', id: 'message-editing.actions', component: MessageActions, order: 10 }),
    api.ui.registerMessageBody({ id: 'message-editing.body', when: (message, index) => isEditing(index), component: MessageEditor, order: 10 }),
    api.ui.registerReasoningBody({ id: 'message-editing.reasoning', when: (message, index) => isEditing(index), component: ReasoningEditor, order: 10 }),
    api.events.on('chatOpened', () => cancelEditing()),
    api.events.on('chatClosed', () => cancelEditing())
  ];

  function handleOutside(event) {
    if (state.index === null) return;
    if (event.target.closest?.('[data-message-edit], [data-message-delete]')) return;
    const article = event.target.closest?.('[data-message-index]');
    if (article && Number(article.dataset.messageIndex) === state.index) return;
    saveEditing();
  }

  document.addEventListener('pointerdown', handleOutside);

  return () => {
    document.removeEventListener('pointerdown', handleOutside);
    cancelEditing();
    for (const dispose of disposers) dispose();
  };
}
