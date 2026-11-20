import { reactive } from 'vue';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function createContinuationSwipe(message, text, reasoning, meta) {
  const swipes = Array.isArray(message.swipes) && message.swipes.length
    ? [...message.swipes]
    : [String(message.mes ?? '')];
  const swipeInfo = Array.isArray(message.swipe_info) ? JSON.parse(JSON.stringify(message.swipe_info)) : [];
  const current = Number.isInteger(message.swipe_id) && message.swipe_id >= 0 && message.swipe_id < swipes.length
    ? message.swipe_id
    : 0;

  while (swipeInfo.length < swipes.length) swipeInfo.push({ extra: {} });
  if (!Array.isArray(message.swipe_info) && swipeInfo[current]) {
    swipeInfo[current] = {
      send_date: message.send_date,
      gen_started: message.gen_started,
      gen_finished: message.gen_finished,
      extra: JSON.parse(JSON.stringify(message.extra || {}))
    };
  }

  const extra = isPlainObject(message.extra) ? JSON.parse(JSON.stringify(message.extra)) : {};
  delete extra.reasoning;
  delete extra.reasoning_content;
  delete extra.model;
  delete extra.finish_reason;
  delete extra.usage;
  delete extra.timings;
  delete extra.continuation;
  delete extra.promptContext;
  delete extra.rawResponse;
  delete extra.logprobs;

  if (reasoning) extra.reasoning = reasoning;
  if (typeof meta.model === 'string' && meta.model) extra.model = meta.model;
  if (isPlainObject(meta.usage)) extra.usage = JSON.parse(JSON.stringify(meta.usage));
  if (isPlainObject(meta.timings)) extra.timings = JSON.parse(JSON.stringify(meta.timings));
  if (typeof meta.finishReason === 'string' && meta.finishReason) extra.finish_reason = meta.finishReason;
  if (isPlainObject(meta.promptContext)) extra.promptContext = JSON.parse(JSON.stringify(meta.promptContext));
  if (typeof text === 'string') extra.rawResponse = text;
  if (Array.isArray(meta.logprobs) && meta.logprobs.length > 0) {
    const prefix = swipes[current] ?? '';
    const tokens = JSON.parse(JSON.stringify(meta.logprobs));
    extra.logprobs = prefix ? [{ token: prefix, prefix: true }, ...tokens] : tokens;
  }
  if (Array.isArray(extra.parts) && extra.parts.length > 0) {
    if (reasoning) extra.parts.push({ type: 'reasoning', text: reasoning });
    if (text) extra.parts.push({ type: 'text', text });
  } else {
    delete extra.parts;
  }

  const newText = `${swipes[current] ?? ''}${text}`;
  const newIndex = current + 1;
  swipes.splice(newIndex, 0, newText);
  const infoExtra = JSON.parse(JSON.stringify(extra));
  delete infoExtra.images;
  swipeInfo.splice(newIndex, 0, {
    send_date: meta.finishedAt,
    gen_started: meta.startedAt,
    gen_finished: meta.finishedAt,
    extra: infoExtra
  });

  return {
    ...message,
    mes: newText,
    send_date: meta.finishedAt,
    gen_started: meta.startedAt,
    gen_finished: meta.finishedAt,
    extra,
    swipes,
    swipe_id: newIndex,
    swipe_info: swipeInfo
  };
}

function chatKeyOf(chat) {
  return chat ? `${chat.characterId}\n${chat.name}` : '';
}

export function setup(api) {
  const state = reactive({
    available: false,
    lastIndex: -1,
    running: false,
    index: null,
    text: '',
    reasoning: ''
  });

  let controller = null;
  let discard = false;

  function currentChatKey() {
    return chatKeyOf(api.chat.get());
  }

  function cancelForChatChange() {
    discard = true;
    if (controller) controller.abort();
  }

  async function persist(index, text, reasoning, meta, streamError) {
    const messages = api.messages.get();
    const message = messages[index];
    if (!message) {
      if (streamError) api.ui.notify(streamError);
      return;
    }
    const updated = createContinuationSwipe(message, text, reasoning, meta);
    try {
      await api.messages.replace(messages.map((item, itemIndex) => (itemIndex === index ? updated : item)), {
        source: 'continue'
      });
    } catch (error) {
      api.ui.notify(error.message);
    }
    if (streamError) api.ui.notify(streamError);
  }

  async function runContinue() {
    if (state.running || api.activity.isBusy() || api.chat.blocker()) return;
    const chat = api.chat.get();
    const messages = api.messages.get();
    if (!chat || messages.length === 0) return;
    const index = messages.length - 1;
    const target = messages[index];
    const chatKey = chatKeyOf(chat);

    state.running = true;
    state.index = index;
    state.text = '';
    state.reasoning = '';
    discard = false;
    const generationController = new AbortController();
    controller = generationController;
    const removeCancel = api.activity.registerCancel(() => generationController.abort());
    api.activity.begin('message-continue');

    let streamError = '';
    let promptContext = null;
    let generationModel = '';
    let generationUsage = null;
    let generationTimings = null;
    let generationFinishReason = '';
    let generationLogprobs = [];
    let sawToolCall = false;
    let startedAt = new Date().toISOString();
    try {
      const lifecycle = api.context.prompt(target.is_user ? 'continue_user' : 'continue_character');
      const contextOptions = {
        includeTarget: true,
        mode: 'continue',
        skipStored: true
      };
      if (lifecycle.text.trim()) {
        contextOptions.appendPrompt = lifecycle.text;
        contextOptions.appendRole = lifecycle.role;
        contextOptions.appendCategory = 'continuation';
      }
      const context = await api.context.forMessage(index, contextOptions);
      promptContext = {
        messages: JSON.parse(JSON.stringify(context.messages)),
        segments: Array.isArray(context.segments) ? JSON.parse(JSON.stringify(context.segments)) : undefined,
        lorebook: context.lorebook ? JSON.parse(JSON.stringify(context.lorebook)) : null,
        userName: context.userName,
        characterName: context.characterName
      };
      startedAt = new Date().toISOString();
      await api.generate.stream(context.messages, {
        signal: generationController.signal,
        tools: context.tools,
        toolChoice: 'none',
        onEvent(event) {
          if (event.type === 'delta' && typeof event.text === 'string') {
            state.text += event.text;
            api.ui.scrollToBottom();
          } else if (event.type === 'reasoning' && typeof event.text === 'string') {
            state.reasoning += event.text;
            api.ui.scrollToBottom();
          } else if (event.type === 'start') {
            if (typeof event.model === 'string' && event.model) generationModel = event.model;
          } else if (event.type === 'usage') {
            if (isPlainObject(event.usage)) generationUsage = event.usage;
            if (isPlainObject(event.timings)) generationTimings = event.timings;
          } else if (event.type === 'done') {
            if (typeof event.model === 'string' && event.model) generationModel = event.model;
            if (isPlainObject(event.usage)) generationUsage = event.usage;
            if (isPlainObject(event.timings)) generationTimings = event.timings;
            if (typeof event.finishReason === 'string') generationFinishReason = event.finishReason;
          } else if (event.type === 'logprobs') {
            if (Array.isArray(event.tokens) && event.tokens.length > 0) generationLogprobs = generationLogprobs.concat(event.tokens);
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
      api.activity.end('message-continue');
      const text = state.text;
      const reasoning = state.reasoning.trim();
      if (sawToolCall && !text && !reasoning && !streamError) {
        streamError = 'The provider attempted a tool call during continuation.';
      }
      const keep = !discard && chatKey === currentChatKey() && (text || reasoning);
      const meta = {
        startedAt,
        finishedAt: new Date().toISOString(),
        model: generationModel,
        usage: generationUsage,
        timings: generationTimings,
        finishReason: generationFinishReason,
        logprobs: generationLogprobs,
        promptContext
      };
      state.running = false;
      state.index = null;
      state.text = '';
      state.reasoning = '';
      controller = null;
      if (keep) await persist(index, text, reasoning, meta, streamError);
      else if (!discard && streamError) api.ui.notify(streamError);
    }
  }

  const ContinueButton = {
    props: ['message', 'index'],
    template: `
      <button type="button" class="message-action message-continue-action" :disabled="disabled" title="Continue" aria-label="Continue" @click="run">
        <span class="icon icon-continue" aria-hidden="true"></span>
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
        api.continuation.run().catch(error => api.ui.notify(error.message));
      }
    }
  };

  const LiveMessage = {
    props: ['message', 'index'],
    template: `
      <div v-if="reasoningHtml" class="reasoning-block">
        <div class="reasoning-body" v-html="reasoningHtml"></div>
      </div>
      <div class="message-body" v-html="messageHtml"></div>
    `,
    computed: {
      messageHtml() {
        return api.ui.renderMarkdown(`${this.message.mes || ''}${state.text}`);
      },
      reasoningHtml() {
        return state.text ? '' : api.ui.renderMarkdown(state.reasoning);
      }
    }
  };

  const removeContinuation = api.continuation.register(runContinue);

  const disposers = [
    api.messages.registerSwipeExtraKey('promptContext'),
    api.messages.registerSwipeExtraKey('rawResponse'),
    api.ui.registerActionButton({
      id: 'message-continue.button',
      component: ContinueButton,
      scope: 'last',
      menu: false,
      label: 'Continue',
      icon: 'icon-continue',
      order: 15,
      when: context => state.available && context.index === state.lastIndex
    }),
    api.ui.registerMessageBody({ id: 'message-continue.body', when: (message, index) => state.running && state.index === index, component: LiveMessage, order: 5 }),
    api.events.on('chatOpened', payload => {
      if (state.running) cancelForChatChange();
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      state.available = messages.length > 0;
      state.lastIndex = messages.length - 1;
    }),
    api.events.on('chatClosed', () => {
      if (state.running) cancelForChatChange();
      state.available = false;
      state.lastIndex = -1;
    }),
    api.events.on('messagesChanged', payload => {
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      state.available = messages.length > 0;
      state.lastIndex = messages.length - 1;
    })
  ];

  return () => {
    if (state.running) cancelForChatChange();
    removeContinuation();
    for (const dispose of disposers) dispose();
  };
}
