import { computed, reactive } from 'vue';

const MAX_SNAPSHOTS = 50;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

function byteLength(value) {
  let bytes = 0;
  const text = String(value ?? '');
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function encodeMessages(messages, previous) {
  const list = Array.isArray(messages) ? messages : [];
  let bytes = 0;
  const parts = list.map((message, index) => {
    const text = JSON.stringify(message) ?? 'null';
    const cached = previous?.parts[index];
    const value = cached === text ? cached : text;
    bytes += byteLength(value);
    return value;
  });
  return { parts, bytes };
}

function decodeMessages(snapshot) {
  if (!Array.isArray(snapshot?.parts)) return [];
  return snapshot.parts.map(part => JSON.parse(part));
}

function sameMessages(snapshot, messages) {
  const list = Array.isArray(messages) ? messages : [];
  if (!Array.isArray(snapshot?.parts) || snapshot.parts.length !== list.length) return false;
  return snapshot.parts.every((part, index) => part === (JSON.stringify(list[index]) ?? 'null'));
}

function chatKey(chat) {
  const characterId = typeof chat?.characterId === 'string' ? chat.characterId : '';
  const name = typeof chat?.name === 'string' ? chat.name : '';
  return characterId && name ? `${characterId}/${name}` : null;
}

export function setup(api) {
  const state = reactive({
    index: -1,
    length: 0,
    saving: false
  });
  const byChat = new Map();
  let active = { snapshots: [], index: -1, used: 0 };
  let activeKey = null;

  function syncState() {
    state.index = active.index;
    state.length = active.snapshots.length;
  }

  function trimBudget(keepKey) {
    const total = () => {
      let bytes = 0;
      for (const entry of byChat.values()) {
        for (const snapshot of entry.snapshots) bytes += snapshot.bytes;
      }
      return bytes;
    };
    let size = total();
    if (size <= MAX_TOTAL_BYTES) return;

    const others = () => [...byChat.entries()]
      .filter(([key]) => key !== keepKey)
      .sort((left, right) => (left[1].used || 0) - (right[1].used || 0));

    while (size > MAX_TOTAL_BYTES) {
      const candidate = others().find(([, entry]) => entry.snapshots.length > 1);
      if (!candidate) break;
      const [, entry] = candidate;
      size -= entry.snapshots.shift().bytes;
      entry.index = Math.max(0, Math.min(entry.index - 1, entry.snapshots.length - 1));
    }

    while (size > MAX_TOTAL_BYTES) {
      const [key, entry] = others()[0] || [];
      if (!key) break;
      for (const snapshot of entry.snapshots) size -= snapshot.bytes;
      byChat.delete(key);
    }

    const current = byChat.get(keepKey);
    while (current && size > MAX_TOTAL_BYTES && current.snapshots.length > 1) {
      size -= current.snapshots.shift().bytes;
      current.index = Math.max(0, Math.min(current.index - 1, current.snapshots.length - 1));
    }

    if (current === active) syncState();
  }

  function reset(messages) {
    active.snapshots = [encodeMessages(messages, null)];
    active.index = 0;
    active.used = Date.now();
    syncState();
  }

  function open(payload) {
    const key = chatKey(payload?.chat);
    const saved = key ? byChat.get(key) : null;
    if (saved && saved.snapshots.length > 0) {
      const index = Math.min(Math.max(saved.index, 0), saved.snapshots.length - 1);
      if (sameMessages(saved.snapshots[index], payload?.messages)) {
        active = saved;
        activeKey = key;
        active.index = index;
        active.used = Date.now();
        syncState();
        return;
      }
    }
    active = { snapshots: [], index: -1, used: Date.now() };
    activeKey = key;
    if (key) byChat.set(key, active);
    reset(payload?.messages);
  }

  function close() {
    if (activeKey) {
      active.used = Date.now();
      trimBudget(activeKey);
    }
    active = { snapshots: [], index: -1, used: 0 };
    activeKey = null;
    syncState();
  }

  function clear() {
    active = { snapshots: [], index: -1, used: 0 };
    activeKey = null;
    byChat.clear();
    syncState();
  }

  function record(messages) {
    const trimmed = active.snapshots.slice(0, active.index + 1);
    const previous = trimmed[trimmed.length - 1] || null;
    const next = encodeMessages(messages, previous);
    if (previous && previous.parts.length === next.parts.length && next.parts.every((part, index) => part === previous.parts[index])) return;
    trimmed.push(next);
    if (trimmed.length > MAX_SNAPSHOTS) trimmed.shift();
    active.snapshots = trimmed;
    active.index = trimmed.length - 1;
    active.used = Date.now();
    if (activeKey) trimBudget(activeKey);
    syncState();
  }

  const canUndo = computed(() => state.index > 0 && !state.saving && !api.activity.busy.value);
  const canRedo = computed(() => state.index >= 0 && state.index < state.length - 1 && !state.saving && !api.activity.busy.value);

  async function applyHistory(target) {
    if (state.saving || api.activity.isBusy()) return;
    if (target < 0 || target >= active.snapshots.length) return;
    state.saving = true;
    api.activity.begin('local-history');
    try {
      await api.messages.replace(decodeMessages(active.snapshots[target]), { source: 'history', resetReasoning: true });
      active.index = target;
      active.used = Date.now();
      syncState();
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
        <icon-button icon="icon-undo" label="Undo" :disabled="!undoEnabled" @click="undo"></icon-button>
        <icon-button icon="icon-redo" label="Redo" :disabled="!redoEnabled" @click="redo"></icon-button>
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
    api.events.on('chatOpened', payload => open(payload || {})),
    api.events.on('chatClosed', () => close()),
    api.events.on('messagesChanged', payload => {
      if (payload.source !== 'history') record(payload.messages);
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
    clear();
  };
}
