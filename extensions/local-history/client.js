import { computed, reactive } from 'vue';

function clone(messages) {
  return JSON.parse(JSON.stringify(messages));
}

export function setup(api) {
  const state = reactive({
    snapshots: [],
    index: -1,
    length: 0,
    saving: false
  });

  function reset(messages) {
    state.snapshots = [clone(messages || [])];
    state.index = 0;
    state.length = 1;
  }

  function clear() {
    state.snapshots = [];
    state.index = -1;
    state.length = 0;
  }

  function record(messages) {
    state.snapshots = state.snapshots.slice(0, state.index + 1);
    state.snapshots.push(clone(messages || []));
    if (state.snapshots.length > 50) state.snapshots.shift();
    state.index = state.snapshots.length - 1;
    state.length = state.snapshots.length;
  }

  const canUndo = computed(() => state.index > 0 && !state.saving && !api.activity.busy.value);
  const canRedo = computed(() => state.index >= 0 && state.index < state.length - 1 && !state.saving && !api.activity.busy.value);

  async function applyHistory(target) {
    if (state.saving || api.activity.isBusy()) return;
    if (target < 0 || target >= state.snapshots.length) return;
    state.saving = true;
    api.activity.begin('local-history');
    try {
      await api.messages.replace(clone(state.snapshots[target]), { source: 'history', resetReasoning: true });
      state.index = target;
    } catch (error) {
      api.ui.notify(error.message);
    } finally {
      state.saving = false;
      api.activity.end('local-history');
    }
  }

  function undo() {
    return applyHistory(state.index - 1);
  }

  function redo() {
    return applyHistory(state.index + 1);
  }

  const HistoryActions = {
    template: `
      <div class="chat-history-actions">
        <button type="button" class="icon-button" title="Undo" aria-label="Undo" :disabled="!undoEnabled" @click="undo">
          <span class="icon icon-undo" aria-hidden="true"></span>
        </button>
        <button type="button" class="icon-button" title="Redo" aria-label="Redo" :disabled="!redoEnabled" @click="redo">
          <span class="icon icon-redo" aria-hidden="true"></span>
        </button>
      </div>
    `,
    computed: {
      undoEnabled() {
        return canUndo.value;
      },
      redoEnabled() {
        return canRedo.value;
      }
    },
    methods: {
      undo() {
        undo();
      },
      redo() {
        redo();
      }
    }
  };

  const disposers = [
    api.ui.registerAnchor({ anchor: 'chat.header.actions', id: 'local-history.actions', component: HistoryActions, order: 10 }),
    api.events.on('chatOpened', payload => reset(payload.messages)),
    api.events.on('chatClosed', () => clear()),
    api.events.on('messagesChanged', payload => {
      if (payload.source !== 'history') record(payload.messages);
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
    clear();
  };
}
