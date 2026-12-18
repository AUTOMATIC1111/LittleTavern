import { reactive } from 'vue';

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parentFromHeader(header) {
  const branch = isPlainObject(header?.chat_metadata?.branch) ? header.chat_metadata.branch : null;
  const parent = isPlainObject(branch?.parent) ? branch.parent : null;
  if (!parent || typeof parent.name !== 'string' || !parent.name) return null;
  return {
    name: parent.name,
    characterId: typeof parent.characterId === 'string' ? parent.characterId : '',
    characterName: typeof parent.characterName === 'string' ? parent.characterName : '',
    messageIndex: Number.isInteger(branch.messageIndex) ? branch.messageIndex : null
  };
}

export function setup(api) {
  const state = reactive({
    parent: null,
    busy: false
  });

  function syncParent() {
    try {
      state.parent = parentFromHeader(api.chat.header());
    } catch {
      state.parent = null;
    }
  }

  async function createBranch(index) {
    if (state.busy || api.activity.isBusy()) return;
    const messages = api.messages.get();
    if (!messages[index]) return;
    state.busy = true;
    try {
      let chat = api.chat.get();
      if (!chat) return;
      if (chat.draft) {
        await api.messages.replace(messages, { source: 'branch' });
        chat = api.chat.get();
        if (!chat || chat.draft) throw new Error('The chat could not be saved');
      }
      const sourceHeader = api.chat.header();
      const header = isPlainObject(sourceHeader) ? clone(sourceHeader) : {};
      header.chat_metadata = isPlainObject(header.chat_metadata) ? header.chat_metadata : {};
      delete header.chat_metadata.integrity;
      header.chat_metadata.branch = {
        parent: {
          name: chat.name,
          characterId: chat.characterId,
          characterName: chat.characterName
        },
        messageIndex: index,
        createdAt: new Date().toISOString()
      };
      await api.chat.create({
        name: `${chat.name} branch`,
        header,
        messages: messages.slice(0, index + 1)
      });
    } catch (error) {
      api.ui.notify(error.message);
    } finally {
      state.busy = false;
    }
  }

  async function openParent() {
    if (state.busy || api.activity.isBusy() || !state.parent) return;
    state.busy = true;
    try {
      await api.chat.open(state.parent.name);
    } catch (error) {
      api.ui.notify(error.message);
    } finally {
      state.busy = false;
    }
  }

  const BranchButton = {
    props: ['message', 'index'],
    template: `
      <button type="button" class="message-action message-branch-action" :title="label" :aria-label="label" :disabled="disabled" @click="branch">
        <span class="icon icon-branch" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      label() {
        return `Branch from message ${this.index + 1}`;
      },
      disabled() {
        return state.busy || api.activity.busy.value;
      }
    },
    methods: {
      branch() {
        return createBranch(this.index);
      }
    }
  };

  const ParentButton = {
    template: `
      <icon-button icon="icon-branch-parent" :label="label" v-if="parent" :disabled="disabled" @click="open"></icon-button>
    `,
    computed: {
      parent() {
        return state.parent;
      },
      label() {
        return state.parent ? `Return to ${state.parent.name}` : 'Return to parent chat';
      },
      disabled() {
        return state.busy || api.activity.busy.value;
      }
    },
    methods: {
      open() {
        return openParent();
      }
    }
  };

  const disposers = [
    api.shortcuts.register('message-branch.branch-last', {
      run: () => {
        const messages = api.messages.get();
        return createBranch(messages.length - 1);
      },
      when: () => {
        const chat = api.chat.get();
        return Boolean(chat) && !chat.archived
          && api.messages.get().length > 0
          && !state.busy
          && !api.activity.isBusy();
      }
    }),
    api.ui.registerActionButton({ id: 'message-branch.button', component: BranchButton, scope: 'message', menu: false, label: 'Branch', description: 'Creates a new chat branch from this message.', icon: 'icon-branch', order: 70 }),
    api.ui.registerAnchor({ anchor: 'chat.header.actions', id: 'message-branch.parent', component: ParentButton, order: 20 }),
    api.events.on('chatOpened', () => syncParent()),
    api.events.on('chatClosed', () => {
      state.parent = null;
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
    state.parent = null;
    state.busy = false;
  };
}
