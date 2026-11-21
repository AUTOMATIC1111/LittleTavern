import { computed, reactive } from 'vue';

const MAX_SNAPSHOTS = 50;

function encodeMessages(messages, previous) {
  const list = Array.isArray(messages) ? messages : [];
  const parts = list.map((message, index) => {
    const text = JSON.stringify(message) ?? 'null';
    const cached = previous?.parts[index];
    return cached === text ? cached : text;
  });
  return { parts };
}

function decodeMessages(snapshot) {
  if (!Array.isArray(snapshot?.parts)) return [];
  return snapshot.parts.map(part => JSON.parse(part));
}

export function setup(api) {
  const state = reactive({
    index: -1,
    length: 0,
    saving: false
  });
  let snapshots = [];

  function reset(messages) {
    snapshots = [encodeMessages(messages, null)];
    state.index = 0;
    state.length = 1;
  }

  function clear() {
    snapshots = [];
    state.index = -1;
    state.length = 0;
  }

  function record(messages) {
    const trimmed = snapshots.slice(0, state.index + 1);
    const previous = trimmed[trimmed.length - 1] || null;
    const next = encodeMessages(messages, previous);
    if (previous && previous.parts.length === next.parts.length && next.parts.every((part, index) => part === previous.parts[index])) return;
    snapshots = trimmed;
    snapshots.push(next);
    if (snapshots.length > MAX_SNAPSHOTS) snapshots.shift();
    state.index = snapshots.length - 1;
    state.length = snapshots.length;
  }

  const canUndo = computed(() => state.index > 0 && !state.saving && !api.activity.busy.value);
  const canRedo = computed(() => state.index >= 0 && state.index < state.length - 1 && !state.saving && !api.activity.busy.value);

  async function applyHistory(target) {
    if (state.saving || api.activity.isBusy()) return;
    if (target < 0 || target >= snapshots.length) return;
    state.saving = true;
    api.activity.begin('local-history');
    try {
      await api.messages.replace(decodeMessages(snapshots[target]), { source: 'history', resetReasoning: true });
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
