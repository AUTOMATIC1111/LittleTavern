import { api as httpApi } from '../http.js';
import { cloneMessages, isPlainObjectValue } from '../chat-messages.js';
import { cancellable as activityCancellable, busy as activityBusy } from '../extension-core/activity.js';
import { characterEditTabs, chatBlockers, messageBodyRenderers, reasoningBodyRenderers, settingsPanels, sidebarTabs, toolBodyRenderers, uiTabs } from '../extension-core/registry.js';
import { normalizeToolOverrides, registeredTools, toolDefinitionViews, toolOverridesFromSettings, toolSelectionKey } from '../extension-core/tools.js';

export const extensionsMethods = {
  extensionGetMessages() {
    return cloneMessages(this.messages);
  },
  extensionGetChat() {
    return this.chatInfo();
  },
  extensionChatBlocker() {
    return this.chatBlocker;
  },
  extensionGetChatHeader() {
    if (this.chatHeader === null || this.chatHeader === undefined) return null;
    return cloneMessages(this.chatHeader);
  },
  extensionGetComposerDraft() {
    return this.draftMessage;
  },
  extensionSetComposerDraft(value) {
    const text = String(value ?? '');
    this.draftMessage = text;
    this.$nextTick(() => {
      const element = this.$refs.composerInput;
      if (!element) return;
      element.scrollTop = element.scrollHeight;
      if (typeof element.setSelectionRange === 'function') {
        try {
          element.setSelectionRange(text.length, text.length);
        } catch {}
      }
    });
  },
  async extensionReplaceMessages(messages, options = {}) {
    if (!this.selectedChat || !this.selectedCharacter) throw new Error('No chat is open');
    if (this.chatConflict) throw new Error('Resolve the chat conflict first');
    if (this.isGenerating) throw new Error('Cannot change messages while generating');
    if (!Array.isArray(messages)) throw new Error('messages must be an array');
    return this.commitChatMessages(cloneMessages(messages), {
      source: options.source || 'extension',
      resetReasoning: options.resetReasoning
    });
  },
  async extensionRemoveMessage(index, options = {}) {
    if (!this.selectedChat || !this.selectedCharacter) throw new Error('No chat is open');
    if (this.chatConflict) throw new Error('Resolve the chat conflict first');
    if (this.isGenerating) throw new Error('Cannot change messages while generating');
    const message = this.messages[index];
    if (!message) throw new Error('Message not found');
    return this.commitChatMessages(this.messages.filter((item, itemIndex) => itemIndex !== index), {
      source: options.source || 'delete',
      resetReasoning: true
    });
  },
  extensionNotify(message) {
    this.showError(String(message));
  },
  extensionShowToast(toast) {
    this.showToast(toast);
  },
  extensionOpenTemporaryTab(tab) {
    if (!tab || typeof tab !== 'object' || Array.isArray(tab)) {
      throw new Error('Temporary tab must be an object');
    }
    if (typeof tab.label !== 'string' || !tab.label.trim()) {
      throw new Error('Temporary tab label is required');
    }
    if (!tab.component) {
      throw new Error('Temporary tab component is required');
    }
    if (this.activeTab !== 'temporary') this.temporaryTabPrevious = this.activeTab;
    this.temporaryTab = {
      label: tab.label.trim(),
      icon: typeof tab.icon === 'string' && tab.icon.trim() ? tab.icon.trim() : '',
      component: tab.component,
      props: isPlainObjectValue(tab.props) ? { ...tab.props } : {}
    };
    this.activeTab = 'temporary';
    this.$nextTick(() => this.resizeAutosizeTextareas());
    return { close: () => this.closeTemporaryTab() };
  },
  extensionCloseTemporaryTab() {
    this.closeTemporaryTab();
  },
  async loadTools() {
    this.toolsError = '';
    try {
      const data = await httpApi.tools();
      this.toolsDraft = { ...(data.tools || {}) };
      this.toolsLoaded = true;
    } catch (error) {
      this.toolsError = error.message;
    }
  },
  async loadToolOverrides(characterId) {
    const id = characterId ?? null;
    this.toolOverrides = {};
    this.toolOverridesCharacterId = null;
    if (!id || this.selectedCharacter?.deleted) return;
    try {
      const data = await httpApi.characterSettings(id);
      if (this.selectedCharacter?.id !== id) return;
      this.toolOverrides = toolOverridesFromSettings(data?.settings);
      this.toolOverridesCharacterId = id;
    } catch (error) {
      this.toolsError = error.message;
    }
  },
  async ensureToolsLoaded() {
    if (!this.toolsLoaded) await this.loadTools();
    const characterId = this.selectedCharacter?.id ?? null;
    if (characterId && this.toolOverridesCharacterId !== characterId) {
      await this.loadToolOverrides(characterId);
    }
  },
  async saveToolSelection(tools, overrides, characterId) {
    const previousTools = { ...this.toolsDraft };
    const previousOverrides = { ...this.toolOverrides };
    this.toolsDraft = { ...tools };
    this.toolOverrides = { ...overrides };
    this.toolsError = '';
    this.toolsSaving = true;
    try {
      const data = await httpApi.saveTools(tools, { characterId, overrides });
      this.toolsDraft = { ...(data.tools || {}) };
      if (data.overrides && typeof data.overrides === 'object') {
        this.toolOverrides = normalizeToolOverrides(data.overrides);
        this.toolOverridesCharacterId = characterId ?? null;
      }
    } catch (error) {
      this.toolsDraft = previousTools;
      this.toolOverrides = previousOverrides;
      this.toolsError = error.message;
    } finally {
      this.toolsSaving = false;
    }
  },
  async setToolGroupSelection(groupId, selection) {
    const group = this.toolGroups.find(item => item.id === groupId);
    if (!group || group.selection === selection) return;
    const characterId = this.selectedCharacter?.id ?? null;
    const canOverride = Boolean(characterId) && !this.selectedCharacter?.deleted;
    if ((selection === 2 || selection === 3) && !canOverride) return;
    if (selection === 2 || selection === 3) {
      const overrides = { ...this.toolOverrides, [group.id]: selection === 2 };
      await this.saveToolSelection(this.toolsDraft, overrides, characterId);
      return;
    }
    const tools = { ...this.toolsDraft };
    for (const tool of group.tools) tools[tool.id] = selection === 1;
    const overrides = { ...this.toolOverrides };
    delete overrides[group.id];
    await this.saveToolSelection(tools, overrides, characterId);
  },
  isToolEnabled(tool) {
    const override = this.toolOverrides[toolSelectionKey(tool)];
    if (typeof override === 'boolean') return override;
    if (!tool.group) return this.toolsDraft[tool.id] === true;
    const group = this.toolGroups.find(item => item.id === `group:${tool.group.id}`);
    return Boolean(group?.enabled);
  },
  enabledToolDefinitions() {
    return this.availableTools
      .filter(tool => this.isToolEnabled(tool))
      .map(tool => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters
        }
      }));
  },
  enabledToolMap() {
    const map = new Map();
    for (const tool of this.availableTools) {
      if (this.isToolEnabled(tool)) map.set(tool.name, tool);
    }
    return map;
  },
  async openExtensions() {
    this.extensionsError = '';
    this.extensionsSaving = false;
    try {
      const data = await httpApi.extensions();
      this.extensionsList = data.extensions;
      const draft = {};
      for (const extension of data.extensions) draft[extension.id] = extension.enabled;
      this.extensionsDraft = draft;
    } catch (error) {
      this.extensionsError = error.message;
    }
  },
  async applyExtensions() {
    if (!this.hasExtensionChanges) return;
    this.extensionsError = '';
    this.extensionsSaving = true;
    const updates = {};
    for (const extension of this.extensionsList) {
      const enabled = Boolean(this.extensionsDraft[extension.id]);
      if (enabled !== extension.enabled) updates[extension.id] = enabled;
    }
    try {
      await httpApi.setExtensions(updates);
      window.location.reload();
    } catch (error) {
      this.extensionsError = error.message;
      this.extensionsSaving = false;
    }
  },
};

export const extensionsComputed = {
  extensionBusy() {
    return activityBusy.value;
  },
  extensionCanCancel() {
    return activityCancellable.value;
  },
  extensionMessageBodyRenderers() {
    return [...messageBodyRenderers].sort((a, b) => (a.order || 0) - (b.order || 0));
  },
  extensionToolBodyRenderers() {
    return [...toolBodyRenderers].sort((a, b) => (a.order || 0) - (b.order || 0));
  },
  extensionReasoningBodyRenderers() {
    return [...reasoningBodyRenderers].sort((a, b) => (a.order || 0) - (b.order || 0));
  },
  extensionTabs() {
    return [...uiTabs].sort((a, b) => (a.order || 0) - (b.order || 0));
  },
  characterExtensionTabs() {
    return [...characterEditTabs].sort((a, b) => (a.order || 0) - (b.order || 0));
  },
  availableTools() {
    return [...registeredTools].sort((a, b) => a.name.localeCompare(b.name));
  },
  toolGroups() {
    const groups = new Map();
    for (const tool of this.availableTools) {
      const id = tool.group ? `group:${tool.group.id}` : `tool:${tool.id}`;
      let group = groups.get(id);
      if (!group) {
        group = {
          id,
          grouped: Boolean(tool.group),
          name: tool.group?.name || tool.name,
          summary: tool.group ? (tool.group.summary || '') : (tool.summary || tool.description),
          tools: []
        };
        groups.set(id, group);
      }
      group.tools.push(tool);
    }
    return [...groups.values()].map(group => {
      const enabled = group.tools.some(tool => this.toolsDraft[tool.id] === true);
      const override = this.toolOverrides[group.id];
      const hasOverride = typeof override === 'boolean';
      return {
        ...group,
        enabled,
        override: hasOverride ? override : null,
        selection: hasOverride ? (override ? 2 : 3) : (enabled ? 1 : 4)
      };
    });
  },
  enabledToolDefinitionViews() {
    return toolDefinitionViews(this.enabledToolDefinitions());
  },
  enabledToolDefinitionJson() {
    return JSON.stringify(this.enabledToolDefinitions(), null, 2);
  },
  extensionSidebarTabs() {
    return [...sidebarTabs].sort((a, b) => (a.order || 0) - (b.order || 0));
  },
  visibleExtensionSidebarTabs() {
    return this.extensionSidebarTabs.filter(tab => !tab.when || tab.when());
  },
  hasExtensionChanges() {
    return this.extensionsList.some(extension => this.extensionsDraft[extension.id] !== extension.enabled);
  },
  extensionSettingsCategories() {
    return [...settingsPanels].sort((a, b) => (a.order || 0) - (b.order || 0));
  },
  activeExtensionSettingsPanel() {
    return this.extensionSettingsCategories.find(panel => panel.id === this.settingsCategory) || null;
  },
  chatBlocked() {
    return Boolean(this.chatBlocker);
  },
  chatBlocker() {
    for (const blocker of chatBlockers) {
      try {
        const result = blocker.when(this.messages, this.chatInfo());
        if (!result) continue;
        return {
          id: blocker.id,
          title: blocker.title || 'Chat blocked',
          message: typeof result === 'string' ? result : (blocker.message || 'This action is blocked.')
        };
      } catch (error) {
        console.error(`Chat blocker ${blocker.id} failed`, error);
      }
    }
    return null;
  },
};

export const extensionsWatch = {
  selectedCharacter(character, previous) {
    if ((character?.id ?? null) === (previous?.id ?? null)) return;
    this.toolOverrides = {};
    this.toolOverridesCharacterId = null;
    if (this.activeTab === 'tools') this.loadToolOverrides(character?.id ?? null);
  },
  visibleExtensionSidebarTabs(tabs) {
    if (this.sidebarTab !== 'chats' && !tabs.some(tab => tab.id === this.sidebarTab)) {
      this.sidebarTab = 'chats';
      this.savePanelState();
    }
  },
};
