import { on, off, emit as emitEvent } from './extension-core/events.js';
import { begin, end, isBusy, busy, registerCancel } from './extension-core/activity.js';
import { loadOptionSource } from './option-source-cache.js';
import { providerModelSourceKey } from './provider-model-source.js';
import {
  getMessages,
  previewMessage,
  clearMessagePreview,
  getChat,
  getChatBlocker,
  getChatHeader,
  getActiveTab,
  setSidebarAnchor,
  clearSidebarAnchor,
  getCharacterCard,
  pickCharacterChat,
  createChat,
  openChat,
  replaceMessages,
  updateMessage,
  removeMessage,
  selectSwipe,
  deleteSwipe as deleteSwipeService,
  continueMessage,
  notify,
  showToast,
  sendMessage,
  setCharacterAvatar,
  stageCharacterAvatar,
  setCharacterLorebook,
  openTemporaryTab as openTemporaryTabService,
  openSettingsPanel as openSettingsPanelService,
  attachMessageImage,
  removeMessageImage,
  closeTemporaryTab as closeTemporaryTabService,
  focusTemporaryTab as focusTemporaryTabService,
  openCharacterTab as openCharacterTabService,
  buildMessageContext,
  getLifecyclePrompt,
  getActiveInstructTemplate,
  getPrefillSupport,
  getActiveProviderIsText,
  openImagePreview,
  isToolEnabled,
  toolsSupport,
  buildUiAtlasHtml,
  registerAtlasBuilder,
  reloadToolStates,
  renderMarkdown,
  scrollToBottom,
  scrollToMessage,
  anchorMessage,
  getComposerDraft,
  setComposerDraft,
  getUiSettings as readUiSettings,
  getRequestTypeModel as readRequestTypeModel
} from './extension-core/services.js';
import { readCharacterSettings, readExtensionData, writeCharacterSettings, writeExtensionData } from './extension-core/storage.js';
import { registerTool, registeredTools } from './extension-core/tools.js';
import { visibleInlineToolText } from './inline-tools.js';
import { importHandlers, registerImportHandler } from './extension-core/imports.js';
import { imagegenAvailable, imagegenStatus, refreshImagegenStatus } from './extension-core/imagegen-status.js';
import { cancelReasoning, dismissCurrentReasoning, isReasoningActive, reasoningState, startReasoning } from './extension-core/reasoning.js';
import { ACTION_PLACEMENTS } from './extension-core/buttons.js';
import { defineSettings } from './settings-definition.js';
import { requireLlmRequestType } from './llm-request-types.js';
import { registerExtensionState, registerHiddenMessageCheck } from './message-state-keys.js';
import { openImageTab as openImageTabService } from './components/image-tab.js';
import { api as httpApi, streamGenerate } from './http.js';
import { createGenerationState, runGenerationRounds } from './generation-runner.js';
import {
  registerActionButton,
  registerAnchor,
  registerAvatarProvider,
  registerAuthorNoteSource,
  registerLorebookSource,
  registerChatBlocker,
  registerComposerPlaceholder,
  registerCharacterEditTab,
  registerContextBlock,
  registerContextMode,
  registerContextPrompt,
  registerDropZone,
  registerMessageBody,
  collectGenerationOptions,
  registerGenerationOption,
  registerImageTabAction,
  registerImageTabAspectRatios,
  registerPromptTransform,
  registerReasoningBody,
  registerSettingsPanel,
  registerShortcutHandler,
  registerSwipeHandler,
  registerMessageFinalizer,
  registerToolBody,
  registerFlushHandler,
  registerContinuation,
  hasContinuation,
  runContinuation
} from './extension-core/registry.js';

/**
 * Public extension API, version 1.
 *
 * Stable surface for extensions. Internal modules must not import this file.
 * The loader calls setup(api, extension) before the Vue app mounts, so setup
 * should register components and listeners rather than read chat state.
 */

/**
 * @typedef {Object} MessageRecord
 * @property {string} id
 * @property {'assistant'|'user'|'system'} role
 * @property {string} createdAt
 * @property {string} activeSwipeId
 * @property {Object[]} swipes Canonical reasoning, text, tool, and image rounds.
 * @property {Object} [extensions]
 * @property {{images: Object[]}} [attachments]
 * @property {string} [name]
 */

/**
 * @typedef {Object} MessageProjection
 * @property {'assistant'|'user'|'system'} role
 * @property {string} text Visible text of the active swipe.
 * @property {string} reasoning Reasoning text of the active swipe.
 * @property {Object[]} parts Ordered reasoning, text, and tool parts.
 * @property {Object|null} generation Canonical generation metadata for the active swipe.
 * @property {Object[]} images Safe image records.
 */

/**
 * @typedef {Object} AnchorAction
 * @property {string} anchor Anchor name, e.g. 'chat.header.actions'.
 * @property {string} id Stable id, e.g. 'message-editing.edit'.
 * @property {Object|Function} component Vue component rendered at the anchor.
 * @property {(context: {anchor: string, message?: MessageRecord, index?: number}) => boolean} [when]
 * @property {number} [order]
 */

/**
 * @typedef {Object} ActionButton
 * @property {string} id Stable id, e.g. 'message-editing.edit'.
 * @property {Object|Function} component Vue component rendering a single icon button.
 * @property {'message'|'last'} scope Whether the button belongs to all messages or the last message.
 * @property {string} label Name shown in the action button configuration.
 * @property {string} [description] Sentence shown as a tooltip in the action button configuration.
 * @property {string} icon CSS icon class shown in the action button configuration.
 * @property {boolean} [menu] Retained for compatibility. Overflow into the dropdown is automatic.
 * @property {'chatbox'|'chatboxMenu'|'message'|'messageMenu'|'hidden'} [defaultPlacement] Initial placement. Menu placements fall back to their inline area.
 * @property {(context: {message?: MessageRecord, index?: number, area: 'message'|'chatbox'}) => boolean} [when]
 * @property {number} [order]
 */

/**
 * @typedef {Object} BodyRenderer
 * @property {string} id Stable id, e.g. 'message-editing.body'.
 * @property {Object|Function} component Vue component rendered instead of the body.
 * @property {(message: MessageRecord, index: number) => boolean} when
 * @property {boolean} [parts] Render once per text part with part and partIndex props.
 * @property {number} [order]
 */

/**
 * @typedef {Object} CharacterEditTab
 * @property {string} id Stable id. Must not be main, greetings, overrides, lorebook, metadata, or persona.
 * @property {string} label Text shown in the tab strip.
 * @property {string} [description] Tooltip text explaining the tab.
 * @property {string} [icon] Icon CSS class shown before the label.
 * @property {Object|Function} component Vue component rendered in the character editor.
 * @property {number} [order]
 * @property {boolean} [fill] Let the tab fill the editor body height instead of the normal form grid.
 * @property {() => boolean} [dirty] Synchronous check for unsaved tab state. It keeps the editor Apply button visible until it returns false.
 * @property {() => boolean} [revertable] Synchronous check for preview-only state that the editor Revert button can discard even when dirty returns false.
 * @property {() => void|Promise<void>} [apply] Commit tab changes when the editor Apply runs.
 * @property {() => void|Promise<void>} [revert] Reload the tab draft when the editor Revert runs.
 */

/**
 * @typedef {Object} SettingsPanel
 * @property {Object} extension The extension manifest passed to setup.
 * @property {Object|Function} component Vue component rendered in Settings.
 * @property {string} [label] Category label. Defaults to the extension name.
 * @property {string} [group] Settings group id, such as 'imagegen'. Defaults to 'extensions'.
 * @property {string} [keywords] Extra words that settings search matches, for field labels the description does not cover.
 * @property {number} [order]
 */

/**
 * @typedef {Object} FlushHandler
 * @property {string} id Stable id, e.g. 'notes.flush'.
 * @property {() => void|Promise<void>} flush Commit pending edits before the base
 *   sends, generates, or changes chat context.
 */

/**
 * @typedef {Object} Tool
 * @property {string} id Stable tool id, e.g. 'roll'.
 * @property {string} [name] Function name offered to the model. Defaults to id.
 * @property {string} description What the tool does and when to use it.
 * @property {string} [summary] Short human-facing description shown in the Tools tab.
 * @property {string} [pendingLabel] Text shown while the tool runs, with the tool component and a cancel action.
 * @property {Object} parameters JSON Schema object for the tool arguments.
 * @property {(args: Object, context: {chat: ChatInfo|null, callId: string, name: string, signal?: AbortSignal}) => Object|string|Promise<Object|string>} execute
 *   Runs the tool. Return a string, or an object with content (sent to the model),
 *   display (fallback chat text), optional data (structured result for component),
 *   optional images (base64 image objects attached to the generated message),
 *   and optional error. The optional signal aborts when generation stops, so a
 *   waiting tool can resolve early.
 * @property {(result: string, args: Object) => void|boolean|string} [validateResult]
 *   Optional check for edited tool results. Throw or return a message to reject a result.
 *   It may be used when tool calls are edited in chat.
 * @property {(args: Object, part: Object) => Object|string} [preview]
 *   Optional result for an inline macro edited in chat. Used to rebuild the stored
 *   result when the macro arguments change without running side effects. When omitted,
 *   an edit keeps the stored result as it was. That is the intended choice for heavy
 *   tools whose calls must not run again after an edit; the user can redo them manually.
 * @property {(part: Object) => string} [speechText]
 *   Optional spoken text for this tool part, used by voice extensions for inline
 *   components that render visible words in the message flow.
 * @property {Object|Function} [component] Vue component that renders this tool part in chat.
 *   Receives a part prop containing name, arguments, result, display, and data.
 * @property {boolean} [inlineDisplay] When true with inline and component, render the
 *   component inline in the surrounding message text at the macro position instead of
 *   as a separate block. Defaults to false.
 * @property {{id: string, name?: string, description?: string, summary?: string}} [group] Tools sharing a
 *   group id share one availability picker in the Tools tab. A group with more than one tool can be
 *   switched to per-tool controls from the Tools tab.
 * @property {boolean} [hidden] Hide this tool's calls and results in chat while still
 *   sending them to the model.
 * @property {boolean} [inline] Offer the tool as an inline macro written in reply text.
 * @property {string} [inlineExample] Example macro tag shown in inline macro definitions.
 * @property {boolean} [blockBreak] Remove surrounding whitespace and start a new block when the macro is stripped.
 * @property {boolean} [core] Keep the tool out of the Tools tab and fallback function definitions.
 * @property {boolean} [enabledByDefault] Treat the tool as enabled until the user selects another setting.
 * @property {(context: {mode: string, chat: ChatInfo|null, characterName: string, userName: string}) => boolean} [include]
 *   Decides whether the tool is offered as an inline macro for this prompt. Called before prompt assembly.
 */

/**
 * @typedef {Object} ChatBlocker
 * @property {string} id Stable blocker id, e.g. 'tool-endchat.blocker'.
 * @property {(messages: MessageRecord[], chat: ChatInfo|null) => boolean|string} when
 *   Return true or a reason string to block sending and new swipes.
 * @property {string} [title] Toast title shown when an action is blocked.
 * @property {string} [message] Toast message used when when() returns true.
 */

/**
 * @typedef {Object} ChatInfo
 * @property {string} name
 * @property {string} characterId
 * @property {string} characterName
 * @property {string} userName Active user or persona name.
 * @property {string|null} userAvatarUrl Active user or persona avatar URL.
 * @property {string|null} revision
 * @property {boolean} draft Whether the chat has not been saved to disk yet.
 */

/**
 * @typedef {Object} TemporaryTab
 * @property {string} label Text shown on the temporary tab.
 * @property {string} [icon] Icon CSS class shown before the label.
 * @property {Object|Function} component Vue component shown in the middle pane.
 * @property {Object} [props] Props passed to the component.
 * @property {() => boolean} [dirty] Reports unsaved changes when the temporary tab is replaced or closed.
 * @property {string} [discardMessage] Confirmation text used when closing a dirty temporary tab.
 */

/**
 * @typedef {Object} ImageTabAction
 * @property {string} id
 * @property {string} label
 * @property {string} [busyLabel]
 * @property {number} [order]
 * @property {(context: {image: Object, prompt: string, suggestedName: string, chat: ChatInfo|null, messages: MessageRecord[]}) => boolean} [when]
 * @property {(context: {image: Object, prompt: string, suggestedName: string, chat: ChatInfo|null, messages: MessageRecord[]}) => Promise<void>|void} run
 */

/**
 * @typedef {Object} FileImportHandler
 * @property {string} id Stable id, e.g. 'characters.card'.
 * @property {(file: File) => boolean|Promise<boolean>} [accept] Cheap check by name or type.
 * @property {(file: File) => boolean|Promise<boolean>} [inspect] Deep check; may read the file.
 * @property {(file: File) => (void|string|Object|Promise<void|string|Object>)} handle
 *   Performs the import. Return a string or a toast object with type, title, and message
 *   to show it; return nothing to stay silent.
 * @property {number} [order] Handlers run from the lowest order to the highest.
 */

/**
 * @typedef {Object} MessageContext
 * @property {Object[]} messages Prompt messages built for the target message.
 * @property {Object[]} segments Ordered prompt text segments with category and text.
 * @property {Object|null} lorebook Lorebook activation details for the prompt.
 * @property {Object[]} tools Tool definitions sent with the request when tools are enabled.
 * @property {MessageProjection} message Canonical projection of the target message.
 * @property {string[]} [lorebookKeywords] Keywords recorded in the saved diagnostics snapshot.
 * @property {string} userName Active user or persona name.
 * @property {string} characterName Active character name.
 * @property {number} targetIndex Message index the context was built for.
 * @property {boolean} targetIsUser Whether the target message is a user message.
 * @property {number} totalMessages Total messages in the open chat.
 * @property {Object} [generationExtra] Mutable prompt transform output merged into generated swipe extensions.
 * @property {string|null} [promptText] Rendered text completion prompt when the active backend uses text completion.
 * @property {Object[]|null} [promptTextSections] Rendered prompt text sections with role and template flags.
 * @property {boolean} [stored] Whether the returned prompt came from a saved diagnostics snapshot.
 */

function validateAction(action) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    throw new Error('Action must be an object');
  }
  if (typeof action.id !== 'string' || !action.id) {
    throw new Error('Action id is required');
  }
  if (action.component === undefined) {
    throw new Error('Action component is required');
  }
  if (action.when !== undefined && typeof action.when !== 'function') {
    throw new Error('Action when must be a function');
  }
  if (action.order !== undefined && !Number.isFinite(action.order)) {
    throw new Error('Action order must be a number');
  }
  return action;
}

function validateAnchor(action) {
  validateAction(action);
  if (typeof action.anchor !== 'string' || !action.anchor.trim()) {
    throw new Error('Anchor is required');
  }
  return { ...action, anchor: action.anchor.trim() };
}

function validateActionButton(action) {
  validateAction(action);
  if (action.scope !== 'message' && action.scope !== 'last') {
    throw new Error('Action button scope must be message or last');
  }
  if (typeof action.label !== 'string' || !action.label.trim()) {
    throw new Error('Action button label is required');
  }
  if (typeof action.icon !== 'string' || !action.icon.trim()) {
    throw new Error('Action button icon is required');
  }
  if (action.description !== undefined && typeof action.description !== 'string') {
    throw new Error('Action button description must be a string');
  }
  if (action.menu !== undefined && typeof action.menu !== 'boolean') {
    throw new Error('Action button menu must be a boolean');
  }
  if (action.defaultPlacement !== undefined && !ACTION_PLACEMENTS.has(action.defaultPlacement)) {
    throw new Error('Action button default placement is invalid');
  }
  return {
    ...action,
    label: action.label.trim(),
    description: typeof action.description === 'string' ? action.description.trim() : '',
    icon: action.icon.trim(),
    menu: action.menu === true
  };
}

function validateImageTabAction(action) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    throw new Error('Image tab action must be an object');
  }
  if (typeof action.id !== 'string' || !action.id) {
    throw new Error('Image tab action id is required');
  }
  if (typeof action.label !== 'string' || !action.label.trim()) {
    throw new Error('Image tab action label is required');
  }
  if (typeof action.run !== 'function') {
    throw new Error('Image tab action run must be a function');
  }
  if (action.when !== undefined && typeof action.when !== 'function') {
    throw new Error('Image tab action when must be a function');
  }
  if (action.order !== undefined && !Number.isFinite(action.order)) {
    throw new Error('Image tab action order must be a number');
  }
  if (action.busyLabel !== undefined && typeof action.busyLabel !== 'string') {
    throw new Error('Image tab action busyLabel must be a string');
  }
  return action;
}

function validateBodyRenderer(renderer) {
  validateAction(renderer);
  if (typeof renderer.when !== 'function') {
    throw new Error('Body renderer when is required');
  }
  return renderer;
}

function validateTabWithLabel(tab, label) {
  validateAction(tab);
  if (typeof tab.label !== 'string' || !tab.label.trim()) {
    throw new Error(`${label} label is required`);
  }
  if (tab.icon !== undefined && (typeof tab.icon !== 'string' || !tab.icon.trim())) {
    throw new Error(`${label} icon must be a CSS class name`);
  }
  return tab;
}

function validateFlushHandler(handler) {
  if (!handler || typeof handler !== 'object' || Array.isArray(handler)) {
    throw new Error('Flush handler must be an object');
  }
  if (typeof handler.id !== 'string' || !handler.id) {
    throw new Error('Flush handler id is required');
  }
  if (typeof handler.flush !== 'function') {
    throw new Error('Flush handler flush must be a function');
  }
  return handler;
}

function validateCharacterEditTab(tab) {
  validateTabWithLabel(tab, 'Character edit tab');
  if (tab.fill !== undefined && typeof tab.fill !== 'boolean') {
    throw new Error('Character edit tab fill must be a boolean');
  }
  for (const key of ['dirty', 'revertable', 'apply', 'revert']) {
    if (tab[key] !== undefined && typeof tab[key] !== 'function') {
      throw new Error(`Character edit tab ${key} must be a function`);
    }
  }
  return tab;
}

function validateSettingsPanel(panel) {
  if (!panel || typeof panel !== 'object' || Array.isArray(panel)) {
    throw new Error('Settings panel must be an object');
  }
  if (!panel.extension || typeof panel.extension !== 'object' || Array.isArray(panel.extension)) {
    throw new Error('Settings panel extension is required');
  }
  if (typeof panel.extension.id !== 'string' || !panel.extension.id) {
    throw new Error('Settings panel extension id is required');
  }
  if (typeof panel.extension.name !== 'string' || !panel.extension.name.trim()) {
    throw new Error('Settings panel extension name is required');
  }
  if (panel.component === undefined) {
    const hasFields = (Array.isArray(panel.fields) && panel.fields.length > 0)
      || (Array.isArray(panel.settings?.fields) && panel.settings.fields.length > 0);
    if (!hasFields) throw new Error('Settings panel component or fields is required');
    for (const key of ['value', 'setValue', 'changed']) {
      if (typeof panel.settings?.[key] !== 'function') {
        throw new Error(`Settings panel fields require a settings definition with ${key}`);
      }
    }
    if (!panel.settings?.draft || typeof panel.settings.draft !== 'object') {
      throw new Error('Settings panel fields require a settings definition');
    }
  }
  if (panel.fields !== undefined && !Array.isArray(panel.fields)) {
    throw new Error('Settings panel fields must be an array');
  }
  if (panel.settings !== undefined && (!panel.settings || typeof panel.settings !== 'object' || Array.isArray(panel.settings))) {
    throw new Error('Settings panel settings must be a settings definition');
  }
  if (panel.order !== undefined && !Number.isFinite(panel.order)) {
    throw new Error('Settings panel order must be a number');
  }
  if (panel.keywords !== undefined && typeof panel.keywords !== 'string') {
    throw new Error('Settings panel keywords must be a string');
  }
  return panel;
}

function validateEvent(name, handler) {
  if (typeof name !== 'string' || !name) throw new Error('Event name is required');
  if (typeof handler !== 'function') throw new Error('Event handler must be a function');
}

function normalizeToastAction(action) {
  if (action === undefined) return undefined;
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    throw new Error('Toast action must be an object');
  }
  if (typeof action.label !== 'string' || !action.label.trim()) {
    throw new Error('Toast action label is required');
  }
  if (typeof action.run !== 'function') {
    throw new Error('Toast action run must be a function');
  }
  return { label: action.label.trim(), run: action.run };
}

function showToastNotification(type, message, title, action) {
  if (typeof message !== 'string' || !message.trim()) throw new Error('Toast message is required');
  if (title !== undefined && typeof title !== 'string') throw new Error('Toast title must be a string');
  showToast({ type, title: title || '', message, action: normalizeToastAction(action) });
}

function validatePromptTransform(transform) {
  if (!transform || typeof transform !== 'object' || Array.isArray(transform)) {
    throw new Error('Prompt transform must be an object');
  }
  if (typeof transform.id !== 'string' || !transform.id) {
    throw new Error('Prompt transform id is required');
  }
  if (typeof transform.apply !== 'function') {
    throw new Error('Prompt transform apply must be a function');
  }
  if (transform.order !== undefined && !Number.isFinite(transform.order)) {
    throw new Error('Prompt transform order must be a number');
  }
  return transform;
}

function validateReasoningStart(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Reasoning options must be an object');
  }
  if (options.title !== undefined && (typeof options.title !== 'string' || !options.title.trim())) {
    throw new Error('Reasoning title must be a non-empty string');
  }
  if (options.mode !== undefined && !['hidden', 'streaming', 'always'].includes(options.mode)) {
    throw new Error('Reasoning mode must be hidden, streaming, or always');
  }
  if (options.onDismiss !== undefined && typeof options.onDismiss !== 'function') {
    throw new Error('Reasoning onDismiss must be a function');
  }
  return options;
}

function validatePrefillOption(value) {
  if (value === undefined || value === null) return undefined;
  if (value !== 'reasoning' && value !== 'reasoning_text') {
    throw new Error('options.prefill must be reasoning or reasoning_text');
  }
  return value;
}

export const api = Object.freeze({
  /** Public API version. */
  version: 1,

  messages: Object.freeze({
    /**
     * Return a snapshot of the current canonical chat messages.
     * The array is safe to read but not to mutate. Use replace() for changes.
     * @returns {MessageRecord[]}
     */
    get() {
      return getMessages();
    },

    /**
     * Replace a message in the open chat for display only, without saving it.
     * Use it for progressive rendering; update the same index repeatedly, then
     * save the final messages with replace() and drop the preview first.
     * Returns an id to pass to clearPreview.
     * @param {number} index Message index.
     * @param {MessageRecord} message Canonical message to display in place of the stored one.
     * @param {{openReasoning?: boolean}} [options] Set openReasoning to force the message reasoning panel open while previewing.
     * @returns {number} Preview id.
     */
    preview(index, message, options = {}) {
      if (!Number.isInteger(index) || index < 0) throw new Error('index must be a non-negative integer');
      return previewMessage(index, message, options);
    },

    /**
     * Restore the stored message after a preview made with preview().
     * The id must match the current preview, so a preview from an older run or
     * another chat cannot replace it.
     * @param {number} index Message index.
     * @param {number} [id] Preview id returned by preview().
     * @returns {boolean} Whether a matching preview was cleared.
     */
    clearPreview(index, id) {
      if (!Number.isInteger(index) || index < 0) throw new Error('index must be a non-negative integer');
      return clearMessagePreview(index, id);
    },

    /**
     * Replace the whole message array and persist it.
     * The base handles revision checks, chat summaries, and change events.
     * @param {MessageRecord[]} messages
     * @param {{source?: string, resetReasoning?: boolean, scroll?: boolean}} [options]
     *   Set scroll to false to keep the current chat scroll position.
     * @returns {Promise<ChatInfo>}
     * @throws {Error} When no chat is open or the save conflicts.
     * @example
     * await api.messages.replace(api.messages.get().slice(0, -1), { source: 'delete' });
     */
    async replace(messages, options = {}) {
      if (!Array.isArray(messages)) throw new Error('messages must be an array');
      return replaceMessages(messages, options);
    },

    /**
     * Replace one message and persist the chat. Unchanged messages keep their
     * identity, so virtual heights and mounted windows stay stable.
     * @param {number} index
     * @param {MessageRecord} message
     * @param {{source?: string, resetReasoning?: boolean, scroll?: boolean}} [options]
     * @returns {Promise<ChatInfo>}
     */
    async update(index, message, options = {}) {
      if (!Number.isInteger(index) || index < 0) throw new Error('index must be a non-negative integer');
      return updateMessage(index, message, options);
    },

    /**
     * Remove one message and persist the chat.
     * @param {number} index
     * @param {{source?: string, scroll?: boolean}} [options]
     * @returns {Promise<ChatInfo>}
     */
    async remove(index, options = {}) {
      if (!Number.isInteger(index) || index < 0) throw new Error('index must be a non-negative integer');
      return removeMessage(index, options);
    },

    /**
     * Switch a message to one of its stored swipes and persist the chat.
     * @param {number} index Message index.
     * @param {number} swipeIndex Swipe index within the message.
     * @returns {Promise<ChatInfo>}
     */
    async selectSwipe(index, swipeIndex) {
      if (!Number.isInteger(index) || index < 0) throw new Error('index must be a non-negative integer');
      if (!Number.isInteger(swipeIndex) || swipeIndex < 0) throw new Error('swipeIndex must be a non-negative integer');
      return selectSwipe(index, swipeIndex);
    },

    /**
     * Delete one swipe from a message and persist the chat.
     * @param {number} index Message index.
     * @param {number} [swipeIndex] Swipe index; defaults to the current swipe.
     * @returns {Promise<ChatInfo>}
     */
    async deleteSwipe(index, swipeIndex) {
      if (!Number.isInteger(index) || index < 0) throw new Error('index must be a non-negative integer');
      if (swipeIndex !== undefined && (!Number.isInteger(swipeIndex) || swipeIndex < 0)) {
        throw new Error('swipeIndex must be a non-negative integer');
      }
      return deleteSwipeService(index, swipeIndex);
    },

    /**
     * Run the core continuation operation on a message. Materializes a new
     * swipe from the active swipe, streams the continuation into a draft, and
     * commits the completed swipe atomically. On abort, error, or empty output
     * the live message is left unchanged.
     * @param {number} index Message index.
     * @param {{source?: string, cut?: {round: number, segment: number}, tokenReroll?: {roundIndex: number, segmentIndex: number, tokenIndex: number, replacementToken: Object|string}, scroll?: boolean}} [options]
     * @returns {Promise<Object|null>}
     */
    async continueAt(index, options = {}) {
      if (!Number.isInteger(index) || index < 0) throw new Error('index must be a non-negative integer');
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        throw new Error('options must be an object');
      }
      return continueMessage(index, options);
    },

    /**
     * Upload an image and attach it to a message.
     * @param {number} index Message index.
     * @param {{base64: string, mime?: string, width?: number, height?: number, callId?: string}} image
     * @param {{source?: string}} [options]
     * @returns {Promise<Object>} The stored image record.
     */
    async attachImage(index, image, options = {}) {
      if (!Number.isInteger(index) || index < 0) throw new Error('index must be a non-negative integer');
      if (!image || typeof image !== 'object' || Array.isArray(image)) throw new Error('image must be an object');
      if (typeof image.base64 !== 'string' || !image.base64) throw new Error('image.base64 is required');
      return attachMessageImage(index, image, options);
    },

    /**
     * Remove an attached image from a message.
     * @param {number} index Message index.
     * @param {string} imageId
     * @param {{source?: string}} [options]
     * @returns {Promise<ChatInfo>}
     */
    async removeImage(index, imageId, options = {}) {
      if (!Number.isInteger(index) || index < 0) throw new Error('index must be a non-negative integer');
      if (typeof imageId !== 'string' || !imageId) throw new Error('imageId is required');
      return removeMessageImage(index, imageId, options);
    },

    /**
     * Register a handler that can add extension state to an assistant message
     * before it is stored. The handler receives text, generated text when known,
     * parts, the chat, the first speaker, whether the chat is a group, and the
     * mutable generationExtra object. Return an extra object keyed by extension
     * id; undefined values remove keys.
     * @param {(context: {text: string, generatedText?: string, parts: Object[], chat: Object|null, speaker: Object|null, group: boolean, generationExtra?: Object|null}) => ({extra?: Object}|undefined)} handler
     * @returns {() => void} Unregister function.
     */
    registerFinalizer(handler) {
      return registerMessageFinalizer(handler);
    },

    /**
     * Declare extension state stored in swipe.extensions so core edits and
     * continuation can clear derived state when its source changes.
     * @param {string} id State key in swipe.extensions.
     * @param {{dropOnTruncate?: boolean, resetOnContinue?: boolean, executionNames?: string[]}} [options]
     * @returns {() => void} Unregister function.
     */
    registerExtensionState(id, options) {
      return registerExtensionState(id, options);
    },

    /**
     * Register a predicate that hides a message from speaker flow, emotion
     * history, and other core selection paths while the extension is active.
     * @param {(message: MessageRecord) => boolean} check
     * @returns {() => void} Unregister function.
     */
    registerHiddenMessageCheck(check) {
      return registerHiddenMessageCheck(check);
    },

    /**
     * Register a handler that may take over generating a new swipe for a
     * message. Handlers run in reverse registration order, and the first one
     * that returns true stops the normal whole-message generation.
     * @param {(context: {index: number, message: MessageRecord}) => boolean|Promise<boolean>} handler
     * @returns {() => void} Unregister function.
     */
    registerSwipeHandler(handler) {
      return registerSwipeHandler(handler);
    }
  }),

  chat: Object.freeze({
    /**
     * Return information about the open chat, or null when none is open.
     * @returns {ChatInfo|null}
     */
    get() {
      return getChat();
    },

    /**
     * Return a copy of the open chat header, including chat_metadata.
     * @returns {Object|null}
     */
    header() {
      return getChatHeader();
    },

    /**
     * Return a copy of the character card for the open chat, or null.
     * @returns {Object|null}
     */
    character() {
      return getCharacterCard();
    },

    /**
     * Read this extension's data stored alongside the open chat.
     * Returns an empty object for a draft chat.
     * @returns {Promise<Object>}
     */
    async data() {
      const chat = getChat();
      if (!chat) throw new Error('No chat is open');
      if (chat.draft) return {};
      const source = chat.groupSource;
      const characterId = source?.characterId || chat.characterId;
      const chatName = source?.chatName || chat.name;
      const result = await httpApi.chatData(characterId, chatName);
      return result?.data && typeof result.data === 'object' && !Array.isArray(result.data) ? result.data : {};
    },

    /**
     * Replace this extension's data stored alongside the open chat.
     * Draft chats must be saved first.
     * @param {Object} value
     * @returns {Promise<Object>}
     */
    async setData(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Chat data must be an object');
      }
      const chat = getChat();
      if (!chat) throw new Error('No chat is open');
      if (chat.draft) throw new Error('Save the chat before changing its data');
      const source = chat.groupSource;
      const characterId = source?.characterId || chat.characterId;
      const chatName = source?.chatName || chat.name;
      const result = await httpApi.saveChatData(characterId, chatName, value);
      return result?.data && typeof result.data === 'object' && !Array.isArray(result.data) ? result.data : value;
    },

    /**
     * Create a chat for the selected character and open it.
     * @param {{name?: string, header?: Object, messages?: MessageRecord[]}} [options]
     * @returns {Promise<ChatInfo>}
     */
    create(options = {}) {
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        throw new Error('options must be an object');
      }
      return createChat(options);
    },

    /**
     * Open a chat by name for the selected character.
     * @param {string} name
     * @returns {Promise<ChatInfo>}
     */
    open(name) {
      if (typeof name !== 'string' || !name.trim()) throw new Error('Chat name is required');
      return openChat(name);
    },

    /**
     * Send a user message through the normal chat flow.
     * @param {string} text
     * @returns {Promise<void>}
     */
    send(text) {
      if (typeof text !== 'string' || !text.trim()) throw new Error('Message text is required');
      return sendMessage(text);
    },

    /**
     * Return the active chat blocker, or null. Reactive when read inside a computed.
     * @returns {{id: string, title: string, message: string}|null}
     */
    blocker() {
      return getChatBlocker();
    },

    /**
     * Register a blocker that prevents sending messages and generating new swipes.
     * when() receives the current messages and chat. Editing and deleting messages
     * stay available, so the blocker disappears once its condition no longer matches.
     * @param {ChatBlocker} blocker
     * @returns {() => void} Unregister function.
     */
    registerBlocker(blocker) {
      return registerChatBlocker(blocker);
    },

    /**
     * Register a handler that commits pending extension edits. The base awaits
     * every flush handler before sending, generating, switching chats or
     * characters, and closing the current chat.
     * @param {FlushHandler} handler
     * @returns {() => void} Unregister function.
     */
    registerFlush(handler) {
      return registerFlushHandler(validateFlushHandler(handler));
    },

    /**
     * Scroll a message into view, mounting it first when the list is virtualized.
     * @param {number} index
     */
    scrollToMessage(index) {
      scrollToMessage(index);
    },

    /**
     * Keep a message in place while its height changes, such as while editing.
     * Editing the last message at the end of the chat keeps following the end.
     * @param {number|null} index
     */
    anchorMessage(index) {
      anchorMessage(index);
    }
  }),

  characters: Object.freeze({
    /**
     * List characters through the normal character list.
     * @param {{q?: string, sort?: string, page?: number, pageSize?: number, seed?: number}} [options]
     * @returns {Promise<Object>}
     */
    list(options = {}) {
      return httpApi.characters(options);
    },

    /**
     * Read a character card by id.
     * @param {string} id
     * @returns {Promise<Object>}
     */
    get(id) {
      if (typeof id !== 'string' || !id) throw new Error('Character id is required');
      return httpApi.character(id);
    },

    /**
     * Replace a character card's embedded lorebook and refresh the open
     * character editor when it is clean.
     * @param {string} id
     * @param {Object|null} lorebook
     * @returns {Promise<Object>} The updated character card.
     */
    setLorebook(id, lorebook) {
      if (typeof id !== 'string' || !id) throw new Error('Character id is required');
      return setCharacterLorebook(id, lorebook);
    },

    /**
     * List the chats of a character, newest first.
     * @param {string} id
     * @returns {Promise<Object>}
     */
    chats(id) {
      if (typeof id !== 'string' || !id) throw new Error('Character id is required');
      return httpApi.chats(id);
    },

    /**
     * Read a chat by character id and chat name.
     * @param {string} id
     * @param {string} name
     * @returns {Promise<Object>}
     */
    chat(id, name) {
      if (typeof id !== 'string' || !id) throw new Error('Character id is required');
      if (typeof name !== 'string' || !name) throw new Error('Chat name is required');
      return httpApi.chat(id, name);
    },

    /**
     * Replace the character avatar with an image blob. The editor preview and
     * character list entry update when the current character matches.
     * @param {string} id
     * @param {Blob} blob
     * @returns {Promise<{hasAvatar: boolean, avatarUrl: string|null}>}
     */
    setAvatar(id, blob) {
      if (typeof id !== 'string' || !id) throw new Error('Character id is required');
      if (!blob || typeof blob !== 'object' || typeof blob.type !== 'string') {
        throw new Error('Avatar must be a Blob');
      }
      return setCharacterAvatar(id, blob);
    },

    /**
     * Stage an avatar for the open character editor. It is uploaded when the
     * editor's Apply is pressed and discarded on Revert.
     * @param {Blob} blob
     * @returns {string} The local preview URL.
     */
    stageAvatar(blob) {
      if (!blob || typeof blob !== 'object' || typeof blob.type !== 'string') {
        throw new Error('Avatar must be a Blob');
      }
      return stageCharacterAvatar(blob);
    },

    /**
     * Open the character sidebars for picking a single character to attach.
     * Resolves with {character} or null when canceled.
     * @param {{excludeCharacterId?: string}} [options] Character card hidden from the picker.
     * @returns {Promise<{character: Object}|null>}
     */
    pickCharacter(options = {}) {
      return pickCharacterChat({ ...options, characterOnly: true });
    },

    /**
     * Open the character and chat sidebars for picking a chat. Characters get
     * selected by clicking a card; choosing one loads that character's chats.
     * Resolves with {character, chat} or null when canceled.
     * @returns {Promise<{character: Object, chat: Object}|null>}
     */
    pickChat() {
      return pickCharacterChat();
    }
  }),

  context: Object.freeze({
    /**
     * Build the prompt messages that would be sent for a message.
     * Messages with a saved diagnostics snapshot return the exact stored prompt.
     * @param {number} index
     * @param {{includeTarget?: boolean, targetText?: string, continuation?: boolean, mode?: string, skipStored?: boolean, skipPostHistory?: boolean, appendPrompt?: string, appendRole?: string, appendCategory?: string, generationExtra?: Object, textContinuation?: boolean, continuationText?: string, continuationUser?: boolean}} [options]
     * @returns {Promise<MessageContext>}
     */
    forMessage(index, options = {}) {
      if (!Number.isInteger(index) || index < 0) throw new Error('index must be a non-negative integer');
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        throw new Error('options must be an object');
      }
      return buildMessageContext(index, options);
    },

    /**
     * Resolve a prompt override from the Context Builder.
     * Accepts lifecycle keys and ids registered through registerPrompt().
     * Wrapper prompts also return before and after text.
     * @param {string} key
     * @returns {{role: string, text: string, before?: string, after?: string}}
     */
    prompt(key) {
      if (typeof key !== 'string' || !key) throw new Error('prompt key is required');
      return getLifecyclePrompt(key);
    },

    /**
     * Return the active instruct template, or null when no template is active.
     * @returns {Object|null}
     */
    activeInstructTemplate() {
      return getActiveInstructTemplate();
    },

    /**
     * Return which chat prefill modes the active provider supports.
     * @returns {{reasoning: boolean, reasoning_text: boolean}}
     */
    prefillSupport() {
      return getPrefillSupport();
    },

    /**
     * Register a prompt override that appears in the Context Builder and is
     * stored in the exported context template. Its id must use the
     * extension.prompt format, for example imagegen-chat.prompt.
     *
     * Set append to add the prompt to the end of normal generation prompts
     * when include() returns true. Set inline to render it in an Inline
     * function calling definitions field instead. include receives { mode,
     * chat, characterName, userName }. Set hideRole to hide the role selector
     * in the Context Builder. Pass before and after to render one wrapper
     * block with text before, a label, and text after instead of a text field.
     * @param {{id: string, label: string, description?: string, role: 'system'|'user'|'assistant', text?: string, before?: string, after?: string, wrapperLabel?: string, order?: number, hideRole?: boolean, append?: boolean, inline?: boolean, include?: (context: Object) => boolean}} prompt
     * @returns {() => void} Unregister function.
     */
    registerPrompt(prompt) {
      return registerContextPrompt(prompt);
    },

    /**
     * Register a request mode for the Context Builder preview.
     * Extensions receive this method through the scoped API and only pass the
     * assembly mode. The registry prefixes the id with the extension id.
     * The returned object is the mode itself; call mode.build() to assemble the
     * request and mode.dispose() when the extension unloads.
     * @param {{mode: string, label: string, description?: string, build?: (context: Object) => Promise<Object|null>|Object|null, order?: number}} mode
     * @returns {Object}
     */
    registerMode(mode) {
      if (!mode || typeof mode !== 'object' || !mode.id) {
        throw new Error('Context mode registration is scoped to extensions');
      }
      return registerContextMode(mode);
    },

    /**
     * Register a block that this extension needs in every context builder.
     * The app inserts it when missing, hides it when the extension is disabled,
     * and keeps the label, lock state, and modes in memory. Its id must use the
     * extension.block format, for example autosuggest.nudge. The include and render
     * callbacks receive { mode, inspect, chat, targetMessage, targetIndex,
     * characterName, userName }; the block is left out of a prompt when include
     * returns false. When render is set, it also receives the block as its second
     * argument and its return value replaces the stored block text at prompt build
     * time. Set wrapper to show editable text before and after the block text, with
     * before and after as their defaults, and mergeText to hide the middle text
     * field. Pass item to show one more framed group for a repeated entry: its before
     * and after wrap every occurrence and its label names the group. A place of start
     * inserts a missing block at the top of the layout, afterFirst places it after the
     * first block, and the default inserts it before the user input.
     * When inactive is set, it returns an empty string while active or a short
     * reason while inactive; the reason is shown as a styled note beside the
     * block label and the block is dimmed.
     * @param {{id: string, label: string, description?: string, text: string, role: 'system'|'user'|'assistant', place?: string, afterKind?: string, requires?: string, removable?: boolean, wrapper?: boolean, mergeText?: boolean, before?: string, after?: string, item?: {label: string, before?: string, after?: string, placeholder?: string, tooltip?: string}, modes?: string[], include?: (context: Object) => boolean, inactive?: (context: Object) => string, render?: (context: Object, block: Object) => string, renderNote?: string, order?: number}} block
     * @returns {() => void} Unregister function.
     */
    registerBlock(block) {
      return registerContextBlock(block);
    }
  }),

  imports: Object.freeze({
    /**
     * Register a handler for files dropped onto the app.
     * Handlers are asked in order; the first one whose accept() and inspect()
     * both pass receives the file. Base character card import uses this too.
     * @param {FileImportHandler} handler
     * @returns {() => void} Unregister function.
     */
    register(handler) {
      return registerImportHandler(handler);
    },

    /**
     * List registered import handlers.
     * @returns {{id: string, order: number}[]}
     */
    list() {
      return importHandlers.map(handler => ({ id: handler.id, order: handler.order }));
    }
  }),

  prompt: Object.freeze({
    /**
     * Register a provider that contributes author notes to assembled prompts.
     * The provider receives the same context as prompt transforms plus the
     * current character card and chat metadata. Return an object with notes,
     * each shaped like an author note ({text, depth, role}), and optionally
     * suppressCharacter to skip the character's own author note.
     * @param {(context: Object) => ({notes?: Object[], suppressCharacter?: boolean}|null|undefined)} provider
     * @returns {() => void} Unregister function.
     */
    registerAuthorNote(provider) {
      if (typeof provider !== 'function') throw new Error('Author note provider must be a function');
      return registerAuthorNoteSource(provider);
    },

    /**
     * Register a source of extra lorebooks that is activated alongside the
     * character's embedded lorebook. The provider receives the prompt context
     * (chat, character, characterName, userName, mode, targetIndex) and returns
     * an array of lorebook objects, or an object with books and an optional
     * characterBookEnabled boolean. The provider may return a promise.
     * @param {{id: string, order?: number, provide: (context: Object) => (Object[]|{books?: Object[], characterBookEnabled?: boolean}|Promise<Object[]|{books?: Object[], characterBookEnabled?: boolean}>|null|undefined)}} source
     * @returns {() => void} Unregister function.
     */
    registerLorebookSource(source) {
      return registerLorebookSource(source);
    },

    /**
     * Register a transform that rewrites the chat history before a prompt is built.
     * The returned array is passed to the next transform and then to prompt assembly.
     * Context includes chat, characterName, userName, mode, targetIndex, targetMessage,
     * allMessages, end, and generationExtra. generationExtra is mutable: its fields are
     * merged into generated swipe extensions, and undefined values delete fields.
     * @param {{id: string, apply: (messages: MessageRecord[], context: Object) => MessageRecord[], order?: number}} transform
     * @returns {() => void} Unregister function.
     */
    registerTransform(transform) {
      return registerPromptTransform(validatePromptTransform(transform));
    }
  }),

  generate: Object.freeze({
    /**
     * Register a callback that contributes extra request fields to the next
     * normal chat generation. The callback receives the current generation
     * context and must return a plain object.
     * @param {(context: Object) => Object} provider
     * @returns {() => void} Unregister function.
     */
    registerOptions(provider) {
      if (typeof provider !== 'function') throw new Error('Generation option provider must be a function');
      return registerGenerationOption(provider);
    },

    /**
     * Stream a raw prompt through the connection for the request type. The
     * callback receives the same normalized events as normal chat generation.
     * Pass an empty tools array to send the request without tools.
     * llmRequestType is required and selects the connection override
     * configured for that type. Set textContinuation to true to keep the last
     * text completion message open. Set prefill to reasoning or reasoning_text
     * to continue an assistant reasoning prefix.
     * @param {Object[]} messages
     * @param {{llmRequestType: string, signal?: AbortSignal, tools?: Object[], toolChoice?: 'auto'|'none'|'required', params?: Object, textContinuation?: boolean, prefill?: 'reasoning'|'reasoning_text', onEvent?: (event: Object) => void}} [options]
     * @returns {Promise<void>}
     */
    async stream(messages, options = {}) {
      if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error('messages must be a non-empty array');
      }
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        throw new Error('options must be an object');
      }
      const llmRequestType = requireLlmRequestType(options.llmRequestType);
      if (options.onEvent !== undefined && typeof options.onEvent !== 'function') {
        throw new Error('options.onEvent must be a function');
      }
      if (options.tools !== undefined && !Array.isArray(options.tools)) {
        throw new Error('options.tools must be an array');
      }
      if (options.toolChoice !== undefined && !['auto', 'none', 'required'].includes(options.toolChoice)) {
        throw new Error('options.toolChoice must be auto, none, or required');
      }
      if (options.textContinuation !== undefined && typeof options.textContinuation !== 'boolean') {
        throw new Error('options.textContinuation must be a boolean');
      }
      const prefill = validatePrefillOption(options.prefill);
      if (options.params !== undefined && (options.params === null || typeof options.params !== 'object' || Array.isArray(options.params))) {
        throw new Error('options.params must be an object');
      }
      const requestOptions = collectGenerationOptions({
        chat: getChat(),
        mode: 'extension'
      });
      requestOptions.llmRequestType = llmRequestType;
      if (options.textContinuation !== undefined) requestOptions.textContinuation = options.textContinuation;
      if (prefill !== undefined) requestOptions.prefill = prefill;
      if (options.params !== undefined) {
        requestOptions.params = {
          ...(requestOptions.params && typeof requestOptions.params === 'object' && !Array.isArray(requestOptions.params) ? requestOptions.params : {}),
          ...options.params
        };
      }
      if (Array.isArray(options.tools)) {
        if (options.tools.length > 0) {
          requestOptions.tools = options.tools;
          if (options.toolChoice !== undefined) requestOptions.tool_choice = options.toolChoice;
        } else {
          delete requestOptions.tools;
          delete requestOptions.tool_choice;
        }
      }
      await streamGenerate(messages, options.signal, event => {
        if (typeof options.onEvent === 'function') options.onEvent(event);
      }, requestOptions);
    },

    /**
     * Stream raw text completion directly through a text completion backend
     * without applying the active instruct template to the prompt. Template
     * stop sequences still apply. Set logprobs to request token alternatives.
     * @param {string} prompt
     * @param {{llmRequestType: string, signal?: AbortSignal, params?: Object, logprobs?: number, onEvent?: (event: Object) => void}} [options]
     * @returns {Promise<void>}
     */
    async text(prompt, options = {}) {
      if (typeof prompt !== 'string' || !prompt.trim()) {
        throw new Error('prompt must be a non-empty string');
      }
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        throw new Error('options must be an object');
      }
      const llmRequestType = requireLlmRequestType(options.llmRequestType);
      if (options.onEvent !== undefined && typeof options.onEvent !== 'function') {
        throw new Error('options.onEvent must be a function');
      }
      if (options.params !== undefined && (options.params === null || typeof options.params !== 'object' || Array.isArray(options.params))) {
        throw new Error('options.params must be an object');
      }
      if (options.logprobs !== undefined && (!Number.isInteger(options.logprobs) || options.logprobs < 0 || options.logprobs > 20)) {
        throw new Error('options.logprobs must be an integer between 0 and 20');
      }
      const requestOptions = collectGenerationOptions({
        chat: getChat(),
        mode: 'extension'
      });
      requestOptions.llmRequestType = llmRequestType;
      requestOptions.textPrompt = prompt;
      if (options.params !== undefined) {
        requestOptions.params = {
          ...(requestOptions.params && typeof requestOptions.params === 'object' && !Array.isArray(requestOptions.params) ? requestOptions.params : {}),
          ...options.params
        };
      }
      if (options.logprobs !== undefined) requestOptions.logprobs = options.logprobs;
      await streamGenerate([], options.signal, event => {
        if (typeof options.onEvent === 'function') options.onEvent(event);
      }, requestOptions);
    },

    /**
     * Stream a prompt and run tool calls in rounds until the model stops.
     * The conversation array is appended in place with assistant tool calls
     * and tool results. Text and reasoning callbacks receive each streamed
     * chunk; tool callbacks receive normalized tool parts.
     *
     * The returned generation metadata is aggregated across rounds. Tool
     * images are returned with their callId, so the caller can attach them
     * to the matching tool part. maxRounds defaults to the Max tool call
     * rounds setting in the Context tab.
     *
     * @param {Object[]} messages
     * @param {{
     *   llmRequestType: string,
     *   signal?: AbortSignal,
     *   tools?: Object[],
     *   inlineTools?: Object[],
     *   toolChoice?: 'auto'|'none'|'required',
     *   textContinuation?: boolean,
     *   prefill?: 'reasoning'|'reasoning_text',
     *   maxRounds?: number,
     *   onText?: (text: string) => void,
     *   onReasoning?: (text: string, block?: number|null) => void,
     *   onReasoningSignature?: (signature: string, block?: number|null) => void,
     *   onToolPending?: (part: Object) => void,
     *   onToolPart?: (part: Object) => void,
     *   onToolLimit?: () => void,
     *   onAbort?: () => void
     * }} [options]
     * @returns {Promise<{
     *   rounds: number,
     *   model: string|null,
     *   finishReason: string|null,
     *   usage: Object|null,
     *   usageTotal: Object|null,
     *   usageRounds: number,
     *   startUsage: Object|null,
     *   timings: Object|null,
     *   timingsTotal: Object|null,
     *   timingRounds: number,
     *   startTimings: Object|null,
     *   logprobs: Object[],
     *   images: Object[]
     * }>}
     */
    async rounds(messages, options = {}) {
      if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error('messages must be a non-empty array');
      }
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        throw new Error('options must be an object');
      }
      const llmRequestType = requireLlmRequestType(options.llmRequestType);
      for (const key of ['onText', 'onReasoning', 'onReasoningSignature', 'onToolPending', 'onToolPart', 'onToolLimit', 'onAbort']) {
        if (options[key] !== undefined && typeof options[key] !== 'function') {
          throw new Error(`options.${key} must be a function`);
        }
      }
      if (options.tools !== undefined && !Array.isArray(options.tools)) {
        throw new Error('options.tools must be an array');
      }
      if (options.inlineTools !== undefined && !Array.isArray(options.inlineTools)) {
        throw new Error('options.inlineTools must be an array');
      }
      if (options.toolChoice !== undefined && !['auto', 'none', 'required'].includes(options.toolChoice)) {
        throw new Error('options.toolChoice must be auto, none, or required');
      }
      if (options.textContinuation !== undefined && typeof options.textContinuation !== 'boolean') {
        throw new Error('options.textContinuation must be a boolean');
      }
      const prefill = validatePrefillOption(options.prefill);
      if (options.maxRounds !== undefined && (!Number.isInteger(options.maxRounds) || options.maxRounds < 0)) {
        throw new Error('options.maxRounds must be a non-negative integer');
      }

      const requestOptions = collectGenerationOptions({
        chat: getChat(),
        mode: 'extension'
      });
      requestOptions.llmRequestType = llmRequestType;
      if (options.textContinuation !== undefined) requestOptions.textContinuation = options.textContinuation;
      if (prefill !== undefined) requestOptions.prefill = prefill;
      if (Array.isArray(options.tools) && options.tools.length > 0) {
        requestOptions.tools = options.tools;
        if (options.toolChoice !== undefined) requestOptions.tool_choice = options.toolChoice;
      }

      const state = createGenerationState();
      const toolMap = new Map(registeredTools.map(tool => [tool.name || tool.id, tool]));
      const snapshot = () => ({
        model: state.model,
        finishReason: state.finishReason,
        usage: state.usage,
        usageTotal: state.usageTotal,
        usageRounds: state.usageRounds,
        startUsage: state.startUsage,
        timings: state.timings,
        timingsTotal: state.timingsTotal,
        timingRounds: state.timingRounds,
        startTimings: state.startTimings,
        logprobs: state.logprobs,
        images: state.images
      });

      try {
        const rounds = await runGenerationRounds({
          conversation: messages,
          requestOptions,
          signal: options.signal,
          stream: streamGenerate,
          getTool: name => toolMap.get(name),
          chat: getChat(),
          state,
          inlineTools: options.inlineTools,
          maxRounds: options.maxRounds ?? readUiSettings().maxToolRounds,
          onText: options.onText,
          onReasoning: options.onReasoning,
          onReasoningSignature: options.onReasoningSignature,
          onToolPending: options.onToolPending,
          onToolPart: options.onToolPart,
          onToolLimit: options.onToolLimit,
          onAbort: options.onAbort
        });
        return { ...snapshot(), rounds };
      } catch (error) {
        if (error && typeof error === 'object' && !error.generation) error.generation = snapshot();
        throw error;
      }
    }
  }),

  continuation: Object.freeze({
    /**
     * Register the handler that continues the last message. The latest
     * registered handler receives run() options.
     * @param {(options: Object) => Promise<void>} runner
     * @returns {() => void} Unregister function.
     */
    register(runner) {
      return registerContinuation(runner);
    },

    /**
     * Whether a continuation handler is registered.
     * @returns {boolean}
     */
    available() {
      return hasContinuation();
    },

    /**
     * Continue the last message through the registered handler.
     * @param {Object} [options]
     * @returns {Promise<void>}
     */
    run(options = {}) {
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        throw new Error('Continuation options must be an object');
      }
      return runContinuation(options);
    }
  }),

  imagegen: Object.freeze({
    /**
     * Generate images through a named image generation profile.
     * @param {{profile: string, prompt: string, aspectRatio?: number|string|number[], seed?: number, batchSize?: number}} request
     *   aspectRatio is a width to height ratio such as "16:9", 16 / 9, or [16, 9].
     *   When set, the profile resolution is fitted to about the same pixel count
     *   with the requested ratio. seed and batchSize override the profile values
     *   for this request.
     * @param {{signal?: AbortSignal}} [options]
     * @returns {Promise<{images: Object[]}>}
     */
    generate(request, options = {}) {
      if (!request || typeof request !== 'object' || Array.isArray(request)) {
        throw new Error('Image generation request must be an object');
      }
      if (typeof request.profile !== 'string' || !request.profile.trim()) {
        throw new Error('Image generation profile is required');
      }
      if (typeof request.prompt !== 'string' || !request.prompt.trim()) {
        throw new Error('Image generation prompt is required');
      }
      if (options === null || typeof options !== 'object' || Array.isArray(options)) {
        throw new Error('Image generation options must be an object');
      }
      const payload = { profile: request.profile, prompt: request.prompt };
      if (request.aspectRatio !== undefined && request.aspectRatio !== null) {
        payload.aspectRatio = request.aspectRatio;
      }
      if (request.seed !== undefined && request.seed !== null) {
        if (!Number.isInteger(request.seed)) throw new Error('Image generation seed must be an integer');
        payload.seed = request.seed;
      }
      if (request.batchSize !== undefined && request.batchSize !== null) {
        if (!Number.isInteger(request.batchSize) || request.batchSize < 1) {
          throw new Error('Image generation batch size must be a positive integer');
        }
        payload.batchSize = request.batchSize;
      }
      return httpApi.imagegenGenerate(payload, { signal: options.signal });
    },

    /**
     * Re-read image generation connections and profiles.
     * @returns {Promise<void>}
     */
    refresh() {
      return refreshImagegenStatus();
    },

    /**
     * Whether at least one available image generation connection exists.
     * Reactive, for Vue components and action button visibility.
     * @type {import('vue').ComputedRef<boolean>}
     */
    available: imagegenAvailable,

    /**
     * Cached connections from the last refresh.
     * @returns {Object[]}
     */
    connections() {
      return imagegenStatus.connections.map(connection => ({ ...connection }));
    },

    /**
     * Cached profiles from the last refresh.
     * @returns {Object[]}
     */
    profiles() {
      return imagegenStatus.profiles.map(profile => ({ ...profile }));
    }
  }),

  tools: Object.freeze({
    /**
     * Register a tool the model can call. Tools are disabled until the user
     * selects them in the Tools tab. Results are shown in the chat and sent
     * back to the model as tool output.
     *
     * Set inline to true for a macro written as <name>{JSON arguments}</name>
     * in the reply text. Inline macros execute as soon as they arrive and do
     * not send results back to the model. They are also offered as fallback
     * function tools, whose descriptions prefer the inline macro form.
     * Set inlineDisplay to true to render the tool component inside the
     * message text flow at the macro position; default false keeps the
     * component in its own block.
     *
     * Set include to decide per prompt whether the macro is offered; it
     * receives {mode, chat, characterName, userName}.
     * @param {Tool} tool
     * @returns {() => void} Unregister function.
     */
    register(tool) {
      return registerTool(tool);
    },

    /**
     * List registered tools.
     * @returns {Tool[]}
     */
    list() {
      return registeredTools.map(tool => ({ ...tool }));
    },

    /**
     * Whether a registered tool is enabled for the current character,
     * including per-character overrides and default-enabled tools.
     * @param {string} idOrName Tool id or model name.
     * @returns {boolean}
     */
    enabled(idOrName) {
      const key = String(idOrName ?? '');
      const tool = registeredTools.find(item => item.id === key || item.name === key);
      if (!tool) return false;
      return isToolEnabled(tool);
    },

    /**
     * Whether the active connection currently supports function tools, and
     * why when it does not. Inline tools work regardless because they run from
     * the reply text.
     * @returns {{supported: boolean, reason: string}}
     */
    support() {
      return toolsSupport();
    },

    /**
     * Reload the user's global tool choices and the selected character's tool overrides.
     * @returns {Promise<void>}
     */
    reload() {
      return reloadToolStates();
    },

    /**
     * Remove inline macro tags from reply text, leaving fenced and unknown
     * tags untouched.
     * @param {string} text Reply text.
     * @returns {string} Text with registered inline macro tags removed.
     */
    stripInline(text) {
      return visibleInlineToolText(text, registeredTools.filter(tool => tool.inline === true), { final: true });
    }
  }),

  shortcuts: Object.freeze({
    /**
     * Run a handler when the user presses the keys bound to a shortcut
     * declared in the extension manifest's shortcuts list. The id must match
     * the declared command id, which is the extension id, a dot, and the
     * manifest shortcut id.
     *
     * when() gates the shortcut; run(event) receives the keydown event. The
     * app already skips typing targets, dialogs, and disabled extensions.
     * @param {string} id Full command id, such as "my-extension.undo".
     * @param {{run: (event: KeyboardEvent) => void|Promise<void>, when?: () => boolean}} handler
     * @returns {() => void} Unregister function.
     */
    register(id, handler) {
      return registerShortcutHandler(id, handler);
    }
  }),

  providers: Object.freeze({
    /**
     * List provider summaries and the default provider id.
     * @returns {Promise<{providers: Object[], defaultProvider: string|null}>}
     */
    list() {
      return httpApi.providers();
    },

    /**
     * Return the active model name for a request type, or an empty string
     * when no model is configured yet.
     * @param {string} [llmRequestType]
     * @returns {string}
     */
    activeModel(llmRequestType = 'chat') {
      return readRequestTypeModel(requireLlmRequestType(llmRequestType || 'chat'));
    },

    /**
     * Whether the active chat connection uses a text completion backend.
     * Reactive when read inside a computed.
     * @returns {boolean}
     */
    activeIsText() {
      return getActiveProviderIsText();
    },

    /**
     * List models for a configured provider.
     * @param {string} id Provider id.
     * @param {Object} [provider] Provider summary, when available, to share cached model lists.
     * @returns {Promise<{provider: string, backend: string, models: Object[]}>}
     */
    async models(id, provider) {
      if (typeof id !== 'string' || !id) throw new Error('Provider id is required');
      if (!provider || typeof provider !== 'object') return httpApi.providerModels(id, {});
      const key = providerModelSourceKey({
        id,
        type: provider.type,
        baseUrl: provider.baseUrl,
        options: provider.options,
        hasKey: provider.hasApiKey
      });
      const models = await loadOptionSource(key, async () => {
        const data = await httpApi.providerModels(id, {});
        return Array.isArray(data?.models) ? data.models : [];
      });
      return { provider: id, backend: provider.type || '', models: [...models] };
    },

    /**
     * Whether the model used for a request type accepts image input.
     * @param {string} [llmRequestType]
     * @returns {Promise<{provider: string|null, model: string|null, vision: boolean}>}
     */
    visionSupport(llmRequestType) {
      return httpApi.visionSupport(llmRequestType ? requireLlmRequestType(llmRequestType) : '');
    }
  }),

  tokens: Object.freeze({
    /**
     * Count tokens for text through the default provider, or the connection
     * routed to the given request type.
     * Fails when the active backend does not support token counting.
     * @param {string} text
     * @param {{llmRequestType?: string, model?: string, provider?: string, addSpecial?: boolean}} [options]
     * @returns {Promise<{count: number, backend: string, provider: string, model: string}>}
     */
    count(text, options = {}) {
      if (typeof text !== 'string') throw new Error('text must be a string');
      const payload = { text };
      if (options && typeof options === 'object') {
        if (options.llmRequestType) payload.llmRequestType = requireLlmRequestType(options.llmRequestType);
        if (typeof options.model === 'string' && options.model) payload.model = options.model;
        if (typeof options.provider === 'string' && options.provider) payload.provider = options.provider;
        if (typeof options.addSpecial === 'boolean') payload.addSpecial = options.addSpecial;
      }
      return httpApi.countTokens(payload);
    }
  }),

  ui: Object.freeze({
    /**
     * Register a component at a named extension anchor.
     * Anchors: character.greetings, chat.header.actions, chat.messages.after,
     * chat.composer.before, chat.composer.reasoning.actions,
     * context.prompts.after, message.header.before, message.name.after,
     * message.time.after, message.body.before, message.body.after.
     * The character.greetings anchor passes form, original, greetingIndex, and
     * userName. Its form shape is documented in API-CHANGELOG.md.
     * @param {AnchorAction} action
     * @returns {() => void} Unregister function.
     */
    registerAnchor(action) {
      return registerAnchor(validateAnchor(action));
    },

    /**
     * Register a drop target for files dragged onto the app. matches(event,
     * files) decides whether a drop belongs to this zone; files is omitted
     * while the pointer moves, so it can rely on the drag event alone. The
     * app-wide drop overlay shows the zone label while the pointer is over a
     * matching target, and handle(files, event) receives the dropped files.
     * @param {{id: string, label: string, matches: (event: DragEvent, files?: File[]) => boolean, handle: (files: File[], event: DragEvent) => void|Promise<void>}} zone
     * @returns {() => void} Unregister function.
     */
    registerDropZone(zone) {
      return registerDropZone(zone);
    },

    /**
     * Register an avatar source for chat messages and character portraits.
     * The provider receives { message, segment, speaker, characterId, index,
     * portrait, chat, messages, excludeIndex, streamingParts,
     * streamingSpeakerId } and returns an image URL, or null to use the normal
     * avatar. index is the message index when available. portrait is true when
     * resolving the large character portrait, with the current chat messages
     * supplied, excludeIndex naming a message to leave out, and streaming parts
     * supplied while a reply is generated. Providers run in registration order.
     * @param {(context: {message?: MessageRecord, segment?: Object, speaker?: Object, characterId?: string, index?: number, portrait?: boolean, chat?: Object, messages?: MessageRecord[], excludeIndex?: number|null, streamingParts?: Object[], streamingSpeakerId?: string|null}) => string|null} provider
     * @returns {() => void} Unregister function.
     */
    registerAvatarProvider(provider) {
      return registerAvatarProvider(provider);
    },

    /**
     * Open the shared full-size image dialog.
     * @param {string} src
     * @param {string} [alt]
     */
    openImagePreview(src, alt = 'Image') {
      if (typeof src !== 'string' || !src) return;
      openImagePreview(src, alt);
    },

    /**
     * Show reasoning streamed by an extension above the composer.
     * start() returns a controller for the current panel. A newer start()
     * replaces the previous panel, and stale controllers stop updating it.
     * status() adds an activity badge to the panel and fail() replaces it with
     * an error that keeps the panel open until it is dismissed or replaced.
     * append() streams reasoning, appendOutput() streams visible text shown in
     * the normal chat color.
     * @param {{title?: string, mode?: 'hidden'|'streaming'|'always', onDismiss?: () => void}} [options]
     * @returns {{id: number, append: (text: string) => void, appendOutput: (text: string) => void, textStarted: () => void, status: (label: string) => void, fail: (message: string) => void, finish: () => void, dismiss: () => void, cancel: () => void, dismissed: () => boolean, active: () => boolean}}
     */
    reasoning: Object.freeze({
      start(options = {}) {
        return startReasoning(validateReasoningStart(options));
      },
      dismiss() {
        dismissCurrentReasoning();
      },
      cancel() {
        cancelReasoning();
      },
      active() {
        return isReasoningActive();
      },
      text() {
        return reasoningState.text;
      }
    }),

    /**
     * Register an action button that the user can place in message or chatbox slots.
     * @param {ActionButton} button
     * @returns {() => void} Unregister function.
     */
    registerActionButton(button) {
      return registerActionButton(validateActionButton(button));
    },

    /**
     * Register an action button shown in the shared image generation tab.
     * Actions only appear while an image is available.
     * @param {ImageTabAction} action
     * @returns {() => void} Unregister function.
     */
    registerImageTabAction(action) {
      return registerImageTabAction(validateImageTabAction(action));
    },

    /**
     * Register a provider of aspect ratios offered as buttons above the image
     * prompt in the shared image generation tab. The provider returns labels
     * such as ["16:9", "4:3", "1:1"].
     * @param {() => string[]} provider
     * @returns {() => void} Unregister function.
     */
    registerImageTabAspectRatios(provider) {
      if (typeof provider !== 'function') {
        throw new Error('Image tab aspect ratio provider must be a function');
      }
      return registerImageTabAspectRatios(provider);
    },

    /**
     * Render a component instead of the normal message body when when() matches.
     * @param {BodyRenderer} renderer
     * @returns {() => void} Unregister function.
     */
    registerMessageBody(renderer) {
      return registerMessageBody(validateBodyRenderer(renderer));
    },

    /**
     * Render a component instead of the normal tool part when when() matches.
     * The component receives the tool part, its message, message index, and part index.
     * @param {BodyRenderer} renderer
     * @returns {() => void} Unregister function.
     */
    registerToolBody(renderer) {
      return registerToolBody(validateBodyRenderer(renderer));
    },

    /**
     * Render a component instead of the normal reasoning body when when() matches.
     * @param {BodyRenderer} renderer
     * @returns {() => void} Unregister function.
     */
    registerReasoningBody(renderer) {
      return registerReasoningBody(validateBodyRenderer(renderer));
    },

    /**
     * Add a tab to the character editor. The tab appears after the built-in
     * character edit tabs. Its component receives form, original, characterId,
     * lorebook, setLorebook, and reasoningMode props, plus avatarUrl for the
     * avatar the user currently sees. The form shape is documented in API-CHANGELOG.md.
     * Mutate form and lorebook to stage edits;
     * the editor's Apply button saves them. Set fill to true to make the tab
     * use the remaining editor height instead of scrolling with the page.
     * Provide dirty, revertable, apply, and revert hooks to keep the editor
     * buttons in sync with staged tab state and to commit or reload it.
     * @param {CharacterEditTab} tab
     * @returns {() => void} Unregister function.
     */
    registerCharacterEditTab(tab) {
      return registerCharacterEditTab(validateCharacterEditTab(tab));
    },

    /**
     * Register a settings panel for this extension. It appears as its own
     * category in Settings, named after the extension.
     *
     * Pass the settings definition as `settings` to generate the panel from its
     * declared `fields`, or pass a component for a custom layout. A panel with
     * both renders the component.
     * @param {SettingsPanel} panel
     * @returns {() => void} Unregister function.
     */
    registerSettingsPanel(panel) {
      return registerSettingsPanel(validateSettingsPanel(panel));
    },

    /**
     * Open a temporary tab at the top right. Replaces any existing temporary tab,
     * asking its dirty callback first when present; returns null if discarding was canceled.
     * It stays available when another tab is selected and closes only through its
     * close button or closeTemporaryTab.
     * @param {TemporaryTab} tab
     * @returns {{close: () => void}|null}
     */
    openTemporaryTab(tab) {
      return openTemporaryTabService(tab);
    },

    /**
     * Open Settings on an extension's settings panel.
     * @param {string} extensionId Extension id, not the panel id.
     */
    openSettingsPanel(extensionId) {
      if (typeof extensionId !== 'string' || !extensionId.trim()) {
        throw new Error('Extension id is required');
      }
      openSettingsPanelService(extensionId.trim());
    },

    /**
     * Switch to the Character tab and select one of its edit tabs.
     * @param {string} tabId Character edit tab id, such as 'lorebook' or 'main'.
     * @returns {Promise<boolean>}
     */
    openCharacterTab(tabId) {
      if (typeof tabId !== 'string' || !tabId.trim()) throw new Error('Character edit tab id is required');
      return openCharacterTabService(tabId.trim());
    },

    /**
     * Open the shared image generation temporary tab, or generate an image
     * without a tab.
     * With auto, it turns the current chat into an image prompt, generates an
     * image, shows reasoning and the prompt above the composer, and attaches
     * the result to the last message.
     * With browse, the tab shows the images attached to a message instead of
     * generating, pre-filled with each stored prompt.
     * With aspectRatio, every generated image uses that fixed ratio and the
     * buttons offered by registerImageTabAspectRatios are hidden.
     * @param {{profile: string, instruction: string, instructionRole?: string, settingsLabel?: string, promptHint?: string, addToChat?: boolean, label?: string, icon?: string, auto?: boolean, aspectRatio?: string, browse?: {messageIndex: number, imageId?: string}}} options
     * @returns {{close: () => void}}
     */
    openImageTab(options) {
      return openImageTabService(options);
    },

    /**
     * Close the temporary tab, returning to the previous tab when it was active.
     */
    closeTemporaryTab() {
      closeTemporaryTabService();
    },

    /**
     * Switch back to the open temporary tab when it exists.
     * @returns {boolean} Whether a temporary tab was focused.
     */
    focusTemporaryTab() {
      return focusTemporaryTabService();
    },

    /**
     * Read the active middle tab id, such as 'chat' or 'connections'.
     * @returns {string}
     */
    getActiveTab() {
      return getActiveTab();
    },

    /**
     * Register the builder that produces the full-branch UI atlas HTML from
     * the current app root. The builder receives the root Vue instance and
     * returns a Promise resolving to an HTML string.
     * @param {(root: Object) => Promise<string>} builder
     * @returns {() => void} Unregister function.
     */
    registerAtlasBuilder(builder) {
      return registerAtlasBuilder(builder);
    },

    /**
     * Build the full-branch UI atlas HTML from the current app state.
     * @returns {Promise<string>}
     */
    buildAtlasHtml() {
      return buildUiAtlasHtml();
    },

    /**
     * Show or update a sidebar anchor panel. The panel occupies the requested
     * sidebar side unless it is already shown under the same id, in which case
     * it keeps its current side. Opening a normal sidebar on the anchor side
     * moves the anchor to the opposite side and closes sidebars there.
     * @param {{id: string, side: 'left'|'right', component: Object|Function, props?: Object}} panel
     */
    setSidebarAnchor(panel) {
      if (!panel || typeof panel !== 'object' || Array.isArray(panel)) {
        throw new Error('Sidebar anchor must be an object');
      }
      if (typeof panel.id !== 'string' || !panel.id) throw new Error('Sidebar anchor id is required');
      if (panel.side !== 'left' && panel.side !== 'right') throw new Error('Sidebar anchor side must be left or right');
      const componentType = typeof panel.component;
      if ((componentType !== 'object' || !panel.component) && componentType !== 'function') {
        throw new Error('Sidebar anchor component is required');
      }
      if (panel.props !== undefined && (typeof panel.props !== 'object' || panel.props === null || Array.isArray(panel.props))) {
        throw new Error('Sidebar anchor props must be an object');
      }
      setSidebarAnchor(panel);
    },

    /**
     * Clear the sidebar anchor panel, optionally only when it matches id.
     * @param {string} [id]
     */
    clearSidebarAnchor(id) {
      if (id !== undefined && typeof id !== 'string') throw new Error('Sidebar anchor id must be a string');
      clearSidebarAnchor(id);
    },

    /**
     * Render chat markdown with the current UI settings.
     * @param {string} text
     * @returns {string}
     */
    renderMarkdown(text) {
      return renderMarkdown(text);
    },

    /**
     * Read the current UI settings as a plain object.
     * @returns {Object}
     */
    getUiSettings() {
      return readUiSettings();
    },

    /**
     * Scroll the chat to the bottom when the user is following the end.
     */
    scrollToBottom() {
      scrollToBottom();
    },

    /**
     * Read the current composer draft.
     * @returns {string}
     */
    getComposerDraft() {
      return getComposerDraft();
    },

    /**
     * Replace the current composer draft.
     * @param {string} text
     */
    setComposerDraft(text) {
      setComposerDraft(text);
    },

    /**
     * Register a provider for the composer placeholder. The provider receives
     * the current messages and chat, and returns a non-empty string to replace
     * the default "Message..." placeholder. Return anything else to keep the
     * default. Providers are reactive: reading messages makes the placeholder
     * update on edits and swipes.
     * @param {(messages: MessageRecord[], chat: ChatInfo|null) => string|null} provider
     * @returns {() => void} Unregister function.
     */
    registerComposerPlaceholder(provider) {
      if (typeof provider !== 'function') throw new Error('Composer placeholder provider must be a function');
      return registerComposerPlaceholder(provider);
    },

    /**
     * Show an error toast.
     * @param {string} message
     */
    notify(message) {
      notify(String(message));
    },

    /**
     * Show a toast notification.
     * An optional action button keeps the toast open until it is dismissed.
     * @param {string} message
     * @param {string} [title] Defaults to Info or Error.
     * @param {{label: string, run: () => void|Promise<void>}} [action]
     * @example
     * api.ui.toast.info('Saved');
     * api.ui.toast.error('The roll failed.', 'Warning');
     * api.ui.toast.error('Cache break detected.', 'Cache', { label: 'View diff', run: () => {} });
     */
    toast: Object.freeze({
      info(message, title = 'Info', action) {
        showToastNotification('info', message, title, action);
      },
      error(message, title = 'Error', action) {
        showToastNotification('error', message, title, action);
      }
    })
  }),

  settings: Object.freeze({
    /**
     * Define this extension's settings and load its stored values.
     * Declares the defaults, normalization, persistence, and optional fields,
     * and returns the definition with reactive `draft` and `applied` objects.
     *
     * Bind settings controls to `draft`. Read runtime behavior from `applied`.
     * When Apply is clicked, `draft` is normalized and saved, `applied` is
     * updated, and the optional onApply callback runs. When Revert is clicked,
     * `draft` is restored from the last applied values.
     *
     * By default the values are saved by merging them into the extension's
     * stored data. Pass save(value, stored) to write a different storage shape.
     *
     * Pass secret as dot paths to keep those applied values out of the getopt
     * prompt macro. Declaring a parent path hides its whole subtree.
     *
     * Declare `fields` to standardize the panel and make settings pinnable to
     * Quick. Each field has path, label, type, and optional description, hint,
     * options, min, max, step, unit, show, head, panelControl, quickControl,
     * loadOptions, emptyLabel, emptyText, placeholder, rows, canPin, and order.
     * A field without a custom control renders the shared control for its type;
     * the same declaration supplies the Quick entry and the pin label.
     *
     * Add the returned dispose function to the setup cleanup.
     *
     * @param {{
     *   id: string,
     *   defaults: Object,
     *   normalize?: (value: Object) => Object,
     *   save?: (value: Object, stored: Object) => Promise<void>,
     *   onApply?: (value: Object) => void,
     *   secret?: string[],
     *   fields?: Object[]
     * }} options
     * @returns {Promise<{
     *   draft: Object,
     *   applied: Object,
     *   fields: Object[],
     *   value: (path: string) => any,
     *   setValue: (path: string, value: any) => boolean,
     *   commitPath: (path: string) => Promise<void>,
     *   hasChanges: () => boolean,
     *   changed: (path?: string | string[]) => boolean,
     *   reset: () => void,
     *   dispose: () => void
     * }>}
     *
     * @example
     * const settings = await api.settings.define({
     *   id: extension.id,
     *   defaults: { format: 'markdown' },
     *   normalize: value => ({
     *     format: value.format === 'plaintext' ? 'plaintext' : 'markdown'
     *   })
     * });
     *
     * const Panel = {
     *   setup: () => ({ settings }),
     *   template: `
     *     <label :class="{ 'changed-field': settings.changed('format') }">
     *       <select v-model="settings.draft.format">...</select>
     *     </label>
     *   `
     * };
     */
    define(options) {
      return defineSettings(options);
    }
  }),

  storage: Object.freeze({
    /**
     * Read this extension's per-user data.
     * @param {string} id Extension id.
     * @returns {Promise<Object>}
     */
    get(id) {
      return readExtensionData(String(id));
    },

    /**
     * Replace this extension's per-user data.
     * @param {string} id Extension id.
     * @param {Object} value
     * @returns {Promise<Object>}
     */
    set(id, value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Extension data must be an object');
      }
      return writeExtensionData(String(id), value);
    },

    /**
     * Read a character's whole per-character settings object.
     * The object is shared by the app and every extension, so preserve keys
     * you do not own.
     * @param {string} characterId
     * @returns {Promise<Object>}
     */
    getCharacter(characterId) {
      return readCharacterSettings(String(characterId));
    },

    /**
     * Replace a character's whole per-character settings object.
     * The object is shared by the app and every extension, so read it first.
     * @param {string} characterId
     * @param {Object} value
     * @returns {Promise<Object>}
     */
    setCharacter(characterId, value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Character settings must be an object');
      }
      return writeCharacterSettings(String(characterId), value);
    }
  }),

  events: Object.freeze({
    /**
     * Subscribe to a base event.
     * Events:
     * - chatOpened: { chat: ChatInfo, messages: MessageRecord[] }
     * - chatClosed: {}
     * - messagesChanged: { source: string, messages: MessageRecord[], chat: ChatInfo }
     * - streamDelta: { text: string }
     * - generationStarted: { chat: ChatInfo, targetIndex: number|null, continuation: boolean }
     * - generationFinished: { chat: ChatInfo }
     * - generationCanceled: { chat: ChatInfo }
     * - tabChanged: { tab: string, previousTab: string }
     * - composerChanged: { text: string }
     * - backgroundsChanged: { image: Object|null }
     * - requestPrepared: { messages: Object[], tools?: Object[], model?: string }
     *   Fires before every generation request is sent, including tool rounds
     *   and extension stream calls. Treat the payload as read-only.
     * @param {string} name
     * @param {(payload: any) => void} handler
     * @returns {() => void} Unsubscribe function.
     */
    on(name, handler) {
      validateEvent(name, handler);
      return on(name, handler);
    },

    /**
     * Unsubscribe a handler.
     * @param {string} name
     * @param {(payload: any) => void} handler
     */
    off(name, handler) {
      validateEvent(name, handler);
      return off(name, handler);
    },

    /**
     * Emit an extension event. Extensions can use this to share data with
     * other extensions through the same event bus.
     * @param {string} name
     * @param {any} payload
     */
    emit(name, payload) {
      if (typeof name !== 'string' || !name) throw new Error('Event name is required');
      emitEvent(name, payload);
    }
  }),

  activity: Object.freeze({
    /**
     * Mark the app busy while an extension operation is running.
     * Other extensions can use this to disable unsafe actions.
     * Pass { slow: true } for operations that are known to take a while
     * (LLM and image requests) so the disabled UI dims right away instead
     * of waiting out the anti-blink delay.
     * @param {string} reason
     * @param {{ slow?: boolean }} [options]
     */
    begin(reason, options) {
      begin(reason, options);
    },

    /**
     * Clear a busy reason.
     * @param {string} reason
     */
    end(reason) {
      end(reason);
    },

    /**
     * Whether any extension or the base is busy.
     * @returns {boolean}
     */
    isBusy() {
      return isBusy();
    },

    /**
     * Reactive version of isBusy(), for Vue components.
     * @type {import('vue').ComputedRef<boolean>}
     */
    busy,

    /**
     * Register a handler the base calls when the user presses the Stop button.
     * The button is enabled while at least one handler is registered.
     * @param {() => void} handler
     * @returns {() => void} Unregister function.
     */
    registerCancel(handler) {
      return registerCancel(handler);
    }
  })
});
