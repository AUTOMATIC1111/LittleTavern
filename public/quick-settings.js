import { findSettingField } from './setting-fields.js';
import { NUMERIC_UI_SETTINGS } from './ui-settings-schema.js';

const definitions = [
  {
    id: 'ui:fontScale',
    key: 'fontScale',
    label: 'Font scale',
    kind: 'number',
    step: 0.05,
    unit: 'x',
    description: 'Scales the interface text size.'
  },
  {
    id: 'ui:animations',
    key: 'animations',
    label: 'Animations',
    kind: 'enum',
    description: 'Controls whether interface animations play or follow the system Reduce Motion preference.',
    options: [
      { id: 'allow', label: 'Allow' },
      { id: 'suppress', label: 'Suppress' },
      { id: 'system', label: 'Use system setting' }
    ]
  },
  {
    id: 'chat:autoLoadLastChat',
    key: 'autoLoadLastChat',
    label: 'Restore last chat',
    kind: 'boolean',
    description: 'Open your last chat when the app starts, and the most recent chat when you select a character.'
  },
  {
    id: 'chat:allowImages',
    key: 'allowImages',
    label: 'Show images',
    kind: 'boolean',
    description: 'Render image links in messages and previews.'
  },
  {
    id: 'chats:chatSearchMode',
    key: 'chatSearchMode',
    label: 'Chat search',
    kind: 'enum',
    description: 'Search the latest message excerpt only, or the whole message history.',
    options: [
      { id: 'latest', label: 'Last message' },
      { id: 'full', label: 'Whole chat' }
    ]
  },
  {
    id: 'chat:renderChatHtml',
    key: 'renderChatHtml',
    label: 'Render HTML in chat',
    kind: 'boolean',
    description: 'Render sanitized HTML from cards and model output in messages and greetings.'
  },
  {
    id: 'chat:chatWidth',
    key: 'chatWidth',
    label: 'Chat width',
    kind: 'number',
    step: 1,
    unit: '%',
    description: 'Sets how wide the chat column is.'
  },
  {
    id: 'chat:minMountedMessages',
    key: 'minMountedMessages',
    label: 'Mounted messages',
    kind: 'number',
    step: 5,
    description: 'Messages kept in the page at once. Very tall messages keep fewer so scrolling stays fast. Higher values let browser find reach further back.'
  },
  {
    id: 'chat:reasoningMode',
    key: 'reasoningMode',
    label: 'Show reasoning',
    kind: 'enum',
    description: 'Controls when model reasoning is shown.',
    options: [
      { id: 'hidden', label: 'Hidden' },
      { id: 'streaming', label: 'When streaming' },
      { id: 'always', label: 'Always' }
    ]
  },
  {
    id: 'chat:prefillProgress',
    key: 'prefillProgress',
    label: 'Show prefill progress',
    kind: 'enum',
    description: 'Show how much of the prompt has been read before the reply starts.',
    options: [
      { id: 'off', label: 'No' },
      { id: 'percent', label: 'Percentage only' },
      { id: 'full', label: 'Full' }
    ]
  },
  {
    id: 'buttons:hideMessageButtons',
    key: 'hideMessageButtons',
    label: 'Hide message buttons until hover',
    kind: 'boolean',
    description: 'Show edit, regenerate, and other message buttons only when hovering over a message.'
  },
  {
    id: 'buttons:chatboxMaxButtons',
    key: 'chatboxMaxButtons',
    label: 'Max buttons in chatbox',
    kind: 'number',
    step: 1,
    description: 'How many buttons fit in the chatbox before the rest move into the (...) menu. The menu button counts toward the limit.'
  },
  {
    id: 'buttons:messageMaxButtons',
    key: 'messageMaxButtons',
    label: 'Max buttons in message',
    kind: 'number',
    step: 1,
    description: 'How many buttons fit on a message before the rest move into the (...) menu. The menu button counts toward the limit.'
  },
  {
    id: 'characters:characterPageSize',
    key: 'characterPageSize',
    label: 'Characters per page',
    kind: 'number',
    step: 1,
    description: 'How many characters the character list shows on each page.'
  },
  {
    id: 'characters:renderNotesHtml',
    key: 'renderNotesHtml',
    label: 'Render HTML in Creator\'s notes',
    kind: 'boolean',
    description: 'Show the rendered Creator\'s notes preview with markdown, HTML, and CSS.'
  },
  {
    id: 'context:lorebooksEnabled',
    key: 'lorebooksEnabled',
    label: 'Enable lorebooks',
    kind: 'boolean',
    description: 'Insert activated lorebook entries into generated prompts. Individual lorebooks can still be turned off in the character editor.'
  },
  {
    id: 'context:allowDisruptiveContext',
    key: 'allowDisruptiveContext',
    label: 'Allow disruptive context positioning',
    kind: 'boolean',
    description: 'When off, dynamic content such as keyword-activated lorebook entries is moved after the chat history to preserve the prompt cache. Constant entries and static sections stay in place.'
  },
  {
    id: 'context:maxContextDepth',
    key: 'maxContextDepth',
    label: 'Max insertion depth',
    kind: 'number',
    step: 1,
    description: 'Author notes and depth lorebook entries deeper than this are treated as this depth. Larger values stay in the editor.'
  },
  {
    id: 'tools:toolCalling',
    key: 'toolCalling',
    label: 'Tool calling',
    kind: 'enum',
    description: 'Whether function tool definitions are sent and proper tool calls are run.',
    options: [
      {
        id: 'enabled',
        label: 'Enable',
        description: 'Send function tool definitions to the model and run the calls it returns. Inline macros are controlled separately.'
      },
      {
        id: 'disabled',
        label: 'Disable',
        description: 'Never send function tool definitions or run proper tool calls. Inline macros can still be used when Inline macros is not disabled.'
      }
    ]
  },
  {
    id: 'tools:inlineMacros',
    key: 'inlineMacros',
    label: 'Inline macros',
    kind: 'enum',
    description: 'How inline macros are offered to the model.',
    options: [
      {
        id: 'with-fallbacks',
        label: 'With fallbacks',
        description: 'Advertise inline macros and send fallback function definitions for them when other function tools are available. The model prefers writing the macro.'
      },
      {
        id: 'without-fallbacks',
        label: 'Without fallbacks',
        description: 'Advertise inline macros but send no fallback function definitions. If the model cannot write a macro, the tool is unavailable.'
      },
      {
        id: 'disabled',
        label: 'Disable',
        description: 'Do not advertise or run inline macros. Inline tools are offered as normal function tools with their full descriptions instead. Requires Tool calling.'
      }
    ]
  },
  {
    id: 'tools:maxToolRounds',
    key: 'maxToolRounds',
    label: 'Max tool call rounds',
    kind: 'number',
    step: 1,
    description: 'How many tool call rounds a generation may run before it stops. Each round can contain one or more calls. 0 disables tool calls during generation.'
  },
  {
    id: 'toast:toastDuration',
    key: 'toastDuration',
    label: 'Toast duration',
    kind: 'number',
    step: 0.5,
    unit: 's',
    description: 'How long a toast stays on screen before it leaves.'
  },
  {
    id: 'toast:toastAnimation',
    key: 'toastAnimation',
    label: 'Animation speed',
    kind: 'number',
    step: 10,
    unit: 'ms',
    description: 'How long the entrance and exit animations take.'
  }
];

export const QUICK_CORE_SETTINGS = Object.freeze(definitions.map(item => {
  const bounds = NUMERIC_UI_SETTINGS[item.key];
  return Object.freeze({
    ...item,
    slider: item.kind === 'number' ? item.slider !== false : false,
    min: bounds?.min,
    max: bounds?.max,
    integer: bounds?.integer === true
  });
}));

const byId = new Map(QUICK_CORE_SETTINGS.map(item => [item.id, item]));

export function quickCoreSetting(id) {
  return byId.get(id) || null;
}

export const QUICK_PIN_PREFIX = Object.freeze({
  active: 'conn:active',
  model: 'conn:model',
  timeout: 'conn:timeout',
  adjacent: 'conn:merge:adjacent',
  system: 'conn:merge:system',
  param: 'conn:param:',
  extras: 'conn:extras',
  extension: 'ext:'
});

export const QUICK_SELECTION_PINS = Object.freeze({
  connection: QUICK_PIN_PREFIX.active,
  context: 'context:active',
  template: 'tmpl:active'
});

export function extensionPinId(extensionId, path) {
  return `${QUICK_PIN_PREFIX.extension}${extensionId}:${path}`;
}

export function parseExtensionPin(id) {
  if (typeof id !== 'string' || !id.startsWith(QUICK_PIN_PREFIX.extension)) return null;
  const rest = id.slice(QUICK_PIN_PREFIX.extension.length);
  const colon = rest.indexOf(':');
  if (colon <= 0 || colon === rest.length - 1) return null;
  return { extensionId: rest.slice(0, colon), path: rest.slice(colon + 1) };
}

export function quickParamPinId(name) {
  return `${QUICK_PIN_PREFIX.param}${name}`;
}

const CONNECTION_LABELS = Object.freeze({
  [QUICK_PIN_PREFIX.active]: 'Connection',
  [QUICK_PIN_PREFIX.model]: 'Model',
  [QUICK_PIN_PREFIX.timeout]: 'Timeout',
  [QUICK_PIN_PREFIX.adjacent]: 'Adjacent messages from same role',
  [QUICK_PIN_PREFIX.system]: 'System message in the middle of chat',
  [QUICK_PIN_PREFIX.extras]: 'Extra parameters'
});

const SELECTION_LABELS = Object.freeze({
  [QUICK_SELECTION_PINS.context]: 'Context',
  [QUICK_SELECTION_PINS.template]: 'Template'
});

export function quickPinLabel(id, fallback = '') {
  const core = quickCoreSetting(id);
  if (core) return core.label;
  if (CONNECTION_LABELS[id]) return CONNECTION_LABELS[id];
  if (SELECTION_LABELS[id]) return SELECTION_LABELS[id];
  if (typeof id === 'string' && id.startsWith(QUICK_PIN_PREFIX.param)) {
    return id.slice(QUICK_PIN_PREFIX.param.length);
  }
  const extension = parseExtensionPin(id);
  if (extension) {
    const found = findSettingField(extension.extensionId, extension.path);
    if (found) return found.field.label;
    return fallback || extension.path;
  }
  return fallback || id;
}
