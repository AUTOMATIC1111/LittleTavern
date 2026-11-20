import { reactive } from 'vue';

function mergedDraft(prefix, output) {
  if (!prefix) return output;
  if (output.startsWith(prefix)) return output;
  return `${prefix}${output}`;
}

function contextView(context, output = null) {
  const extra = {};
  if (output) {
    if (output.reasoning) extra.reasoning = output.reasoning;
    if (output.text) extra.rawResponse = output.text;
    const parts = [];
    if (output.reasoning) parts.push({ type: 'reasoning', text: output.reasoning });
    if (output.text) parts.push({ type: 'text', text: output.text });
    if (parts.length > 0) extra.parts = parts;
    if (output.model) extra.model = output.model;
    if (output.usage) extra.usage = output.usage;
    if (output.timings) extra.timings = output.timings;
    if (output.finishReason) extra.finish_reason = output.finishReason;
  }
  return { ...context, mode: 'impersonate', extra };
}

export function setup(api) {
  const state = reactive({
    available: false,
    running: false,
    text: '',
    reasoning: '',
    reasoningOpen: false,
    reasoningOverridden: false,
    reasoningDismissed: false
  });

  let controller = null;
  let discard = false;

  function resetReasoning() {
    state.reasoning = '';
    state.reasoningOpen = false;
    state.reasoningOverridden = false;
    state.reasoningDismissed = false;
    api.events.emit('impersonateContext', { context: null });
  }

  function cancelForChatChange() {
    discard = true;
    if (controller) controller.abort();
    resetReasoning();
  }

  async function runImpersonate() {
    if (state.running || api.activity.isBusy() || api.chat.blocker()) return;
    const chat = api.chat.get();
    const messages = api.messages.get();
    if (!chat || messages.length === 0) return;
    const draft = api.ui.getComposerDraft();
    const prefix = draft.trim() ? draft : '';
    const prompt = api.context.prompt(prefix ? 'impersonate_draft' : 'impersonate');
    const instructionParts = [];
    if (prompt.text.trim()) instructionParts.push(prompt.text);
    if (prefix) instructionParts.push(`Draft:\n${prefix}`);
    const instruction = instructionParts.join('\n\n');

    state.running = true;
    state.text = '';
    resetReasoning();
    const reasoningMode = api.ui.getUiSettings().reasoningMode || 'streaming';
    discard = false;
    const generationController = new AbortController();
    controller = generationController;
    const removeCancel = api.activity.registerCancel(() => generationController.abort());
    api.activity.begin('message-impersonate');

    let streamError = '';
    let sawText = false;
    let requestContext = null;
    let outputText = '';
    let outputReasoning = '';
    let outputModel = '';
    let outputUsage = null;
    let outputTimings = null;
    let outputFinishReason = '';
    let sawToolCall = false;
    try {
      const contextOptions = {
        includeTarget: true,
        mode: 'impersonate',
        skipStored: true
      };
      if (instruction.trim()) {
        contextOptions.appendPrompt = instruction;
        contextOptions.appendRole = prompt.role;
        contextOptions.appendCategory = 'impersonate';
      }
      requestContext = await api.context.forMessage(messages.length - 1, contextOptions);
      api.events.emit('impersonateContext', { context: contextView(requestContext) });
      await api.generate.stream(requestContext.messages, {
        signal: generationController.signal,
        tools: requestContext.tools,
        toolChoice: 'none',
        onEvent(event) {
          if (event.type === 'reasoning' && typeof event.text === 'string') {
            if (!state.reasoning && !state.reasoningOverridden) state.reasoningOpen = reasoningMode !== 'hidden';
            state.reasoning += event.text;
            outputReasoning += event.text;
          } else if (event.type === 'delta' && typeof event.text === 'string') {
            if (!sawText) {
              sawText = true;
              if (state.reasoning && !state.reasoningOverridden && reasoningMode !== 'always') state.reasoningOpen = false;
            }
            state.text += event.text;
            outputText += event.text;
            api.ui.setComposerDraft(mergedDraft(prefix, state.text));
          } else if (event.type === 'start' && typeof event.model === 'string') {
            outputModel = event.model;
          } else if (event.type === 'usage') {
            if (event.usage && typeof event.usage === 'object') outputUsage = event.usage;
            if (event.timings && typeof event.timings === 'object') outputTimings = event.timings;
          } else if (event.type === 'done') {
            if (typeof event.model === 'string') outputModel = event.model;
            if (event.usage && typeof event.usage === 'object') outputUsage = event.usage;
            if (event.timings && typeof event.timings === 'object') outputTimings = event.timings;
            if (typeof event.finishReason === 'string') outputFinishReason = event.finishReason;
          } else if (event.type === 'tool_call') {
            sawToolCall = true;
          } else if (event.type === 'error') {
            streamError = typeof event.error === 'string' ? event.error : 'Generation failed';
            generationController.abort();
          }
        }
      });
    } catch (error) {
      if (error?.name !== 'AbortError' && !streamError) streamError = error.message;
    } finally {
      removeCancel();
      api.activity.end('message-impersonate');
      state.running = false;
      state.text = '';
      if (sawToolCall && !outputText.trim() && !outputReasoning.trim() && !streamError) {
        streamError = 'The provider attempted a tool call during impersonation.';
      }
      if (state.reasoning && !sawText && !state.reasoningOverridden && reasoningMode !== 'always') state.reasoningOpen = false;
      if (!discard && !state.reasoningDismissed && requestContext) {
        api.events.emit('impersonateContext', {
          context: contextView(requestContext, {
            text: outputText.trim(),
            reasoning: outputReasoning.trim(),
            model: outputModel,
            usage: outputUsage,
            timings: outputTimings,
            finishReason: outputFinishReason
          })
        });
      }
      controller = null;
      if (!discard && streamError) api.ui.notify(streamError);
    }
  }

  const ImpersonateButton = {
    template: `
      <button type="button" class="message-impersonate-button" :disabled="disabled" title="Impersonate user" aria-label="Impersonate user" @click="run">
        <span class="icon icon-impersonate" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      disabled() {
        return state.running || !state.available || api.activity.busy.value || Boolean(api.chat.blocker());
      }
    },
    methods: {
      run() {
        if (api.chat.blocker()) return;
        runImpersonate();
      }
    }
  };

  const ReasoningPanel = {
    template: `
      <div v-if="visible" class="impersonate-reasoning">
        <div class="impersonate-reasoning-head" :class="{ open }">
          <button type="button" class="message-action reasoning-toggle" :class="{ open }" :aria-expanded="open" title="Toggle reasoning" @click="toggle">
            <span class="icon icon-chevron" aria-hidden="true"></span>
            <span>Reasoning</span>
          </button>
          <extension-anchor name="chat.composer.reasoning.actions"></extension-anchor>
          <button type="button" class="icon-button impersonate-reasoning-close" title="Close reasoning" aria-label="Close reasoning" @click="dismiss">
            <span class="icon icon-close" aria-hidden="true"></span>
          </button>
        </div>
        <div v-if="open" class="reasoning-body impersonate-reasoning-body" v-html="html"></div>
      </div>
    `,
    computed: {
      visible() {
        return Boolean(state.reasoning) && !state.reasoningDismissed;
      },
      open() {
        return state.reasoningOpen;
      },
      html() {
        return api.ui.renderMarkdown(state.reasoning);
      }
    },
    methods: {
      toggle() {
        state.reasoningOverridden = true;
        state.reasoningOpen = !state.reasoningOpen;
      },
      dismiss() {
        state.reasoning = '';
        state.reasoningOpen = false;
        state.reasoningOverridden = true;
        state.reasoningDismissed = true;
        api.events.emit('impersonateContext', { context: null });
      }
    }
  };

  const disposers = [
    api.ui.registerActionButton({ id: 'message-impersonate.button', component: ImpersonateButton, scope: 'last', menu: false, label: 'Impersonate', icon: 'icon-impersonate', order: 20 }),
    api.ui.registerAnchor({ anchor: 'chat.composer.before', id: 'message-impersonate.reasoning', component: ReasoningPanel }),
    api.events.on('chatOpened', payload => {
      if (state.running) cancelForChatChange();
      else resetReasoning();
      state.available = Array.isArray(payload.messages) && payload.messages.length > 0;
    }),
    api.events.on('chatClosed', () => {
      if (state.running) cancelForChatChange();
      else resetReasoning();
      state.available = false;
    }),
    api.events.on('messagesChanged', payload => {
      state.available = Array.isArray(payload.messages) && payload.messages.length > 0;
    }),
    api.events.on('generationStarted', () => resetReasoning())
  ];

  return () => {
    if (state.running) cancelForChatChange();
    for (const dispose of disposers) dispose();
  };
}
