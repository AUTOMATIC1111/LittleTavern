import { reactive } from 'vue';
import { parseInlineSuggestions, parseStandaloneSuggestions, stripSuggestions } from './suggestions.js';

const INSTRUCTIONS_PROMPT_ID = 'autosuggest.instructions';
const DIRECTIONS_PROMPT_ID = 'autosuggest.directions';
const IMPERSONATE_PROMPT_ID = 'autosuggest.impersonate';
const NUDGE_BLOCK_ID = 'autosuggest.nudge';

const DEFAULT_INSTRUCTIONS = `Suggestions are short optional directions the user might take next, shown as pills under your reply. They let the user steer the scene without writing a full message.

When you write suggestions, put them at the end of your reply in a block exactly like this:

<suggestions>
- tell him to shut up
- search for the hidden entrance
- pack your things and leave
</suggestions>

Keep each suggestion short, concrete, and in the user's voice, as an imperative direction such as an action, a question, a provocation, or a retreat. Base them on the current scene and the character's most recent actions. Do not number them, explain them, or mention this instruction.`;

const DEFAULT_NUDGE = 'After your reply, append a <suggestions> block with {{getopt::autosuggest.count}} short optional directions the user might take.';

const PREVIOUS_NUDGE = 'After each regular reply, append a <suggestions> block with {{getopt::autosuggest.count}} short optional directions the user might take.';

const DEFAULT_DIRECTIONS = 'Write only the suggestions for the last message now. Do not continue the roleplay. Output only the suggestion lines, one per line, without the <suggestions> tag.';

const DEFAULT_IMPERSONATE = `Write the next message as the user, following the direction below. This is not a character reply. Do not write as the character, do not continue the scene as the character, and ignore character instructions, post-history notes, and stat updates from the context. Output only the user's message text, in the user's voice and style, without role labels, speaker names, or commentary.`;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isCharacterMessage(message) {
  return Boolean(message) && message.is_user !== true && message.is_system !== true
    && typeof message.mes === 'string';
}

function suggestionList(value) {
  if (!Array.isArray(value)) return [];
  const suggestions = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (text) suggestions.push(text);
  }
  return suggestions;
}

function lastCharacterIndex(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && message.is_user !== true && message.is_system !== true) return index;
  }
  return -1;
}

function cleanParts(parts) {
  if (!Array.isArray(parts)) return parts;
  return parts.map(part => {
    if (!part || part.type !== 'text' || typeof part.text !== 'string') return part;
    return { ...part, text: stripSuggestions(part.text) };
  });
}

function withSuggestions(extra, suggestions, cleanText) {
  const next = isPlainObject(extra) ? { ...extra } : {};
  if (cleanText && Array.isArray(next.parts)) next.parts = cleanParts(next.parts);
  if (suggestions.length > 0) next.autosuggest = suggestions.slice();
  else delete next.autosuggest;
  return next;
}

function applySuggestions(message, suggestions, cleanText) {
  const swipeId = Number.isInteger(message.swipe_id) && message.swipe_id >= 0 ? message.swipe_id : 0;
  if (cleanText !== null) {
    message.mes = cleanText;
    if (Array.isArray(message.swipes) && message.swipes.length > swipeId) {
      message.swipes[swipeId] = cleanText;
    }
  }
  message.extra = withSuggestions(message.extra, suggestions, cleanText !== null);
  const info = Array.isArray(message.swipe_info) ? message.swipe_info.slice() : [];
  while (info.length <= swipeId) info.push({ extra: {} });
  const entry = isPlainObject(info[swipeId]) ? { ...info[swipeId] } : { extra: {} };
  entry.extra = withSuggestions(entry.extra, suggestions, cleanText !== null);
  info[swipeId] = entry;
  message.swipe_info = info;
}

export async function setup(api, extension) {
  const state = reactive({
    running: false,
    streaming: false,
    streamingIndex: null,
    streamingSuggestions: [],
    streamText: '',
    pending: false,
    pendingIndex: null,
    generated: false,
    lastMessageIndex: -1,
    lastCharacterMessageIndex: -1
  });

  let controller = null;
  let directionPanel = null;
  let directionReady = false;

  const settingsDraft = await api.settings.createDraft({
    id: extension.id,
    defaults: { autoRequest: true, clickAction: 'none', showSeparateReasoning: false, count: 4 },
    normalize: value => {
      const count = Number.parseInt(String(value.count ?? ''), 10);
      return {
        autoRequest: value.autoRequest !== false,
        clickAction: value.clickAction === 'compose' || value.clickAction === 'composeSend' || value.clickAction === 'impersonate'
          ? value.clickAction
          : 'none',
        showSeparateReasoning: value.showSeparateReasoning === true,
        count: Number.isFinite(count) ? Math.min(10, Math.max(1, count)) : 4
      };
    }
  });

  function clearStreaming() {
    state.streaming = false;
    state.streamingIndex = null;
    state.streamingSuggestions = [];
    state.streamText = '';
  }

  function endGeneration() {
    state.pending = false;
    state.pendingIndex = null;
    state.generated = false;
    clearStreaming();
  }

  function updateStreaming(index, suggestions) {
    state.streamingIndex = index;
    state.streamingSuggestions = suggestions;
  }

  function rememberMessages(messages) {
    const list = Array.isArray(messages) ? messages : [];
    state.lastMessageIndex = list.length - 1;
    state.lastCharacterMessageIndex = lastCharacterIndex(list);
  }

  async function saveSuggestions(index, suggestions, cleanedText) {
    api.activity.begin('autosuggest');
    try {
      const messages = api.messages.get();
      const message = messages[index];
      if (!isCharacterMessage(message)) return;
      applySuggestions(message, suggestions, cleanedText);
      await api.messages.replace(messages, { source: 'autosuggest' });
    } finally {
      api.activity.end('autosuggest');
    }
  }

  async function requestSuggestions(index) {
    if (state.running || api.activity.isBusy() || api.chat.blocker()) return false;
    const messages = api.messages.get();
    const message = messages[index];
    if (!api.chat.get() || !isCharacterMessage(message)) return false;

    const prompt = api.context.prompt(DIRECTIONS_PROMPT_ID);
    const instruction = String(prompt.text ?? '').trim();

    state.running = true;
    state.streaming = true;
    state.streamingIndex = index;
    state.streamingSuggestions = [];
    state.streamText = '';

    const generationController = new AbortController();
    controller = generationController;
    const removeCancel = api.activity.registerCancel(() => generationController.abort());
    api.activity.begin('autosuggest');
    const showReasoning = settingsDraft.applied.showSeparateReasoning === true;
    const reasoning = showReasoning
      ? api.ui.reasoning.start({
        title: 'Suggestions',
        mode: api.ui.getUiSettings().reasoningMode || 'streaming'
      })
      : null;
    if (!reasoning) api.ui.reasoning.cancel();

    let output = '';
    let streamError = '';
    let sawText = false;
    let sawToolCall = false;
    let aborted = false;
    try {
      const context = await api.context.forMessage(index, {
        includeTarget: true,
        skipStored: true,
        mode: 'autosuggest',
        appendPrompt: instruction,
        appendRole: prompt.role,
        appendCategory: 'autosuggest'
      });
      await api.generate.stream(context.messages, {
        signal: generationController.signal,
        tools: context.tools,
        toolChoice: 'none',
        onEvent(event) {
          if (event.type === 'reasoning' && typeof event.text === 'string') {
            reasoning?.append(event.text);
          } else if (event.type === 'delta' && typeof event.text === 'string') {
            if (!sawText) {
              sawText = true;
              reasoning?.textStarted();
            }
            output += event.text;
            updateStreaming(index, parseStandaloneSuggestions(output));
          } else if (event.type === 'tool_call') {
            sawToolCall = true;
          } else if (event.type === 'error') {
            streamError = typeof event.error === 'string' ? event.error : 'Generation failed';
            generationController.abort();
          }
        }
      });
    } catch (error) {
      if (error?.name === 'AbortError') {
        if (!streamError) aborted = true;
      } else if (!streamError) {
        streamError = error.message;
      }
    } finally {
      removeCancel();
      api.activity.end('autosuggest');
      controller = null;
      state.running = false;
      clearStreaming();
      reasoning?.finish();
      if (sawToolCall && !output.trim() && !streamError) {
        streamError = 'The provider attempted a tool call while writing suggestions.';
      }
    }
    const suggestions = parseStandaloneSuggestions(output);
    if (aborted) return true;
    if (streamError) {
      api.ui.notify(streamError);
      return true;
    }
    if (suggestions.length === 0) {
      api.ui.notify('No suggestions were returned.');
      return true;
    }
    try {
      await saveSuggestions(index, suggestions, null);
    } catch (error) {
      api.ui.notify(error.message);
    }
    return true;
  }

  async function writeDirectionReply(suggestion, index) {
    if (state.running || api.activity.isBusy() || api.chat.blocker()) return false;
    const messages = api.messages.get();
    const message = messages[index];
    if (!api.chat.get() || !isCharacterMessage(message)) return false;

    const prompt = api.context.prompt(IMPERSONATE_PROMPT_ID);
    const instruction = [String(prompt.text ?? '').trim(), `Direction:\n${suggestion}`].filter(Boolean).join('\n\n');
    const previousDraft = api.ui.getComposerDraft();

    state.running = true;
    directionReady = false;
    api.ui.setComposerDraft('');

    const generationController = new AbortController();
    controller = generationController;
    const removeCancel = api.activity.registerCancel(() => generationController.abort());
    api.activity.begin('autosuggest');
    const reasoning = api.ui.reasoning.start({
      title: 'Direction',
      mode: api.ui.getUiSettings().reasoningMode || 'streaming'
    });
    directionPanel = reasoning;

    let output = '';
    let streamError = '';
    let sawText = false;
    let sawToolCall = false;
    let aborted = false;
    try {
      const context = await api.context.forMessage(index, {
        includeTarget: true,
        skipStored: true,
        skipPostHistory: true,
        mode: 'impersonate',
        appendPrompt: instruction,
        appendRole: prompt.role,
        appendCategory: 'autosuggest'
      });
      await api.generate.stream(context.messages, {
        signal: generationController.signal,
        tools: context.tools,
        toolChoice: 'none',
        onEvent(event) {
          if (event.type === 'reasoning' && typeof event.text === 'string') {
            reasoning.append(event.text);
          } else if (event.type === 'delta' && typeof event.text === 'string') {
            if (!sawText) {
              sawText = true;
              reasoning.textStarted();
            }
            output += event.text;
            api.ui.setComposerDraft(output);
          } else if (event.type === 'tool_call') {
            sawToolCall = true;
          } else if (event.type === 'error') {
            streamError = typeof event.error === 'string' ? event.error : 'Generation failed';
            generationController.abort();
          }
        }
      });
    } catch (error) {
      if (error?.name === 'AbortError') {
        if (!streamError) aborted = true;
      } else if (!streamError) {
        streamError = error.message;
      }
    } finally {
      removeCancel();
      api.activity.end('autosuggest');
      controller = null;
      state.running = false;
      reasoning.finish();
      if (sawToolCall && !output.trim() && !streamError) {
        streamError = 'The provider attempted a tool call while writing the direction reply.';
      }
    }
    directionReady = output.trim().length > 0;
    if (aborted) {
      if (!output.trim()) api.ui.setComposerDraft(previousDraft);
      return true;
    }
    if (streamError) {
      if (!output.trim()) api.ui.setComposerDraft(previousDraft);
      api.ui.notify(streamError);
      return true;
    }
    if (!output.trim()) {
      api.ui.setComposerDraft(previousDraft);
      api.ui.notify('No direction reply was returned.');
    }
    return true;
  }

  async function handleSuggestion(suggestion, index) {
    if (api.activity.isBusy() || api.chat.blocker()) return;
    const action = settingsDraft.applied.clickAction;
    if (action === 'compose') {
      api.ui.setComposerDraft(suggestion);
      return;
    }
    if (action === 'composeSend') {
      await api.chat.send(suggestion);
      return;
    }
    if (action === 'impersonate') {
      await writeDirectionReply(suggestion, index);
    }
  }

  function resetSession() {
    state.pending = false;
    state.pendingIndex = null;
    state.generated = false;
    directionPanel = null;
    directionReady = false;
    clearStreaming();
    if (controller) controller.abort();
  }

  const MessagePills = {
    props: ['message', 'index'],
    computed: {
      streaming() {
        return state.streaming && state.streamingIndex === this.index;
      },
      suggestions() {
        if (this.streaming) return state.streamingSuggestions;
        return suggestionList(this.message?.extra?.autosuggest);
      },
      interactive() {
        return !this.streaming && settingsDraft.applied.clickAction !== 'none';
      },
      disabled() {
        return state.running || api.activity.busy.value || Boolean(api.chat.blocker());
      }
    },
    methods: {
      run(suggestion) {
        if (this.disabled) return;
        handleSuggestion(suggestion, this.index).catch(error => api.ui.notify(error.message));
      }
    },
    template: `
      <div v-if="suggestions.length" class="autosuggest-pills">
        <template v-for="(suggestion, index) in suggestions" :key="index">
          <button v-if="interactive" type="button" class="autosuggest-pill autosuggest-pill-action" :disabled="disabled" @click="run(suggestion)">{{ suggestion }}</button>
          <span v-else class="autosuggest-pill">{{ suggestion }}</span>
        </template>
      </div>
    `
  };

  const StreamingPills = {
    computed: {
      suggestions() {
        return state.streaming && state.streamingIndex === null ? state.streamingSuggestions : [];
      }
    },
    template: `
      <div v-if="suggestions.length" class="autosuggest-pills autosuggest-pills-streaming">
        <span v-for="(suggestion, index) in suggestions" :key="index" class="autosuggest-pill">{{ suggestion }}</span>
      </div>
    `
  };

  const SuggestButton = {
    props: ['message', 'index'],
    template: `
      <button type="button" class="message-action autosuggest-button" :disabled="disabled" title="Suggest replies" aria-label="Suggest replies" @click="run">
        <span class="icon icon-autosuggest" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      disabled() {
        return state.running || api.activity.busy.value || Boolean(api.chat.blocker());
      }
    },
    methods: {
      run() {
        if (api.chat.blocker()) return;
        requestSuggestions(this.index).catch(error => api.ui.notify(error.message));
      }
    }
  };

  const SettingsPanel = {
    template: `
      <div class="autosuggest-settings">
        <label class="option-card settings-option" :class="{ 'changed-field': autoRequestChanged }">
          <input type="checkbox" :checked="autoRequest" aria-label="Automatic suggestions request" @change="toggleAutoRequest">
          <span class="settings-option-text">
            <span class="settings-option-title">Automatic suggestions request</span>
            <span class="settings-option-description">When on, a reply without suggestions triggers a separate request to generate them.</span>
          </span>
        </label>
        <label class="ui-card settings-field" :class="{ 'changed-field': countChanged }">
          <span class="settings-field-head"><span>Suggestions per reply</span></span>
          <slider-input :model-value="count" :min="1" :max="10" :step="1" input-label="Suggestions per reply" @update:model-value="setCount"></slider-input>
        </label>
        <label class="ui-card settings-field" :class="{ 'changed-field': clickChanged }">
          <span class="settings-field-head"><span>When a direction is clicked</span></span>
          <select :value="clickAction" aria-label="Direction click action" @change="chooseClick">
            <option value="none">Nothing</option>
            <option value="compose">Put in chatbox</option>
            <option value="composeSend">Put in chatbox and send</option>
            <option value="impersonate">Impersonate with direction</option>
          </select>
          <small>Nothing leaves the pills static. Impersonate writes a user-style reply from the direction and leaves it in the chatbox without sending.</small>
        </label>
        <label class="option-card settings-option" :class="{ 'changed-field': reasoningChanged }">
          <input type="checkbox" :checked="showReasoning" aria-label="Show separate suggestion reasoning" @change="toggleReasoning">
          <span class="settings-option-text">
            <span class="settings-option-title">Show reasoning for separate suggestions</span>
            <span class="settings-option-description">Shows the model's reasoning above the composer while a separate suggestion request runs. Off by default.</span>
          </span>
        </label>
      </div>
    `,
    computed: {
      autoRequest() {
        return settingsDraft.draft.autoRequest;
      },
      autoRequestChanged() {
        return settingsDraft.changed('autoRequest');
      },
      count() {
        return settingsDraft.draft.count;
      },
      countChanged() {
        return settingsDraft.changed('count');
      },
      clickAction() {
        return settingsDraft.draft.clickAction;
      },
      clickChanged() {
        return settingsDraft.changed('clickAction');
      },
      showReasoning() {
        return settingsDraft.draft.showSeparateReasoning;
      },
      reasoningChanged() {
        return settingsDraft.changed('showSeparateReasoning');
      }
    },
    methods: {
      toggleAutoRequest(event) {
        settingsDraft.draft.autoRequest = event.target.checked;
      },
      setCount(value) {
        const count = Number.parseInt(String(value ?? ''), 10);
        if (!Number.isFinite(count)) return;
        settingsDraft.draft.count = Math.min(10, Math.max(1, count));
      },
      chooseClick(event) {
        settingsDraft.draft.clickAction = event.target.value;
      },
      toggleReasoning(event) {
        settingsDraft.draft.showSeparateReasoning = event.target.checked;
      }
    }
  };

  const disposers = [
    api.messages.registerSwipeExtraKey('autosuggest'),
    api.context.registerPrompt({
      id: INSTRUCTIONS_PROMPT_ID,
      label: 'Autosuggest instructions',
      description: 'Teaches the model how to write the optional suggestions block.',
      role: 'system',
      text: DEFAULT_INSTRUCTIONS,
      order: 40,
      inline: true,
      include: context => context?.mode === 'generation' || context?.mode === 'swipe'
    }),
    api.context.registerPrompt({
      id: DIRECTIONS_PROMPT_ID,
      label: 'Autosuggest directions',
      description: 'Instructions for the separate request that writes suggestions for a reply.',
      role: 'system',
      text: DEFAULT_DIRECTIONS,
      order: 41,
      hideRole: true
    }),
    api.context.registerPrompt({
      id: IMPERSONATE_PROMPT_ID,
      label: 'Impersonate with direction',
      description: 'Added when writing a user-style reply from a clicked direction pill.',
      role: 'user',
      text: DEFAULT_IMPERSONATE,
      order: 42
    }),
    api.context.registerBlock({
      id: NUDGE_BLOCK_ID,
      label: 'Autosuggest nudge',
      description: 'Placed here by the Autosuggest extension and cannot be removed. Reminds the model to write suggestions after its reply.',
      text: DEFAULT_NUDGE,
      role: 'system',
      place: 'beforeInput',
      requires: 'autosuggest',
      removable: false,
      modes: ['generation', 'swipe'],
      legacyTexts: [PREVIOUS_NUDGE],
      order: 40
    }),
    api.ui.registerActionButton({
      id: 'autosuggest.button',
      component: SuggestButton,
      scope: 'last',
      menu: false,
      defaultPlacement: 'chatboxMenu',
      label: 'Suggest replies',
      icon: 'icon-autosuggest',
      order: 30,
      when: ({ message, index }) => isCharacterMessage(message) && index === state.lastCharacterMessageIndex
    }),
    api.ui.registerAnchor({
      id: 'autosuggest.pills',
      anchor: 'message.body.after',
      component: MessagePills,
      when: ({ message, index }) => isCharacterMessage(message) && index === state.lastMessageIndex,
      order: 30
    }),
    api.ui.registerAnchor({
      id: 'autosuggest.streaming',
      anchor: 'chat.messages.after',
      component: StreamingPills,
      order: 30
    }),
    api.ui.registerSettingsPanel({ extension, component: SettingsPanel, order: 40 }),
    api.events.on('chatOpened', payload => {
      resetSession();
      rememberMessages(payload?.messages);
      api.ui.reasoning.cancel();
    }),
    api.events.on('chatClosed', () => {
      resetSession();
      rememberMessages([]);
      api.ui.reasoning.cancel();
    }),
    api.events.on('composerChanged', payload => {
      const text = typeof payload?.text === 'string' ? payload.text : '';
      if (text.trim()) return;
      if (!directionReady || !directionPanel) return;
      if (directionPanel.active()) directionPanel.dismiss();
      directionPanel = null;
      directionReady = false;
    }),
    api.events.on('generationStarted', payload => {
      api.ui.reasoning.cancel();
      directionPanel = null;
      directionReady = false;
      state.pending = true;
      state.pendingIndex = Number.isInteger(payload?.targetIndex) ? payload.targetIndex : null;
      state.generated = false;
      state.streamText = '';
      state.streamingSuggestions = [];
      state.streaming = true;
      state.streamingIndex = state.pendingIndex;
    }),
    api.events.on('streamDelta', payload => {
      if (!state.pending) return;
      if (typeof payload?.text !== 'string' || !payload.text) return;
      state.streamText += payload.text;
      const parsed = parseInlineSuggestions(state.streamText);
      if (parsed.found) state.streamingSuggestions = parsed.suggestions;
    }),
    api.events.on('messagesChanged', payload => {
      rememberMessages(payload?.messages);
      if (payload?.source === 'assistant-message') state.generated = true;
    }),
    api.events.on('generationFinished', async () => {
      const target = state.pendingIndex;
      const generated = state.generated;
      const autoRequest = settingsDraft.applied.autoRequest;
      endGeneration();
      if (!generated) return;
      const messages = api.messages.get();
      const index = Number.isInteger(target) && target >= 0 && target < messages.length
        ? target
        : messages.length - 1;
      const message = messages[index];
      if (!isCharacterMessage(message)) return;
      try {
        const parsed = parseInlineSuggestions(message.mes);
        if (parsed.found && parsed.suggestions.length > 0) {
          await saveSuggestions(index, parsed.suggestions, parsed.cleaned);
          return;
        }
        if (!autoRequest) return;
        await requestSuggestions(index);
      } catch (error) {
        api.ui.notify(error.message);
      }
    }),
    api.events.on('generationCanceled', () => {
      endGeneration();
    }),
    settingsDraft.dispose
  ];

  return () => {
    resetSession();
    api.ui.reasoning.cancel();
    for (const dispose of disposers) dispose();
  };
}
