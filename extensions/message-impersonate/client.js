import { reactive } from 'vue';

const IMPERSONATE_PROMPT = 'Write the next message as the user. Output only the message text, in the user\'s voice and style, without role labels, speaker names, or commentary. Do not write the character\'s reply.';

const CONTINUE_DRAFT_PROMPT = 'Continue the user\'s unsent draft message exactly from the point where it stops, even if it ends mid-word, mid-sentence, or inside a quote. Output only the continuation, starting with the next character. If the continuation begins a new word, include the required leading space; only omit it when continuing inside a word. Preserve punctuation, whitespace, capitalization, and Markdown formatting. Do not repeat or restate the draft and do not add commentary.\n\nDraft:\n';

function chatKeyOf(chat) {
  return chat ? `${chat.characterId}\n${chat.name}` : '';
}

function mergedDraft(prefix, output) {
  if (!prefix) return output;
  if (output.startsWith(prefix)) return output;
  return `${prefix}${output}`;
}

export function setup(api) {
  const state = reactive({
    available: false,
    running: false,
    text: ''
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

  async function runImpersonate() {
    if (state.running || api.activity.isBusy()) return;
    const chat = api.chat.get();
    const messages = api.messages.get();
    if (!chat || messages.length === 0) return;
    const draft = api.ui.getComposerDraft();
    const prefix = draft.trim() ? draft : '';
    const chatKey = chatKeyOf(chat);
    const instruction = prefix ? `${CONTINUE_DRAFT_PROMPT}${prefix}` : IMPERSONATE_PROMPT;

    state.running = true;
    state.text = '';
    discard = false;
    const generationController = new AbortController();
    controller = generationController;
    const removeCancel = api.activity.registerCancel(() => generationController.abort());
    api.activity.begin('message-impersonate');

    let streamError = '';
    try {
      const context = await api.context.forMessage(messages.length - 1, {
        includeTarget: true,
        mode: 'impersonate',
        skipStored: true,
        appendPrompt: instruction,
        appendCategory: 'impersonate'
      });
      await api.generate.stream(context.messages, {
        signal: generationController.signal,
        onEvent(event) {
          if (event.type === 'delta' && typeof event.text === 'string') {
            state.text += event.text;
            api.ui.setComposerDraft(mergedDraft(prefix, state.text));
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
        return state.running || !state.available || api.activity.busy.value;
      }
    },
    methods: {
      run() {
        runImpersonate();
      }
    }
  };

  const disposers = [
    api.ui.registerAnchor({ anchor: 'composer.actions', id: 'message-impersonate.button', component: ImpersonateButton, order: 20 }),
    api.events.on('chatOpened', payload => {
      if (state.running) cancelForChatChange();
      state.available = Array.isArray(payload.messages) && payload.messages.length > 0;
    }),
    api.events.on('chatClosed', () => {
      if (state.running) cancelForChatChange();
      state.available = false;
    }),
    api.events.on('messagesChanged', payload => {
      state.available = Array.isArray(payload.messages) && payload.messages.length > 0;
    })
  ];

  return () => {
    if (state.running) cancelForChatChange();
    for (const dispose of disposers) dispose();
  };
}
