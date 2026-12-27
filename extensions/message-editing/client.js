import { reactive } from 'vue';
import { validateToolPart } from './tool-validation.js';
import {
  applyEmotionLabel,
  emotionFromText,
  emotionStateEntries,
  resolveEmotionLabels
} from '@tavern/emotion-config';
import { applyMessageBlockEdit, applySwipeReasoningEdit, pruneSwipeImages } from '@tavern/message-edit';
import { createSwipe } from '@tavern/message-schema';
import {
  activeSwipeOf,
  isCanonicalMessage,
  messageIsAssistant,
  messageRawText,
  messageReasoningText,
  messageRenderParts,
  projectMessageEditorBlocks
} from '@tavern/message-view';

function toolKey(part, partIndex) {
  if (Number.isInteger(part?.roundIndex) && typeof part?.callId === 'string' && part.callId) {
    return `${part.roundIndex}:${part.callId}`;
  }
  return partIndex;
}

const editorMeasurements = new WeakMap();

function measureEditorHeight(element, width) {
  // Measure in a hidden clone: collapsing the live auto-height textarea shrinks the scroller for one layout pass and Chrome clamps scrollTop.
  const clone = element.cloneNode(false);
  clone.value = element.value;
  clone.removeAttribute('id');
  clone.setAttribute('aria-hidden', 'true');
  clone.tabIndex = -1;
  clone.readOnly = true;
  clone.style.position = 'fixed';
  clone.style.left = '-10000px';
  clone.style.top = '0';
  clone.style.width = `${width}px`;
  clone.style.height = 'auto';
  clone.style.visibility = 'hidden';
  clone.style.pointerEvents = 'none';
  element.parentNode.appendChild(clone);
  const height = clone.scrollHeight;
  clone.remove();
  return height;
}

function editorStyleKey(element) {
  const style = getComputedStyle(element);
  return `${style.font}|${style.lineHeight}|${style.letterSpacing}|${style.whiteSpace}|${style.overflowWrap}|${style.wordBreak}|${style.padding}`;
}

export function sizeEditor(element) {
  if (!element || !element.parentNode || typeof element.cloneNode !== 'function' || typeof getComputedStyle !== 'function') return;
  const width = element.getBoundingClientRect().width;
  const styleKey = editorStyleKey(element);
  const cached = editorMeasurements.get(element);
  if (cached && cached.value === element.value && cached.width === width && cached.styleKey === styleKey) return;
  const height = measureEditorHeight(element, width);
  editorMeasurements.set(element, { value: element.value, width, styleKey });
  const nextHeight = `${height}px`;
  if (element.style.height !== nextHeight) element.style.height = nextHeight;
}

export async function setup(api, extension) {
  const state = reactive({
    index: null,
    // Per-index map: predicates read state.editing[index], so opening one editor re-renders only the affected messages.
    editing: {},
    toolDrafts: {},
    toolErrors: {},
    deletedParts: {},
    reasoningDraft: '',
    originalReasoning: '',
    blocks: [],
    blockDrafts: {},
    partBlocks: {},
    primaryPartIndex: -1,
    showEmotion: false,
    emotionOptions: [],
    emotionDraft: '',
    originalEmotion: '',
    targetSpeakerId: '',
    targetSpeakerName: '',
    toolEditing: false,
    saving: false
  });

  const settings = await api.settings.define({
    id: extension.id,
    defaults: { toolEditing: false },
    normalize: value => ({ toolEditing: value.toolEditing === true }),
    fields: [
      {
        path: 'toolEditing',
        label: 'Edit tool calls and results',
        type: 'boolean',
        description: 'Show request JSON and result text fields for tool calls while editing a message. Invalid changes are rejected.'
      }
    ],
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
  let emotionOptionsSequence = 0;

  function isEditing(index) {
    return state.editing[index] === true;
  }

  function deleteToolPart(key) {
    if (state.index === null) return;
    state.deletedParts = { ...state.deletedParts, [key]: true };
    if (state.toolDrafts[key]) {
      const drafts = { ...state.toolDrafts };
      delete drafts[key];
      state.toolDrafts = drafts;
    }
    if (state.toolErrors[key]) {
      const errors = { ...state.toolErrors };
      delete errors[key];
      state.toolErrors = errors;
    }
  }

  function beginEditing(index) {
    if (state.index !== null || api.activity.isBusy()) return;
    const messages = api.messages.get();
    const message = messages[index];
    if (!message) return;
    api.chat.anchorMessage?.(index);
    if (!isCanonicalMessage(message)) return;
    state.index = index;
    state.editing[index] = true;
    emotionOptionsSequence += 1;
    const optionsSequence = emotionOptionsSequence;
    state.toolDrafts = {};
    state.toolErrors = {};
    state.deletedParts = {};
    state.blocks = [];
    state.blockDrafts = {};
    state.partBlocks = {};
    state.primaryPartIndex = -1;
    state.showEmotion = false;
    state.emotionOptions = [];
    state.emotionDraft = '';
    state.originalEmotion = '';
    state.targetSpeakerId = '';
    state.targetSpeakerName = '';
    const blocks = projectMessageEditorBlocks(message, {
      inlineTools: messageIsAssistant(message)
        ? api.tools.list().filter(tool => tool.inline === true)
        : []
    });
    state.blocks = blocks.map(block => ({
      key: String(block.roundIndex),
      roundIndex: block.roundIndex,
      text: block.text
    }));
    const drafts = {};
    for (const block of state.blocks) drafts[block.key] = block.text;
    state.blockDrafts = drafts;
    const parts = messageRenderParts(message) || [];
    const partBlocks = {};
    const seenBlocks = new Set();
    parts.forEach((part, partIndex) => {
      if (part?.type !== 'text' || !Number.isInteger(part.roundIndex)) return;
      const key = String(part.roundIndex);
      if (seenBlocks.has(key)) return;
      seenBlocks.add(key);
      partBlocks[partIndex] = key;
    });
    state.partBlocks = partBlocks;
    const primaryPartIndex = Object.keys(partBlocks)
      .map(Number)
      .sort((left, right) => left - right)[0];
    state.primaryPartIndex = Number.isInteger(primaryPartIndex) ? primaryPartIndex : -1;
    const swipe = activeSwipeOf(message);
    const emotions = emotionStateEntries(swipe?.extensions);
    const speaker = swipe?.speaker && typeof swipe.speaker === 'object' ? swipe.speaker : {};
    const fallbackEmotion = emotions[emotions.length - 1] || null;
    const targetEmotion = emotions.find(item => item?.id && item.id === speaker.id) || fallbackEmotion;
    state.targetSpeakerId = speaker.id || targetEmotion?.id || '';
    state.targetSpeakerName = speaker.name || targetEmotion?.name || message.name || '';
    const tagEmotion = emotionFromText(messageRawText(message));
    state.showEmotion = messageIsAssistant(message) && (emotions.length > 0 || Boolean(tagEmotion));
    state.emotionDraft = targetEmotion?.label || tagEmotion;
    state.originalEmotion = state.emotionDraft;
    if (state.showEmotion) {
      state.emotionOptions = state.emotionDraft ? [state.emotionDraft] : [];
      const characterId = state.targetSpeakerId || api.chat.get()?.characterId || '';
      resolveEmotionLabels(characterId).then(labels => {
        if (optionsSequence !== emotionOptionsSequence || state.index !== index) return;
        const options = new Set(labels);
        if (state.emotionDraft) options.add(state.emotionDraft);
        state.emotionOptions = [...options].sort((left, right) => left.localeCompare(right));
      }).catch(() => {});
    }
    state.reasoningDraft = messageReasoningText(message);
    state.originalReasoning = state.reasoningDraft;
    state.saving = false;
    savePromise = null;
    api.activity.begin('message-editing', { slow: true });
  }

  function cancelEditing() {
    const wasEditing = state.index !== null;
    emotionOptionsSequence += 1;
    if (state.index !== null) delete state.editing[state.index];
    state.index = null;
    state.toolDrafts = {};
    state.toolErrors = {};
    state.deletedParts = {};
    state.reasoningDraft = '';
    state.originalReasoning = '';
    state.blocks = [];
    state.blockDrafts = {};
    state.partBlocks = {};
    state.primaryPartIndex = -1;
    state.showEmotion = false;
    state.emotionOptions = [];
    state.emotionDraft = '';
    state.originalEmotion = '';
    state.targetSpeakerId = '';
    state.targetSpeakerName = '';
    state.saving = false;
    if (wasEditing) {
      api.chat.anchorMessage?.(null);
      api.activity.end('message-editing');
    }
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
    const message = api.messages.get()[index];
    if (!message) {
      cancelEditing();
      return true;
    }
    const tools = api.tools.list();
    const inlineTools = messageIsAssistant(message) ? tools.filter(tool => tool.inline === true) : [];
    let updated = message;
    let changed = false;
    const removedImageIds = new Set();
    for (const block of state.blocks) {
      const draft = state.blockDrafts[block.key];
      if (typeof draft !== 'string') continue;
      const textChanged = draft !== block.text;
      if (!textChanged && (inlineTools.length === 0 || !draft.includes('<'))) continue;
      const result = applyMessageBlockEdit(updated, {
        roundIndex: block.roundIndex,
        text: draft,
        tools: inlineTools
      });
      const materialized = (result.materializedExecutionIds || []).length > 0;
      if (!textChanged && !materialized) continue;
      updated = result.message;
      for (const imageId of result.removedImageIds || []) removedImageIds.add(imageId);
      changed = true;
    }
    const toolErrors = {};
    let toolInvalid = false;
    const active = activeSwipeOf(updated);
    if (!active) return false;
    let touchedSwipe = false;
    let swipe = {
      ...active,
      rounds: (Array.isArray(active.rounds) ? active.rounds : []).map(round => ({ ...round }))
    };
    const rounds = swipe.rounds;
    rounds.forEach((round, roundIndex) => {
      if (!Array.isArray(round.tools)) return;
      const nextTools = [];
      for (const tool of round.tools) {
        const key = `${roundIndex}:${tool.callId}`;
        if (state.deletedParts[key] === true) {
          for (const id of Array.isArray(tool.imageIds) ? tool.imageIds : []) removedImageIds.add(id);
          touchedSwipe = true;
          changed = true;
          continue;
        }
        const draft = state.toolDrafts[key];
        if (!draft) {
          nextTools.push(tool);
          continue;
        }
        const nextArguments = typeof draft.arguments === 'string' ? draft.arguments : (tool.arguments || '');
        const nextResult = typeof draft.result === 'string' ? draft.result : (tool.result || '');
        const argumentsChanged = nextArguments !== (tool.arguments || '');
        const resultChanged = nextResult !== (tool.result || '');
        if (!argumentsChanged && !resultChanged) {
          nextTools.push(tool);
          continue;
        }
        const toolDefinition = tools.find(item => item.name === tool.name);
        const validation = validateToolPart(toolDefinition, nextArguments, nextResult, {
          checkArguments: argumentsChanged,
          checkResult: resultChanged
        });
        if (validation.argumentsError || validation.resultError) {
          toolErrors[key] = {
            arguments: validation.argumentsError,
            result: validation.resultError
          };
          toolInvalid = true;
          nextTools.push(tool);
          continue;
        }
        changed = true;
        touchedSwipe = true;
        const nextTool = {
          ...tool,
          arguments: nextArguments,
          result: nextResult,
          display: nextResult
        };
        delete nextTool.error;
        nextTools.push(nextTool);
      }
      if (nextTools.length !== round.tools.length) {
        if (nextTools.length > 0) round.tools = nextTools;
        else delete round.tools;
        changed = true;
        touchedSwipe = true;
      } else if (nextTools.some((tool, index) => tool !== round.tools[index])) {
        round.tools = nextTools;
      }
    });
    state.toolErrors = toolErrors;
    if (toolInvalid) return false;

    if (state.reasoningDraft !== state.originalReasoning) {
      const reasoningResult = applySwipeReasoningEdit(swipe, state.reasoningDraft);
      if (reasoningResult.changed) {
        swipe = reasoningResult.swipe;
        touchedSwipe = true;
        changed = true;
      }
    }

    const emotionChanged = state.emotionDraft !== state.originalEmotion;
    if (emotionChanged) {
      changed = true;
      touchedSwipe = true;
      const extensions = applyEmotionLabel(swipe.extensions, {
        label: state.emotionDraft,
        speakerId: state.targetSpeakerId,
        speakerName: state.targetSpeakerName
      });
      if (Object.keys(extensions).length > 0) swipe.extensions = extensions;
      else delete swipe.extensions;
    }

    if (!changed) {
      cancelEditing();
      return true;
    }

    const pruned = pruneSwipeImages(swipe, removedImageIds);
    if (pruned.swipe !== swipe) {
      swipe = pruned.swipe;
      touchedSwipe = true;
    }

    let nextMessage;
    try {
      if (!touchedSwipe) {
        nextMessage = updated;
      } else {
        const nextSwipe = createSwipe(swipe);
        nextMessage = {
          ...updated,
          swipes: updated.swipes.map(item => (item.id === swipe.id ? nextSwipe : item))
        };
      }
    } catch (error) {
      api.ui.notify(error.message);
      return false;
    }
    state.saving = true;
    try {
      // Update, not replace: replace clones every message and makes the virtualizer drop every measured height.
      await api.messages.update(index, nextMessage, { source: 'edit', scroll: false });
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
      if (state.index !== null) cancelEditing();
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
        return startEditing(this.index);
      },
      save() {
        return saveEditing();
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
    template: `
      <div v-if="blocksForPart.length" class="message-edit-blocks">
        <textarea
          v-for="block in blocksForPart"
          :key="block.key"
          class="message-edit-input"
          rows="1"
          :value="draftForBlock(block)"
          :disabled="saving"
          @input="onBlockInput(block, $event)"
          aria-label="Edit message"
        ></textarea>
        <div v-if="primary && showEmotion" class="message-edit-field message-edit-emotion-field">
          <label class="message-edit-field-label" :for="'message-edit-emotion-' + index">Emotion</label>
          <select
            :id="'message-edit-emotion-' + index"
            class="message-edit-emotion"
            :value="emotionDraft"
            :disabled="saving"
            @change="onEmotionChange"
            aria-label="Edit emotion"
          >
            <option value="">None</option>
            <option v-for="label in emotionOptions" :key="label" :value="label">{{ label }}</option>
          </select>
        </div>
      </div>
    `,
    computed: {
      blocks() {
        return state.blocks;
      },
      blocksForPart() {
        const blocks = state.blocks;
        if (!Number.isInteger(this.partIndex)) return blocks;
        const key = state.partBlocks[this.partIndex];
        if (!key) return [];
        return blocks.filter(block => block.key === key);
      },
      primary() {
        if (!Number.isInteger(this.partIndex)) return true;
        return this.partIndex === state.primaryPartIndex;
      },
      showEmotion() {
        return state.showEmotion;
      },
      emotionOptions() {
        return state.emotionOptions;
      },
      emotionDraft() {
        return state.emotionDraft;
      },
      saving() {
        return state.saving;
      }
    },
    mounted() {
      this.$nextTick(() => {
        this.resize();
        if (this.primary) this.$el?.querySelector?.('textarea')?.focus?.({ preventScroll: true });
      });
    },
    updated() {
      this.$nextTick(() => this.resize());
    },
    methods: {
      draftForBlock(block) {
        const value = state.blockDrafts[block.key];
        return typeof value === 'string' ? value : block.text;
      },
      onBlockInput(block, event) {
        state.blockDrafts[block.key] = event.target.value;
      },
      onEmotionChange(event) {
        state.emotionDraft = event.target.value;
      },
      resize() {
        this.$el?.querySelectorAll?.('textarea').forEach(sizeEditor);
      }
    }
  };


  const ToolEditor = {
    props: ['message', 'index', 'part', 'partIndex'],
    template: `
      <div v-if="!deleted" class="message-tool-editor" :class="{ 'tool-error': part.error }">
        <div class="message-tool-editor-head">
          <span class="message-tool-name">{{ part.name }}</span>
          <icon-button
            icon="icon-delete"
            label="Delete tool call"
            class="is-sm is-danger tool-edit-delete"
            data-tool-delete
            :disabled="saving"
            @click="remove"
          ></icon-button>
        </div>
        <div class="tool-edit-zone" :class="{ 'has-error': errors.arguments }">
          <span class="tool-edit-tag" aria-hidden="true">REQ</span>
          <textarea rows="1" class="tool-edit-input tool-edit-json" :value="request" :disabled="saving" spellcheck="false" aria-label="Tool request JSON" @input="setRequest"></textarea>
          <span v-if="errors.arguments" class="tool-edit-error-row">
            <small class="tool-edit-error">{{ errors.arguments }}</small>
            <button type="button" class="tool-edit-undo" :disabled="saving" @click="undo">Undo</button>
          </span>
        </div>
        <div class="tool-edit-zone" :class="{ 'has-error': errors.result }">
          <span class="tool-edit-tag" aria-hidden="true">RES</span>
          <textarea rows="1" class="tool-edit-input tool-edit-result" :value="result" :disabled="saving" aria-label="Tool result" @input="setResult"></textarea>
          <span v-if="errors.result" class="tool-edit-error-row">
            <small class="tool-edit-error">{{ errors.result }}</small>
            <button type="button" class="tool-edit-undo" :disabled="saving" @click="undo">Undo</button>
          </span>
          <small v-if="part.error" class="tool-edit-error tool-edit-original-error">Original error: {{ part.error }}</small>
        </div>
      </div>
    `,
    computed: {
      deleted() {
        return state.deletedParts[toolKey(this.part, this.partIndex)] === true;
      },
      draft() {
        const key = toolKey(this.part, this.partIndex);
        const current = state.toolDrafts[key];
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
        return state.toolErrors[toolKey(this.part, this.partIndex)] || {};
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
        const storageKey = toolKey(this.part, this.partIndex);
        const current = state.toolDrafts[storageKey] || {
          arguments: typeof this.part?.arguments === 'string' ? this.part.arguments : '',
          result: typeof this.part?.result === 'string' ? this.part.result : ''
        };
        state.toolDrafts[storageKey] = { ...current, [key]: value };
        if (state.toolErrors[storageKey]) {
          const next = { ...state.toolErrors };
          delete next[storageKey];
          state.toolErrors = next;
        }
      },
      undo() {
        const storageKey = toolKey(this.part, this.partIndex);
        const drafts = { ...state.toolDrafts };
        delete drafts[storageKey];
        state.toolDrafts = drafts;
        if (state.toolErrors[storageKey]) {
          const errors = { ...state.toolErrors };
          delete errors[storageKey];
          state.toolErrors = errors;
        }
      },
      remove() {
        deleteToolPart(toolKey(this.part, this.partIndex));
      },
      resize() {
        if (this.deleted) return;
        this.$el.querySelectorAll('textarea').forEach(sizeEditor);
      }
    }
  };

  const ReasoningEditor = {
    props: ['message', 'index'],
    template: `<textarea class="reasoning-edit-input" rows="1" :value="draft" :disabled="saving" @input="onInput" aria-label="Edit reasoning"></textarea>`,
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
    api.shortcuts.register('message-editing.edit-last', {
      run: () => {
        const messages = api.messages.get();
        const index = messages.length - 1;
        api.chat.scrollToMessage?.(index);
        return startEditing(index);
      },
      when: () => {
        const chat = api.chat.get();
        return Boolean(chat) && !chat.archived
          && api.messages.get().length > 0
          && !state.saving;
      }
    }),
    api.ui.registerActionButton({ id: 'message-editing.edit', component: MessageEditActions, scope: 'message', menu: false, label: 'Edit', description: 'Opens the message editor to change text, reasoning, and tool calls.', icon: 'icon-edit', order: 80 }),
    api.ui.registerActionButton({ id: 'message-editing.delete', component: MessageDeleteAction, scope: 'message', menu: false, label: 'Delete', description: 'Deletes this message from the chat.', icon: 'icon-delete', order: 90 }),
    api.ui.registerMessageBody({ id: 'message-editing.body', when: (message, index) => isEditing(index), component: MessageEditor, parts: true, order: 10 }),
    api.ui.registerToolBody({
      id: 'message-editing.tool',
      when: (message, index, part) => isEditing(index) && state.toolEditing && part?.type === 'tool' && part?.inline !== true,
      component: ToolEditor,
      order: 10
    }),
    api.ui.registerReasoningBody({ id: 'message-editing.reasoning', when: (message, index) => isEditing(index), component: ReasoningEditor, order: 10 }),
    api.ui.registerSettingsPanel({ extension, settings, category: 'chat', order: 15 }),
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
