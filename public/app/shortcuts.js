import {
  SHORTCUT_COMMANDS,
  bindingFromEvent,
  formatBindingParts,
  isReservedBinding,
  normalizeShortcuts,
  parseBinding,
  reservedReason,
  shortcutDefaultBindings
} from '../shortcuts.js';
import { extensionShortcuts, shortcutHandlers } from '../extension-core/registry.js';

function isTypingTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable === true) return true;
  return typeof target.closest === 'function' && Boolean(target.closest('[contenteditable]'));
}

function shortcutGroupKey(command) {
  if (command.extensionId && !command.category) return `extension:${command.extensionId}`;
  return `category:${command.group}`;
}

function chatOpen(app) {
  return Boolean(app.selectedChat && app.selectedCharacter);
}

function chatWritable(app) {
  return chatOpen(app)
    && !app.isArchivedChat
    && !app.isGenerating
    && !app.extensionBusy
    && !app.chatLoading
    && !app.chatConflict
    && !app.chatBlocked;
}

function lastCharacterIndex(app) {
  const value = app.lastCharacterMessageIndex;
  if (typeof value === 'function') return value.call(app);
  return Number.isInteger(value) ? value : -1;
}

function lastCharacterMessage(app) {
  const index = lastCharacterIndex(app);
  return index >= 0 ? app.messages[index] : null;
}

function adjacentChat(app, direction) {
  const list = Array.isArray(app.visibleChats) ? app.visibleChats : [];
  if (!list.length) return null;
  const name = app.selectedChat && !app.selectedChat.draft ? app.selectedChat.name : '';
  const index = list.findIndex(chat => chat.name === name);
  if (index === -1) return direction > 0 ? list[0] : list[list.length - 1];
  const next = index + direction;
  return next >= 0 && next < list.length ? list[next] : null;
}

const SHORTCUT_AVAILABLE = {
  'chat.stop': app => app.isGenerating === true,
  'chat.new': app => Boolean(app.selectedCharacter)
    && !app.extensionBusy
    && !app.isGenerating
    && !app.chatLoading,
  'chat.prevChat': app => Boolean(app.selectedCharacter)
    && !app.extensionBusy
    && !app.isGenerating
    && !app.chatLoading
    && Boolean(adjacentChat(app, -1)),
  'chat.nextChat': app => Boolean(app.selectedCharacter)
    && !app.extensionBusy
    && !app.isGenerating
    && !app.chatLoading
    && Boolean(adjacentChat(app, 1)),
  'chat.archive': app => chatWritable(app)
    && Boolean(app.selectedChat)
    && app.selectedChat.draft !== true,
  'chat.newSwipe': app => chatWritable(app) && lastCharacterIndex(app) >= 0,
  'chat.generateReply': app => chatWritable(app) && !app.sendingMessage,
  'chat.swipePrev': app => {
    if (!chatWritable(app)) return false;
    const message = lastCharacterMessage(app);
    return Boolean(message && Array.isArray(message.swipes) && message.swipes.length > 1);
  },
  'chat.swipeNext': app => SHORTCUT_AVAILABLE['chat.swipePrev'](app),
  'chat.messagePrev': app => chatOpen(app) && app.messages.length > 0,
  'chat.messageNext': app => chatOpen(app) && app.messages.length > 0,
  'chat.focusComposer': app => chatOpen(app) && !app.isArchivedChat,
  'nav.chats': () => true,
  'nav.characters': () => true,
  'nav.personas': () => true,
  'nav.quick': app => app.quickSettingsVisible === true,
  'search.chats': app => Boolean(app.selectedCharacter) && !app.referencePickMode,
  'nav.tabPrev': app => app.shortcutTabIds().length > 1,
  'nav.tabNext': app => app.shortcutTabIds().length > 1,
  'nav.settings': () => true,
  'nav.closeTemporary': app => Boolean(app.temporaryTab),
  'nav.panelMenu': () => true,
  'search.settings': () => true
};

const SHORTCUT_HANDLERS = {
  'chat.stop': app => app.stopGeneration(),
  'chat.new': app => app.startNewChat(),
  'chat.prevChat': app => app.openAdjacentChat(-1),
  'chat.nextChat': app => app.openAdjacentChat(1),
  'chat.archive': app => app.archiveChat(app.selectedChat),
  'chat.newSwipe': app => app.generateSwipe(lastCharacterIndex(app)),
  'chat.generateReply': app => {
    const last = [...app.messages].reverse().find(
      message => message && !message.is_system && !app.skippedFromSpeakerFlow(message)
    );
    return app.generateReply({ continuation: !last || !last.is_user });
  },
  'chat.swipePrev': app => app.switchSwipe(lastCharacterIndex(app), -1),
  'chat.swipeNext': app => app.switchSwipe(lastCharacterIndex(app), 1),
  'chat.messagePrev': app => app.selectMessageByOffset(-1),
  'chat.messageNext': app => app.selectMessageByOffset(1),
  'chat.focusComposer': app => app.focusComposerShortcut(),
  'nav.chats': app => app.toggleChats(),
  'nav.characters': app => app.toggleCharacters(),
  'nav.personas': app => app.togglePersonas(),
  'nav.quick': app => app.toggleSidebarTab('quick'),
  'search.chats': app => app.focusChatSearchShortcut(),
  'nav.tabPrev': app => app.cycleMainTabShortcut(-1),
  'nav.tabNext': app => app.cycleMainTabShortcut(1),
  'nav.settings': app => app.selectTab('settings'),
  'nav.closeTemporary': app => app.closeTemporaryTab(),
  'nav.panelMenu': app => app.togglePanelMenu(),
  'search.settings': app => app.focusSettingsSearchShortcut()
};

export const shortcutsMethods = {
  shortcutCommandList() {
    const order = [];
    const byKey = new Map();
    for (const command of [...SHORTCUT_COMMANDS, ...extensionShortcuts]) {
      const key = shortcutGroupKey(command);
      let group = byKey.get(key);
      if (!group) {
        group = [];
        byKey.set(key, group);
        order.push(group);
      }
      group.push(command);
    }
    return order.flat();
  },
  shortcutGroups() {
    const groups = [];
    for (const command of this.shortcutCommandList()) {
      const key = shortcutGroupKey(command);
      let group = groups.find(item => item.key === key);
      if (!group) {
        group = {
          key,
          label: command.group,
          disabled: key.startsWith('extension:') && command.enabled !== true,
          commands: []
        };
        groups.push(group);
      }
      group.commands.push(command);
    }
    return groups;
  },
  shortcutBinding(command) {
    const map = this.settingsDraft?.shortcuts
      || this.uiSettings?.shortcuts
      || shortcutDefaultBindings(this.shortcutCommandList());
    const value = map ? map[command.id] : undefined;
    return typeof value === 'string' ? value : command.defaultBinding;
  },
  shortcutDefault(command) {
    const defaults = normalizeShortcuts(null, undefined, this.shortcutCommandList());
    return defaults[command.id] || '';
  },
  shortcutParts(command) {
    return formatBindingParts(this.shortcutBinding(command));
  },
  shortcutChanged(command) {
    return typeof this.settingsFieldChanged === 'function'
      ? this.settingsFieldChanged(['shortcuts', command.id])
      : false;
  },
  shortcutHolders(command) {
    const binding = this.shortcutBinding(command);
    if (!binding) return [];
    return this.shortcutCommandList().filter(item => this.shortcutBinding(item) === binding);
  },
  shortcutConflictState(command) {
    const holders = this.shortcutHolders(command);
    if (holders.length < 2) return '';
    return holders[0].id === command.id ? 'win' : 'lose';
  },
  shortcutConflictText(command) {
    const binding = this.shortcutBinding(command);
    if (!binding) return '';
    const holders = this.shortcutHolders(command);
    if (holders.length < 2) {
      const reason = reservedReason(binding);
      return reason ? `Reserved by the browser: ${reason}` : '';
    }
    const winner = holders[0];
    if (winner.id === command.id) {
      const names = holders.slice(1).map(item => item.label).join(', ');
      return `Also used by ${names}. This shortcut runs first.`;
    }
    return `Inactive: also used by ${winner.label}.`;
  },
  shortcutConflictTooltip(command) {
    const binding = this.shortcutBinding(command);
    if (!binding) return '';
    const holders = this.shortcutHolders(command);
    if (holders.length < 2 || holders[0].id === command.id) return '';
    const printed = formatBindingParts(binding).join('+');
    return `${holders[0].label} also uses ${printed}. The first shortcut with a key wins, so this one does not run. Record a different key, or clear the other binding.`;
  },
  setShortcutBinding(command, binding) {
    if (!this.settingsDraft) return;
    let next = String(binding ?? '');
    if (next) {
      const parsed = parseBinding(next);
      if (!parsed || isReservedBinding(parsed)) return;
      next = parsed;
    }
    const shortcuts = { ...(this.settingsDraft.shortcuts || {}) };
    shortcuts[command.id] = next;
    this.settingsDraft = { ...this.settingsDraft, shortcuts };
  },
  resetShortcutBinding(command) {
    this.setShortcutBinding(command, this.shortcutDefault(command));
  },
  resetAllShortcuts() {
    if (!this.settingsDraft) return;
    this.settingsDraft = {
      ...this.settingsDraft,
      shortcuts: normalizeShortcuts(null, undefined, this.shortcutCommandList())
    };
  },
  shortcutTabIds() {
    const ids = ['chat', 'character', 'connections', 'extensions', 'tools', 'context-builder'];
    if (this.activeProviderIsText) ids.push('templates');
    for (const tab of this.visibleExtensionTabs || []) ids.push(tab.id);
    ids.push('settings');
    return ids;
  },
  cycleMainTabShortcut(direction) {
    const ids = this.shortcutTabIds();
    if (ids.length < 2) return;
    const current = this.activeTab === 'temporary' ? (this.temporaryTabPrevious || 'chat') : this.activeTab;
    const index = Math.max(0, ids.indexOf(current));
    const next = ids[(index + direction + ids.length) % ids.length];
    this.selectTab(next);
  },
  selectMessageByOffset(offset) {
    if (!Array.isArray(this.messages) || this.messages.length === 0) return;
    const last = this.messages.length - 1;
    const current = Number.isInteger(this.selectedMessageIndex)
      ? this.selectedMessageIndex
      : (offset > 0 ? -1 : last + 1);
    const next = Math.min(last, Math.max(0, current + offset));
    this.selectedMessageIndex = next;
    this.$nextTick(() => {
      const element = this.$el?.querySelector?.(`.message[data-message-index="${next}"]`);
      if (element && typeof element.scrollIntoView === 'function') {
        element.scrollIntoView({ block: 'nearest' });
      }
    });
  },
  async focusComposerShortcut() {
    if (this.activeTab !== 'chat') await this.selectTab('chat');
    await this.$nextTick();
    this.$refs?.composerInput?.focus?.();
  },
  async focusChatSearchShortcut() {
    if (!this.selectedCharacter) return;
    if (!this.chatPanelOpen || this.sidebarTab !== 'chats') this.toggleChats();
    await this.$nextTick();
    this.$refs?.chatSearchInput?.focus?.();
  },
  async focusSettingsSearchShortcut() {
    await this.selectTab('settings');
    await this.$nextTick();
    this.$refs?.settingsSearchInput?.focus?.();
  },
  openAdjacentChat(direction) {
    const chat = adjacentChat(this, direction);
    return chat ? this.openChat(chat) : false;
  },
  handleShortcutKeydown(event) {
    if (!event || event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
    if (this.imageDialogOpen || this.characterModalOpen || this.parameterDialogOpen || this.referencePickMode) {
      return false;
    }
    const binding = bindingFromEvent(event);
    if (!binding) return false;
    if (isReservedBinding(binding)) return false;
    const commands = this.shortcutCommandList();
    const shortcuts = this.uiSettings?.shortcuts || shortcutDefaultBindings(commands);
    const command = commands.find(item => shortcuts[item.id] === binding);
    if (!command) return false;
    if (isTypingTarget(event.target) && command.id !== 'chat.stop') return false;
    if (command.extensionId) return this.runExtensionShortcut(command, event);
    const available = SHORTCUT_AVAILABLE[command.id];
    if (available && !available(this)) return false;
    const handler = SHORTCUT_HANDLERS[command.id];
    if (!handler) return false;
    try {
      const result = handler(this);
      if (result && typeof result.catch === 'function') {
        result.catch(error => this.showError?.(error.message, 'Shortcut failed'));
      }
    } catch (error) {
      this.showError?.(error.message, 'Shortcut failed');
    }
    return true;
  },
  runExtensionShortcut(command, event) {
    if (command.enabled !== true) return false;
    const handler = shortcutHandlers.get(command.id);
    if (!handler) return false;
    if (handler.when) {
      try {
        if (!handler.when()) return false;
      } catch (error) {
        console.error(`Shortcut availability failed for ${command.id}`, error);
        return false;
      }
    }
    try {
      const result = handler.run(event);
      if (result && typeof result.catch === 'function') {
        result.catch(error => this.showError?.(error.message, 'Shortcut failed'));
      }
    } catch (error) {
      this.showError?.(error.message, 'Shortcut failed');
    }
    return true;
  }
};

export const shortcutsWatch = {
  messages() {
    if (this.selectedMessageIndex !== null) this.selectedMessageIndex = null;
  }
};
