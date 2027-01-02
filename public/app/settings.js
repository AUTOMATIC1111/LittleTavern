import { markRaw } from 'vue';
import { api as httpApi } from '../http.js';
import { emit as emitExtensionEvent } from '../extension-core/events.js';
import { CHARACTER_SORTS } from '../forms.js';
import { TEXT_STYLE_KEYS, clampNumericUiSetting, isTextColor, normalizeFontSubsets, parseTextColor, resolveFreeze, textColorWithAlpha } from '../ui-settings-schema.js';
import { coreDefault, isValidCoreSettingValue } from '../settings.js';
import { setSettingExplanation, settingHelpState } from '../setting-help.js';
import { setSystemReduceMotion } from '../motion-preference.js';
import { characterListStorageKey as characterListKey, lastChatStorageKey as lastChatKey, panelStorageKey as panelKey, readCharacterListPrefs, readLastChat as readLastChatPref, readPanelState, writeCharacterListPrefs, writeLastChat, writePanelState } from '../session-prefs.js';
import { applySettingsDrafts, registerSettingsDraft, revertSettingsDrafts, settingsDraftsHaveChanges, valueAtPath, valuesEqual } from '../settings-definition.js';
import { matchedSettingsSearchCategories, settingsPanelSearchText, settingsSearchMatches, settingsSearchState, settingsSearchTokens } from '../settings-search.js';
import { classForLabel } from '../tab-label.js';

const MONOSPACE_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const SANS_FONT = "'Noto Sans', system-ui, -apple-system, 'Segoe UI', sans-serif";
const ALLOW_NEW_PROFILES_OPTIONS = [
  { id: true, label: 'Allowed' },
  { id: false, label: 'Not allowed' }
];

function textStyleVariables(key, style, plain) {
  const plainWeight = plain.bold ? '700' : '500';
  return {
    [`--tavern-style-${key}-color`]: isTextColor(style.color) ? style.color : (key === 'plain' ? 'var(--text)' : 'inherit'),
    [`--tavern-style-${key}-background`]: isTextColor(style.background) ? style.background : 'transparent',
    [`--tavern-style-${key}-family`]: style.monospace ? MONOSPACE_FONT : SANS_FONT,
    [`--tavern-style-${key}-style`]: style.italic ? 'italic' : 'normal',
    [`--tavern-style-${key}-weight`]: style.bold ? '700' : plainWeight
  };
}

export function uiSettingsPayload(settings) {
  return {
    fontScale: settings.fontScale,
    chatWidth: settings.chatWidth,
    minMountedMessages: settings.minMountedMessages,
    autoLoadLastChat: settings.autoLoadLastChat,
    allowImages: settings.allowImages,
    chatSearchMode: isValidCoreSettingValue('chatSearchMode', settings.chatSearchMode) ? settings.chatSearchMode : coreDefault('chatSearchMode'),
    portraitTabs: isValidCoreSettingValue('portraitTabs', settings.portraitTabs) ? settings.portraitTabs : coreDefault('portraitTabs'),
    renderChatHtml: settings.renderChatHtml,
    renderNotesHtml: settings.renderNotesHtml,
    hideMessageButtons: settings.hideMessageButtons,
    lorebooksEnabled: settings.lorebooksEnabled !== false,
    allowDisruptiveContext: settings.allowDisruptiveContext === true,
    maxContextDepth: settings.maxContextDepth,
    maxToolRounds: settings.maxToolRounds,
    toolCalling: isValidCoreSettingValue('toolCalling', settings.toolCalling) ? settings.toolCalling : coreDefault('toolCalling'),
    inlineMacros: isValidCoreSettingValue('inlineMacros', settings.inlineMacros) ? settings.inlineMacros : coreDefault('inlineMacros'),
    chatboxMaxButtons: settings.chatboxMaxButtons,
    messageMaxButtons: settings.messageMaxButtons,
    reasoningMode: settings.reasoningMode,
    prefillProgress: isValidCoreSettingValue('prefillProgress', settings.prefillProgress) ? settings.prefillProgress : coreDefault('prefillProgress'),
    continueWithoutPrefill: isValidCoreSettingValue('continueWithoutPrefill', settings.continueWithoutPrefill) ? settings.continueWithoutPrefill : coreDefault('continueWithoutPrefill'),
    tokenCounting: isValidCoreSettingValue('tokenCounting', settings.tokenCounting) ? settings.tokenCounting : coreDefault('tokenCounting'),
    textStyles: settings.textStyles,
    fontSubsets: settings.fontSubsets,
    fontOverrides: settings.fontOverrides || {},
    characterPageSize: settings.characterPageSize,
    cardExportSpec: isValidCoreSettingValue('cardExportSpec', settings.cardExportSpec)
      ? settings.cardExportSpec
      : coreDefault('cardExportSpec'),
    cardImportMaxCardMb: settings.cardImportMaxCardMb,
    cardImportResizeAvatar: settings.cardImportResizeAvatar !== false,
    cardImportKeepDisabledLorebook: settings.cardImportKeepDisabledLorebook !== false,
    cardImportOpenAfterImport: settings.cardImportOpenAfterImport !== false,
    cardImportDuplicateNames: isValidCoreSettingValue('cardImportDuplicateNames', settings.cardImportDuplicateNames)
      ? settings.cardImportDuplicateNames
      : coreDefault('cardImportDuplicateNames'),
    cardImportShowSummary: isValidCoreSettingValue('cardImportShowSummary', settings.cardImportShowSummary)
      ? settings.cardImportShowSummary
      : coreDefault('cardImportShowSummary'),
    archivedChatRetentionDays: settings.archivedChatRetentionDays,
    customCss: settings.customCss,
    personaId: settings.personaId,
    imagegenProfile: settings.imagegenProfile || '',
    actionButtons: settings.actionButtons || { order: [], placements: {} },
    tabs: settings.tabs || { order: [], placements: {} },
    toastDuration: settings.toastDuration,
    toastAnimation: settings.toastAnimation,
    settingExplanation: isValidCoreSettingValue('settingExplanation', settings.settingExplanation) ? settings.settingExplanation : coreDefault('settingExplanation'),
    animations: settings.animations,
    mobileTabs: isValidCoreSettingValue('mobileTabs', settings.mobileTabs) ? settings.mobileTabs : coreDefault('mobileTabs'),
    quickSettings: settings.quickSettings || [],
    shortcuts: settings.shortcuts || {}
  };
}

export const settingsMethods = {
  settingsCategoryClass(label) {
    return classForLabel('settings-category', label);
  },
  settingsOptionsClass(categoryId) {
    const categories = Array.isArray(this.allSettingsCategories) ? this.allSettingsCategories : [];
    const category = categories.find(item => item.id === categoryId);
    return classForLabel('settings-category', category?.label || categoryId);
  },
  panelStorageKey() {
    return panelKey(this.user);
  },
  restorePanelState() {
    const saved = readPanelState(localStorage, this.user);
    if (!saved) return;
    if (typeof saved.chat === 'boolean') this.chatPanelOpen = saved.chat;
    if (typeof saved.sidebarTab === 'string') this.sidebarTab = saved.sidebarTab;
    this.sidebarTabReturn = '';
    this.rightPanelReturn = '';
    if (typeof saved.characters === 'boolean') this.characterPanelOpen = saved.characters;
    if (typeof saved.personas === 'boolean') this.personaPanelOpen = saved.personas;
    if (typeof saved.toasts === 'boolean') this.toastPanelOpen = saved.toasts;
    if (typeof saved.extensionRight === 'string') this.rightExtensionPanelId = saved.extensionRight;
    if (this.characterPanelOpen && this.personaPanelOpen) this.personaPanelOpen = false;
    if (this.toastPanelOpen) {
      this.characterPanelOpen = false;
      this.personaPanelOpen = false;
    }
    if (this.rightExtensionPanelId) {
      this.characterPanelOpen = false;
      this.personaPanelOpen = false;
      this.toastPanelOpen = false;
    }
    if (typeof saved.portrait === 'boolean') this.portraitOpen = saved.portrait;
    if (saved.portraitTarget === 'persona' || saved.portraitTarget === 'character') this.portraitTarget = saved.portraitTarget;
    if (typeof saved.settingsCategory === 'string' && this.allSettingsCategories.some(category => category.id === saved.settingsCategory)) {
      this.settingsCategory = saved.settingsCategory;
    }
    if (this.isSmallScreen() && this.chatPanelOpen) {
      this.characterPanelOpen = false;
      this.personaPanelOpen = false;
      this.toastPanelOpen = false;
      this.rightExtensionPanelId = '';
    }
    if (this.sidebarTab === 'quick') {
      this.ensureBackendInfo().catch(() => {});
      this.ensureImagegenProfileEditor().catch(() => {});
    }
  },
  settlePanelState() {
    this.panelStateSettled = true;
    this.pruneUnavailablePanels();
  },
  savePanelState() {
    writePanelState(localStorage, this.user, {
      chat: this.chatPanelOpen,
      sidebarTab: this.sidebarTab,
      characters: this.characterPanelOpen,
      personas: this.personaPanelOpen,
      toasts: this.toastPanelOpen,
      extensionRight: this.rightExtensionPanelId,
      portrait: this.portraitTarget === 'speaker' ? false : this.portraitOpen,
      portraitTarget: this.portraitTarget === 'speaker' ? 'character' : this.portraitTarget,
      settingsCategory: this.settingsCategory
    });
  },
  selectSettingsCategory(id) {
    if (this.settingsCategory === id) return;
    if (this.settingsCategory === 'profile') {
      this.closeProfilePasswordDialog();
      this.closeAdminPermanentDeleteDialog();
    }
    this.settingsCategory = id;
    this.savePanelState();
    if (id === 'profile' && this.isAdmin && !this.adminUsersLoaded) this.loadAdminUsers();
    if (id === 'interface') this.refreshArchivedCleanupCount();
    this.scrollToSettingsSearchMatch();
  },
  async openProfileSettings() {
    await this.selectTab('settings');
    this.selectSettingsCategory('profile');
  },
  clearProfilePasswordFields() {
    this.profilePasswordCurrent = '';
    this.profilePasswordNew = '';
    this.profilePasswordConfirm = '';
    this.profilePasswordError = '';
  },
  openProfilePasswordDialog() {
    this.clearProfilePasswordFields();
    this.profilePasswordDialog = this.user?.hasPassword ? 'change' : 'set';
  },
  openRemoveProfilePasswordDialog() {
    this.clearProfilePasswordFields();
    this.profilePasswordDialog = 'remove';
  },
  closeProfilePasswordDialog() {
    this.clearProfilePasswordFields();
    this.profilePasswordDialog = '';
  },
  async loadAdminUsers() {
    if (!this.isAdmin) return;
    this.adminUsersError = '';
    try {
      const data = await httpApi.adminUsers();
      this.adminUsers = Array.isArray(data?.users) ? data.users : [];
      this.adminDeletedUsers = Array.isArray(data?.deletedUsers) ? data.deletedUsers : [];
      if (typeof data?.allowNewProfiles === 'boolean') this.allowNewProfiles = data.allowNewProfiles;
      this.adminUsersLoaded = true;
    } catch (error) {
      this.adminUsersError = error.serverMessage || error.message;
    }
  },
  adminProfileRole(profile) {
    if (!profile) return 'user';
    return this.adminRoleDrafts[profile.id] || profile.role || 'user';
  },
  adminProfileChanged(profileId) {
    return this.adminRoleDrafts[profileId] !== undefined;
  },
  toggleAdminProfile(profile) {
    if (!profile || profile.id === this.user?.id) return;
    const next = this.adminProfileRole(profile) === 'admin' ? 'user' : 'admin';
    const original = profile.role === 'admin' ? 'admin' : 'user';
    const drafts = { ...this.adminRoleDrafts };
    if (next === original) delete drafts[profile.id];
    else drafts[profile.id] = next;
    this.adminRoleDrafts = drafts;
  },
  async deleteAdminProfile(profile) {
    if (!profile || profile.id === this.user?.id) return;
    if (!window.confirm(`Delete user "${profile.name}"? Its files stay on disk and the profile can be restored from Users.`)) return;
    this.adminUsersError = '';
    try {
      const data = await httpApi.deleteUser(profile.id);
      this.adminUsers = this.adminUsers.filter(item => item.id !== profile.id);
      const deleted = data?.deletedUser;
      if (deleted?.handle) {
        this.adminDeletedUsers = [
          ...this.adminDeletedUsers.filter(item => item.handle !== deleted.handle),
          { handle: deleted.handle, name: deleted.name || profile.name || deleted.handle }
        ];
      }
      if (this.adminRoleDrafts[profile.id] !== undefined) {
        const drafts = { ...this.adminRoleDrafts };
        delete drafts[profile.id];
        this.adminRoleDrafts = drafts;
      }
    } catch (error) {
      this.adminUsersError = error.serverMessage || error.message;
    }
  },
  async restoreAdminProfile(profile) {
    if (!profile?.deleted || !profile.handle || this.adminDeletedBusy) return;
    this.adminUsersError = '';
    this.adminDeletedBusy = profile.handle;
    try {
      const data = await httpApi.restoreUser(profile.handle);
      const restored = data?.user;
      if (restored) {
        this.adminUsers = [
          ...this.adminUsers.filter(item => item.id !== restored.id && item.handle !== restored.handle),
          restored
        ];
      }
      this.adminDeletedUsers = this.adminDeletedUsers.filter(item => item.handle !== profile.handle);
    } catch (error) {
      this.adminUsersError = error.serverMessage || error.message;
    } finally {
      this.adminDeletedBusy = '';
    }
  },
  openAdminPermanentDelete(profile) {
    if (!profile?.deleted || !profile.handle || this.adminDeletedBusy) return;
    this.adminPermanentDeleteError = '';
    this.adminPermanentDeleteProfile = { handle: profile.handle, name: profile.name || profile.handle };
  },
  closeAdminPermanentDeleteDialog() {
    if (this.adminDeletedBusy) return;
    this.adminPermanentDeleteProfile = null;
    this.adminPermanentDeleteError = '';
  },
  async confirmAdminPermanentDelete() {
    const profile = this.adminPermanentDeleteProfile;
    if (!profile || this.adminDeletedBusy) return;
    this.adminDeletedBusy = profile.handle;
    this.adminPermanentDeleteError = '';
    try {
      await httpApi.permanentlyDeleteUser(profile.handle);
      this.adminDeletedUsers = this.adminDeletedUsers.filter(item => item.handle !== profile.handle);
      this.adminPermanentDeleteProfile = null;
    } catch (error) {
      this.adminPermanentDeleteError = error.serverMessage || error.message;
    } finally {
      this.adminDeletedBusy = '';
    }
  },
  setAllowNewProfiles(allowed) {
    const next = allowed === true;
    this.allowNewProfilesDraft = next === this.allowNewProfiles ? null : next;
  },
  clearProfilePasswordError() {
    this.profilePasswordError = '';
  },
  async setProfilePassword() {
    if (this.profilePasswordBusy) return;
    this.profilePasswordError = '';
    if (!this.profilePasswordNew) {
      this.profilePasswordError = 'Password is required';
      return;
    }
    if (this.profilePasswordNew !== this.profilePasswordConfirm) {
      this.profilePasswordError = 'Passwords do not match';
      return;
    }
    if (this.user?.hasPassword && !this.profilePasswordCurrent) {
      this.profilePasswordError = 'Current password is required';
      return;
    }
    this.profilePasswordDraft = {
      action: this.user?.hasPassword ? 'change' : 'set',
      currentPassword: this.user?.hasPassword ? this.profilePasswordCurrent : '',
      password: this.profilePasswordNew
    };
    this.closeProfilePasswordDialog();
  },
  async removeProfilePassword() {
    if (this.profilePasswordBusy || !this.user?.hasPassword) return;
    this.profilePasswordError = '';
    if (!this.profilePasswordCurrent) {
      this.profilePasswordError = 'Current password is required';
      return;
    }
    if (!window.confirm('Remove this profile password? The profile will be selectable without one.')) return;
    this.profilePasswordDraft = {
      action: 'remove',
      currentPassword: this.profilePasswordCurrent,
      password: ''
    };
    this.closeProfilePasswordDialog();
  },
  setHiddenFromLogin(hiddenFromLogin) {
    const next = Boolean(hiddenFromLogin);
    this.profileHiddenDraft = next === (this.user?.hiddenFromLogin === true) ? null : next;
  },
  profileSettingsHasChanges() {
    return this.profileHiddenDraft !== null
      || this.profilePasswordDraft !== null
      || Object.keys(this.adminRoleDrafts).length > 0
      || this.allowNewProfilesDraft !== null;
  },
  revertProfileSettings() {
    this.profileHiddenDraft = null;
    this.profilePasswordDraft = null;
    this.adminRoleDrafts = {};
    this.allowNewProfilesDraft = null;
  },
  async applyProfileSettings() {
    let firstError = null;
    if (this.profileHiddenDraft !== null) {
      const hidden = this.profileHiddenDraft;
      try {
        const data = await httpApi.setLoginVisibility(hidden);
        if (data?.user) this.user = { ...this.user, ...data.user, hiddenFromLogin: Boolean(data.user.hiddenFromLogin ?? hidden) };
        else if (this.user) this.user = { ...this.user, hiddenFromLogin: hidden };
        this.profileHiddenDraft = null;
      } catch (error) {
        firstError = error;
      }
    }
    const passwordDraft = this.profilePasswordDraft;
    if (passwordDraft) {
      try {
        const data = passwordDraft.action === 'remove'
          ? await httpApi.removePassword(passwordDraft.currentPassword)
          : passwordDraft.action === 'change'
            ? await httpApi.changePassword(passwordDraft.currentPassword, passwordDraft.password)
            : await httpApi.setPassword(passwordDraft.password);
        if (data?.user) this.user = { ...this.user, ...data.user };
        this.profilePasswordDraft = null;
      } catch (error) {
        if (!firstError) firstError = error;
      }
    }
    for (const [profileId, role] of Object.entries(this.adminRoleDrafts)) {
      try {
        const data = await httpApi.setUserRole(profileId, role);
        const updated = data?.user || {};
        this.adminUsers = this.adminUsers.map(profile => (
          profile.id === profileId ? { ...profile, ...updated, role: updated.role || role } : profile
        ));
        const drafts = { ...this.adminRoleDrafts };
        delete drafts[profileId];
        this.adminRoleDrafts = drafts;
      } catch (error) {
        if (!firstError) firstError = error;
      }
    }
    if (this.allowNewProfilesDraft !== null) {
      try {
        const data = await httpApi.setAllowNewProfiles(this.allowNewProfilesDraft);
        this.allowNewProfiles = typeof data?.allowNewProfiles === 'boolean'
          ? data.allowNewProfiles
          : this.allowNewProfilesDraft;
        this.allowNewProfilesDraft = null;
      } catch (error) {
        if (!firstError) firstError = error;
      }
    }
    if (firstError) throw firstError;
  },
  settingsPanelRendered(id) {
    // While search is active every category stays mounted so its cards register for indexing; only the selected match is shown.
    return this.settingsCategory === id || settingsSearchTokens(this.settingsSearch).length > 0;
  },
  settingsPanelShown(id) {
    return this.settingsCategory === id && Boolean(this.settingsCategoryVisible);
  },
  async scrollToSettingsSearchMatch() {
    if (settingsSearchTokens(this.settingsSearch).length === 0) return;
    await this.$nextTick();
    const body = this.$refs.settingsBody;
    if (!body || typeof body.querySelector !== 'function') return;
    const match = body.querySelector('.settings-options .settings-search-match');
    if (match && typeof match.scrollIntoView === 'function') match.scrollIntoView({ block: 'nearest' });
  },
  async refreshArchivedCleanupCount() {
    const seq = ++this.archivedCleanupSeq;
    const days = Number(this.settingsDraft?.archivedChatRetentionDays ?? this.uiSettings.archivedChatRetentionDays);
    try {
      const data = await httpApi.oldArchivedChats(days);
      if (seq !== this.archivedCleanupSeq) return;
      this.archivedCleanupCount = Math.max(0, Number(data?.count) || 0);
    } catch {
      if (seq !== this.archivedCleanupSeq) return;
      this.archivedCleanupCount = 0;
    }
  },
  setArchivedChatRetentionDays(value) {
    if (!this.settingsDraft) return;
    const clamped = clampNumericUiSetting('archivedChatRetentionDays', Number(value));
    if (clamped === undefined) return;
    this.settingsDraft = { ...this.settingsDraft, archivedChatRetentionDays: clamped };
    this.refreshArchivedCleanupCount();
  },
  async deleteArchivedChatsOlderThan() {
    const days = Number(this.settingsDraft?.archivedChatRetentionDays ?? this.uiSettings.archivedChatRetentionDays);
    const count = this.archivedCleanupCount;
    if (!count) return;
    const chats = count === 1 ? 'chat' : 'chats';
    const label = days > 0
      ? `Permanently delete ${count} archived ${chats} older than ${days} ${days === 1 ? 'day' : 'days'}? This cannot be undone.`
      : `Permanently delete ${count} archived ${chats}? This cannot be undone.`;
    if (!window.confirm(label)) return;
    this.uiSettingsError = '';
    try {
      await httpApi.deleteOldArchivedChats(days);
      await this.refreshArchivedCleanupCount();
      if (this.selectedCharacter) await this.loadArchivedChats(this.selectedCharacter);
    } catch (error) {
      this.uiSettingsError = error.message;
    }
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
    if (!this.selectedCharacter || !this.selectedChat || this.selectedChat.draft || this.selectedChat.archived) return;
    const source = this.selectedChat.groupSource;
    writeLastChat(
      localStorage,
      this.user,
      this.selectedCharacter.id,
      this.selectedChat.name,
      source ? { characterId: source.characterId, chatName: source.chatName } : null
    );
  },
  async restoreLastChat() {
    const saved = this.readLastChat();
    if (!saved) return false;
    const character = await this.characterById(saved.characterId);
    if (!character) return false;
    await this.selectCharacter(character, false, { chatName: saved.name, chatRef: saved.group || null, keepEmpty: true });
    return Boolean(this.selectedChat);
  },
  async loadUiSettings() {
    this.uiSettingsError = '';
    try {
      const [data, subsets] = await Promise.all([
        httpApi.uiSettings(),
        httpApi.fontSubsets().catch(() => ({ required: [] }))
      ]);
      this.requiredFontSubsets = Array.isArray(subsets.required)
        ? subsets.required.filter(item => item && typeof item.id === 'string')
        : [];
      this.fontFamilies = Array.isArray(subsets.families)
        ? subsets.families.filter(family => typeof family === 'string' && family.trim())
        : [];
      this.coreSettingsController.replaceAll({ ...this.uiSettings, ...data.settings });
    } catch (error) {
      this.uiSettingsError = error.message;
    }
    this.applyUiSettings();
    if (this.settingsCategory === 'interface') this.refreshArchivedCleanupCount();
  },
  applyUiSettings() {
    const root = document.documentElement;
    root.style.setProperty('--tavern-font-scale', String(this.uiSettings.fontScale));
    root.style.setProperty('--tavern-chat-width', `${this.uiSettings.chatWidth}%`);
    const styles = this.uiSettings.textStyles || {};
    const plain = styles.plain || {};
    for (const key of TEXT_STYLE_KEYS) {
      const variables = textStyleVariables(key, styles[key] || {}, plain);
      for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
    }
    this.applyCustomCss();
    this.applyMotionPreference?.();
    setSettingExplanation(this.uiSettings.settingExplanation);
  },
  applyMotionPreference() {
    const system = Boolean(this.motionQuery?.matches);
    this.systemReduceMotion = system;
    setSystemReduceMotion(system);
    const freeze = resolveFreeze(this.uiSettings?.animations || 'system', system);
    if (this.freezeActive === freeze) return;
    this.freezeActive = freeze;
    document.body?.classList.toggle('freeze', freeze);
    // Let dynamically injected CSS (extension skins and SVG data URLs) swap frozen variants.
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('tavern:freeze', { detail: { freeze } }));
    }
  },
  textStylePreviewStyle(key) {
    const styles = this.settingsDraft?.textStyles || {};
    const plain = styles.plain || {};
    return {
      ...textStyleVariables('plain', plain, plain),
      ...textStyleVariables(key, styles[key] || {}, plain)
    };
  },
  applyCustomCss() {
    let element = document.getElementById('tavern-custom-css');
    if (!element) {
      element = document.createElement('style');
      element.id = 'tavern-custom-css';
      document.head.appendChild(element);
    }
    const css = this.uiSettings.customCss || '';
    if (element.textContent !== css) element.textContent = css;
  },
  bindCoreSettingsController() {
    if (!this.coreSettingsController) return;
    this.coreSettingsController.onApply = (value, previous) => this.handleCoreSettingsApplied(value, previous);
    registerSettingsDraft(this.coreSettingsController);
  },
  settingsFieldChanged(path) {
    if (this.coreSettingsController) return this.coreSettingsController.changed(path);
    return !valuesEqual(valueAtPath(this.settingsDraft, path), valueAtPath(this.settingsBaseline, path));
  },
  async handleCoreSettingsApplied(value, previous) {
    this.textStylePicker = null;
    this.applyUiSettings();
    const before = previous || {};
    const subsetsChanged = JSON.stringify(value.fontSubsets) !== JSON.stringify(before.fontSubsets);
    const overridesChanged = JSON.stringify(value.fontOverrides || {}) !== JSON.stringify(before.fontOverrides || {});
    if (overridesChanged) {
      const families = [...new Set(Object.values(value.fontOverrides || {}))];
      try {
        for (let index = 0; index < families.length; index += 16) {
          await httpApi.resolveFonts(families.slice(index, index + 16));
        }
      } catch (error) {
        this.showError(error.message, 'Fonts not loaded');
      }
    }
    if (subsetsChanged || overridesChanged) this.reloadStylesheet();
    if (value.tokenCounting !== before.tokenCounting) this.scheduleCharacterTokenCounts(0);
    if (value.characterPageSize !== before.characterPageSize) {
      this.characterPage = 1;
      this.loadCharacters().catch(error => this.showError(error.message));
    }
    if (value.archivedChatRetentionDays !== before.archivedChatRetentionDays || this.settingsCategory === 'interface') {
      this.refreshArchivedCleanupCount();
    }
  },
  reloadStylesheet() {
    const link = document.querySelector('link[rel="stylesheet"][href^="/styles/style.css"]');
    if (!link) return;
    const container = link.parentNode;
    for (const pending of container.querySelectorAll('link[data-stylesheet-refresh]')) pending.remove();
    const next = link.cloneNode();
    next.href = `/styles/style.css?refresh=${Date.now()}`;
    next.dataset.stylesheetRefresh = '';
    next.addEventListener('load', () => {
      if (!next.isConnected) return;
      delete next.dataset.stylesheetRefresh;
      for (const other of container.querySelectorAll('link[rel="stylesheet"][href^="/styles/style.css"]')) {
        if (other !== next) other.remove();
      }
    }, { once: true });
    next.addEventListener('error', () => next.remove(), { once: true });
    container.insertBefore(next, link.nextSibling);
  },
  async applySettings() {
    if (this.settingsSaving) return false;
    this.uiSettingsError = '';
    this.settingsSaving = true;
    try {
      let firstError = null;
      try {
        await applySettingsDrafts();
      } catch (error) {
        firstError = error;
      }
      try {
        await this.applyProfileSettings();
      } catch (error) {
        if (!firstError) firstError = error;
      }
      if (firstError) throw firstError;
      return true;
    } catch (error) {
      this.uiSettingsError = error.serverMessage || error.message;
      this.showError(error.serverMessage || error.message, 'Settings not saved');
      return false;
    } finally {
      this.settingsSaving = false;
    }
  },
  revertSettings() {
    revertSettingsDrafts();
    this.revertProfileSettings();
    this.uiSettingsError = '';
  },
  fontSubsetRequiredFamilies(id) {
    const entry = this.requiredFontSubsets.find(item => item.id === id);
    return entry?.families || [];
  },
  fontSubsetLabel(id) {
    return this.fontSubsetOptions.find(subset => subset.id === id)?.label || id;
  },
  toggleFontSubset(id) {
    const current = this.settingsDraft?.fontSubsets;
    if (!Array.isArray(current)) return;
    const next = current.includes(id)
      ? current.filter(item => item !== id)
      : [...current, id];
    this.settingsDraft = { ...this.settingsDraft, fontSubsets: normalizeFontSubsets(next) };
  },
  fontStack(font) {
    return JSON.stringify(String(font));
  },
  fontOverrideValue(font) {
    const overrides = this.settingsDraft?.fontOverrides;
    return overrides && typeof overrides === 'object' && typeof overrides[font] === 'string'
      ? overrides[font]
      : '';
  },
  setFontOverride(font, value) {
    if (!this.settingsDraft) return;
    const overrides = { ...(this.settingsDraft.fontOverrides || {}) };
    const text = String(value ?? '');
    if (text) overrides[font] = text;
    else delete overrides[font];
    this.settingsDraft = { ...this.settingsDraft, fontOverrides: overrides };
  },
  fontOverrideChanged(font) {
    return this.settingsFieldChanged(['fontOverrides', font]);
  },
  async refreshFonts() {
    if (this.fontCacheBusy) return;
    this.fontCacheBusy = true;
    try {
      await httpApi.refreshFonts();
      this.showToast({ type: 'success', title: 'Fonts refreshed' });
      this.reloadStylesheet();
    } catch (error) {
      this.showError(error.message, 'Fonts not refreshed');
    } finally {
      this.fontCacheBusy = false;
    }
  },
  async clearFontCache() {
    if (this.fontCacheBusy) return;
    if (!window.confirm('Clear downloaded font files? They will download again when needed.')) return;
    this.fontCacheBusy = true;
    try {
      await httpApi.clearFontCache();
      this.showToast({ type: 'success', title: 'Font cache cleared' });
    } catch (error) {
      this.showError(error.message, 'Font cache not cleared');
    } finally {
      this.fontCacheBusy = false;
    }
  },
  setTextStyleField(key, field, value) {
    const styles = this.settingsDraft?.textStyles;
    const style = styles?.[key];
    if (!style) return;
    this.settingsDraft = {
      ...this.settingsDraft,
      textStyles: {
        ...styles,
        [key]: { ...style, [field]: value }
      }
    };
  },
  setTextStyleColor(key, field, value) {
    this.setTextStyleField(key, field, String(value ?? ''));
  },
  textStylePreviewColor(value) {
    return isTextColor(value) ? value : 'transparent';
  },
  openTextStylePicker(key, field, label) {
    const parsed = parseTextColor(this.settingsDraft?.textStyles?.[key]?.[field]);
    const channel = value => value.toString(16).padStart(2, '0');
    const color = parsed ? `#${channel(parsed.r)}${channel(parsed.g)}${channel(parsed.b)}` : '#000000';
    this.textStylePicker = { key, field, label, color, alpha: parsed ? parsed.a : 1 };
  },
  closeTextStylePicker() {
    if (!this.textStylePicker) return;
    this.textStylePicker = null;
  },
  textStylePickerPreviewColor() {
    const picker = this.textStylePicker;
    if (!picker) return 'transparent';
    return textColorWithAlpha(picker.color, picker.alpha);
  },
  applyTextStylePicker() {
    const picker = this.textStylePicker;
    if (!picker) return;
    this.setTextStyleColor(picker.key, picker.field, textColorWithAlpha(picker.color, picker.alpha));
  },
  setTextStylePickerColor(value) {
    if (!this.textStylePicker) return;
    this.textStylePicker.color = value;
    this.applyTextStylePicker();
  },
  setTextStylePickerAlpha(value) {
    if (!this.textStylePicker) return;
    const alpha = Math.min(1, Math.max(0, Number(value)));
    if (!Number.isFinite(alpha)) return;
    this.textStylePicker.alpha = alpha;
    this.applyTextStylePicker();
  },
  clearTextStylePickerColor() {
    const picker = this.textStylePicker;
    if (!picker) return;
    this.setTextStyleColor(picker.key, picker.field, '');
    this.closeTextStylePicker();
  },
  toggleTextStyle(key, field) {
    const style = this.settingsDraft?.textStyles?.[key];
    if (!style) return;
    this.setTextStyleField(key, field, !style[field]);
  },
  togglePanelMenu() {
    this.panelMenuOpen = !this.panelMenuOpen;
  },
  closePanelMenu() {
    this.panelMenuOpen = false;
  },
  setSidebarAnchor(panel) {
    if (!panel || typeof panel !== 'object' || !panel.id || !panel.component) return;
    const requestedSide = panel.side === 'right' ? 'right' : 'left';
    const current = this.sidebarAnchor && this.sidebarAnchor.id === panel.id ? this.sidebarAnchor : null;
    const side = current ? current.side : requestedSide;
    if (!current) {
      if (side === 'left') {
        this.chatPanelOpen = false;
        this.portraitOpen = false;
      } else {
        this.selectRightPanelId('');
      }
    }
    this.sidebarAnchor = {
      id: String(panel.id),
      side,
      component: markRaw(panel.component),
      props: panel.props && typeof panel.props === 'object' && !Array.isArray(panel.props) ? panel.props : null
    };
  },
  clearSidebarAnchor(id) {
    if (!this.sidebarAnchor) return;
    if (typeof id === 'string' && id && this.sidebarAnchor.id !== id) return;
    this.sidebarAnchor = null;
  },
  moveSidebarAnchorTo(side) {
    if (!this.sidebarAnchor) return;
    const nextSide = side === 'right' ? 'right' : 'left';
    if (this.sidebarAnchor.side === nextSide) return;
    if (nextSide === 'left') {
      this.chatPanelOpen = false;
      this.portraitOpen = false;
    } else {
      this.selectRightPanelId('');
    }
    this.sidebarAnchor = { ...this.sidebarAnchor, side: nextSide };
  },
  closeMobilePanels() {
    if (this.referencePickMode) {
      this.cancelReferencePick();
      return;
    }
    this.panelMenuOpen = false;
    this.chatPanelOpen = false;
    this.sidebarTabReturn = '';
    this.characterPanelOpen = false;
    this.personaPanelOpen = false;
    this.toastPanelOpen = false;
    this.rightExtensionPanelId = '';
    this.rightPanelReturn = '';
    this.savePanelState();
  },
  toggleChats() {
    this.toggleSidebarTab('chats');
  },
  toggleSidebarTab(id) {
    if (this.referencePickMode) {
      this.cancelReferencePick();
      return;
    }
    this.sidebarTabReturn = '';
    if (this.chatPanelOpen && this.sidebarTab === id) {
      this.chatPanelOpen = false;
    } else {
      this.chatPanelOpen = true;
      this.sidebarTab = id;
      if (id === 'quick') {
        this.ensureBackendInfo().catch(() => {});
        this.ensureImagegenProfileEditor().catch(() => {});
      }
      if (this.isSmallScreen()) {
        this.characterPanelOpen = false;
        this.personaPanelOpen = false;
        this.toastPanelOpen = false;
        this.rightExtensionPanelId = '';
      }
    }
    this.savePanelState();
  },
  toggleRightPanel(name) {
    if (this.referencePickMode) {
      this.cancelReferencePick();
      return;
    }
    const keys = {
      characters: 'characterPanelOpen',
      personas: 'personaPanelOpen',
      toasts: 'toastPanelOpen'
    };
    const key = keys[name];
    if (!key) return;
    const open = !this[key];
    this.rightPanelReturn = '';
    this.selectRightPanelId(open ? name : '');
    if (open && this.isSmallScreen()) this.chatPanelOpen = false;
    this.savePanelState();
  },
  toggleExtensionRightPanel(id) {
    if (this.referencePickMode) {
      this.cancelReferencePick();
      return;
    }
    if (typeof id !== 'string' || !id) return;
    const open = this.rightExtensionPanelId !== id;
    this.rightPanelReturn = '';
    this.selectRightPanelId(open ? id : '');
    if (open && this.isSmallScreen()) this.chatPanelOpen = false;
    this.savePanelState();
  },
  toggleCharacters() {
    this.toggleRightPanel('characters');
  },
  togglePersonas() {
    this.toggleRightPanel('personas');
  },
  toggleToasts() {
    this.toggleRightPanel('toasts');
  },
  showToast({ type = 'info', title = '', message = '', action = null } = {}) {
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
    if (action && typeof action.label === 'string' && action.label.trim() && typeof action.run === 'function') {
      toast.action = { label: action.label.trim(), run: action.run };
    }
    this.activeToasts.push(toast);
    this.toastHistory.unshift({
      id: toast.id,
      type: toast.type,
      title: toast.title,
      message: toast.message,
      timestamp: toast.timestamp,
      action: toast.action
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
  async runToastAction(toast) {
    if (!toast || !toast.action) return;
    const action = toast.action;
    const active = this.activeToasts.find(item => item.id === toast.id);
    if (active) this.dismissToast(active);
    try {
      await action.run();
    } catch (error) {
      this.showError(error.message);
    }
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
    const personaId = this.settingsDraft.personaId === persona.id ? '' : persona.id;
    if (!personaId && this.portraitTarget === 'persona') this.portraitOpen = false;
    this.coreSettingsController.commitValue('personaId', personaId)
      .catch(error => this.showError(error.message, 'Settings not saved'));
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
  toggleSpeakerPortrait(speaker) {
    if (!speaker || this.extensionBusy) return;
    if (speaker.user === true) {
      if (this.activePersona) this.togglePersonaPortrait();
      return;
    }
    if (this.portraitOpen && this.portraitTarget === 'speaker' && this.portraitSpeaker?.id === speaker.id) {
      this.portraitOpen = false;
      return;
    }
    this.portraitSpeaker = speaker;
    this.portraitTarget = 'speaker';
    this.portraitOpen = true;
  },
  closeSpeakerPortrait(speakerId = null) {
    if (this.portraitTarget !== 'speaker') return;
    if (speakerId && this.portraitSpeaker?.id !== speakerId) return;
    this.portraitTarget = 'character';
    this.portraitSpeaker = null;
    this.portraitOpen = false;
  },
  async selectTab(tab) {
    if (this.referencePickMode && tab !== this.activeTab) this.cancelReferencePick();
    if (tab === 'templates' && !this.activeProviderIsText) return;
    if (tab !== this.activeTab && tab !== 'settings' && this.activeTab === 'settings') {
      this.closeProfilePasswordDialog();
    }
    if (tab === 'temporary') {
      if (!this.temporaryTab || this.activeTab === 'temporary') return;
      this.temporaryTabPrevious = this.activeTab;
      this.activeTab = 'temporary';
      await this.$nextTick();
      this.resizeAutosizeTextareas();
      return;
    }
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    await this.$nextTick();
    this.resizeAutosizeTextareas();
    if (tab === 'character') await this.loadCharacterEditor();
    if (tab === 'connections') await this.openConnections();
    if (tab === 'context-builder' && !this.contextDoc) await this.loadContext();
    if (tab === 'extensions') await this.openExtensions();
    if (tab === 'tools') {
      await this.loadTools();
      await this.loadToolOverrides(this.selectedCharacter?.id ?? null);
    }
  },
  closeTemporaryTab() {
    const current = this.temporaryTab;
    if (current && typeof current.dirty === 'function') {
      let dirty = false;
      try {
        dirty = Boolean(current.dirty());
      } catch (error) {
        console.error('Temporary tab dirty check failed', error);
      }
      if (dirty && !window.confirm(current.discardMessage || 'Discard unsaved changes?')) return false;
    }
    const hadTemporary = Boolean(current);
    const previous = this.temporaryTabPrevious || 'chat';
    this.temporaryTab = null;
    this.temporaryTabPrevious = 'chat';
    if (hadTemporary && this.activeTab === 'temporary') this.activeTab = previous;
    if (hadTemporary) emitExtensionEvent('temporaryTabClosed', { id: current.id ?? null });
    return true;
  },
};

export const settingsComputed = {
  settingsSearch: {
    get() {
      return settingsSearchState.query;
    },
    set(value) {
      settingsSearchState.query = typeof value === 'string' ? value : '';
    }
  },
  settingExplanationMode() {
    return settingHelpState.mode;
  },
  allSettingsCategories() {
    const panels = this.extensionSettingsPanels || [];
    const requestTypes = (this.requestTypes || [])
      .map(type => {
        const owners = Array.isArray(type.owners) ? type.owners : [];
        return [
          type.id,
          ...owners.map(owner => owner.name),
          ...owners.map(owner => owner.description)
        ].filter(Boolean).join(' ');
      })
      .join(' ');
    const categories = this.settingsCategories.map(category => {
      const keywords = panels
        .filter(panel => panel.category === category.id)
        .map(panel => settingsPanelSearchText(panel))
        .filter(Boolean)
        .join(' ');
      const extra = [keywords, category.id === 'routing' ? requestTypes : ''].filter(Boolean).join(' ');
      if (!extra) return category;
      return { ...category, keywords: `${category.keywords || ''} ${extra}`.trim() };
    });
    const extensions = this.extensionSettingsCategories.map(category => {
      const keywords = settingsPanelSearchText(category);
      const panel = keywords ? { ...category, keywords } : category;
      return { ...panel, group: panel.group || 'extensions' };
    });
    return [...categories, ...extensions]
      .sort((left, right) => left.label.localeCompare(right.label, undefined, { sensitivity: 'base' }));
  },
  visibleSettingsCategories() {
    const tokens = settingsSearchTokens(this.settingsSearch);
    if (tokens.length === 0) return this.allSettingsCategories;
    const matchedItems = matchedSettingsSearchCategories(tokens);
    return this.allSettingsCategories.filter(category => (
      matchedItems.has(category.id)
      || settingsSearchMatches(`${category.label} ${category.keywords || ''}`, tokens)
    ));
  },
  visibleSettingsGroups() {
    return this.settingsGroups
      .map(group => ({
        ...group,
        categories: this.visibleSettingsCategories.filter(category => category.group === group.id)
      }))
      .filter(group => group.categories.length > 0);
  },
  activeSettingsCategory() {
    return this.allSettingsCategories.find(category => category.id === this.settingsCategory) || null;
  },
  settingsCategoryVisible() {
    return this.visibleSettingsCategories.some(category => category.id === this.settingsCategory);
  },
  settingsHasCoreChanges() {
    if (this.coreSettingsController) return this.coreSettingsController.hasChanges();
    if (!this.settingsDraft || !this.settingsBaseline) return false;
    return JSON.stringify(this.settingsDraft) !== JSON.stringify(this.settingsBaseline);
  },
  settingsHasChanges() {
    return settingsDraftsHaveChanges() || this.profileSettingsHasChanges();
  },
  profileHiddenFromLogin() {
    return this.profileHiddenDraft === null ? this.user?.hiddenFromLogin === true : this.profileHiddenDraft;
  },
  profileHiddenChanged() {
    return this.profileHiddenDraft !== null;
  },
  profilePasswordChanged() {
    return this.profilePasswordDraft !== null;
  },
  isAdmin() {
    return this.user?.role === 'admin';
  },
  profileCreationAllowed() {
    return this.allowNewProfiles === true;
  },
  managedAdminProfiles() {
    const currentId = this.user?.id;
    return (this.adminUsers || [])
      .filter(profile => profile.id !== currentId)
      .sort((left, right) => String(left.name || '').localeCompare(String(right.name || '')));
  },
  managedAdminRows() {
    const active = this.managedAdminProfiles.map(profile => ({ ...profile, deleted: false }));
    const deleted = (this.adminDeletedUsers || []).map(profile => ({
      id: `deleted:${profile.handle}`,
      handle: profile.handle,
      name: profile.name || profile.handle,
      role: 'user',
      deleted: true
    }));
    return [...active, ...deleted].sort((left, right) => String(left.name || '').localeCompare(String(right.name || '')));
  },
  allowNewProfilesValue() {
    return this.allowNewProfilesDraft === null ? this.allowNewProfiles : this.allowNewProfilesDraft;
  },
  allowNewProfilesChanged() {
    return this.allowNewProfilesDraft !== null;
  },
  allowNewProfilesOptions() {
    return ALLOW_NEW_PROFILES_OPTIONS;
  },
  profilePasswordStatus() {
    const draft = this.profilePasswordDraft;
    if (draft?.action === 'remove') return 'Password will be removed';
    if (draft?.action === 'change') return 'Password will be changed';
    if (draft?.action === 'set') return 'Password will be set';
    return this.user && this.user.hasPassword ? 'Password set' : 'No password set';
  },
  fontOverrideCount() {
    const overrides = this.settingsDraft?.fontOverrides;
    return overrides && typeof overrides === 'object' ? Object.keys(overrides).length : 0;
  },
};
