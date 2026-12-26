const MODIFIER_ORDER = ['mod', 'ctrl', 'alt', 'shift'];

const MODIFIER_EVENT_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'AltGraph',
  'CapsLock',
  'OS',
  'Hyper',
  'Super'
]);

const NAMED_KEYS = new Set([
  'enter',
  'escape',
  'space',
  'tab',
  'backspace',
  'delete',
  'insert',
  'home',
  'end',
  'pageup',
  'pagedown',
  'arrowleft',
  'arrowright',
  'arrowup',
  'arrowdown',
  'comma',
  'period',
  'slash',
  'backslash',
  'semicolon',
  'quote',
  'bracketleft',
  'bracketright',
  'minus',
  'equal',
  'backquote'
]);

const KEY_ALIASES = {
  return: 'enter',
  esc: 'escape',
  spacebar: 'space',
  del: 'delete',
  ins: 'insert',
  left: 'arrowleft',
  right: 'arrowright',
  up: 'arrowup',
  down: 'arrowdown'
};

const KEY_LABELS = {
  enter: 'Enter',
  escape: 'Esc',
  space: 'Space',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'Page up',
  pagedown: 'Page down',
  arrowleft: 'Left',
  arrowright: 'Right',
  arrowup: 'Up',
  arrowdown: 'Down',
  comma: ',',
  period: '.',
  slash: '/',
  backslash: '\\',
  semicolon: ';',
  quote: "'",
  bracketleft: '[',
  bracketright: ']',
  minus: '-',
  equal: '=',
  backquote: '`'
};

const PRINTED_PUNCTUATION = {
  ',': 'comma',
  '.': 'period',
  '/': 'slash',
  '\\': 'backslash',
  ';': 'semicolon',
  "'": 'quote',
  '[': 'bracketleft',
  ']': 'bracketright',
  '-': 'minus',
  '=': 'equal',
  '`': 'backquote',
  '?': 'slash',
  ':': 'semicolon',
  '"': 'quote',
  '{': 'bracketleft',
  '}': 'bracketright',
  '_': 'minus',
  '+': 'equal',
  '~': 'backquote',
  '|': 'backslash',
  '<': 'comma',
  '>': 'period'
};

export const SHORTCUT_COMMANDS = Object.freeze([
  {
    id: 'chat.stop',
    label: 'Stop generation',
    group: 'Chat',
    description: 'Stops the reply that is currently being generated.',
    defaultBinding: 'mod+period'
  },
  {
    id: 'chat.new',
    label: 'New chat',
    group: 'Chat',
    description: 'Starts a new chat with the selected character.',
    defaultBinding: 'mod+alt+n'
  },
  {
    id: 'chat.prevChat',
    label: 'Previous chat',
    group: 'Chat',
    description: 'Opens the previous chat in the chat list.',
    defaultBinding: 'alt+arrowup'
  },
  {
    id: 'chat.nextChat',
    label: 'Next chat',
    group: 'Chat',
    description: 'Opens the next chat in the chat list.',
    defaultBinding: 'alt+arrowdown'
  },
  {
    id: 'chat.archive',
    label: 'Archive current chat',
    group: 'Chat',
    description: 'Archives the open chat. Archived chats can be restored.',
    defaultBinding: ''
  },
  {
    id: 'chat.newSwipe',
    label: 'Generate new swipe',
    group: 'Chat',
    description: 'Generates another swipe for the last character message.',
    defaultBinding: 'mod+shift+enter'
  },
  {
    id: 'chat.generateReply',
    label: 'Generate reply',
    group: 'Chat',
    description: 'Generates the next message without sending the composer text.',
    defaultBinding: 'mod+alt+enter'
  },
  {
    id: 'chat.swipePrev',
    label: 'Previous swipe',
    group: 'Chat',
    description: 'Shows the previous swipe of the last character message.',
    defaultBinding: 'mod+shift+arrowleft'
  },
  {
    id: 'chat.swipeNext',
    label: 'Next swipe',
    group: 'Chat',
    description: 'Shows the next swipe of the last character message.',
    defaultBinding: 'mod+shift+arrowright'
  },
  {
    id: 'chat.messagePrev',
    label: 'Previous message',
    group: 'Chat',
    description: 'Selects and scrolls to the previous message.',
    defaultBinding: 'mod+shift+arrowup'
  },
  {
    id: 'chat.messageNext',
    label: 'Next message',
    group: 'Chat',
    description: 'Selects and scrolls to the next message.',
    defaultBinding: 'mod+shift+arrowdown'
  },
  {
    id: 'chat.focusComposer',
    label: 'Focus composer',
    group: 'Chat',
    description: 'Opens the chat tab and moves the caret into the message composer.',
    defaultBinding: 'slash'
  },
  {
    id: 'nav.chats',
    label: 'Toggle chat list',
    group: 'Navigation',
    description: 'Opens or closes the chat list.',
    defaultBinding: 'mod+alt+digit1'
  },
  {
    id: 'nav.characters',
    label: 'Toggle character list',
    group: 'Navigation',
    description: 'Opens or closes the character list.',
    defaultBinding: 'mod+alt+digit2'
  },
  {
    id: 'nav.personas',
    label: 'Toggle persona list',
    group: 'Navigation',
    description: 'Opens or closes the persona list.',
    defaultBinding: 'mod+alt+digit3'
  },
  {
    id: 'nav.quick',
    label: 'Toggle quick settings',
    group: 'Navigation',
    description: 'Opens or closes the quick settings sidebar.',
    defaultBinding: 'mod+alt+digit4'
  },
  {
    id: 'search.chats',
    label: 'Focus chat search',
    group: 'Search',
    description: 'Opens the chat list and focuses its search field.',
    defaultBinding: 'mod+alt+digit5'
  },
  {
    id: 'nav.tabPrev',
    label: 'Previous tab',
    group: 'Navigation',
    description: 'Switches to the previous main tab.',
    defaultBinding: 'mod+alt+digit6'
  },
  {
    id: 'nav.tabNext',
    label: 'Next tab',
    group: 'Navigation',
    description: 'Switches to the next main tab.',
    defaultBinding: 'mod+alt+digit7'
  },
  {
    id: 'nav.settings',
    label: 'Open settings',
    group: 'Navigation',
    description: 'Switches to the settings tab.',
    defaultBinding: 'mod+alt+digit8'
  },
  {
    id: 'nav.closeTemporary',
    label: 'Close temporary tab',
    group: 'Navigation',
    description: 'Closes the temporary tab and returns to the previous tab.',
    defaultBinding: 'mod+alt+digit9'
  },
  {
    id: 'nav.panelMenu',
    label: 'Toggle tabs menu',
    group: 'Navigation',
    description: 'Opens or closes the overflow tabs menu.',
    defaultBinding: 'mod+alt+digit0'
  },
  {
    id: 'search.settings',
    label: 'Focus settings search',
    group: 'Search',
    description: 'Opens the settings tab and focuses its search field.',
    defaultBinding: 'mod+shift+f'
  }
]);

export const SHORTCUT_COMMAND_IDS = new Set(SHORTCUT_COMMANDS.map(command => command.id));

export const DEFAULT_SHORTCUT_BINDINGS = Object.freeze(Object.fromEntries(
  SHORTCUT_COMMANDS.map(command => [command.id, command.defaultBinding])
));

const SHORTCUT_DECLARATION_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function normalizeShortcutDeclarations(value, platform = detectPlatform()) {
  if (!Array.isArray(value)) return [];

  const shortcuts = [];
  const seen = new Set();

  for (const entry of value) {
    if (!isPlainObjectValue(entry)) continue;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const label = typeof entry.label === 'string' ? entry.label.trim().slice(0, 80) : '';
    if (!id || !label || !SHORTCUT_DECLARATION_ID.test(id) || seen.has(id)) continue;

    let defaultBinding = '';
    if (entry.defaultBinding !== undefined) {
      if (typeof entry.defaultBinding !== 'string') continue;
      const raw = entry.defaultBinding.trim();
      if (raw) {
        defaultBinding = parseBinding(raw, platform);
        if (!defaultBinding) continue;
      }
    }

    const category = typeof entry.category === 'string' ? entry.category.trim().slice(0, 80) : '';
    const shortcut = {
      id,
      label,
      description: typeof entry.description === 'string' ? entry.description.trim().slice(0, 200) : '',
      defaultBinding
    };
    if (category) shortcut.category = category;
    shortcuts.push(shortcut);
    seen.add(id);
  }

  return shortcuts;
}

export function extensionShortcutCommands(extensions) {
  const commands = [];
  const seen = new Set();

  for (const extension of Array.isArray(extensions) ? extensions : []) {
    if (!extension || typeof extension.id !== 'string' || !extension.id) continue;
    const extensionName = typeof extension.name === 'string' && extension.name.trim()
      ? extension.name.trim()
      : extension.id;
    for (const shortcut of Array.isArray(extension.shortcuts) ? extension.shortcuts : []) {
      if (!shortcut || typeof shortcut.id !== 'string' || !shortcut.label) continue;
      const id = `${extension.id}.${shortcut.id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const category = typeof shortcut.category === 'string' ? shortcut.category : '';
      const command = {
        id,
        label: shortcut.label,
        group: category || extensionName,
        extensionName,
        description: typeof shortcut.description === 'string' ? shortcut.description : '',
        defaultBinding: typeof shortcut.defaultBinding === 'string' ? shortcut.defaultBinding : '',
        extensionId: extension.id
      };
      if (category) command.category = category;
      commands.push(command);
    }
  }

  return commands;
}

export function shortcutDefaultBindings(commands = SHORTCUT_COMMANDS) {
  return Object.fromEntries(commands.map(command => [command.id, command.defaultBinding]));
}

// Curated per platform because no browser API reports whether preventDefault will be honored.
function reserved(binding, reason) {
  return { binding, reason };
}

function digitTabs() {
  return Array.from({ length: 10 }, (_, index) => reserved(`mod+digit${index}`, 'Selects a browser tab'));
}

const DESKTOP_RESERVED = [
  reserved('mod+w', 'Closes the browser tab'),
  reserved('mod+shift+w', 'Closes the browser window'),
  reserved('mod+t', 'Opens a browser tab'),
  reserved('mod+shift+t', 'Reopens the last closed tab'),
  reserved('mod+n', 'Opens a browser window'),
  reserved('mod+shift+n', 'Opens a private browser window'),
  reserved('mod+tab', 'Switches browser tabs'),
  reserved('mod+shift+tab', 'Switches browser tabs'),
  reserved('mod+pageup', 'Switches browser tabs'),
  reserved('mod+pagedown', 'Switches browser tabs'),
  ...digitTabs(),
  reserved('mod+r', 'Reloads the page'),
  reserved('f5', 'Reloads the page'),
  reserved('f11', 'Toggles fullscreen'),
  reserved('f12', 'Opens developer tools'),
  reserved('mod+shift+i', 'Opens developer tools'),
  reserved('mod+shift+j', 'Opens the browser console'),
  reserved('mod+shift+c', 'Opens developer tools'),
  reserved('mod+l', 'Focuses the browser address bar'),
  reserved('mod+k', 'Focuses the browser address bar'),
  reserved('mod+e', 'Focuses the browser address bar'),
  reserved('alt+d', 'Focuses the browser address bar'),
  reserved('alt+f', 'Opens the browser menu'),
  reserved('alt+arrowleft', 'Navigates browser history'),
  reserved('alt+arrowright', 'Navigates browser history'),
  reserved('alt+f4', 'Closes the window'),
  reserved('alt+space', 'Opens the window menu'),
  reserved('alt+tab', 'Switches apps'),
  reserved('mod+shift+a', 'Searches browser tabs or add-ons'),
  reserved('mod+shift+b', 'Toggles the bookmarks bar'),
  reserved('mod+shift+d', 'Bookmarks all tabs'),
  reserved('mod+shift+h', 'Opens the browser history'),
  reserved('mod+shift+k', 'Opens the browser console'),
  reserved('mod+shift+m', 'Opens responsive design mode'),
  reserved('mod+shift+o', 'Opens the bookmark manager'),
  reserved('mod+shift+p', 'Opens a private browser window'),
  reserved('mod+shift+r', 'Reloads without cache'),
  reserved('mod+shift+s', 'Takes a screenshot')
];

const MAC_RESERVED = [
  reserved('mod+q', 'Quits the browser'),
  reserved('mod+w', 'Closes the browser tab'),
  reserved('mod+shift+w', 'Closes the browser window'),
  reserved('mod+t', 'Opens a browser tab'),
  reserved('mod+n', 'Opens a browser window'),
  reserved('mod+shift+n', 'Opens a private browser window'),
  reserved('mod+shift+t', 'Reopens the last closed tab'),
  reserved('mod+tab', 'Switches browser tabs'),
  reserved('ctrl+tab', 'Switches browser tabs'),
  reserved('ctrl+shift+tab', 'Switches browser tabs'),
  ...digitTabs(),
  reserved('mod+r', 'Reloads the page'),
  reserved('mod+l', 'Focuses the browser address bar'),
  reserved('mod+k', 'Focuses the browser search field'),
  reserved('mod+alt+i', 'Opens developer tools'),
  reserved('mod+alt+j', 'Opens the browser console'),
  reserved('mod+alt+c', 'Opens developer tools'),
  reserved('mod+bracketleft', 'Navigates browser history'),
  reserved('mod+bracketright', 'Navigates browser history'),
  reserved('mod+shift+bracketleft', 'Switches browser tabs'),
  reserved('mod+shift+bracketright', 'Switches browser tabs'),
  // macOS Cmd+Shift+3, 4, and 5 are system screenshots; navigation defaults use mod+alt+digit instead.
  reserved('mod+shift+digit3', 'Takes a screenshot'),
  reserved('mod+shift+digit4', 'Takes a screenshot'),
  reserved('mod+shift+digit5', 'Takes a screenshot'),
  reserved('ctrl+shift+digit3', 'Copies a screenshot'),
  reserved('ctrl+shift+digit4', 'Copies a screenshot'),
  reserved('ctrl+arrowleft', 'Moves between system spaces'),
  reserved('ctrl+arrowright', 'Moves between system spaces'),
  reserved('ctrl+arrowup', 'Shows all windows'),
  reserved('ctrl+arrowdown', 'Shows app windows')
];

function indexReserved(entries) {
  const index = new Map();
  for (const entry of entries) {
    if (!index.has(entry.binding)) index.set(entry.binding, entry.reason);
  }
  return index;
}

const RESERVED_BY_PLATFORM = {
  win: indexReserved([
    ...DESKTOP_RESERVED,
    reserved('mod+shift+escape', 'Opens the task manager')
  ]),
  linux: indexReserved([
    ...DESKTOP_RESERVED,
    reserved('mod+shift+u', 'Starts system Unicode input')
  ]),
  mac: indexReserved(MAC_RESERVED)
};

function isPlainObjectValue(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function detectPlatform() {
  const navigatorValue = globalThis.navigator;
  const source = String(
    navigatorValue?.userAgentData?.platform
    || navigatorValue?.platform
    || navigatorValue?.userAgent
    || ''
  );
  if (/android/i.test(source)) return 'linux';
  if (/mac|iphone|ipad|ipod/i.test(source)) return 'mac';
  if (/linux/i.test(source)) return 'linux';
  return 'win';
}

function normalizeModifierToken(token, platform) {
  if (token === 'mod' || token === 'cmdorctrl' || token === 'commandorcontrol' || token === 'primary') return 'mod';
  if (token === 'ctrl' || token === 'control') return platform === 'mac' ? 'ctrl' : 'mod';
  if (token === 'alt' || token === 'option') return 'alt';
  if (token === 'shift') return 'shift';
  return '';
}

function normalizeKeyToken(token) {
  if (!token) return '';
  if (/^[a-z]$/.test(token)) return token;
  if (/^[0-9]$/.test(token)) return `digit${token}`;
  if (/^digit[0-9]$/.test(token)) return token;
  if (/^f(?:[1-9]|1[0-2])$/.test(token)) return token;
  if (KEY_ALIASES[token]) return KEY_ALIASES[token];
  if (NAMED_KEYS.has(token)) return token;
  return PRINTED_PUNCTUATION[token] || '';
}

function canonicalBinding(modifiers, key) {
  const ordered = [...new Set(modifiers)].sort(
    (left, right) => MODIFIER_ORDER.indexOf(left) - MODIFIER_ORDER.indexOf(right)
  );
  return [...ordered, key].join('+');
}

export function parseBinding(text, platform = detectPlatform()) {
  if (typeof text !== 'string' || text.length > 64) return '';
  const tokens = text.toLowerCase().split('+').map(token => token.trim()).filter(Boolean);
  if (tokens.length === 0) return '';
  const modifiers = [];
  let key = '';
  for (const token of tokens) {
    const modifier = normalizeModifierToken(token, platform);
    if (modifier) {
      modifiers.push(modifier);
      continue;
    }
    if (key) return '';
    key = normalizeKeyToken(token);
    if (!key) return '';
  }
  if (!key) return '';
  if (modifiers.includes('mod') && modifiers.includes('ctrl')) return '';
  return canonicalBinding(modifiers, key);
}

function eventKeyToken(event) {
  // Digits use event.code so Shift+digit works where it prints punctuation; letters use event.key so layouts bind the printed key.
  const code = String(event.code || '');
  const digitCode = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (digitCode) return `digit${digitCode[1]}`;
  const key = String(event.key || '');
  if (!key || key === 'Dead' || key === 'Unidentified') return '';
  const lower = key.toLowerCase();
  if (/^[a-z]$/.test(lower)) return lower;
  if (/^[0-9]$/.test(lower)) return `digit${lower}`;
  if (NAMED_KEYS.has(lower)) return lower;
  if (/^f(?:[1-9]|1[0-2])$/.test(lower)) return lower;
  return PRINTED_PUNCTUATION[key] || '';
}

export function bindingFromEvent(event, platform = detectPlatform()) {
  if (!event || event.isComposing) return '';
  const key = String(event.key || '');
  if (!key || MODIFIER_EVENT_KEYS.has(key)) return '';
  const modifiers = [];
  if (platform === 'mac') {
    if (event.metaKey && event.ctrlKey) return '';
    if (event.metaKey) modifiers.push('mod');
    if (event.ctrlKey) modifiers.push('ctrl');
  } else {
    if (event.metaKey) return '';
    if (event.ctrlKey) modifiers.push('mod');
  }
  if (event.altKey) modifiers.push('alt');
  if (event.shiftKey) modifiers.push('shift');
  const token = eventKeyToken(event);
  if (!token) return '';
  return canonicalBinding(modifiers, token);
}

function keyLabel(token) {
  if (KEY_LABELS[token]) return KEY_LABELS[token];
  const digit = /^digit([0-9])$/.exec(token);
  if (digit) return digit[1];
  return token.toUpperCase();
}

export function formatBindingParts(binding, platform = detectPlatform()) {
  const parsed = parseBinding(binding, platform);
  if (!parsed) return [];
  return parsed.split('+').map(token => {
    if (token === 'mod') return platform === 'mac' ? 'Cmd' : 'Ctrl';
    if (token === 'ctrl') return 'Ctrl';
    if (token === 'alt') return platform === 'mac' ? 'Option' : 'Alt';
    if (token === 'shift') return 'Shift';
    return keyLabel(token);
  });
}

export function formatBindingText(binding, platform = detectPlatform()) {
  return formatBindingParts(binding, platform).join('+');
}

// The page still receives keydown for most reserved combinations, so callers like the recorder must refuse them themselves.
export function reservedReason(binding, platform = detectPlatform()) {
  const canonical = parseBinding(binding, platform);
  if (!canonical) return '';
  return RESERVED_BY_PLATFORM[platform]?.get(canonical) || '';
}

export function isReservedBinding(binding, platform = detectPlatform()) {
  return Boolean(reservedReason(binding, platform));
}

export function isValidShortcutMap(value, platform = detectPlatform(), commands = SHORTCUT_COMMANDS) {
  if (!isPlainObjectValue(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > commands.length) return false;
  const ids = new Set(commands.map(command => command.id));
  for (const [id, binding] of entries) {
    if (!ids.has(id)) return false;
    if (binding === '') continue;
    if (typeof binding !== 'string' || binding.length > 64) return false;
    const parsed = parseBinding(binding, platform);
    if (!parsed) return false;
    if (isReservedBinding(parsed, platform)) return false;
  }
  return true;
}

export function normalizeShortcuts(value, platform = detectPlatform(), commands = SHORTCUT_COMMANDS) {
  const source = isPlainObjectValue(value) ? value : {};
  const result = {};
  for (const command of commands) {
    const stored = Object.prototype.hasOwnProperty.call(source, command.id) ? source[command.id] : command.defaultBinding;
    if (stored === '') {
      result[command.id] = '';
      continue;
    }
    const parsed = typeof stored === 'string' ? parseBinding(stored, platform) : '';
    if (parsed && !isReservedBinding(parsed, platform)) {
      result[command.id] = parsed;
      continue;
    }
    const fallback = command.defaultBinding;
    result[command.id] = fallback && !isReservedBinding(fallback, platform) ? fallback : '';
  }
  return result;
}
