import { reactive } from 'vue';

function mergedDraft(prefix, output) {
  if (!prefix) return output;
  if (output.startsWith(prefix)) return output;
  return `${prefix}${output}`;
}

function contextView(context, output = null) {
  if (!output) return { ...context, mode: 'impersonate' };
  const generation = {};
  if (output.model) generation.model = output.model;
  if (output.usage) generation.usage = output.usage;
  if (output.timings) generation.timings = output.timings;
  if (output.finishReason) generation.finishReason = output.finishReason;
  const parts = [];
  if (output.reasoning) parts.push({ type: 'reasoning', text: output.reasoning });
  if (output.text) parts.push({ type: 'text', text: output.text });
  return {
    ...context,
    mode: 'impersonate',
    message: {
      role: 'assistant',
      text: output.text || '',
      reasoning: output.reasoning || '',
      parts,
      generation
    }
  };
}

export function setup(api) {
  const state = reactive({
    available: false,
    running: false,
    text: ''
  });

  let controller = null;
  let panel = null;
  let discard = false;

  const impersonateMode = api.context.registerMode({
    mode: 'impersonate',
    label: 'Impersonate',
    description: 'Writes the next message as the user.',
    async build({ messages, prefix = '' }) {
      if (!Array.isArray(messages) || messages.length === 0) return null;
      const template = api.context.activeInstructTemplate?.();
      const unsupported = template?.user_continuation_unsupported === true;
      const prompt = api.context.prompt(prefix ? 'impersonate_draft' : 'impersonate');
      const contextOptions = {
        includeTarget: true,
        mode: 'impersonate',
        skipStored: true,
        skipPostHistory: true,
        ...(!unsupported ? { textContinuation: true, continuationUser: true, continuationText: prefix } : {})
      };
      let context = await api.context.forMessage(messages.length - 1, contextOptions);
      const textMode = context.promptText !== null && context.promptText !== undefined;
      const textContinuation = textMode && !unsupported;
      if (!textContinuation) {
        const instructionParts = [];
        if (prompt.text.trim()) instructionParts.push(prompt.text);
        if (prefix) instructionParts.push(`Draft:\n${prefix}`);
        const instruction = instructionParts.join('\n\n');
        if (instruction.trim()) {
          context = await api.context.forMessage(messages.length - 1, {
            ...contextOptions,
            appendPrompt: instruction,
            appendRole: prompt.role,
            appendCategory: 'impersonate'
          });
        }
      }
      return { ...context, requestType: 'impersonate', textContinuation };
    }
  });

  function cancelPanel() {
    if (panel) panel.cancel();
    panel = null;
    api.events.emit('impersonateContext', { context: null });
  }

  function cancelForChatChange() {
    discard = true;
    if (controller) controller.abort();
    cancelPanel();
  }

  async function runImpersonate() {
    if (state.running || api.activity.isBusy() || api.chat.blocker()) return;
    const chat = api.chat.get();
    const messages = api.messages.get();
    if (!chat || messages.length === 0) return;
    const draft = api.ui.getComposerDraft();
    const prefix = draft.trim() ? draft : '';

    state.running = true;
    state.text = '';
    const reasoningMode = api.ui.getUiSettings().reasoningMode || 'streaming';
    discard = false;
    panel = api.ui.reasoning.start({
      title: 'Reasoning',
      mode: reasoningMode,
      onDismiss: () => api.events.emit('impersonateContext', { context: null })
    });
    const generationController = new AbortController();
    controller = generationController;
    const removeCancel = api.activity.registerCancel(() => generationController.abort());
    api.activity.begin('message-impersonate', { slow: true });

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
      requestContext = await impersonateMode.build({ messages, prefix });
      if (!requestContext) return;
      api.events.emit('impersonateContext', { context: contextView(requestContext) });
      await api.generate.stream(requestContext.messages, {
        signal: generationController.signal,
        tools: requestContext.tools,
        toolChoice: 'none',
        llmRequestType: requestContext.requestType || 'impersonate',
        ...(requestContext.textContinuation ? { textContinuation: true } : {}),
        onEvent(event) {
          if (event.type === 'reasoning' && typeof event.text === 'string') {
            panel.append(event.text);
            outputReasoning += event.text;
          } else if (event.type === 'delta' && typeof event.text === 'string') {
            if (!sawText) {
              sawText = true;
              panel.textStarted();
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
      const dismissed = panel ? panel.dismissed() : true;
      if (!discard) panel?.finish();
      else panel?.cancel();
      if (!discard && !dismissed && requestContext) {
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
      <button type="button" class="action-btn message-impersonate-button" :disabled="disabled" title="Impersonate user" aria-label="Impersonate user" @click="run">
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

  const disposers = [
    impersonateMode.dispose,
    api.shortcuts.register('message-impersonate.impersonate', {
      run: () => runImpersonate(),
      when: () => {
        const chat = api.chat.get();
        return Boolean(chat) && !chat.archived
          && api.messages.get().length > 0
          && !state.running
          && !api.activity.isBusy()
          && !api.chat.blocker();
      }
    }),
    api.ui.registerActionButton({ id: 'message-impersonate.button', component: ImpersonateButton, scope: 'last', menu: false, label: 'Impersonate', description: 'Generates an impersonated message into the composer.', icon: 'icon-impersonate', order: 110 }),
    api.events.on('chatOpened', payload => {
      if (state.running) cancelForChatChange();
      else cancelPanel();
      state.available = Array.isArray(payload.messages) && payload.messages.length > 0;
    }),
    api.events.on('chatClosed', () => {
      if (state.running) cancelForChatChange();
      else cancelPanel();
      state.available = false;
    }),
    api.events.on('messagesChanged', payload => {
      state.available = Array.isArray(payload.messages) && payload.messages.length > 0;
    }),
    api.events.on('generationStarted', () => cancelPanel())
  ];

  return () => {
    if (state.running) cancelForChatChange();
    else cancelPanel();
    for (const dispose of disposers) dispose();
  };
}
