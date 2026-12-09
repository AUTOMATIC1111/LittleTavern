import { reactive } from 'vue';

function isGhosted(message) {
  return message?.extra?.ghosted === true;
}

export function setup(api) {
  const pending = reactive({});

  function pendingGhosted(index) {
    return Object.prototype.hasOwnProperty.call(pending, index) ? pending[index] : null;
  }

  function clearPending() {
    for (const key of Object.keys(pending)) delete pending[key];
  }

  async function toggleGhost(index) {
    const messages = api.messages.get();
    const message = messages[index];
    if (!message) return;
    const current = pendingGhosted(index);
    const ghosted = current === null ? isGhosted(message) : current;
    const next = !ghosted;
    pending[index] = next;
    const extra = { ...(message.extra || {}) };
    if (next) extra.ghosted = true;
    else delete extra.ghosted;
    const updated = { ...message, extra };
    try {
      await api.messages.replace(messages.map((item, itemIndex) => (itemIndex === index ? updated : item)), {
        source: 'ghost'
      });
    } catch (error) {
      delete pending[index];
      api.ui.notify(error.message);
      return;
    }
    delete pending[index];
  }

  const GhostButton = {
    props: ['message', 'index'],
    template: `
      <button
        type="button"
        class="message-ghost-button"
        :class="{ active: ghosted }"
        :title="ghosted ? 'Show message to the model' : 'Hide message from the model'"
        :aria-label="ghosted ? 'Show message to the model' : 'Hide message from the model'"
        :aria-pressed="ghosted"
        :disabled="busy"
        @click.stop="toggle"
      >
        <span class="icon icon-ghost" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      ghosted() {
        const value = pendingGhosted(this.index);
        return value === null ? isGhosted(this.message) : value;
      },
      busy() {
        return api.activity.busy.value || Object.prototype.hasOwnProperty.call(pending, this.index);
      }
    },
    methods: {
      toggle() {
        toggleGhost(this.index);
      }
    }
  };

  const disposers = [
    api.shortcuts.register('message-ghost.ghost-last', {
      run: () => {
        const messages = api.messages.get();
        return toggleGhost(messages.length - 1);
      },
      when: () => {
        const chat = api.chat.get();
        const index = api.messages.get().length - 1;
        return Boolean(chat) && !chat.archived
          && index >= 0
          && pendingGhosted(index) === null
          && !api.activity.isBusy();
      }
    }),
    api.ui.registerAnchor({ anchor: 'message.name.after', id: 'message-ghost.button', component: GhostButton, order: 10 }),
    api.prompt.registerTransform({
      id: 'message-ghost.prompt',
      order: 20,
      apply(messages) {
        return messages.filter(message => !isGhosted(message));
      }
    }),
    api.events.on('chatOpened', clearPending),
    api.events.on('chatClosed', clearPending)
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
