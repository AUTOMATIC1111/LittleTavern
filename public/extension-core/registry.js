import { h, reactive } from 'vue';
import { extensionShortcutCommands } from '../shortcuts.js';
import { byDeclaredOrder } from '../primitives.js';
import { normalizeShortLabel } from '../tab-label.js';

export const anchorItems = reactive([]);
export const avatarProviders = reactive([]);
export const actionButtons = reactive([]);
export const settingsPanels = reactive([]);
export const messageBodyRenderers = reactive([]);
export const toolBodyRenderers = reactive([]);
export const reasoningBodyRenderers = reactive([]);
export const promptTransforms = reactive([]);
export const swipeExtraKeys = new Set();
export const messageFinalizers = reactive([]);
export const authorNoteSources = reactive([]);
export const lorebookSources = reactive([]);
export const uiTabs = reactive([]);
export const characterEditTabs = reactive([]);
export const sidebarTabs = reactive([]);
export const rightSidebarTabs = reactive([]);
export const generationOptions = reactive([]);
export const chatBlockers = reactive([]);
export const composerPlaceholders = reactive([]);
export const flushHandlers = reactive([]);
export const contextPrompts = reactive([]);
export const contextBlocks = reactive([]);
export const contextModes = reactive([]);
export const enabledExtensionIds = reactive(new Set());export const imageTabActions = reactive([]);
export const imageTabAspectRatioProviders = reactive([]);
export const continuationRunners = reactive([]);
export const swipeHandlers = reactive([]);
export const dropZones = reactive([]);
export const extensionShortcuts = reactive([]);
export const shortcutHandlers = new Map();

const RESERVED_CHARACTER_TAB_IDS = new Set(['main', 'greetings', 'overrides', 'lorebook', 'metadata', 'persona']);
const ANCHOR_NAME = /^[a-z0-9][a-z0-9.-]{0,99}$/;
const CONTEXT_PROMPT_ID = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9._-]{0,99}$/;
const CONTEXT_MODE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TAB_LOADING_COMPONENT = {
  name: 'ExtensionTabLoading',
  render: () => h('p', { class: 'empty' }, 'Loading...')
};

function tabList(placement) {
  if (placement === 'main') return uiTabs;
  if (placement === 'left') return sidebarTabs;
  if (placement === 'right') return rightSidebarTabs;
  throw new Error(`Unknown tab placement: ${placement}`);
}

function register(list, item, { requireComponent = true } = {}) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Extension item must be an object');
  }
  if (typeof item.id !== 'string' || !item.id) {
    throw new Error('Extension item id is required');
  }
  if (list.some(existing => existing.id === item.id)) {
    throw new Error(`Duplicate extension item id: ${item.id}`);
  }
  if (requireComponent) {
    const componentType = typeof item.component;
    if ((componentType !== 'object' || !item.component) && componentType !== 'function') {
      throw new Error('Extension item component is required');
    }
  }
  if (item.when !== undefined && typeof item.when !== 'function') {
    throw new Error('Extension item when must be a function');
  }
  if (item.order !== undefined && !Number.isFinite(item.order)) {
    throw new Error('Extension item order must be a number');
  }

  list.push(item);

  return () => {
    const index = list.indexOf(item);
    if (index !== -1) list.splice(index, 1);
  };
}

export function registerTab(placement, item) {
  const list = tabList(placement);
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Tab must be an object');
  }
  if (typeof item.id !== 'string' || !item.id) {
    throw new Error('Tab id is required');
  }
  if (typeof item.label !== 'string' || !item.label.trim()) {
    throw new Error('Tab label is required');
  }
  if (list.some(existing => existing.id === item.id)) {
    throw new Error(`Duplicate extension item id: ${item.id}`);
  }
  if (item.when !== undefined && typeof item.when !== 'function') {
    throw new Error('Tab when must be a function');
  }
  if (item.order !== undefined && !Number.isFinite(item.order)) {
    throw new Error('Tab order must be a number');
  }

  const tab = { ...item, component: TAB_LOADING_COMPONENT };
  list.push(tab);

  return () => {
    const index = list.indexOf(tab);
    if (index !== -1) list.splice(index, 1);
  };
}

export function resolveTab(placement, id, content, extensionId) {
  const list = tabList(placement);
  const tab = list.find(item => item.id === id && (extensionId === undefined || item.extension === extensionId));
  if (!tab) throw new Error(`Tab not found: ${id}`);
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    throw new Error(`Tab ${id} content is invalid`);
  }
  const componentType = typeof content.component;
  if ((componentType !== 'object' || !content.component) && componentType !== 'function') {
    throw new Error(`Tab ${id} component is required`);
  }
  if (content.when !== undefined && typeof content.when !== 'function') {
    throw new Error(`Tab ${id} when must be a function`);
  }

  tab.component = content.component;
  if (Object.hasOwn(content, 'when')) tab.when = content.when;
}

export function removeTab(placement, id, extensionId) {
  const list = tabList(placement);
  const index = list.findIndex(item => item.id === id && (extensionId === undefined || item.extension === extensionId));
  if (index !== -1) list.splice(index, 1);
}

export function registerActionButton(item) {
  return register(actionButtons, item);
}

export function declareExtensionShortcuts(extensions) {
  const list = Array.isArray(extensions) ? extensions : [];
  const enabledById = new Map();
  for (const extension of list) {
    if (extension && typeof extension.id === 'string' && extension.id) {
      enabledById.set(extension.id, extension.enabled === true);
    }
  }
  const declared = extensionShortcutCommands(list).map(command => ({
    ...command,
    enabled: enabledById.get(command.extensionId) === true
  }));
  extensionShortcuts.splice(0, extensionShortcuts.length, ...declared);
  return declared;
}

export function registerShortcutHandler(id, item) {
  if (typeof id !== 'string' || !id) throw new Error('Shortcut id is required');
  if (!extensionShortcuts.some(shortcut => shortcut.id === id)) {
    throw new Error(`Shortcut is not declared in a manifest: ${id}`);
  }
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Shortcut handler must be an object');
  if (typeof item.run !== 'function') throw new Error('Shortcut handler run must be a function');
  if (item.when !== undefined && typeof item.when !== 'function') {
    throw new Error('Shortcut handler when must be a function');
  }
  if (shortcutHandlers.has(id)) throw new Error(`Duplicate shortcut handler: ${id}`);

  const handler = { id, run: item.run, when: typeof item.when === 'function' ? item.when : null };
  shortcutHandlers.set(id, handler);

  return () => {
    if (shortcutHandlers.get(id) === handler) shortcutHandlers.delete(id);
  };
}

export function registerImageTabAction(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Image tab action must be an object');
  }
  if (typeof item.id !== 'string' || !item.id) {
    throw new Error('Image tab action id is required');
  }
  if (imageTabActions.some(existing => existing.id === item.id)) {
    throw new Error(`Duplicate image tab action id: ${item.id}`);
  }
  if (typeof item.label !== 'string' || !item.label.trim()) {
    throw new Error('Image tab action label is required');
  }
  if (typeof item.run !== 'function') {
    throw new Error('Image tab action run must be a function');
  }
  if (item.when !== undefined && typeof item.when !== 'function') {
    throw new Error('Image tab action when must be a function');
  }
  if (item.order !== undefined && !Number.isFinite(item.order)) {
    throw new Error('Image tab action order must be a number');
  }
  if (item.busyLabel !== undefined && typeof item.busyLabel !== 'string') {
    throw new Error('Image tab action busyLabel must be a string');
  }

  const action = {
    ...item,
    label: item.label.trim(),
    busyLabel: typeof item.busyLabel === 'string' && item.busyLabel.trim() ? item.busyLabel.trim() : '',
    order: Number.isFinite(item.order) ? item.order : 0
  };
  imageTabActions.push(action);

  return () => {
    const index = imageTabActions.indexOf(action);
    if (index !== -1) imageTabActions.splice(index, 1);
  };
}

export function registerImageTabAspectRatios(provider) {
  if (typeof provider !== 'function') {
    throw new Error('Image tab aspect ratio provider must be a function');
  }
  imageTabAspectRatioProviders.push(provider);
  return () => {
    const index = imageTabAspectRatioProviders.indexOf(provider);
    if (index !== -1) imageTabAspectRatioProviders.splice(index, 1);
  };
}

export function collectImageTabAspectRatios() {
  const ratios = [];
  const seen = new Set();
  for (const provider of imageTabAspectRatioProviders) {
    try {
      const offered = provider();
      if (!Array.isArray(offered)) continue;
      for (const value of offered) {
        if (typeof value !== 'string') continue;
        const label = value.trim();
        if (!label || seen.has(label)) continue;
        seen.add(label);
        ratios.push(label);
      }
    } catch (error) {
      console.error('Image tab aspect ratio provider failed', error);
    }
  }
  return ratios;
}

export function registerAnchor(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Extension item must be an object');
  }
  if (typeof item.anchor !== 'string' || !ANCHOR_NAME.test(item.anchor)) {
    throw new Error('Extension anchor must be a valid anchor name');
  }
  return register(anchorItems, item);
}

export function registerAvatarProvider(provider) {
  if (typeof provider !== 'function') {
    throw new Error('Avatar provider must be a function');
  }
  avatarProviders.push(provider);
  return () => {
    const index = avatarProviders.indexOf(provider);
    if (index !== -1) avatarProviders.splice(index, 1);
  };
}

export function registerSettingsPanel(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Extension settings panel must be an object');
  }
  if (!item.extension || typeof item.extension !== 'object' || Array.isArray(item.extension)) {
    throw new Error('Extension settings panel extension is required');
  }
  if (typeof item.extension.id !== 'string' || !item.extension.id) {
    throw new Error('Extension settings panel extension id is required');
  }
  if (typeof item.extension.name !== 'string' || !item.extension.name.trim()) {
    throw new Error('Extension settings panel extension name is required');
  }

  const keywords = [
    typeof item.extension.description === 'string' ? item.extension.description : '',
    typeof item.keywords === 'string' ? item.keywords : ''
  ].filter(Boolean).join(' ');
  const label = typeof item.label === 'string' && item.label.trim()
    ? item.label.trim()
    : item.extension.name.trim();
  const group = typeof item.group === 'string' ? item.group.trim() : '';

  return register(settingsPanels, {
    id: `extension:${item.extension.id}`,
    label,
    group,
    keywords,
    category: typeof item.category === 'string' ? item.category.trim() : '',
    component: item.component,
    settings: item.settings || null,
    fields: Array.isArray(item.fields)
      ? item.fields
      : (Array.isArray(item.settings?.fields) ? item.settings.fields : null),
    order: item.order
  }, { requireComponent: Boolean(item.component) });
}

export function registerMessageBody(item) {
  return register(messageBodyRenderers, item);
}

export function registerToolBody(item) {
  return register(toolBodyRenderers, item);
}

export function registerReasoningBody(item) {
  return register(reasoningBodyRenderers, item);
}

export function registerPromptTransform(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Prompt transform must be an object');
  }
  if (typeof item.id !== 'string' || !item.id) {
    throw new Error('Prompt transform id is required');
  }
  if (typeof item.apply !== 'function') {
    throw new Error('Prompt transform apply must be a function');
  }
  if (item.order !== undefined && !Number.isFinite(item.order)) {
    throw new Error('Prompt transform order must be a number');
  }
  if (promptTransforms.some(existing => existing.id === item.id)) {
    throw new Error(`Duplicate prompt transform id: ${item.id}`);
  }

  promptTransforms.push(item);

  return () => {
    const index = promptTransforms.indexOf(item);
    if (index !== -1) promptTransforms.splice(index, 1);
  };
}

export function registerSwipeExtraKey(key) {
  if (typeof key !== 'string' || !key) throw new Error('Swipe extra key is required');
  swipeExtraKeys.add(key);
  return () => swipeExtraKeys.delete(key);
}

export function registerMessageFinalizer(handler) {
  if (typeof handler !== 'function') throw new Error('Message finalizer must be a function');
  messageFinalizers.push(handler);
  return () => {
    const index = messageFinalizers.indexOf(handler);
    if (index !== -1) messageFinalizers.splice(index, 1);
  };
}

export function applyMessageFinalizers(context) {
  const result = {
    text: typeof context?.text === 'string' ? context.text : '',
    parts: Array.isArray(context?.parts) ? context.parts : [],
    extra: {}
  };
  for (const handler of [...messageFinalizers]) {
    try {
      const output = handler({
        text: result.text,
        parts: result.parts,
        chat: context?.chat ?? null,
        speaker: context?.speaker ?? null,
        group: context?.group === true
      });
      if (!output || typeof output !== 'object' || Array.isArray(output)) continue;
      if (typeof output.text === 'string') result.text = output.text;
      if (Array.isArray(output.parts)) result.parts = output.parts;
      if (output.extra && typeof output.extra === 'object' && !Array.isArray(output.extra)) {
        for (const [key, value] of Object.entries(output.extra)) result.extra[key] = value;
      }
    } catch (error) {
      console.error('Message finalizer failed', error);
    }
  }
  return result;
}

export function registerAuthorNoteSource(provider) {
  if (typeof provider !== 'function') throw new Error('Author note provider must be a function');
  authorNoteSources.push(provider);
  return () => {
    const index = authorNoteSources.indexOf(provider);
    if (index !== -1) authorNoteSources.splice(index, 1);
  };
}

export function registerLorebookSource(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error('Lorebook source must be an object');
  }
  if (typeof source.id !== 'string' || !source.id) {
    throw new Error('Lorebook source id is required');
  }
  if (typeof source.provide !== 'function') {
    throw new Error('Lorebook source provide must be a function');
  }
  if (source.order !== undefined && !Number.isFinite(source.order)) {
    throw new Error('Lorebook source order must be a number');
  }
  if (lorebookSources.some(existing => existing.id === source.id)) {
    throw new Error(`Duplicate lorebook source id: ${source.id}`);
  }
  lorebookSources.push(source);
  return () => {
    const index = lorebookSources.indexOf(source);
    if (index !== -1) lorebookSources.splice(index, 1);
  };
}

export async function collectLorebookSources(context) {
  const books = [];
  let characterBookEnabled = true;
  const sources = [...lorebookSources].sort(byDeclaredOrder);
  for (const source of sources) {
    try {
      const result = await source.provide(context);
      if (Array.isArray(result)) {
        for (const book of result) {
          if (book && typeof book === 'object' && !Array.isArray(book)) books.push(book);
        }
        continue;
      }
      if (!result || typeof result !== 'object' || Array.isArray(result)) continue;
      if (result.characterBookEnabled === false) characterBookEnabled = false;
      if (Array.isArray(result.books)) {
        for (const book of result.books) {
          if (book && typeof book === 'object' && !Array.isArray(book)) books.push(book);
        }
      }
    } catch (error) {
      console.error(`Lorebook source ${source.id} failed`, error);
    }
  }
  return { books, characterBookEnabled };
}

export function collectAuthorNoteNotes(context) {
  const notes = [];
  let suppressCharacter = false;
  for (const provider of authorNoteSources) {
    try {
      const result = provider(context);
      if (!result || typeof result !== 'object' || Array.isArray(result)) continue;
      if (result.suppressCharacter === true) suppressCharacter = true;
      if (!Array.isArray(result.notes)) continue;
      for (const note of result.notes) {
        if (note && typeof note === 'object' && !Array.isArray(note)) notes.push(note);
      }
    } catch (error) {
      console.error('Author note provider failed', error);
    }
  }
  return { notes, suppressCharacter };
}

export function registerFlushHandler(handler) {
  if (!handler || typeof handler !== 'object' || Array.isArray(handler)) {
    throw new Error('Flush handler must be an object');
  }
  if (typeof handler.id !== 'string' || !handler.id) {
    throw new Error('Flush handler id is required');
  }
  if (typeof handler.flush !== 'function') {
    throw new Error('Flush handler flush must be a function');
  }
  if (flushHandlers.some(existing => existing.id === handler.id)) {
    throw new Error(`Duplicate flush handler id: ${handler.id}`);
  }
  const item = { id: handler.id, flush: handler.flush };
  flushHandlers.push(item);
  return () => {
    const index = flushHandlers.indexOf(item);
    if (index !== -1) flushHandlers.splice(index, 1);
  };
}

export function registerCharacterEditTab(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Character edit tab must be an object');
  }
  if (typeof item.label !== 'string' || !item.label.trim()) {
    throw new Error('Character edit tab label is required');
  }
  if (RESERVED_CHARACTER_TAB_IDS.has(item.id)) {
    throw new Error(`Character edit tab id is reserved: ${item.id}`);
  }
  const declared = typeof item.shortLabel === 'string' ? item.shortLabel.trim() : '';
  const shortLabel = normalizeShortLabel(declared);
  if (declared && !shortLabel) {
    throw new Error('Character edit tab short label must be 1 to 7 letters or digits');
  }
  return register(characterEditTabs, shortLabel ? { ...item, shortLabel } : item);
}

export function registerGenerationOption(provider) {
  if (typeof provider !== 'function') {
    throw new Error('Generation option provider must be a function');
  }
  generationOptions.push(provider);
  return () => {
    const index = generationOptions.indexOf(provider);
    if (index !== -1) generationOptions.splice(index, 1);
  };
}

export function registerChatBlocker(blocker) {
  if (!blocker || typeof blocker !== 'object' || Array.isArray(blocker)) {
    throw new Error('Chat blocker must be an object');
  }
  if (typeof blocker.id !== 'string' || !blocker.id) {
    throw new Error('Chat blocker id is required');
  }
  if (typeof blocker.when !== 'function') {
    throw new Error('Chat blocker when must be a function');
  }
  if (blocker.title !== undefined && typeof blocker.title !== 'string') {
    throw new Error('Chat blocker title must be a string');
  }
  if (blocker.message !== undefined && typeof blocker.message !== 'string') {
    throw new Error('Chat blocker message must be a string');
  }
  if (chatBlockers.some(existing => existing.id === blocker.id)) {
    throw new Error(`Duplicate chat blocker id: ${blocker.id}`);
  }

  const item = {
    id: blocker.id,
    title: blocker.title || '',
    message: blocker.message || '',
    when: blocker.when
  };
  chatBlockers.push(item);

  return () => {
    const index = chatBlockers.indexOf(item);
    if (index !== -1) chatBlockers.splice(index, 1);
  };
}

export function registerComposerPlaceholder(provider) {
  if (typeof provider !== 'function') throw new Error('Composer placeholder provider must be a function');
  composerPlaceholders.push(provider);
  return () => {
    const index = composerPlaceholders.indexOf(provider);
    if (index !== -1) composerPlaceholders.splice(index, 1);
  };
}

export function registerContextPrompt(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Context prompt must be an object');
  }
  if (typeof item.id !== 'string' || !CONTEXT_PROMPT_ID.test(item.id)) {
    throw new Error('Context prompt id must use an extension.prompt format');
  }
  if (typeof item.label !== 'string' || !item.label.trim()) {
    throw new Error('Context prompt label is required');
  }
  if (item.role !== 'system' && item.role !== 'user' && item.role !== 'assistant') {
    throw new Error('Context prompt role is invalid');
  }
  const wrapper = item.before !== undefined || item.after !== undefined;
  if (item.text !== undefined && typeof item.text !== 'string') {
    throw new Error('Context prompt text must be a string');
  }
  if (!wrapper && item.text === undefined) {
    throw new Error('Context prompt text is required');
  }
  if (item.before !== undefined && typeof item.before !== 'string') {
    throw new Error('Context prompt before must be a string');
  }
  if (item.after !== undefined && typeof item.after !== 'string') {
    throw new Error('Context prompt after must be a string');
  }
  if (item.wrapperLabel !== undefined && typeof item.wrapperLabel !== 'string') {
    throw new Error('Context prompt wrapperLabel must be a string');
  }
  if (item.description !== undefined && typeof item.description !== 'string') {
    throw new Error('Context prompt description must be a string');
  }
  if (item.order !== undefined && !Number.isFinite(item.order)) {
    throw new Error('Context prompt order must be a number');
  }
  if (item.hideRole !== undefined && typeof item.hideRole !== 'boolean') {
    throw new Error('Context prompt hideRole must be a boolean');
  }
  if (item.append !== undefined && typeof item.append !== 'boolean') {
    throw new Error('Context prompt append must be a boolean');
  }
  if (item.inline !== undefined && typeof item.inline !== 'boolean') {
    throw new Error('Context prompt inline must be a boolean');
  }
  if (item.include !== undefined && typeof item.include !== 'function') {
    throw new Error('Context prompt include must be a function');
  }
  if (contextPrompts.some(existing => existing.id === item.id)) {
    throw new Error(`Duplicate context prompt id: ${item.id}`);
  }

  const prompt = {
    id: item.id,
    label: item.label.trim(),
    description: item.description || '',
    role: item.role,
    text: typeof item.text === 'string' ? item.text : '',
    before: typeof item.before === 'string' ? item.before : '',
    after: typeof item.after === 'string' ? item.after : '',
    wrapper,
    wrapperLabel: typeof item.wrapperLabel === 'string' ? item.wrapperLabel.trim() : '',
    order: Number.isFinite(item.order) ? item.order : 0,
    hideRole: item.hideRole === true,
    append: item.append === true,
    inline: item.inline === true,
    include: typeof item.include === 'function' ? item.include : null
  };
  contextPrompts.push(prompt);

  return () => {
    const index = contextPrompts.indexOf(prompt);
    if (index !== -1) contextPrompts.splice(index, 1);
  };
}

export function registerContextBlock(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Context block must be an object');
  }
  if (typeof item.id !== 'string' || !CONTEXT_PROMPT_ID.test(item.id)) {
    throw new Error('Context block id must use an extension.block format');
  }
  if (typeof item.label !== 'string' || !item.label.trim()) {
    throw new Error('Context block label is required');
  }
  if (typeof item.text !== 'string') {
    throw new Error('Context block text is required');
  }
  if (item.role !== 'system' && item.role !== 'user' && item.role !== 'assistant') {
    throw new Error('Context block role is invalid');
  }
  if (item.description !== undefined && typeof item.description !== 'string') {
    throw new Error('Context block description must be a string');
  }
  if (item.place !== undefined && typeof item.place !== 'string') {
    throw new Error('Context block place must be a string');
  }
  if (item.afterKind !== undefined && typeof item.afterKind !== 'string') {
    throw new Error('Context block afterKind must be a string');
  }
  if (item.removable !== undefined && typeof item.removable !== 'boolean') {
    throw new Error('Context block removable must be a boolean');
  }
  if (item.requires !== undefined && (typeof item.requires !== 'string' || !item.requires.trim())) {
    throw new Error('Context block requires must be an extension id');
  }
  if (item.modes !== undefined && (!Array.isArray(item.modes) || item.modes.some(mode => typeof mode !== 'string'))) {
    throw new Error('Context block modes must be an array of strings');
  }
  if (item.include !== undefined && typeof item.include !== 'function') {
    throw new Error('Context block include must be a function');
  }
  if (item.inactive !== undefined && typeof item.inactive !== 'function') {
    throw new Error('Context block inactive must be a function');
  }
  if (item.render !== undefined && typeof item.render !== 'function') {
    throw new Error('Context block render must be a function');
  }
  if (item.wrapper !== undefined && typeof item.wrapper !== 'boolean') {
    throw new Error('Context block wrapper must be a boolean');
  }
  if (item.mergeText !== undefined && typeof item.mergeText !== 'boolean') {
    throw new Error('Context block mergeText must be a boolean');
  }
  if (item.item !== undefined) {
    if (!item.item || typeof item.item !== 'object' || Array.isArray(item.item)) {
      throw new Error('Context block item must be an object');
    }
    if (typeof item.item.label !== 'string' || !item.item.label.trim()) {
      throw new Error('Context block item label is required');
    }
    for (const key of ['before', 'after', 'placeholder', 'tooltip']) {
      if (item.item[key] !== undefined && typeof item.item[key] !== 'string') {
        throw new Error(`Context block item ${key} must be a string`);
      }
    }
  }
  if (item.renderNote !== undefined && typeof item.renderNote !== 'string') {
    throw new Error('Context block renderNote must be a string');
  }
  if (item.before !== undefined && typeof item.before !== 'string') {
    throw new Error('Context block before must be a string');
  }
  if (item.after !== undefined && typeof item.after !== 'string') {
    throw new Error('Context block after must be a string');
  }
  if (item.legacyTexts !== undefined && (!Array.isArray(item.legacyTexts) || item.legacyTexts.some(text => typeof text !== 'string'))) {
    throw new Error('Context block legacyTexts must be an array of strings');
  }
  if (item.order !== undefined && !Number.isFinite(item.order)) {
    throw new Error('Context block order must be a number');
  }
  if (contextBlocks.some(existing => existing.id === item.id)) {
    throw new Error(`Duplicate context block id: ${item.id}`);
  }

  const blockItem = item.item ? {
    label: item.item.label.trim(),
    before: typeof item.item.before === 'string' ? item.item.before : '',
    after: typeof item.item.after === 'string' ? item.item.after : '',
    placeholder: typeof item.item.placeholder === 'string' ? item.item.placeholder.trim() : '',
    tooltip: typeof item.item.tooltip === 'string' ? item.item.tooltip.trim() : ''
  } : null;
  const block = {
    id: item.id,
    label: item.label.trim(),
    description: item.description || '',
    text: item.text,
    role: item.role,
    place: typeof item.place === 'string' && item.place ? item.place : 'beforeInput',
    afterKind: typeof item.afterKind === 'string' ? item.afterKind : '',
    requires: typeof item.requires === 'string' ? item.requires.trim() : '',
    removable: item.removable !== false,
    wrapper: item.wrapper === true,
    mergeText: item.mergeText === true,
    before: typeof item.before === 'string' ? item.before : '',
    after: typeof item.after === 'string' ? item.after : '',
    item: blockItem,
    itemBefore: blockItem ? blockItem.before : '',
    itemAfter: blockItem ? blockItem.after : '',
    renderNote: typeof item.renderNote === 'string' ? item.renderNote.trim() : '',
    modes: Array.isArray(item.modes) ? item.modes.slice() : [],
    include: typeof item.include === 'function' ? item.include : null,
    inactive: typeof item.inactive === 'function' ? item.inactive : null,
    render: typeof item.render === 'function' ? item.render : null,
    legacyTexts: Array.isArray(item.legacyTexts) ? item.legacyTexts.slice() : [],
    order: Number.isFinite(item.order) ? item.order : 0
  };
  contextBlocks.push(block);

  return () => {
    const index = contextBlocks.indexOf(block);
    if (index !== -1) contextBlocks.splice(index, 1);
  };
}

export function registerContextMode(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error('Context mode must be an object');
  }
  if (typeof item.id !== 'string' || !CONTEXT_PROMPT_ID.test(item.id)) {
    throw new Error('Context mode id must use an owner.mode format');
  }
  if (typeof item.mode !== 'string' || !CONTEXT_MODE.test(item.mode)) {
    throw new Error('Context mode name is invalid');
  }
  if (typeof item.label !== 'string' || !item.label.trim()) {
    throw new Error('Context mode label is required');
  }
  if (item.description !== undefined && typeof item.description !== 'string') {
    throw new Error('Context mode description must be a string');
  }
  if (item.build !== undefined && item.build !== null && typeof item.build !== 'function') {
    throw new Error('Context mode build must be a function');
  }
  if (item.order !== undefined && !Number.isFinite(item.order)) {
    throw new Error('Context mode order must be a number');
  }
  if (contextModes.some(existing => existing.id === item.id)) {
    throw new Error(`Duplicate context mode id: ${item.id}`);
  }

  const mode = {
    id: item.id,
    owner: typeof item.owner === 'string' ? item.owner : '',
    ownerName: typeof item.ownerName === 'string' ? item.ownerName : '',
    mode: item.mode,
    label: item.label.trim(),
    description: typeof item.description === 'string' ? item.description : '',
    build: typeof item.build === 'function' ? item.build : null,
    order: Number.isFinite(item.order) ? item.order : 0
  };
  contextModes.push(mode);

  return Object.freeze({
    ...mode,
    dispose: () => {
      const index = contextModes.indexOf(mode);
      if (index !== -1) contextModes.splice(index, 1);
    }
  });
}

export function registerContinuation(runner) {
  if (typeof runner !== 'function') {
    throw new Error('Continuation runner must be a function');
  }
  continuationRunners.push(runner);
  return () => {
    const index = continuationRunners.indexOf(runner);
    if (index !== -1) continuationRunners.splice(index, 1);
  };
}

export function hasContinuation() {
  return continuationRunners.length > 0;
}

export async function runContinuation(options) {
  const runner = continuationRunners[continuationRunners.length - 1];
  if (!runner) throw new Error('No continuation handler is available');
  return runner(options);
}

export function registerSwipeHandler(handler) {
  if (typeof handler !== 'function') {
    throw new Error('Swipe handler must be a function');
  }
  swipeHandlers.push(handler);
  return () => {
    const index = swipeHandlers.indexOf(handler);
    if (index !== -1) swipeHandlers.splice(index, 1);
  };
}

export async function runSwipeHandler(context) {
  for (let index = swipeHandlers.length - 1; index >= 0; index -= 1) {
    const handled = await swipeHandlers[index](context);
    if (handled) return true;
  }
  return false;
}

export function registerDropZone(zone) {
  if (!zone || typeof zone !== 'object' || Array.isArray(zone)) {
    throw new Error('Drop zone must be an object');
  }
  if (typeof zone.id !== 'string' || !zone.id.trim()) {
    throw new Error('Drop zone id is required');
  }
  if (typeof zone.label !== 'string' || !zone.label.trim()) {
    throw new Error('Drop zone label is required');
  }
  if (typeof zone.matches !== 'function') {
    throw new Error('Drop zone matches must be a function');
  }
  if (typeof zone.handle !== 'function') {
    throw new Error('Drop zone handle must be a function');
  }
  if (dropZones.some(existing => existing.id === zone.id)) {
    throw new Error(`Duplicate drop zone id: ${zone.id}`);
  }

  const entry = {
    id: zone.id.trim(),
    label: zone.label.trim(),
    matches: zone.matches,
    handle: zone.handle
  };
  dropZones.push(entry);

  return () => {
    const index = dropZones.indexOf(entry);
    if (index !== -1) dropZones.splice(index, 1);
  };
}

export function findDropZone(event, files) {
  for (const zone of dropZones) {
    try {
      if (zone.matches(event, files)) return zone;
    } catch (error) {
      console.error(`Drop zone ${zone.id} could not match the event`, error);
    }
  }
  return null;
}

export function collectGenerationOptions(context) {
  const options = {};
  for (const provider of generationOptions) {
    try {
      const value = provider(context);
      if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(options, value);
    } catch (error) {
      console.error('Generation option provider failed', error);
    }
  }
  return options;
}
