function isGhosted(message) {
  return message?.extra?.ghosted === true;
}

export function setup(api) {
  async function toggleGhost(index) {
    const messages = api.messages.get();
    const message = messages[index];
    if (!message) return;
    const extra = { ...(message.extra || {}) };
    if (isGhosted(message)) delete extra.ghosted;
    else extra.ghosted = true;
    const updated = { ...message, extra };
    try {
      await api.messages.replace(messages.map((item, itemIndex) => (itemIndex === index ? updated : item)), {
        source: 'ghost'
      });
    } catch (error) {
      api.ui.notify(error.message);
    }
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
        return isGhosted(this.message);
      },
      busy() {
        return api.activity.busy.value;
      }
    },
    methods: {
      toggle() {
        toggleGhost(this.index);
      }
    }
  };

  const disposers = [
    api.ui.registerAnchor({ anchor: 'message.name.after', id: 'message-ghost.button', component: GhostButton, order: 10 }),
    api.prompt.registerTransform({
      id: 'message-ghost.prompt',
      order: 20,
      apply(messages) {
        return messages.filter(message => !isGhosted(message));
      }
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
