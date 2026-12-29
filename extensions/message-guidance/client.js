import { reactive, watch } from 'vue';
import { withMessageExtension } from '@tavern/message-schema';
import {
  activeSwipeIndex,
  messageDate,
  messageExtensionValue,
  messageIsAssistant,
  messageIsSystem,
  messageIsUser
} from '@tavern/message-view';

export const GUIDANCE_EXTRA_KEY = 'messageGuidance';
export const GUIDANCE_BLOCK_ID = 'message-guidance.guidance';
export const DEFAULT_BEFORE = '[OOC: ';
export const DEFAULT_AFTER = ']';
export const VISIBILITY_SETTING = 'oocVisibility';
export const DEFAULT_VISIBILITY = 'hidden';
export const VISIBILITY_TOOLTIP = 'Chooses whether to show or hide the OOC input field that lets you guide the next reply.';
export const VISIBILITY_OPTIONS = [
  { id: 'shown', label: 'Shown', title: VISIBILITY_TOOLTIP },
  { id: 'hidden', label: 'Hidden', title: VISIBILITY_TOOLTIP }
];

function isSystemMessage(message) {
  return messageIsSystem(message);
}

function isUserMessage(message) {
  return messageIsUser(message);
}

export function isAssistantMessage(message) {
  return messageIsAssistant(message);
}

export function lastConversationIndex(messages) {
  if (!Array.isArray(messages)) return -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (!isSystemMessage(messages[index])) return index;
  }
  return -1;
}

export function guidanceTargetIndex(messages) {
  const lastIndex = lastConversationIndex(messages);
  if (lastIndex < 0) return -1;
  if (isAssistantMessage(messages[lastIndex])) return lastIndex;
  if (!isUserMessage(messages[lastIndex])) return -1;
  let index = lastIndex - 1;
  while (index >= 0 && isSystemMessage(messages[index])) index -= 1;
  return index >= 0 && isAssistantMessage(messages[index]) ? index : -1;
}

export function normalizeGuidance(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function storedGuidance(message) {
  return normalizeGuidance(messageExtensionValue(message, 'message-guidance')?.guidance);
}

function withGuidance(message, guidance) {
  return withMessageExtension(message, 'message-guidance', guidance ? { guidance } : undefined);
}

function messageSwipeKey(message) {
  return message.activeSwipeId || String(activeSwipeIndex(message));
}

export function wrapGuidance(before, after, text) {
  const guidance = normalizeGuidance(text);
  if (!guidance) return '';
  return `${typeof before === 'string' ? before : ''}${guidance}${typeof after === 'string' ? after : ''}`;
}

function messageKey(message, index) {
  const date = messageDate(message);
  return `${index}:${date}:${messageSwipeKey(message)}`;
}

export async function setup(api, extension) {
  const settings = await api.settings.define({
    id: extension.id,
    defaults: { [VISIBILITY_SETTING]: DEFAULT_VISIBILITY },
    normalize: value => ({
      [VISIBILITY_SETTING]: value?.[VISIBILITY_SETTING] === 'shown' ? 'shown' : 'hidden'
    }),
    fields: [{
      path: VISIBILITY_SETTING,
      type: 'enum',
      control: 'segmented',
      label: 'OOC input visibility by default',
      options: VISIBILITY_OPTIONS
    }]
  });

  const state = reactive({
    targetIndex: -1,
    actionIndex: -1,
    targetKey: '',
    visibilityKey: '',
    inline: false,
    text: '',
    stored: '',
    dirty: false,
    expanded: false
  });
  const visibilityOverrides = new Map();

  function chatVisibilityKey() {
    const chat = api.chat.get();
    return chat ? `${chat.characterId}/${chat.name}` : '';
  }

  function visibilityKey(message, index) {
    const date = messageDate(message) || `index-${index}`;
    return `${chatVisibilityKey()}|${date}|${messageSwipeKey(message)}`;
  }

  function defaultExpanded(message) {
    return Boolean(storedGuidance(message)) || settings.applied[VISIBILITY_SETTING] === 'shown';
  }

  function clear() {
    state.targetIndex = -1;
    state.actionIndex = -1;
    state.targetKey = '';
    state.visibilityKey = '';
    state.inline = false;
    state.text = '';
    state.stored = '';
    state.dirty = false;
    state.expanded = false;
  }

  function refresh(messages) {
    const list = Array.isArray(messages) ? messages : api.messages.get();
    const lastIndex = lastConversationIndex(list);
    const index = guidanceTargetIndex(list);
    const message = index >= 0 ? list[index] : null;
    if (!message) {
      clear();
      return;
    }
    // When a user turn follows the target assistant message, render the field inside that assistant message so the virtualized list measures its height.
    const inline = lastIndex > index;
    const key = messageKey(message, index);
    const nextVisibilityKey = visibilityKey(message, index);
    const stored = storedGuidance(message);
    state.actionIndex = lastIndex;
    state.inline = inline;
    if (index !== state.targetIndex || key !== state.targetKey || nextVisibilityKey !== state.visibilityKey) {
      state.targetIndex = index;
      state.targetKey = key;
      state.visibilityKey = nextVisibilityKey;
      state.text = stored;
      state.stored = stored;
      state.dirty = false;
      state.expanded = visibilityOverrides.has(state.visibilityKey)
        ? visibilityOverrides.get(state.visibilityKey)
        : defaultExpanded(message);
      return;
    }
    state.stored = stored;
    if (!state.dirty) state.text = stored;
    if (!visibilityOverrides.has(state.visibilityKey)) state.expanded = defaultExpanded(message);
  }

  function setText(value) {
    const text = typeof value === 'string' ? value : '';
    state.text = text;
    state.dirty = normalizeGuidance(text) !== state.stored;
  }

  async function flush() {
    const index = state.targetIndex;
    if (index < 0) return;
    const messages = api.messages.get();
    const message = messages[index];
    if (!isAssistantMessage(message) || messageKey(message, index) !== state.targetKey) return;
    const next = normalizeGuidance(state.text);
    const current = storedGuidance(message);
    if (next !== current) {
      const updated = withGuidance(message, next);
      await api.messages.update(index, updated, { source: 'message-guidance', scroll: false });
    }
    state.stored = next;
    state.text = next;
    state.dirty = false;
  }

  function guidanceTextFor(context = {}) {
    const messages = api.messages.get();
    const target = context?.targetMessage || null;
    if (target) {
      if (!isUserMessage(target) || isSystemMessage(target)) return '';
      const targetIndex = Number.isInteger(context?.targetIndex)
        ? context.targetIndex
        : messages.indexOf(target);
      let index = targetIndex - 1;
      while (index >= 0 && isSystemMessage(messages[index])) index -= 1;
      return index >= 0 && isAssistantMessage(messages[index])
        ? storedGuidance(messages[index])
        : '';
    }
    const last = lastConversationIndex(messages);
    if (last < 0 || !isUserMessage(messages[last])) return '';
    const index = guidanceTargetIndex(messages);
    return index >= 0 ? storedGuidance(messages[index]) : '';
  }

  function renderGuidanceBlock(context, block) {
    const guidance = guidanceTextFor(context);
    if (!guidance) return '';
    return wrapGuidance(block?.before, block?.after, guidance);
  }

  const GuidanceToggle = {
    template: `
      <button
        type="button"
        class="action-btn message-guidance-toggle"
        :class="{ active: expanded }"
        :title="expanded ? 'Hide OOC guidance' : 'Show OOC guidance'"
        :aria-label="expanded ? 'Hide OOC guidance' : 'Show OOC guidance'"
        :aria-pressed="expanded"
        :disabled="busy"
        @click.stop="toggle"
      >
        <span class="icon icon-guidance" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      expanded() {
        return state.expanded;
      },
      busy() {
        return api.activity.busy.value;
      }
    },
    methods: {
      toggle() {
        state.expanded = !state.expanded;
        if (state.visibilityKey) visibilityOverrides.set(state.visibilityKey, state.expanded);
      }
    }
  };

  const GuidanceField = {
    template: `
      <div v-if="expanded" class="message-guidance-field" :class="{ 'is-inline': inline }">
        <textarea
          v-autosize
          :value="text"
          :disabled="busy || !active"
          rows="1"
          class="message-guidance-input"
          placeholder="OOC: "
          aria-label="Guidance for the next reply"
          @input="onInput"
        ></textarea>
      </div>
    `,
    computed: {
      text() {
        return state.text;
      },
      expanded() {
        return state.expanded;
      },
      inline() {
        return state.inline;
      },
      active() {
        return state.targetIndex >= 0;
      },
      busy() {
        return api.activity.busy.value;
      }
    },
    methods: {
      onInput(event) {
        setText(event.target.value);
      }
    }
  };

  const disposers = [
    api.ui.registerActionButton({
      id: 'message-guidance.toggle',
      component: GuidanceToggle,
      scope: 'last',
      menu: false,
      defaultPlacement: 'message',
      label: 'OOC guidance',
      description: 'Shows or hides the out-of-character guidance field for the last message.',
      icon: 'icon-guidance',
      order: 60,
      when: ({ index }) => state.targetIndex >= 0 && index === state.actionIndex
    }),
    api.ui.registerAnchor({
      anchor: 'chat.messages.after',
      id: 'message-guidance.field',
      component: GuidanceField,
      order: 40,
      when: () => !state.inline
    }),
    api.ui.registerAnchor({
      anchor: 'message.body.after',
      id: 'message-guidance.field.inline',
      component: GuidanceField,
      order: 40,
      when: ({ index }) => state.inline && index === state.targetIndex
    }),
    api.ui.registerSettingsPanel({
      extension,
      settings,
      category: 'chat',
      keywords: 'OOC guidance direction steer next reply',
      order: 20
    }),
    api.context.registerBlock({
      id: GUIDANCE_BLOCK_ID,
      label: 'Message guidance',
      description: 'Placed here by the Message Guidance extension and cannot be removed. Renders the OOC guidance written under the nearest character message.',
      text: '',
      role: 'user',
      place: 'afterKind',
      afterKind: 'input',
      requires: 'message-guidance',
      removable: false,
      wrapper: true,
      mergeText: true,
      before: DEFAULT_BEFORE,
      after: DEFAULT_AFTER,
      renderNote: 'Rendered from the OOC guidance stored on the nearest character message.',
      render: renderGuidanceBlock,
      include: context => Boolean(guidanceTextFor(context)),
      inactive: context => guidanceTextFor(context) ? '' : 'No guidance for the next reply',
      order: 60
    }),
    api.chat.registerFlush({
      id: 'message-guidance.flush',
      flush
    }),
    api.events.on('chatOpened', payload => refresh(payload?.messages)),
    api.events.on('messagesChanged', payload => refresh(payload?.messages)),
    api.events.on('chatClosed', () => clear()),
    watch(() => settings.applied[VISIBILITY_SETTING], () => {
      if (state.targetIndex < 0 || visibilityOverrides.has(state.visibilityKey)) return;
      const message = api.messages.get()[state.targetIndex];
      if (isAssistantMessage(message)) state.expanded = defaultExpanded(message);
    }),
    settings.dispose
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
