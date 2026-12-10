import { reactive, watch } from 'vue';

export const GUIDANCE_EXTRA_KEY = 'messageGuidance';
export const WRAPPER_PROMPT_ID = 'message-guidance.wrapper';
export const DEFAULT_BEFORE = '\n\n[OOC: ';
export const DEFAULT_AFTER = ']';
export const WRAPPER_LABEL = 'Guidance';
export const VISIBILITY_SETTING = 'oocVisibility';
export const DEFAULT_VISIBILITY = 'hidden';
export const VISIBILITY_TOOLTIP = 'Chooses whether to show or hide the OOC input field that lets you guide the next reply.';
export const VISIBILITY_OPTIONS = [
  { id: 'shown', label: 'Shown', title: VISIBILITY_TOOLTIP },
  { id: 'hidden', label: 'Hidden', title: VISIBILITY_TOOLTIP }
];

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isAssistantMessage(message) {
  return Boolean(message) && message.is_user !== true && message.is_system !== true;
}

export function lastConversationIndex(messages) {
  if (!Array.isArray(messages)) return -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (!messages[index]?.is_system) return index;
  }
  return -1;
}

export function guidanceTargetIndex(messages) {
  const lastIndex = lastConversationIndex(messages);
  if (lastIndex < 0) return -1;
  if (isAssistantMessage(messages[lastIndex])) return lastIndex;
  if (messages[lastIndex]?.is_user !== true) return -1;
  let index = lastIndex - 1;
  while (index >= 0 && messages[index]?.is_system) index -= 1;
  return index >= 0 && isAssistantMessage(messages[index]) ? index : -1;
}

export function normalizeGuidance(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function storedGuidance(message) {
  return normalizeGuidance(message?.extra?.[GUIDANCE_EXTRA_KEY]);
}

export function wrapGuidance(before, after, text) {
  const guidance = normalizeGuidance(text);
  if (!guidance) return '';
  return `${typeof before === 'string' ? before : ''}${guidance}${typeof after === 'string' ? after : ''}`;
}

function messageKey(message, index) {
  const sendDate = typeof message?.send_date === 'string' ? message.send_date : '';
  const swipeId = Number.isInteger(message?.swipe_id) ? message.swipe_id : 0;
  return `${index}:${sendDate}:${swipeId}`;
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
    const date = typeof message?.send_date === 'string' && message.send_date
      ? message.send_date
      : `index-${index}`;
    const swipe = Number.isInteger(message?.swipe_id) ? message.swipe_id : 0;
    return `${chatVisibilityKey()}|${date}|${swipe}`;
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
      const extra = isPlainObject(message.extra) ? { ...message.extra } : {};
      if (next) extra[GUIDANCE_EXTRA_KEY] = next;
      else delete extra[GUIDANCE_EXTRA_KEY];
      messages[index] = { ...message, extra };
      await api.messages.replace(messages, { source: 'message-guidance', scroll: false });
    }
    state.stored = next;
    state.text = next;
    state.dirty = false;
  }

  function guidanceWrapper() {
    try {
      const resolved = api.context.prompt(WRAPPER_PROMPT_ID);
      return {
        before: typeof resolved?.before === 'string' ? resolved.before : DEFAULT_BEFORE,
        after: typeof resolved?.after === 'string' ? resolved.after : DEFAULT_AFTER
      };
    } catch (error) {
      console.error('Message guidance prompt failed', error);
      return { before: DEFAULT_BEFORE, after: DEFAULT_AFTER };
    }
  }

  function applyTransform(messages) {
    if (!Array.isArray(messages) || messages.length === 0) return messages;
    const lastIndex = messages.length - 1;
    const request = messages[lastIndex];
    if (!request || request.is_user !== true || request.is_system === true) return messages;
    let sourceIndex = lastIndex - 1;
    while (sourceIndex >= 0 && messages[sourceIndex]?.is_system) sourceIndex -= 1;
    if (sourceIndex < 0) return messages;
    const source = messages[sourceIndex];
    if (!isAssistantMessage(source)) return messages;
    const guidance = storedGuidance(source);
    if (!guidance) return messages;
    const wrapper = guidanceWrapper();
    const wrapped = wrapGuidance(wrapper.before, wrapper.after, guidance);
    if (!wrapped) return messages;
    const text = typeof request.mes === 'string' ? request.mes : '';
    const newline = /^[\r\n]/.test(wrapper.before) ? '' : '\n\n';
    const transformed = messages.slice();
    transformed[lastIndex] = {
      ...request,
      mes: text ? `${text}${newline}${wrapped}` : wrapped
    };
    return transformed;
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
      <div class="message-guidance-field" :class="{ 'is-hidden': !expanded, 'is-inline': inline }" :aria-hidden="!expanded">
        <textarea
          v-autosize
          :value="text"
          :tabindex="expanded ? 0 : -1"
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
      order: 25,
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
    api.context.registerPrompt({
      id: WRAPPER_PROMPT_ID,
      label: 'Message Guidance',
      description: 'Wraps the guidance written under a message. It is not sent on its own.',
      role: 'user',
      before: DEFAULT_BEFORE,
      after: DEFAULT_AFTER,
      wrapperLabel: WRAPPER_LABEL,
      order: 60,
      hideRole: true
    }),
    api.prompt.registerTransform({
      id: 'message-guidance.prompt',
      order: 30,
      apply: applyTransform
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
