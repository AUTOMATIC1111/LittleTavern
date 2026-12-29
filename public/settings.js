import { normalizeFieldDescriptors } from './field-descriptors.js';

const definitions = [
  {
    pinId: 'ui:fontScale',
    category: 'interface',
    path: 'fontScale',
    type: 'number',
    label: 'Font scale',
    min: 0.8,
    max: 1.4,
    step: 0.05,
    unit: 'x',
    default: 1,
    description: 'Scales the interface text size.'
  },
  {
    pinId: 'ui:animations',
    category: 'interface',
    path: 'animations',
    type: 'enum',
    label: 'Animations',
    default: 'system',
    description: 'Controls whether interface animations play or follow the system Reduce Motion preference.',
    options: [
      { id: 'allow', label: 'Allow', description: 'Play interface animations.' },
      { id: 'suppress', label: 'Suppress', description: 'Disable interface animations.' },
      {
        id: 'system',
        label: 'Use system setting',
        description: context => `Follow the system Reduce Motion preference. The system currently reports: ${context?.systemReduceMotion ? 'Reduce Motion is on' : 'Reduce Motion is off'}.`
      }
    ]
  },
  {
    pinId: 'ui:portraitTabs',
    category: 'interface',
    path: 'portraitTabs',
    type: 'enum',
    label: 'Full-size character display',
    default: 'chat',
    description: 'Click character\'s portrait to see full-size image on the left; this setting decides if it\'s hidden on tabs other than CHAT.',
    options: [
      { id: 'chat', label: 'Only when in CHAT tab' },
      { id: 'all', label: 'In all tabs' }
    ]
  },
  {
    pinId: 'ui:tokenCounting',
    category: 'interface',
    path: 'tokenCounting',
    type: 'enum',
    label: 'Token counting',
    default: 'backend',
    description: 'How places that count tokens on their own estimate them.',
    hint: 'Only affects places that count tokens on their own, such as character editor fields. Places that also receive token counts from model responses, such as the prompt context map, always try exact backend counts first.',
    options: [
      { id: 'backend', label: 'Use backend' },
      { id: 'approximate', label: 'Approximate' }
    ]
  },
  {
    pinId: 'ui:settingExplanation',
    category: 'interface',
    path: 'settingExplanation',
    type: 'enum',
    label: 'Setting entry explanation',
    default: 'question',
    description: 'Controls how setting entry explanations are displayed.',
    options: [
      { id: 'tooltip', label: 'Mouseover tooltip' },
      { id: 'question', label: 'Question mark tooltip' },
      { id: 'below', label: 'Below' }
    ]
  },
  {
    pinId: 'chat:autoLoadLastChat',
    category: 'chat',
    path: 'autoLoadLastChat',
    type: 'boolean',
    label: 'Restore last chat',
    default: true,
    description: 'Open your last chat when the app starts, and the most recent chat when you select a character.'
  },
  {
    pinId: 'chat:allowImages',
    category: 'chat',
    path: 'allowImages',
    type: 'boolean',
    label: 'Show images',
    default: true,
    description: 'Render image links in messages and previews.'
  },
  {
    pinId: 'chat:renderChatHtml',
    category: 'chat',
    path: 'renderChatHtml',
    type: 'boolean',
    label: 'Render HTML in chat',
    default: true,
    description: 'Render sanitized HTML from cards and model output in messages and greetings.'
  },
  {
    pinId: 'chat:chatWidth',
    category: 'chat',
    path: 'chatWidth',
    type: 'integer',
    label: 'Chat width',
    min: 30,
    max: 80,
    step: 1,
    unit: '%',
    default: 56,
    description: 'Sets how wide the chat column is.'
  },
  {
    pinId: 'chat:minMountedMessages',
    category: 'chat',
    path: 'minMountedMessages',
    type: 'integer',
    label: 'Mounted messages',
    min: 5,
    max: 300,
    step: 5,
    multiple: 5,
    default: 120,
    description: 'Messages kept in the page at once. Very tall messages keep fewer so scrolling stays fast. Higher values let browser find reach further back.'
  },
  {
    pinId: 'chat:reasoningMode',
    category: 'chat',
    path: 'reasoningMode',
    type: 'enum',
    label: 'Show reasoning',
    default: 'streaming',
    description: 'Controls when model reasoning is shown.',
    options: [
      { id: 'hidden', label: 'Hidden' },
      { id: 'streaming', label: 'When streaming' },
      { id: 'always', label: 'Always' }
    ]
  },
  {
    pinId: 'chat:prefillProgress',
    category: 'chat',
    path: 'prefillProgress',
    type: 'enum',
    label: 'Show prefill progress',
    default: 'full',
    description: 'Show how much of the prompt has been read before the reply starts.',
    options: [
      { id: 'off', label: 'No' },
      { id: 'percent', label: 'Percentage only' },
      { id: 'full', label: 'Full' }
    ]
  },
  {
    pinId: 'chat:continueWithoutPrefill',
    category: 'chat',
    path: 'continueWithoutPrefill',
    type: 'enum',
    label: 'Continue without prefill',
    default: 'message',
    description: 'How a continuation starts when the active backend cannot natively continue an open assistant message. Native prefill still takes priority. User message adds the continuation prompt as a normal user message after the partial reply. Fake tool call keeps the partial reply as the last assistant content, attaches a synthetic sync_output call to it, and follows that with a tool result containing the continuation prompt. The fake call exists only in the request and is not stored in the chat. Fake tool call is skipped when the backend does not support function tools, Tool calling is disabled, or Max tool call rounds is 0. Continuing a user message always uses a user message.',
    keywords: 'continuation continue prefill tool sync_output',
    options: [
      {
        id: 'message',
        label: 'User message',
        description: 'Add the continuation prompt as a user message after the partial reply, like a normal reply request. The model answers as a new assistant turn, and continuation buffering removes any repeated prefix. Works on every chat backend.'
      },
      {
        id: 'tool',
        label: 'Fake tool call',
        description: 'Attach a synthetic sync_output function call to the partial assistant reply and follow it with a tool result containing {"status":"ok","instruction":"..."} built from the continuation prompt. This keeps real tools available and keeps the partial reply in the assistant role. Another sync_output call receives the same result. It is still an instruction rather than token-level prefill.'
      }
    ]
  },
  {
    pinId: 'chats:chatSearchMode',
    category: 'chats',
    path: 'chatSearchMode',
    type: 'enum',
    label: 'Chat search',
    default: 'latest',
    description: 'Search the latest message excerpt only, or the whole message history.',
    hint: 'Last message searches names and the latest message excerpt already loaded in the sidebar. Whole chat reads the chat files on the server and matches every message, once per change.',
    options: [
      { id: 'latest', label: 'Last message' },
      { id: 'full', label: 'Whole chat' }
    ]
  },
  {
    pinId: 'ui:archivedChatRetentionDays',
    category: 'chats',
    path: 'archivedChatRetentionDays',
    type: 'integer',
    label: 'Delete archived chats older than',
    min: 0,
    max: 30,
    step: 1,
    unit: 'days',
    default: 7,
    panel: false,
    canPin: false,
    description: 'Archived chats older than this are deleted during cleanup.'
  },
  {
    pinId: 'buttons:hideMessageButtons',
    category: 'buttons',
    path: 'hideMessageButtons',
    type: 'boolean',
    label: 'Hide message buttons until hover',
    default: true,
    description: 'Show edit, regenerate, and other message buttons only when hovering over a message. Touch screens keep them visible.'
  },
  {
    pinId: 'buttons:chatboxMaxButtons',
    category: 'buttons',
    path: 'chatboxMaxButtons',
    type: 'integer',
    label: 'Max buttons in chatbox',
    min: 1,
    max: 10,
    step: 1,
    default: 4,
    description: 'How many buttons fit in the chatbox before the rest move into the (...) menu. The menu button counts toward the limit.'
  },
  {
    pinId: 'buttons:messageMaxButtons',
    category: 'buttons',
    path: 'messageMaxButtons',
    type: 'integer',
    label: 'Max buttons in message',
    min: 1,
    max: 10,
    step: 1,
    default: 10,
    description: 'How many buttons fit on a message before the rest move into the (...) menu. The menu button counts toward the limit.'
  },
  {
    pinId: 'tabs:mobileTabs',
    category: 'tabs',
    path: 'mobileTabs',
    type: 'enum',
    label: 'On mobile',
    default: 'dropdown',
    description: 'Controls how the top tabs behave on small screens.',
    options: [
      {
        id: 'follow',
        label: 'Follow layout',
        description: 'Use the same tab placements and order on mobile as on desktop.'
      },
      {
        id: 'dropdown',
        label: 'Move to dropdown',
        description: 'Keep the current mobile layout: Chats and Characters stay in the top bar and most other side tabs move into the dropdown.'
      }
    ]
  },
  {
    pinId: 'characters:characterPageSize',
    category: 'characters',
    path: 'characterPageSize',
    type: 'integer',
    label: 'Characters per page',
    min: 5,
    max: 25,
    step: 1,
    default: 20,
    description: 'How many characters the character list shows on each page.'
  },
  {
    pinId: 'characters:renderNotesHtml',
    category: 'characters',
    path: 'renderNotesHtml',
    type: 'boolean',
    label: 'Render HTML in Creator\'s notes',
    default: true,
    description: 'Show the rendered Creator\'s notes preview with markdown, HTML, and CSS.'
  },
  {
    pinId: 'card-import:cardImportMaxCardMb',
    category: 'card-import',
    path: 'cardImportMaxCardMb',
    type: 'integer',
    label: 'Max card file size',
    min: 1,
    max: 1024,
    step: 1,
    unit: 'MB',
    default: 32,
    description: 'Maximum upload size for PNG and JSON character cards.',
    keywords: 'card import limit cap maximum size megabytes png json chat'
  },
  {
    pinId: 'card-import:cardImportMaxCharxMb',
    category: 'card-import',
    path: 'cardImportMaxCharxMb',
    type: 'integer',
    label: 'Max .charx archive size',
    min: 1,
    max: 1024,
    step: 1,
    unit: 'MB',
    default: 256,
    description: 'Maximum upload size for .charx character card archives.',
    keywords: 'card import charx risu archive limit cap maximum size megabytes'
  },
  {
    pinId: 'card-import:cardImportMaxImageMb',
    category: 'card-import',
    path: 'cardImportMaxImageMb',
    type: 'integer',
    label: 'Max single .charx image size',
    min: 1,
    max: 512,
    step: 1,
    unit: 'MB',
    default: 32,
    description: 'Maximum size of one bundled .charx image or main icon. Larger images are skipped.',
    keywords: 'card import charx risu image media asset size limit cap maximum megabytes'
  },
  {
    pinId: 'card-import:charxUnusedMedia',
    category: 'card-import',
    path: 'charxUnusedMedia',
    type: 'enum',
    label: 'Unused .charx media',
    default: 'keep',
    description: 'What to do with bundled .charx images that are not linked from the card.',
    hint: 'Discard keeps only images referenced by embeded:// links in card fields, greetings, or lorebooks. Keep imports every supported image.',
    keywords: 'card import charx risu media images assets unused discard keep remove strip',
    options: [
      { id: 'keep', label: 'Keep', description: 'Import every supported image bundled in the .charx archive.' },
      { id: 'discard', label: 'Discard', description: 'Skip bundled images that no card field links to with an embeded:// link.' }
    ]
  },
  {
    pinId: 'card-import:charxMaxAssets',
    category: 'card-import',
    path: 'charxMaxAssets',
    type: 'integer',
    label: 'Max .charx images',
    min: 1,
    max: 20000,
    step: 1,
    default: 5000,
    description: 'Maximum bundled images considered during a .charx import. Images beyond the limit are skipped.',
    keywords: 'card import charx risu limit cap maximum count assets media images'
  },
  {
    pinId: 'card-import:charxMaxTotalMb',
    category: 'card-import',
    path: 'charxMaxTotalMb',
    type: 'integer',
    label: 'Max total .charx image size',
    min: 1,
    max: 2048,
    step: 1,
    unit: 'MB',
    default: 512,
    description: 'Maximum combined uncompressed size of images saved from one .charx card. Images that would exceed the limit are skipped.',
    keywords: 'card import charx risu limit cap maximum size megabytes media images'
  },
  {
    pinId: 'card-import:cardImportCharxAvatar',
    category: 'card-import',
    path: 'cardImportCharxAvatar',
    type: 'boolean',
    label: 'Import .charx main icon as avatar',
    default: true,
    description: 'Save the main icon from a .charx card as the character avatar.',
    keywords: 'card import charx risu avatar icon main image'
  },
  {
    pinId: 'card-import:cardImportResizeAvatar',
    category: 'card-import',
    path: 'cardImportResizeAvatar',
    type: 'boolean',
    label: 'Resize imported avatars',
    default: true,
    description: 'Downscale imported card avatars to fit 512 by 1024 when image resizing is available.',
    keywords: 'card import avatar resize downscale image dimensions'
  },
  {
    pinId: 'card-import:cardImportRewriteRisuTags',
    category: 'card-import',
    path: 'cardImportRewriteRisuTags',
    type: 'boolean',
    label: 'Rewrite Risu image tags',
    default: true,
    description: 'Convert static Risu <img="name"> tags in greetings to embedded markdown image links when they match a bundled image.',
    keywords: 'card import charx risu image tags rewrite convert markdown'
  },
  {
    pinId: 'card-import:cardImportKeepDisabledLorebook',
    category: 'card-import',
    path: 'cardImportKeepDisabledLorebook',
    type: 'boolean',
    label: 'Keep disabled lorebook entries',
    default: true,
    description: 'Import disabled entries from the character book as disabled. When off, disabled entries are skipped.',
    keywords: 'card import lorebook entries disabled enabled skip filter'
  },
  {
    pinId: 'card-import:cardImportOpenAfterImport',
    category: 'card-import',
    path: 'cardImportOpenAfterImport',
    type: 'boolean',
    label: 'Open imported character',
    default: true,
    description: 'Select a character after importing its card and open its latest chat when Restore last chat is on.',
    keywords: 'card import open select character after import switch'
  },
  {
    pinId: 'card-import:cardImportDuplicateNames',
    category: 'card-import',
    path: 'cardImportDuplicateNames',
    type: 'enum',
    label: 'Duplicate character names',
    default: 'rename',
    description: 'What to do when an imported card has the same name as an existing character.',
    keywords: 'card import duplicate name conflict rename ask replace',
    options: [
      { id: 'rename', label: 'Rename duplicate', description: 'Keep both characters and add a numeric suffix to the imported one.' },
      { id: 'ask', label: 'Ask before importing', description: 'Ask whether to import the card as a copy when a character with the same name already exists.' }
    ]
  },
  {
    pinId: 'card-import:cardImportShowSummary',
    category: 'card-import',
    path: 'cardImportShowSummary',
    type: 'boolean',
    label: 'Show import summary',
    default: true,
    description: 'Show a toast after importing a .charx card when bundled media was skipped or discarded.',
    keywords: 'card import summary toast media skipped unsupported limit unused'
  },
  {
    pinId: 'context:lorebooksEnabled',
    category: 'context',
    path: 'lorebooksEnabled',
    type: 'boolean',
    label: 'Enable lorebooks',
    default: true,
    description: 'Insert activated lorebook entries into generated prompts. Individual lorebooks can still be turned off in the character editor.'
  },
  {
    pinId: 'context:allowDisruptiveContext',
    category: 'context',
    path: 'allowDisruptiveContext',
    type: 'boolean',
    label: 'Allow disruptive context positioning',
    default: false,
    description: 'When off, dynamic content such as keyword-activated lorebook entries is moved after the chat history to preserve the prompt cache. Constant entries and static sections stay in place.'
  },
  {
    pinId: 'context:maxContextDepth',
    category: 'context',
    path: 'maxContextDepth',
    type: 'integer',
    label: 'Max insertion depth',
    min: 1,
    max: 10,
    step: 1,
    default: 4,
    description: 'Author notes and depth lorebook entries deeper than this are treated as this depth. Larger values stay in the editor.'
  },
  {
    pinId: 'context:sendReasoningBack',
    category: 'context',
    path: 'sendReasoningBack',
    type: 'boolean',
    label: 'Send reasoning back',
    default: true,
    description: 'Send stored reasoning on earlier assistant messages. Backends that cannot replay reasoning ignore this. Tool call continuations still send reasoning when the provider supports it. Costs extra input tokens.'
  },
  {
    pinId: 'tools:toolCalling',
    category: 'tools',
    path: 'toolCalling',
    type: 'enum',
    label: 'Tool calling',
    default: 'enabled',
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
    pinId: 'tools:inlineMacros',
    category: 'tools',
    path: 'inlineMacros',
    type: 'enum',
    label: 'Inline macros',
    default: 'with-fallbacks',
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
        description: 'Do not advertise inline macros. Inline tools are offered as normal function tools with their full descriptions instead, but macros the model still writes are run. Requires Tool calling.'
      }
    ]
  },
  {
    pinId: 'tools:maxToolRounds',
    category: 'tools',
    path: 'maxToolRounds',
    type: 'integer',
    label: 'Max tool call rounds',
    min: 0,
    max: 100,
    step: 1,
    default: 100,
    description: 'How many tool call rounds a generation may run before it stops. Each round can contain one or more calls. 0 disables tool calls during generation.'
  },
  {
    pinId: 'toast:toastDuration',
    category: 'toast',
    path: 'toastDuration',
    type: 'number',
    label: 'Toast duration',
    min: 1,
    max: 30,
    step: 0.5,
    unit: 's',
    default: 3.5,
    description: 'How long a toast stays on screen before it leaves.'
  },
  {
    pinId: 'toast:toastAnimation',
    category: 'toast',
    path: 'toastAnimation',
    type: 'number',
    label: 'Animation speed',
    min: 40,
    max: 1000,
    step: 10,
    unit: 'ms',
    default: 120,
    description: 'How long the entrance and exit animations take.'
  }
];

export const CORE_SETTINGS = Object.freeze(normalizeFieldDescriptors(definitions));

const byPinId = new Map(CORE_SETTINGS.map(field => [field.pinId, field]));
const byPath = new Map(CORE_SETTINGS.map(field => [field.path, field]));

export function coreSettingByPinId(id) {
  return byPinId.get(id) || null;
}

export function coreSettingByPath(path) {
  return byPath.get(path) || null;
}

export function coreDefault(path) {
  return coreSettingByPath(path)?.default;
}

export function isValidCoreSettingValue(path, value) {
  const field = coreSettingByPath(path);
  if (!field) return false;
  if (field.type === 'boolean') return typeof value === 'boolean';
  if (field.type === 'number' || field.type === 'integer') {
    if (!Number.isFinite(value)) return false;
    if (field.type === 'integer' && !Number.isInteger(value)) return false;
    return value >= field.min && value <= field.max;
  }
  if (field.type === 'enum') return field.options.some(option => option.id === value);
  return false;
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
