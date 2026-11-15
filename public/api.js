import { on, off } from './extension-core/events.js';
import { begin, end, isBusy, busy } from './extension-core/activity.js';
import { getMessages, getChat, replaceMessages, removeMessage, notify } from './extension-core/services.js';
import { readExtensionData, writeExtensionData } from './extension-core/storage.js';
import {
  registerAnchor,
  registerMessageBody,
  registerReasoningBody,
  registerUiTab
} from './extension-core/registry.js';

/**
 * Public extension API, version 1.
 *
 * Stable surface for extensions. Internal modules must not import this file.
 * The loader calls setup(api, extension) before the Vue app mounts, so setup
 * should register components and listeners rather than read chat state.
 */

/**
 * @typedef {Object} MessageLike
 * @property {string} name
 * @property {boolean} is_user
 * @property {boolean} is_system
 * @property {string} send_date
 * @property {string} mes
 * @property {Object} [extra]
 * @property {string[]} [swipes]
 * @property {number} [swipe_id]
 * @property {string} [gen_started]
 * @property {string} [gen_finished]
 */

/**
 * @typedef {Object} AnchorAction
 * @property {string} anchor Anchor name, e.g. 'message.actions' or 'chat.header.actions'.
 * @property {string} id Stable id, e.g. 'message-editing.actions'.
 * @property {Object|Function} component Vue component rendered at the anchor.
 * @property {(context: {anchor: string, message?: MessageLike, index?: number}) => boolean} [when]
 * @property {number} [order]
 */

/**
 * @typedef {Object} BodyRenderer
 * @property {string} id Stable id, e.g. 'message-editing.body'.
 * @property {Object|Function} component Vue component rendered instead of the body.
 * @property {(message: MessageLike, index: number) => boolean} when
 * @property {number} [order]
 */

/**
 * @typedef {Object} UiTab
 * @property {string} id Stable id, e.g. 'backgrounds'. Must not be chat, connections, or extensions.
 * @property {string} label Text shown in the tab strip.
 * @property {Object|Function} component Vue component rendered in the middle pane.
 * @property {number} [order]
 */

/**
 * @typedef {Object} ChatInfo
 * @property {string} name
 * @property {string} characterId
 * @property {string} characterName
 * @property {string|null} revision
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

function validateBodyRenderer(renderer) {
  validateAction(renderer);
  if (typeof renderer.when !== 'function') {
    throw new Error('Body renderer when is required');
  }
  return renderer;
}

function validateTab(tab) {
  validateAction(tab);
  if (typeof tab.label !== 'string' || !tab.label.trim()) {
    throw new Error('Tab label is required');
  }
  return tab;
}

function validateEvent(name, handler) {
  if (typeof name !== 'string' || !name) throw new Error('Event name is required');
  if (typeof handler !== 'function') throw new Error('Event handler must be a function');
}

export const api = Object.freeze({
  /** Public API version. */
  version: 1,

  messages: Object.freeze({
    /**
     * Return a snapshot of the current chat messages.
     * The array is safe to read but not to mutate. Use replace() for changes.
     * @returns {MessageLike[]}
     */
    get() {
      return getMessages();
    },

    /**
     * Replace the whole message array and persist it.
     * The base handles revision checks, chat summaries, and change events.
     * @param {MessageLike[]} messages
     * @param {{source?: string, resetReasoning?: boolean}} [options]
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
     * Remove one message and persist the chat.
     * @param {number} index
     * @param {{source?: string}} [options]
     * @returns {Promise<ChatInfo>}
     */
    async remove(index, options = {}) {
      if (!Number.isInteger(index) || index < 0) throw new Error('index must be a non-negative integer');
      return removeMessage(index, options);
    }
  }),

  chat: Object.freeze({
    /**
     * Return information about the open chat, or null when none is open.
     * @returns {ChatInfo|null}
     */
    get() {
      return getChat();
    }
  }),

  ui: Object.freeze({
    /**
     * Register a component at a named extension anchor.
     * Anchors: chat.header.actions, message.header.before, message.name.after,
     * message.time.after, message.actions, message.body.before, message.body.after.
     * @param {AnchorAction} action
     * @returns {() => void} Unregister function.
     */
    registerAnchor(action) {
      return registerAnchor(validateAnchor(action));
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
     * Render a component instead of the normal reasoning body when when() matches.
     * @param {BodyRenderer} renderer
     * @returns {() => void} Unregister function.
     */
    registerReasoningBody(renderer) {
      return registerReasoningBody(validateBodyRenderer(renderer));
    },

    /**
     * Add a tab to the middle pane.
     * @param {UiTab} tab
     * @returns {() => void} Unregister function.
     */
    registerTab(tab) {
      return registerUiTab(validateTab(tab));
    },

    /**
     * Show an error message in the app banner.
     * @param {string} message
     */
    notify(message) {
      notify(String(message));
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
    }
  }),

  events: Object.freeze({
    /**
     * Subscribe to a base event.
     * Events:
     * - chatOpened: { chat: ChatInfo, messages: MessageLike[] }
     * - chatClosed: {}
     * - messagesChanged: { source: string, messages: MessageLike[], chat: ChatInfo }
     * - streamDelta: { text: string }
     * - generationFinished: { chat: ChatInfo }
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
    }
  }),

  activity: Object.freeze({
    /**
     * Mark the app busy while an extension operation is running.
     * Other extensions can use this to disable unsafe actions.
     * @param {string} reason
     */
    begin(reason) {
      begin(reason);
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
    busy
  })
});
