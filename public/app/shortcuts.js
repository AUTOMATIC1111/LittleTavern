import {
  DEFAULT_SHORTCUT_BINDINGS,
  SHORTCUT_COMMANDS,
  bindingFromEvent,
  formatBindingParts,
  isReservedBinding,
  parseBinding,
  reservedReason
} from '../shortcuts.js';

function isTypingTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable === true) return true;
  return typeof target.closest === 'function' && Boolean(target.closest('[contenteditable]'));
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

const SHORTCUT_AVAILABLE = {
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
  shortcutGroups() {
    const groups = [];
    for (const command of SHORTCUT_COMMANDS) {
      let group = groups.find(item => item.label === command.group);
      if (!group) {
        group = { label: command.group, commands: [] };
        groups.push(group);
      }
      group.commands.push(command);
    }
    return groups;
  },
  shortcutBinding(command) {
    const map = this.settingsDraft?.shortcuts || this.uiSettings?.shortcuts || DEFAULT_SHORTCUT_BINDINGS;
    const value = map ? map[command.id] : undefined;
    return typeof value === 'string' ? value : command.defaultBinding;
  },
  shortcutBindingMap() {
    const map = {};
    for (const command of SHORTCUT_COMMANDS) map[command.id] = this.shortcutBinding(command);
    return map;
  },
  shortcutParts(command) {
    return formatBindingParts(this.shortcutBinding(command));
  },
  shortcutChanged(command) {
    return typeof this.settingsFieldChanged === 'function'
      ? this.settingsFieldChanged(['shortcuts', command.id])
      : false;
  },
  shortcutConflictText(command) {
    const binding = this.shortcutBinding(command);
    if (!binding) return '';
    const duplicate = SHORTCUT_COMMANDS.find(
      item => item.id !== command.id && this.shortcutBinding(item) === binding
    );
    if (duplicate) return `Also used by ${duplicate.label}`;
    const reason = reservedReason(binding);
    return reason ? `Reserved by the browser: ${reason}` : '';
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
    this.setShortcutBinding(command, command.defaultBinding);
  },
  resetAllShortcuts() {
    if (!this.settingsDraft) return;
    this.settingsDraft = { ...this.settingsDraft, shortcuts: { ...DEFAULT_SHORTCUT_BINDINGS } };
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
  handleShortcutKeydown(event) {
    if (!event || event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
    if (this.imageDialogOpen || this.characterModalOpen || this.parameterDialogOpen || this.referencePickMode) {
      return false;
    }
    const binding = bindingFromEvent(event);
    if (!binding) return false;
    if (isReservedBinding(binding)) return false;
    const shortcuts = this.uiSettings?.shortcuts || DEFAULT_SHORTCUT_BINDINGS;
    const command = SHORTCUT_COMMANDS.find(item => shortcuts[item.id] === binding);
    if (!command) return false;
    if (isTypingTarget(event.target)) return false;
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
  }
};

export const shortcutsWatch = {
  messages() {
    if (this.selectedMessageIndex !== null) this.selectedMessageIndex = null;
  }
};
