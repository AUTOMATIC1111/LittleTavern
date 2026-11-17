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
    partDrafts: {},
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
    state.partDrafts = {};
    if (Array.isArray(message.extra?.parts)) {
      message.extra.parts.forEach((part, partIndex) => {
        if (part?.type === 'text') state.partDrafts[partIndex] = typeof part.text === 'string' ? part.text : '';
      });
    }
    state.reasoningDraft = reasoningOf(message);
    state.saving = false;
    savePromise = null;
    api.activity.begin('message-editing');
  }

  function cancelEditing() {
    const wasEditing = state.index !== null;
    state.index = null;
    state.draft = '';
    state.partDrafts = {};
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
    const originalParts = Array.isArray(message.extra?.parts) ? message.extra.parts : null;
    let updatedParts = null;
    let nextMes = message.mes || '';
    let textChanged = false;

    if (originalParts) {
      updatedParts = originalParts.map((part, partIndex) => {
        if (part?.type !== 'text') return part;
        const nextText = state.partDrafts[partIndex];
        const text = typeof nextText === 'string' ? nextText : (part.text || '');
        if (text !== (part.text || '')) textChanged = true;
        return { ...part, text };
      });
      if (textChanged) nextMes = updatedParts.filter(part => part.type === 'text').map(part => part.text || '').join('');
    } else {
      textChanged = state.draft !== (message.mes || '');
      nextMes = state.draft;
    }

    const reasoningChanged = state.reasoningDraft !== originalReasoning;
    if (!textChanged && !reasoningChanged) {
      cancelEditing();
      return true;
    }

    const updated = { ...message, mes: textChanged ? nextMes : (message.mes || '') };
    if (textChanged && Array.isArray(message.swipes) && typeof message.swipe_id === 'number' && typeof message.swipes[message.swipe_id] === 'string') {
      updated.swipes = [...message.swipes];
      updated.swipes[message.swipe_id] = nextMes;
    }

    const swipeInfo = () => {
      if (!Array.isArray(updated.swipe_info) || typeof updated.swipe_id !== 'number' || updated.swipe_id < 0) return null;
      const info = [...updated.swipe_info];
      while (info.length <= updated.swipe_id) info.push({});
      const current = info[updated.swipe_id] && typeof info[updated.swipe_id] === 'object' ? info[updated.swipe_id] : {};
      return { info, current };
    };

    if (reasoningChanged) {
      updated.extra = { ...(message.extra || {}), reasoning: state.reasoningDraft };
      const target = swipeInfo();
      if (target) {
        target.info[updated.swipe_id] = {
          ...target.current,
          extra: { ...(target.current.extra || {}), reasoning: state.reasoningDraft }
        };
        updated.swipe_info = target.info;
      }
    }

    if (textChanged && updatedParts) {
      updated.extra = { ...(updated.extra || message.extra || {}), parts: updatedParts };
      const target = swipeInfo();
      if (target) {
        target.info[updated.swipe_id] = {
          ...target.current,
          extra: { ...(target.current.extra || {}), parts: clone(updatedParts) }
        };
        updated.swipe_info = target.info;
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

  const MessageEditActions = {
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
      }
    }
  };

  const MessageDeleteAction = {
    props: ['message', 'index'],
    template: `
      <button v-if="!editing" type="button" class="message-action" title="Delete message" aria-label="Delete message" data-message-delete :disabled="busy" @click="remove">
        <span class="icon icon-trash" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      editing() {
        return isEditing(this.index);
      },
      busy() {
        return api.activity.busy.value && state.index === null;
      }
    },
    methods: {
      remove() {
        deleteMessage(this.index);
      }
    }
  };

  const MessageEditor = {
    props: ['message', 'index', 'part', 'partIndex'],
    template: `<textarea class="message-edit-input" :value="value" :disabled="saving" @input="onInput" aria-label="Edit message"></textarea>`,
    computed: {
      hasPart() {
        return Number.isInteger(this.partIndex) && this.part?.type === 'text';
      },
      value() {
        if (this.hasPart) return state.partDrafts[this.partIndex] ?? '';
        return state.draft;
      },
      saving() {
        return state.saving;
      }
    },
    mounted() {
      this.$nextTick(() => {
        if (this.shouldFocus()) this.$el.focus({ preventScroll: true });
        this.resize();
        if (this.shouldFocus()) restoreEditorScroll(this.$el);
      });
    },
    updated() {
      this.$nextTick(() => this.resize());
    },
    methods: {
      shouldFocus() {
        if (!this.hasPart) return true;
        const parts = this.message?.extra?.parts;
        if (!Array.isArray(parts)) return true;
        return parts.findIndex(part => part?.type === 'text') === this.partIndex;
      },
      onInput(event) {
        if (this.hasPart) state.partDrafts[this.partIndex] = event.target.value;
        else state.draft = event.target.value;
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
    api.ui.registerAnchor({ anchor: 'message.actions', id: 'message-editing.edit', component: MessageEditActions, order: 10 }),
    api.ui.registerAnchor({ anchor: 'message.actions', id: 'message-editing.delete', component: MessageDeleteAction, order: 11 }),
    api.ui.registerMessageBody({ id: 'message-editing.body', when: (message, index) => isEditing(index), component: MessageEditor, parts: true, order: 10 }),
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
