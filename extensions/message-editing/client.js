import { reactive } from 'vue';
import { validateToolPart } from './tool-validation.js';

function reasoningOf(message) {
  const extra = message?.extra;
  if (!extra) return '';
  if (typeof extra.reasoning === 'string') return extra.reasoning;
  if (typeof extra.reasoning_content === 'string') return extra.reasoning_content;
  const parts = Array.isArray(extra.parts) ? extra.parts : [];
  return parts
    .filter(part => part?.type === 'reasoning' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n\n');
}

export function withReasoningParts(parts, reasoning) {
  const value = String(reasoning ?? '');
  const next = [];
  let placed = false;
  for (const part of parts) {
    if (part?.type === 'reasoning') {
      if (!placed && value.trim()) {
        next.push({ ...part, text: value });
        placed = true;
      }
      continue;
    }
    next.push(part);
  }
  if (!placed && value.trim()) next.unshift({ type: 'reasoning', text: value });
  return next;
}

function clone(messages) {
  return JSON.parse(JSON.stringify(messages));
}

function storedParts(message) {
  return Array.isArray(message?.extra?.parts) ? message.extra.parts : [];
}

function textGroups(parts, deletedParts) {
  const groups = [];
  let current = null;
  let bridged = false;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part?.type === 'text') {
      if (current && bridged) {
        current.indices.push(index);
      } else {
        current = { start: index, indices: [index] };
        groups.push(current);
      }
      bridged = false;
      continue;
    }
    if (part?.type === 'tool' && (deletedParts[index] === true || part.inline === true)) {
      bridged = current !== null;
      continue;
    }
    current = null;
    bridged = false;
  }
  return groups;
}

function textGroupAt(parts, deletedParts, partIndex) {
  return textGroups(parts, deletedParts).find(group => group.indices.includes(partIndex)) || null;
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

export async function setup(api, extension) {
  const state = reactive({
    index: null,
    draft: '',
    partDrafts: {},
    toolDrafts: {},
    toolErrors: {},
    deletedParts: {},
    reasoningDraft: '',
    toolEditing: false,
    saving: false
  });

  const settings = await api.settings.createDraft({
    id: extension.id,
    defaults: { toolEditing: false },
    normalize: value => ({ toolEditing: value.toolEditing === true }),
    onApply(value) {
      state.toolEditing = value.toolEditing;
      if (!value.toolEditing) {
        state.toolDrafts = {};
        state.toolErrors = {};
        state.deletedParts = {};
      }
    }
  });
  state.toolEditing = settings.applied.toolEditing;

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

  function groupText(parts, group) {
    return group.indices
      .map(index => {
        const draft = state.partDrafts[index];
        if (typeof draft === 'string') return draft;
        const text = parts[index]?.text;
        return typeof text === 'string' ? text : '';
      })
      .join('');
  }

  function deleteToolPart(partIndex) {
    if (state.index === null) return;
    state.deletedParts = { ...state.deletedParts, [partIndex]: true };
    if (state.toolDrafts[partIndex]) {
      const drafts = { ...state.toolDrafts };
      delete drafts[partIndex];
      state.toolDrafts = drafts;
    }
    if (state.toolErrors[partIndex]) {
      const errors = { ...state.toolErrors };
      delete errors[partIndex];
      state.toolErrors = errors;
    }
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
    state.toolDrafts = {};
    state.toolErrors = {};
    state.deletedParts = {};
    if (Array.isArray(message.extra?.parts)) {
      message.extra.parts.forEach((part, partIndex) => {
        if (part?.type === 'text') state.partDrafts[partIndex] = typeof part.text === 'string' ? part.text : '';
        if (part?.type === 'tool' && state.toolEditing) {
          state.toolDrafts[partIndex] = {
            arguments: typeof part.arguments === 'string' ? part.arguments : '',
            result: typeof part.result === 'string' ? part.result : ''
          };
        }
      });
    }
    state.reasoningDraft = reasoningOf(message);
    state.saving = false;
    savePromise = null;
    api.activity.begin('message-editing', { slow: true });
  }

  function cancelEditing() {
    const wasEditing = state.index !== null;
    state.index = null;
    state.draft = '';
    state.partDrafts = {};
    state.toolDrafts = {};
    state.toolErrors = {};
    state.deletedParts = {};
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
    const tools = api.tools.list();
    let updatedParts = null;
    let nextMes = message.mes || '';
    let textChanged = false;
    let partsChanged = false;
    let toolInvalid = false;
    const toolErrors = {};

    if (originalParts) {
      const groups = textGroups(originalParts, state.deletedParts);
      const groupByPart = new Map();
      for (const group of groups) {
        for (const partIndex of group.indices) groupByPart.set(partIndex, group);
      }

      const nextParts = [];
      originalParts.forEach((part, partIndex) => {
        if (part?.type === 'text') {
          const group = groupByPart.get(partIndex) || { start: partIndex, indices: [partIndex] };
          if (group.start !== partIndex) return;
          if (group.indices.length > 1) {
            const text = groupText(originalParts, group);
            const originalText = group.indices.map(groupIndex => originalParts[groupIndex]?.text || '').join('');
            if (text !== originalText) textChanged = true;
            partsChanged = true;
            nextParts.push({ ...part, text });
            return;
          }
          const nextText = state.partDrafts[partIndex];
          const text = typeof nextText === 'string' ? nextText : (part.text || '');
          if (text !== (part.text || '')) {
            textChanged = true;
            partsChanged = true;
          }
          nextParts.push({ ...part, text });
          return;
        }

        if (part?.type === 'tool' && state.toolEditing) {
          if (state.deletedParts[partIndex] === true) {
            partsChanged = true;
            return;
          }
          const draft = state.toolDrafts[partIndex];
          if (!draft) {
            nextParts.push(part);
            return;
          }
          const nextArguments = typeof draft.arguments === 'string' ? draft.arguments : (part.arguments || '');
          const nextResult = typeof draft.result === 'string' ? draft.result : (part.result || '');
          const argumentsChanged = nextArguments !== (part.arguments || '');
          const resultChanged = nextResult !== (part.result || '');
          if (!argumentsChanged && !resultChanged) {
            nextParts.push(part);
            return;
          }

          const tool = tools.find(item => item.name === part.name);
          const validation = validateToolPart(tool, nextArguments, nextResult, {
            checkArguments: argumentsChanged,
            checkResult: resultChanged
          });
          if (validation.argumentsError || validation.resultError) {
            toolErrors[partIndex] = {
              arguments: validation.argumentsError,
              result: validation.resultError
            };
            toolInvalid = true;
            nextParts.push(part);
            return;
          }

          partsChanged = true;
          nextParts.push({
            ...part,
            arguments: nextArguments,
            result: nextResult,
            display: nextResult,
            error: ''
          });
          return;
        }

        nextParts.push(part);
      });
      const syncedParts = api.tools.syncInlineParts(nextParts);
      if (JSON.stringify(syncedParts) !== JSON.stringify(nextParts)) partsChanged = true;
      updatedParts = syncedParts;
      if (textChanged) nextMes = updatedParts.filter(part => part.type === 'text').map(part => part.text || '').join('');
    } else {
      textChanged = state.draft !== (message.mes || '');
      nextMes = state.draft;
    }

    state.toolErrors = toolErrors;
    if (toolInvalid) return false;

    const reasoningChanged = state.reasoningDraft !== originalReasoning;
    if (reasoningChanged && originalParts && originalParts.length > 0) {
      updatedParts = withReasoningParts(updatedParts || originalParts, state.reasoningDraft);
      if (!partsChanged && JSON.stringify(updatedParts) !== JSON.stringify(originalParts)) partsChanged = true;
    }
    if (!textChanged && !reasoningChanged && !partsChanged) {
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

    if (partsChanged && updatedParts) {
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
        <span class="icon icon-delete" aria-hidden="true"></span>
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
    template: `<textarea v-if="primary" class="message-edit-input" :value="value" :disabled="saving" @input="onInput" aria-label="Edit message"></textarea>`,
    computed: {
      hasPart() {
        return Number.isInteger(this.partIndex) && this.part?.type === 'text';
      },
      group() {
        if (!this.hasPart) return null;
        return textGroupAt(storedParts(this.message), state.deletedParts, this.partIndex);
      },
      primary() {
        if (!this.hasPart) return true;
        return !this.group || this.group.start === this.partIndex;
      },
      value() {
        if (!this.hasPart) return state.draft;
        if (this.group) return groupText(storedParts(this.message), this.group);
        return state.partDrafts[this.partIndex] ?? '';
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
        if (!this.hasPart) {
          state.draft = event.target.value;
          return;
        }
        if (this.group && this.group.indices.length > 1) {
          state.partDrafts[this.group.start] = event.target.value;
          for (const index of this.group.indices) {
            if (index !== this.group.start) state.partDrafts[index] = '';
          }
          return;
        }
        state.partDrafts[this.partIndex] = event.target.value;
      },
      resize() {
        if (!this.primary) return;
        sizeEditor(this.$el);
      }
    }
  };

  const ToolEditor = {
    props: ['message', 'index', 'part', 'partIndex'],
    template: `
      <div v-if="!deleted" class="message-tool-editor" :class="{ 'tool-error': part.error }">
        <div class="message-tool-editor-head">
          <span class="message-tool-name">{{ part.name }}</span>
          <span class="message-tool-call-id">{{ part.callId }}</span>
          <button type="button" class="icon-button is-sm is-danger tool-edit-delete" title="Delete tool call" aria-label="Delete tool call" data-tool-delete :disabled="saving" @click="remove">
            <span class="icon icon-delete" aria-hidden="true"></span>
          </button>
        </div>
        <label class="tool-edit-field">
          <span class="tool-edit-label">Request JSON</span>
          <textarea class="tool-edit-input tool-edit-json" :value="request" :disabled="saving" spellcheck="false" aria-label="Tool request JSON" @input="setRequest"></textarea>
          <span v-if="errors.arguments" class="tool-edit-error-row">
            <small class="tool-edit-error">{{ errors.arguments }}</small>
            <button type="button" class="tool-edit-undo" :disabled="saving" @click="undo">Undo</button>
          </span>
        </label>
        <label class="tool-edit-field">
          <span class="tool-edit-label">Result</span>
          <textarea class="tool-edit-input tool-edit-result" :value="result" :disabled="saving" aria-label="Tool result" @input="setResult"></textarea>
          <span v-if="errors.result" class="tool-edit-error-row">
            <small class="tool-edit-error">{{ errors.result }}</small>
            <button type="button" class="tool-edit-undo" :disabled="saving" @click="undo">Undo</button>
          </span>
        </label>
        <small v-if="part.error" class="tool-edit-error">Original error: {{ part.error }}</small>
      </div>
    `,
    computed: {
      deleted() {
        return state.deletedParts[this.partIndex] === true;
      },
      draft() {
        const current = state.toolDrafts[this.partIndex];
        if (current) return current;
        return {
          arguments: typeof this.part?.arguments === 'string' ? this.part.arguments : '',
          result: typeof this.part?.result === 'string' ? this.part.result : ''
        };
      },
      request() {
        return this.draft.arguments || '';
      },
      result() {
        return this.draft.result || '';
      },
      errors() {
        return state.toolErrors[this.partIndex] || {};
      },
      saving() {
        return state.saving;
      }
    },
    mounted() {
      this.$nextTick(() => this.resize());
    },
    updated() {
      this.$nextTick(() => this.resize());
    },
    methods: {
      setRequest(event) {
        this.updateDraft('arguments', event.target.value);
      },
      setResult(event) {
        this.updateDraft('result', event.target.value);
      },
      updateDraft(key, value) {
        const current = state.toolDrafts[this.partIndex] || {
          arguments: typeof this.part?.arguments === 'string' ? this.part.arguments : '',
          result: typeof this.part?.result === 'string' ? this.part.result : ''
        };
        state.toolDrafts[this.partIndex] = { ...current, [key]: value };
        if (state.toolErrors[this.partIndex]) {
          const next = { ...state.toolErrors };
          delete next[this.partIndex];
          state.toolErrors = next;
        }
      },
      undo() {
        const drafts = { ...state.toolDrafts };
        delete drafts[this.partIndex];
        state.toolDrafts = drafts;
        if (state.toolErrors[this.partIndex]) {
          const errors = { ...state.toolErrors };
          delete errors[this.partIndex];
          state.toolErrors = errors;
        }
      },
      remove() {
        deleteToolPart(this.partIndex);
      },
      resize() {
        if (this.deleted) return;
        this.$el.querySelectorAll('textarea').forEach(sizeEditor);
      }
    }
  };

  const MessageEditingSettings = {
    template: `
      <div class="message-editing-settings">
        <label class="option-card settings-option" :class="{ 'changed-field': changed }">
          <input type="checkbox" :checked="toolEditing" aria-label="Edit tool calls" @change="setToolEditing">
          <span class="settings-option-text">
            <span class="settings-option-title">Edit tool calls and results</span>
            <span class="settings-option-description">Show request JSON and result text fields for tool calls while editing a message. Invalid changes are rejected.</span>
          </span>
        </label>
      </div>
    `,
    computed: {
      toolEditing() {
        return settings.draft.toolEditing;
      },
      changed() {
        return settings.changed('toolEditing');
      }
    },
    methods: {
      setToolEditing(event) {
        settings.draft.toolEditing = event.target.checked === true;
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
    api.ui.registerActionButton({ id: 'message-editing.edit', component: MessageEditActions, scope: 'message', menu: false, label: 'Edit', icon: 'icon-edit', order: 10 }),
    api.ui.registerActionButton({ id: 'message-editing.delete', component: MessageDeleteAction, scope: 'message', menu: false, label: 'Delete', icon: 'icon-delete', order: 11 }),
    api.ui.registerMessageBody({ id: 'message-editing.body', when: (message, index) => isEditing(index), component: MessageEditor, parts: true, order: 10 }),
    api.ui.registerToolBody({
      id: 'message-editing.tool',
      when: (message, index, part) => isEditing(index) && state.toolEditing && part?.type === 'tool' && part?.inline !== true,
      component: ToolEditor,
      order: 10
    }),
    api.ui.registerReasoningBody({ id: 'message-editing.reasoning', when: (message, index) => isEditing(index), component: ReasoningEditor, order: 10 }),
    api.ui.registerSettingsPanel({ extension, component: MessageEditingSettings, category: 'chat', order: 15 }),
    settings.dispose,
    api.events.on('chatOpened', () => cancelEditing()),
    api.events.on('chatClosed', () => cancelEditing())
  ];

  function handleOutside(event) {
    if (state.index === null) return;
    if (event.target.closest?.('[data-message-edit], [data-message-delete], [data-tool-delete]')) return;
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
