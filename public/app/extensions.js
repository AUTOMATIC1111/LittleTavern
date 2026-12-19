import { api as httpApi } from '../http.js';
import { cloneMessages, isPlainObjectValue } from '../chat-messages.js';
import { inlineMacroPlaceholder } from '../inline-tools.js';
import { cancellable as activityCancellable, busy as activityBusy } from '../extension-core/activity.js';
import { characterEditTabs, chatBlockers, composerPlaceholders, flushHandlers, messageBodyRenderers, reasoningBodyRenderers, rightSidebarTabs, settingsPanels, sidebarTabs, toolBodyRenderers, uiTabs } from '../extension-core/registry.js';
import { byDeclaredOrder } from '../primitives.js';
import { normalizeToolOverrides, registeredTools, toolDefinitionViews, toolOverridesFromSettings, toolSelectionKey } from '../extension-core/tools.js';
import { assertChatOpen, assertChatWritable } from './guards.js';

function byOrder(list) {
  return [...list].sort(byDeclaredOrder);
}

function fallbackToolDescription(tool) {
  return `${tool.summary || tool.description}\n\nThis is a fallback tool, only used as a last resort. Instead, prefer writing ${inlineMacroPlaceholder(tool)} inline in your reply text.`;
}

function toolFunctionDefinition(tool, fallback) {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: fallback ? fallbackToolDescription(tool) : tool.description,
      parameters: tool.parameters
    }
  };
}

let toolSaveVersion = 0;
let toolSaveQueue = Promise.resolve();
let messagePreviewSeq = 0;
let temporaryTabSeq = 0;

function queueToolSave(tools, options) {
  const run = toolSaveQueue.then(() => httpApi.saveTools(tools, options));
  toolSaveQueue = run.catch(() => {});
  return run;
}

export const extensionsMethods = {
  extensionGetMessages() {
    return cloneMessages(this.messages);
  },
  extensionPreviewMessage(index, message, options = {}) {
    assertChatOpen(this);
    if (!Number.isInteger(index) || index < 0 || index >= this.messages.length) {
      throw new Error('Message not found');
    }
    if (!isPlainObjectValue(message)) throw new Error('Message must be an object');
    const chat = this.chatInfo();
    const chatKey = chat ? `${chat.characterId}\n${chat.name}` : '';
    const existing = this.messagePreviews[index];
    if (!existing || existing.chatKey !== chatKey) {
      this.messagePreviews[index] = {
        id: ++messagePreviewSeq,
        chatKey,
        message: cloneMessages([this.messages[index]])[0],
        reasoningOpen: this.openReasoning[index]
      };
      if (options.openReasoning === true) this.openReasoning[index] = true;
    }
    const preview = cloneMessages([message])[0];
    this.messagePreviews[index].preview = preview;
    this.messages.splice(index, 1, preview);
    return this.messagePreviews[index].id;
  },
  extensionClearMessagePreview(index, id) {
    const saved = this.messagePreviews?.[index];
    if (!saved || (id !== undefined && saved.id !== id)) return false;
    delete this.messagePreviews[index];
    const chat = this.chatInfo();
    const chatKey = chat ? `${chat.characterId}\n${chat.name}` : '';
    if (saved.chatKey !== chatKey || index >= this.messages.length) return false;
    if (JSON.stringify(this.messages[index]) !== JSON.stringify(saved.preview)) return false;
    this.messages.splice(index, 1, saved.message);
    if (saved.reasoningOpen === undefined) delete this.openReasoning[index];
    else this.openReasoning[index] = saved.reasoningOpen;
    return true;
  },
  extensionGetChat() {
    return this.chatInfo();
  },
  extensionSettingsPanelsIn(category) {
    return byOrder(settingsPanels.filter(panel => panel.category === category));
  },
  extensionOpenSettingsPanel(extensionId) {
    if (typeof extensionId !== 'string' || !extensionId) {
      throw new Error('Extension id is required');
    }
    const id = `extension:${extensionId}`;
    if (!this.extensionSettingsCategories.some(panel => panel.id === id)) {
      throw new Error('Settings panel is not registered');
    }
    this.settingsSearch = '';
    this.activeTab = 'settings';
    this.selectSettingsCategory(id);
  },
  async runExtensionFlushes() {
    if (this.isArchivedChat) return;
    for (const handler of [...flushHandlers]) {
      try {
        await handler.flush();
      } catch (error) {
        console.error(`Flush handler ${handler.id} failed`, error);
        this.showError(error.message);
      }
    }
  },
  extensionChatBlocker() {
    return this.chatBlocker;
  },
  extensionGetChatHeader() {
    if (this.chatHeader === null || this.chatHeader === undefined) return null;
    return cloneMessages(this.chatHeader);
  },
  extensionGetCharacterCard() {
    if (!this.characterCard) return null;
    return cloneMessages(this.characterCard);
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
      if (typeof element.selectEnd === 'function') element.selectEnd();
    });
  },
  async extensionReplaceMessages(messages, options = {}) {
    assertChatWritable(this);
    if (!Array.isArray(messages)) throw new Error('messages must be an array');
    return this.commitChatMessages(cloneMessages(messages), {
      source: options.source || 'extension',
      resetReasoning: options.resetReasoning,
      scroll: options.scroll
    });
  },
  async extensionUpdateMessage(index, message, options = {}) {
    assertChatWritable(this);
    if (!Number.isInteger(index) || index < 0 || index >= this.messages.length) {
      throw new Error('Message not found');
    }
    if (!isPlainObjectValue(message)) throw new Error('Message must be an object');
    const next = this.messages.slice();
    next[index] = cloneMessages([message])[0];
    return this.commitChatMessages(next, {
      source: options.source || 'update',
      resetReasoning: options.resetReasoning,
      scroll: options.scroll
    });
  },
  async extensionRemoveMessage(index, options = {}) {
    assertChatWritable(this);
    const message = this.messages[index];
    if (!message) throw new Error('Message not found');
    return this.commitChatMessages(this.messages.filter((item, itemIndex) => itemIndex !== index), {
      source: options.source || 'delete',
      resetReasoning: true,
      scroll: options.scroll
    });
  },
  async extensionSendMessage(text) {
    assertChatOpen(this);
    if (typeof text !== 'string' || !text.trim()) throw new Error('Message text is required');
    if (this.isGenerating || this.sendingMessage || this.chatLoading) throw new Error('Chat is busy');
    if (this.extensionBusy) throw new Error('Another extension action is running');
    this.draftMessage = text;
    await this.sendMessage();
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
    if (this.temporaryTab && !this.closeTemporaryTab()) return null;
    if (this.activeTab !== 'temporary') this.temporaryTabPrevious = this.activeTab;
    this.temporaryTab = {
      id: ++temporaryTabSeq,
      label: tab.label.trim(),
      icon: typeof tab.icon === 'string' && tab.icon.trim() ? tab.icon.trim() : '',
      component: tab.component,
      props: isPlainObjectValue(tab.props) ? { ...tab.props } : {},
      dirty: typeof tab.dirty === 'function' ? tab.dirty : null,
      discardMessage: typeof tab.discardMessage === 'string' && tab.discardMessage.trim()
        ? tab.discardMessage.trim()
        : ''
    };
    this.activeTab = 'temporary';
    this.$nextTick(() => this.resizeAutosizeTextareas());
    return { close: () => this.closeTemporaryTab() };
  },
  extensionFocusTemporaryTab() {
    if (!this.temporaryTab) return false;
    if (this.activeTab === 'temporary') return true;
    this.temporaryTabPrevious = this.activeTab;
    this.activeTab = 'temporary';
    this.$nextTick(() => this.resizeAutosizeTextareas());
    return true;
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
    const version = ++toolSaveVersion;
    const previousTools = { ...this.toolsDraft };
    const previousOverrides = { ...this.toolOverrides };
    this.toolsDraft = { ...tools };
    this.toolOverrides = { ...overrides };
    this.toolsError = '';
    try {
      const data = await queueToolSave(tools, { characterId, overrides });
      if (version !== toolSaveVersion) return;
      this.toolsDraft = { ...(data.tools || {}) };
      if (data.overrides && typeof data.overrides === 'object') {
        this.toolOverrides = normalizeToolOverrides(data.overrides);
        this.toolOverridesCharacterId = characterId ?? null;
      }
    } catch (error) {
      if (version !== toolSaveVersion) return;
      this.toolsDraft = previousTools;
      this.toolOverrides = previousOverrides;
      this.toolsError = error.message;
    }
  },
  async setToolGroupSelection(groupId, selection) {
    const group = this.toolGroups.find(item => item.id === groupId);
    if (!group || group.individual || group.selection === selection) return;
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
  async setToolSelection(toolId, selection) {
    const tool = this.availableTools.find(item => item.id === toolId);
    if (!tool || this.toolSelection(tool) === selection) return;
    const characterId = this.selectedCharacter?.id ?? null;
    const canOverride = Boolean(characterId) && !this.selectedCharacter?.deleted;
    if ((selection === 2 || selection === 3) && !canOverride) return;
    const key = toolSelectionKey(tool);
    if (selection === 2 || selection === 3) {
      const overrides = { ...this.toolOverrides, [key]: selection === 2 };
      await this.saveToolSelection(this.toolsDraft, overrides, characterId);
      return;
    }
    const tools = { ...this.toolsDraft, [tool.id]: selection === 1 };
    const overrides = { ...this.toolOverrides };
    delete overrides[key];
    await this.saveToolSelection(tools, overrides, characterId);
  },
  toggleToolDetails(toolId, kind) {
    const key = `${kind}:${toolId}`;
    this.toolDetailsOpen[key] = !this.toolDetailsOpen[key];
  },
  isToolInline(tool) {
    return tool?.inline === true && this.uiSettings.inlineMacros !== 'disabled';
  },
  macrosBlockEnabled() {
    const blocks = this.effectiveContextDoc?.blocks;
    if (!Array.isArray(blocks)) return true;
    const macroBlocks = blocks.filter(block => block?.kind === 'macros');
    return macroBlocks.length === 0 || macroBlocks.some(block => block.enabled !== false);
  },
  isToolGloballyEnabled(tool) {
    const value = this.toolsDraft[tool.id];
    if (typeof value === 'boolean') return value;
    return tool.group ? false : tool.enabledByDefault === true;
  },
  toolSelection(tool) {
    const override = this.toolOverrides[toolSelectionKey(tool)];
    if (typeof override === 'boolean') return override ? 2 : 3;
    return this.isToolGloballyEnabled(tool) ? 1 : 4;
  },
  isToolEnabled(tool) {
    const override = this.toolOverrides[toolSelectionKey(tool)];
    if (typeof override === 'boolean') return override;
    if (!tool.group || tool.group.individual === true) return this.isToolGloballyEnabled(tool);
    const group = this.toolGroups.find(item => item.id === `group:${tool.group.id}`);
    return Boolean(group?.enabled);
  },
  extensionToolsSupport() {
    return { ...this.activeProviderToolSupport };
  },
  enabledToolDefinitions(context = {}) {
    if (this.uiSettings.toolCalling === 'disabled') return [];
    if (!this.activeProviderSupportsTools) return [];
    const tools = this.availableTools
      .filter(tool => tool.core !== true && this.isToolEnabled(tool))
      .filter(tool => {
        if (typeof tool.include !== 'function') return true;
        try {
          return Boolean(tool.include(context));
        } catch (error) {
          console.error(`Tool include failed for ${tool.id}`, error);
          return false;
        }
      });
    const mode = this.uiSettings.inlineMacros;
    const macrosEnabled = this.macrosBlockEnabled();
    if (mode === 'disabled' || !macrosEnabled) return tools.map(tool => toolFunctionDefinition(tool, false));
    const functionTools = tools.filter(tool => tool.inline !== true);
    if (functionTools.length === 0) return [];
    if (mode === 'without-fallbacks') return functionTools.map(tool => toolFunctionDefinition(tool, false));
    return tools.map(tool => toolFunctionDefinition(tool, tool.inline === true));
  },
  enabledToolMap() {
    const map = new Map();
    if (this.uiSettings.toolCalling === 'disabled') return map;
    const inlineMode = this.uiSettings.inlineMacros;
    const macrosDisabled = inlineMode === 'disabled' || !this.macrosBlockEnabled();
    for (const tool of this.availableTools) {
      if (!macrosDisabled && inlineMode === 'without-fallbacks' && tool.inline === true) continue;
      if (this.isToolEnabled(tool)) map.set(tool.name, tool);
    }
    return map;
  },
  enabledInlineTools(context = {}) {
    const macrosDisabled = this.uiSettings.inlineMacros === 'disabled';
    const tools = macrosDisabled ? [] : this.inlineTools.filter(tool => {
      if (tool.core === true) return false;
      if (!this.isToolEnabled(tool)) return false;
      if (typeof tool.include === 'function') {
        try {
          return Boolean(tool.include(context));
        } catch (error) {
          console.error(`Inline tool include failed for ${tool.id}`, error);
          return false;
        }
      }
      return true;
    });
    if (this.isGroupChat) {
      const speaker = this.inlineTools.find(tool => tool.name === 'speaker');
      if (speaker) tools.push(speaker);
    }
    return tools;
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
  extensionChanged(extension) {
    const draft = this.extensionsDraft;
    return Boolean(draft) && Object.hasOwn(draft, extension.id)
      && Boolean(draft[extension.id]) !== Boolean(extension.enabled);
  },
  revertExtensions() {
    const draft = {};
    for (const extension of this.extensionsList) draft[extension.id] = extension.enabled;
    this.extensionsDraft = draft;
    this.extensionsError = '';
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
    return byOrder(messageBodyRenderers);
  },
  extensionToolBodyRenderers() {
    return byOrder(toolBodyRenderers);
  },
  extensionReasoningBodyRenderers() {
    return byOrder(reasoningBodyRenderers);
  },
  extensionTabs() {
    return byOrder(uiTabs);
  },
  visibleExtensionTabs() {
    return this.extensionTabs.filter(tab => !tab.when || tab.when());
  },
  characterExtensionTabs() {
    return byOrder(characterEditTabs);
  },
  availableTools() {
    return [...registeredTools].sort((a, b) => a.name.localeCompare(b.name));
  },
  inlineTools() {
    return this.availableTools.filter(tool => tool.inline === true);
  },
  runtimeInlineTools() {
    if (this.uiSettings.inlineMacros !== 'disabled') return this.inlineTools;
    return this.inlineTools.filter(tool => tool.core === true);
  },
  inlineMacroTooltip() {
    return 'Inline macro. Model writes it directly in the reply text instead of making a full tool call. It keeps working even when the tool is disabled; disabling only stops the tool being advertised to the model.';
  },
  toolRuntimeSupport() {
    if (this.uiSettings.toolCalling === 'disabled') {
      return { supported: false, reason: 'Tool calling is disabled in Settings > Tools.' };
    }
    return { ...this.activeProviderToolSupport };
  },
  toolSupportNote() {
    const macrosDisabled = this.uiSettings.inlineMacros === 'disabled';
    if (this.uiSettings.toolCalling === 'disabled') {
      return macrosDisabled
        ? 'Tool calling and inline macros are both disabled in Settings > Tools.'
        : 'Tool calling is disabled in Settings > Tools. Inline macros still work.';
    }
    if (this.activeProviderToolSupport.supported) return '';
    return macrosDisabled
      ? `${this.activeProviderToolSupport.reason} Inline macros are disabled, so inline tools are unavailable too.`
      : `${this.activeProviderToolSupport.reason} Inline macros still work.`;
  },
  toolGroups() {
    const groups = new Map();
    for (const tool of this.availableTools) {
      if (tool.core === true) continue;
      const id = tool.group ? `group:${tool.group.id}` : `tool:${tool.id}`;
      let group = groups.get(id);
      if (!group) {
        group = {
          id,
          grouped: Boolean(tool.group),
          individual: Boolean(tool.group && tool.group.individual === true),
          inline: !tool.group && this.isToolInline(tool),
          name: tool.group?.name || tool.name,
          summary: tool.group ? (tool.group.summary || '') : (tool.summary || tool.description),
          tools: []
        };
        groups.set(id, group);
      }
      group.tools.push(tool);
    }
    return [...groups.values()].map(group => {
      const enabled = group.tools.some(tool => this.isToolGloballyEnabled(tool));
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
  toolSelectionOptionsResolved() {
    const unavailable = !this.selectedCharacter || this.selectedCharacter.deleted;
    return this.toolSelectionOptions.map(option => (
      (option.id === 2 || option.id === 3) && unavailable ? { ...option, disabled: true } : option
    ));
  },
  toolDetails() {
    const details = {};    for (const tool of this.availableTools) {
      if (tool.core === true) continue;
      const definition = {
        type: 'function',
        function: {
          name: tool.name,
          description: tool.inline === true && this.uiSettings.inlineMacros === 'with-fallbacks' && this.macrosBlockEnabled() ? fallbackToolDescription(tool) : tool.description,
          parameters: tool.parameters
        }
      };
      details[tool.id] = {
        view: toolDefinitionViews([definition], [tool])[0],
        json: JSON.stringify(definition, null, 2)
      };
    }
    return details;
  },
  extensionSidebarTabs() {
    return byOrder(sidebarTabs);
  },
  visibleExtensionSidebarTabs() {
    return this.extensionSidebarTabs.filter(tab => !tab.when || tab.when());
  },
  extensionRightSidebarTabs() {
    return byOrder(rightSidebarTabs);
  },
  visibleExtensionRightSidebarTabs() {
    return this.extensionRightSidebarTabs.filter(tab => !tab.when || tab.when());
  },
  hasExtensionChanges() {
    const draft = this.extensionsDraft;
    return Boolean(draft) && this.extensionsList.some(extension => (
      Object.hasOwn(draft, extension.id) && Boolean(draft[extension.id]) !== Boolean(extension.enabled)
    ));
  },
  extensionSettingsCategories() {
    return byOrder(settingsPanels.filter(panel => !panel.category));
  },
  extensionSettingsPanels() {
    return byOrder(settingsPanels.filter(panel => panel.category));
  },
  activeExtensionSettingsPanel() {
    return this.extensionSettingsCategories.find(panel => panel.id === this.settingsCategory) || null;
  },
  composerPlaceholder() {
    for (const provider of composerPlaceholders) {
      try {
        const value = provider(this.messages, this.chatInfo());
        if (typeof value === 'string' && value.trim()) return value;
      } catch (error) {
        console.error('Composer placeholder provider failed', error);
      }
    }
    return 'Message...';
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
  visibleExtensionTabs(tabs, previous) {
    this.scheduleTabsScrollState();
    if (!previous.some(tab => tab.id === this.activeTab)) return;
    if (tabs.some(tab => tab.id === this.activeTab)) return;
    this.activeTab = 'chat';
  },
  visibleExtensionSidebarTabs(tabs) {
    if (!this.panelStateSettled) return;
    if (this.sidebarTab !== 'chats' && this.sidebarTab !== 'quick' && !tabs.some(tab => tab.id === this.sidebarTab)) {
      this.sidebarTab = 'chats';
      this.savePanelState();
    }
  },
  visibleExtensionRightSidebarTabs(tabs) {
    if (!this.panelStateSettled) return;
    if (this.rightExtensionPanelId && !tabs.some(tab => tab.id === this.rightExtensionPanelId)) {
      this.rightExtensionPanelId = '';
      this.savePanelState();
    }
  },
};
