import { api as httpApi } from '../http.js';
import { CHARACTER_SORTS } from '../forms.js';
import { applyLegacyUiSettings, characterListStorageKey as characterListKey, clearLegacyUiSettings, lastChatStorageKey as lastChatKey, panelStorageKey as panelKey, readCharacterListPrefs, readLastChat as readLastChatPref, readLegacyUiSettings, readPanelState, uiSettingsStorageKey as uiSettingsKey, writeCharacterListPrefs, writeLastChat, writePanelState } from '../session-prefs.js';

export const settingsMethods = {
  panelStorageKey() {
    return panelKey(this.user);
  },
  restorePanelState() {
    const saved = readPanelState(localStorage, this.user);
    if (!saved) return;
    if (typeof saved.chat === 'boolean') this.chatPanelOpen = saved.chat;
    if (typeof saved.sidebarTab === 'string' && saved.sidebarTab) this.sidebarTab = saved.sidebarTab;
    if (typeof saved.characters === 'boolean') this.characterPanelOpen = saved.characters;
    if (typeof saved.personas === 'boolean') this.personaPanelOpen = saved.personas;
    if (typeof saved.toasts === 'boolean') this.toastPanelOpen = saved.toasts;
    if (this.characterPanelOpen && this.personaPanelOpen) this.personaPanelOpen = false;
    if (this.toastPanelOpen) {
      this.characterPanelOpen = false;
      this.personaPanelOpen = false;
    }
    if (typeof saved.portrait === 'boolean') this.portraitOpen = saved.portrait;
    if (saved.portraitTarget === 'persona' || saved.portraitTarget === 'character') this.portraitTarget = saved.portraitTarget;
    if (this.isSmallScreen() && this.chatPanelOpen) {
      this.characterPanelOpen = false;
      this.personaPanelOpen = false;
      this.toastPanelOpen = false;
    }
  },
  savePanelState() {
    writePanelState(localStorage, this.user, {
      chat: this.chatPanelOpen,
      sidebarTab: this.sidebarTab,
      characters: this.characterPanelOpen,
      personas: this.personaPanelOpen,
      toasts: this.toastPanelOpen,
      portrait: this.portraitOpen,
      portraitTarget: this.portraitTarget
    });
  },
  characterListStorageKey() {
    return characterListKey(this.user);
  },
  restoreCharacterListPrefs() {
    const saved = readCharacterListPrefs(localStorage, this.user);
    if (!saved) return;
    if (CHARACTER_SORTS.includes(saved.sort)) this.characterSort = saved.sort;
    if (this.characterSort === 'random') this.characterOrderSeed = Math.floor(Math.random() * 2147483646) + 1;
  },
  saveCharacterListPrefs() {
    writeCharacterListPrefs(localStorage, this.user, this.characterSort);
  },
  lastChatStorageKey() {
    return lastChatKey(this.user);
  },
  readLastChat() {
    return readLastChatPref(localStorage, this.user);
  },
  rememberLastChat() {
    if (!this.selectedCharacter || !this.selectedChat || this.selectedChat.draft) return;
    writeLastChat(localStorage, this.user, this.selectedCharacter.id, this.selectedChat.name);
  },
  async restoreLastChat() {
    const saved = this.readLastChat();
    if (!saved) return false;
    const character = this.characters.find(item => item.id === saved.characterId) ?? await this.fetchCharacterMeta(saved.characterId);
    if (!character) return false;
    await this.selectCharacter(character, false, { chatName: saved.name, keepEmpty: true });
    return Boolean(this.selectedChat);
  },
  uiSettingsStorageKey() {
    return uiSettingsKey(this.user);
  },
  async loadUiSettings() {
    this.uiSettingsError = '';
    let applied = false;
    try {
      const data = await httpApi.uiSettings();
      this.uiSettings = { ...this.uiSettings, ...data.settings };
      if (!data.stored) applied = await this.migrateUiSettings();
    } catch (error) {
      this.uiSettingsError = error.message;
    }
    if (!applied) this.applyUiSettings();
  },
  async migrateUiSettings() {
    const legacy = readLegacyUiSettings(localStorage, this.user);
    if (!legacy) return false;
    this.uiSettings = applyLegacyUiSettings(this.uiSettings, legacy);
    this.applyUiSettings();
    const saved = await this.saveUiSettings();
    if (saved) clearLegacyUiSettings(localStorage, this.user);
    return saved;
  },
  applyUiSettings() {
    const root = document.documentElement;
    root.classList.toggle('no-blur', !this.uiSettings.blur);
    root.style.setProperty('--tavern-blur', `${this.uiSettings.blurStrength}px`);
    root.style.setProperty('--tavern-font-scale', String(this.uiSettings.fontScale));
    root.style.setProperty('--tavern-quote-color', this.uiSettings.quoteColor);
    root.style.setProperty('--tavern-italic-color', this.uiSettings.italicColor);
    this.applyCustomCss();
  },
  applyCustomCss() {
    let element = document.getElementById('tavern-custom-css');
    if (!element) {
      element = document.createElement('style');
      element.id = 'tavern-custom-css';
      document.head.appendChild(element);
    }
    element.textContent = this.uiSettings.customCss || '';
  },
  async saveUiSettings() {
    if (!this.user) return false;
    this.uiSettingsError = '';
    try {
      const data = await httpApi.saveUiSettings({
        blur: this.uiSettings.blur,
        blurStrength: this.uiSettings.blurStrength,
        fontScale: this.uiSettings.fontScale,
        autoLoadLastChat: this.uiSettings.autoLoadLastChat,
        allowImages: this.uiSettings.allowImages,
        renderChatHtml: this.uiSettings.renderChatHtml,
        renderNotesHtml: this.uiSettings.renderNotesHtml,
        hideMessageButtons: this.uiSettings.hideMessageButtons,
        reasoningOpenByDefault: this.uiSettings.reasoningOpenByDefault,
        characterPageSize: this.uiSettings.characterPageSize,
        customCss: this.uiSettings.customCss,
        personaId: this.uiSettings.personaId,
        quoteColor: this.uiSettings.quoteColor,
        italicColor: this.uiSettings.italicColor,
        actionButtons: this.uiSettings.actionButtons || { order: [], placements: {} },
        toastDuration: this.uiSettings.toastDuration,
        toastAnimation: this.uiSettings.toastAnimation
      });
      this.uiSettings = { ...this.uiSettings, ...data.settings };
      return true;
    } catch (error) {
      this.showError(error.message, 'Settings not saved');
      return false;
    }
  },
  setBlur() {
    this.applyUiSettings();
    this.saveUiSettings();
  },
  setBlurStrength(value) {
    if (value === '' || value === null || value === undefined) return;
    const number = Number(value);
    if (!Number.isFinite(number)) return;
    this.uiSettings = { ...this.uiSettings, blurStrength: Math.min(30, Math.max(0, number)) };
    this.applyUiSettings();
  },
  setFontScale(value) {
    if (value === '' || value === null || value === undefined) return;
    const number = Number(value);
    if (!Number.isFinite(number)) return;
    this.uiSettings = { ...this.uiSettings, fontScale: Math.min(1.4, Math.max(0.8, number)) };
    this.applyUiSettings();
  },
  setToastDuration(value) {
    if (value === '' || value === null || value === undefined) return;
    const number = Number(value);
    if (!Number.isFinite(number)) return;
    this.uiSettings = { ...this.uiSettings, toastDuration: Math.min(30, Math.max(1, number)) };
  },
  setToastAnimation(value) {
    if (value === '' || value === null || value === undefined) return;
    const number = Number(value);
    if (!Number.isFinite(number)) return;
    this.uiSettings = { ...this.uiSettings, toastAnimation: Math.min(1000, Math.max(40, number)) };
  },
  scheduleUiSettingsSave() {
    if (this.uiSettingsSaveTimer) clearTimeout(this.uiSettingsSaveTimer);
    this.uiSettingsSaveTimer = setTimeout(() => {
      this.uiSettingsSaveTimer = null;
      this.saveUiSettings();
    }, 700);
  },
  flushUiSettingsSave() {
    if (!this.uiSettingsSaveTimer) return;
    clearTimeout(this.uiSettingsSaveTimer);
    this.uiSettingsSaveTimer = null;
    this.saveUiSettings();
  },
  onCustomCssInput() {
    this.applyUiSettings();
    this.scheduleUiSettingsSave();
  },
  toggleChats() {
    this.toggleSidebarTab('chats');
  },
  toggleSidebarTab(id) {
    if (this.chatPanelOpen && this.sidebarTab === id) {
      this.chatPanelOpen = false;
    } else {
      this.chatPanelOpen = true;
      this.sidebarTab = id;
      if (this.isSmallScreen()) {
        this.characterPanelOpen = false;
        this.toastPanelOpen = false;
      }
    }
    this.savePanelState();
  },
  toggleCharacters() {
    this.characterPanelOpen = !this.characterPanelOpen;
    if (this.characterPanelOpen) {
      this.personaPanelOpen = false;
      this.toastPanelOpen = false;
      if (this.isSmallScreen()) this.chatPanelOpen = false;
    }
    this.savePanelState();
  },
  togglePersonas() {
    this.personaPanelOpen = !this.personaPanelOpen;
    if (this.personaPanelOpen) {
      this.characterPanelOpen = false;
      this.toastPanelOpen = false;
      if (this.isSmallScreen()) this.chatPanelOpen = false;
    }
    this.savePanelState();
  },
  toggleToasts() {
    this.toastPanelOpen = !this.toastPanelOpen;
    if (this.toastPanelOpen) {
      this.characterPanelOpen = false;
      this.personaPanelOpen = false;
      if (this.isSmallScreen()) this.chatPanelOpen = false;
    }
    this.savePanelState();
  },
  showToast({ type = 'info', title = '', message = '' } = {}) {
    const toastType = type === 'error' ? 'error' : 'info';
    const toast = {
      id: ++this.toastSeq,
      type: toastType,
      title: String(title || (toastType === 'error' ? 'Error' : 'Info')),
      message: String(message || ''),
      timestamp: Date.now(),
      leaving: false,
      timer: null
    };
    this.activeToasts.push(toast);
    this.toastHistory.unshift({
      id: toast.id,
      type: toast.type,
      title: toast.title,
      message: toast.message,
      timestamp: toast.timestamp
    });
    if (this.toastHistory.length > 20) this.toastHistory.length = 20;
    const duration = Math.max(1, Number(this.uiSettings.toastDuration) || 3.5) * 1000;
    toast.timer = setTimeout(() => this.dismissToast(toast), duration);
  },
  dismissToast(toast) {
    if (!toast || toast.leaving) return;
    if (toast.timer) {
      clearTimeout(toast.timer);
      toast.timer = null;
    }
    toast.leaving = true;
    const removeAfter = Math.max(60, Number(this.uiSettings.toastAnimation) || 120);
    setTimeout(() => {
      const index = this.activeToasts.indexOf(toast);
      if (index !== -1) this.activeToasts.splice(index, 1);
    }, removeAfter);
  },
  showErrorToast() {
    this.showToast({ type: 'error', title: 'Error', message: 'Something went wrong. Please try again.' });
  },
  showInfoToast() {
    this.showToast({ type: 'info', title: 'Info', message: 'Everything is up to date.' });
  },
  showError(message, title = 'Error') {
    this.showToast({ type: 'error', title, message: String(message || '') });
  },
  toastClass(toast) {
    return toast.type === 'error' ? 'toast-error' : 'toast-info';
  },
  togglePersona(persona) {
    if (this.extensionBusy) return;
    const personaId = this.uiSettings.personaId === persona.id ? '' : persona.id;
    this.uiSettings = { ...this.uiSettings, personaId };
    if (!personaId && this.portraitTarget === 'persona') this.portraitOpen = false;
    this.saveUiSettings();
  },
  togglePortrait(target) {
    const entity = target === 'persona' ? this.activePersona : this.selectedCharacter;
    if (!entity) return;
    if (this.portraitOpen && this.portraitTarget === target) {
      this.portraitOpen = false;
    } else {
      this.portraitTarget = target;
      this.portraitOpen = true;
    }
    this.savePanelState();
  },
  toggleCharacterPortrait() {
    this.togglePortrait('character');
  },
  togglePersonaPortrait() {
    this.togglePortrait('persona');
  },
  async selectTab(tab) {
    if (tab === 'temporary') {
      this.closeTemporaryTab();
      return;
    }
    if (this.activeTab === tab && !this.temporaryTab) return;
    this.temporaryTab = null;
    this.temporaryTabPrevious = 'chat';
    this.activeTab = tab;
    await this.$nextTick();
    this.resizeAutosizeTextareas();
    if (tab === 'character') await this.loadCharacterEditor();
    if (tab === 'connections') await this.openConnections();
    if (tab === 'context-builder' && !this.contextDoc) await this.loadContext();
    if (tab === 'extensions') await this.openExtensions();
    if (tab === 'tools') await this.loadTools();
  },
  closeTemporaryTab() {
    const hadTemporary = Boolean(this.temporaryTab);
    const previous = this.temporaryTabPrevious || 'chat';
    this.temporaryTab = null;
    this.temporaryTabPrevious = 'chat';
    if (hadTemporary && this.activeTab === 'temporary') this.activeTab = previous;
  },
};

export const settingsComputed = {
  allSettingsCategories() {
    return [...this.settingsCategories, ...this.extensionSettingsCategories]
      .sort((left, right) => left.label.localeCompare(right.label, undefined, { sensitivity: 'base' }));
  },
  visibleSettingsCategories() {
    const query = this.settingsSearch.trim().toLowerCase();
    if (!query) return this.allSettingsCategories;
    return this.allSettingsCategories.filter(category => `${category.label} ${category.keywords || ''}`.toLowerCase().includes(query));
  },
  activeSettingsCategory() {
    return this.allSettingsCategories.find(category => category.id === this.settingsCategory) || null;
  },
  settingsCategoryVisible() {
    return this.visibleSettingsCategories.some(category => category.id === this.settingsCategory);
  },
};
