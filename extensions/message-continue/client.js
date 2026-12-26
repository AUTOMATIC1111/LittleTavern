import { reactive } from 'vue';
import { activeSwipeOf } from '@tavern/message-view';
import { buildContinuationPromptContext } from '@tavern/message-operations';

export async function setup(api) {
  const state = reactive({
    available: false,
    lastIndex: -1,
    running: false
  });

  const continueMode = api.context.registerMode({
    mode: 'continue',
    label: 'Continue',
    description: 'Continues the last message from where it stopped.',
    async build({ messages, targetIndex, targetText, targetMessage, historyMessages, generationExtra }) {
      return buildContinuationPromptContext({
        messages,
        targetIndex,
        targetText,
        targetMessage,
        historyMessages,
        generationExtra,
        prefillSupport: api.context.prefillSupport(),
        uiSettings: api.ui.getUiSettings(),
        toolsSupported: api.tools.support().supported,
        reservedToolNames: api.tools.list().map(tool => tool.name),
        buildMessageContext: (index, options) => api.context.forMessage(index, options),
        resolveLifecyclePrompt: key => api.context.prompt(key),
        activeInstructTemplate: () => api.context.activeInstructTemplate?.() ?? null
      });
    }
  });

  async function runContinue(options = {}) {
    if (state.running || api.activity.isBusy() || api.chat.blocker()) return;
    const chat = api.chat.get();
    const messages = api.messages.get();
    if (!chat || messages.length === 0) return;
    const index = Number.isInteger(options.index) && options.index >= 0 && options.index < messages.length
      ? options.index
      : messages.length - 1;
    state.running = true;
    try {
      const optionsForCore = { source: typeof options.source === 'string' && options.source ? options.source : 'continue' };
      if (options.tokenReroll) optionsForCore.tokenReroll = options.tokenReroll;
      if (options.cut) optionsForCore.cut = options.cut;
      await api.messages.continueAt(index, optionsForCore);
    } catch (error) {
      if (error?.name !== 'AbortError') api.ui.notify(error.message);
    } finally {
      state.running = false;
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

  async function redoContinueSwipe({ index }) {
    const messages = api.messages.get();
    const message = messages[index];
    if (!message) return false;
    const active = activeSwipeOf(message);
    if (!active?.continueFrom) return false;
    const parentId = active.parent?.swipeId;
    if (parentId && !message.swipes.some(swipe => swipe.id === parentId)) return false;
    state.running = true;
    try {
      await api.messages.continueAt(index, { source: 'swipe-redo', cut: active.continueFrom });
    } catch (error) {
      if (error?.name !== 'AbortError') api.ui.notify(error.message);
    } finally {
      state.running = false;
    }
    return true;
  }

  const removeContinuation = api.continuation.register(runContinue);

  const disposers = [
    continueMode.dispose,
    api.messages.registerSwipeHandler(redoContinueSwipe),
    api.shortcuts.register('message-continue.continue-last', {
      run: () => api.continuation.run(),
      when: () => {
        const chat = api.chat.get();
        return Boolean(chat) && !chat.archived
          && api.messages.get().length > 0
          && !state.running
          && !api.activity.isBusy()
          && !api.chat.blocker();
      }
    }),
    api.ui.registerActionButton({
      id: 'message-continue.button',
      component: ContinueButton,
      scope: 'last',
      menu: false,
      label: 'Continue',
      description: 'Continues the last generated message from where it stopped.',
      icon: 'icon-continue',
      order: 100,
      when: context => state.available && context.index === state.lastIndex
    }),
    api.events.on('chatOpened', payload => {
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      state.available = messages.length > 0;
      state.lastIndex = messages.length - 1;
    }),
    api.events.on('chatClosed', () => {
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
    removeContinuation();
    for (const dispose of disposers) dispose();
  };
}
