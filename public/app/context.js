import { api as httpApi } from '../http.js';
import {
  CORE_BLOCK_DEFINITIONS,
  DEFAULT_LOREBOOK_MESSAGE,
  DEFAULT_SYSTEM_MESSAGE,
  INLINE_DEFINITIONS_FIELD_ID,
  MACRO_BLOCK_ID,
  blockRequires,
  contextDepthStates as contextDepthStatesFor,
  contextTemplateName,
  coreBlockDefinition,
  createDefaultContext,
  isExtensionBlockKind,
  normalizeBlockDepth,
  normalizeContextDocument,
  parseContextTemplate,
  serializeContextTemplate,
  stripManagedBlockDefaults
} from '../context.js';
import { writeClipboard } from '../clipboard.js';
import { downloadBlob } from '../download.js';
import { convertSillyTavernPreset, isSillyTavernPreset } from '../sillytavern-preset.js';
import {
  contextBlocks as registeredContextBlocks,
  contextModes as registeredContextModes,
  contextPrompts as registeredContextPrompts,
  enabledExtensionIds
} from '../extension-core/registry.js';
import { CORE_CONTEXT_MODES, contextModeDisplayEntries } from '../context-modes.js';
import { byDeclaredOrder } from '../primitives.js';
import { classForLabel } from '../tab-label.js';

function cloneContext(value) {
  return JSON.parse(JSON.stringify(value));
}

function uniqueContextName(base, contexts) {
  const names = new Set(contexts.map(entry => entry.name.toLowerCase()));
  const fallback = String(base || 'New context').trim().slice(0, 64) || 'New context';
  if (!names.has(fallback.toLowerCase())) return fallback;
  let index = 2;
  while (names.has(`${fallback} ${index}`.toLowerCase())) index += 1;
  return `${fallback} ${index}`;
}

function contextFileName(name) {
  const safe = String(name || '').trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').slice(0, 64);
  return `${safe || 'littletavern-context'}.json`;
}

export const contextMethods = {
  loadContext() {
    if (this.contextLoadPromise) return this.contextLoadPromise;
    const load = this.readContextDocument();
    this.contextLoadPromise = load;
    load.then(() => {
      if (this.contextLoadPromise === load) this.contextLoadPromise = null;
    });
    return load;
  },
  async readContextDocument() {
    this.contexts = [];
    this.contextActive = '';
    this.contextOriginalName = '';
    this.contextNameDraft = '';
    this.contextBaseline = null;
    this.contextDoc = null;
    this.contextPromptAutoOn = {};
    this.contextError = '';
    this.contextLoadFailed = false;
    try {
      const data = await httpApi.contexts();
      const contexts = Array.isArray(data?.contexts) ? data.contexts : [];
      if (contexts.length === 0) throw new Error('No context builders were returned.');
      this.contexts = contexts.map(entry => {
        const doc = normalizeContextDocument(entry?.context);
        this.ensureContextBlocks(doc);
        return {
          name: String(entry?.name || '').trim() || 'default',
          doc
        };
      });
      if (typeof data?.active === 'string') this.contextActive = data.active;
      const active = this.contexts.find(entry => entry.name === this.contextActive) || this.contexts[0];
      this.contextActive = active.name;
      this.selectContext(active.name);
      this.ensureBackendInfo().catch(() => {});
      return true;
    } catch (error) {
      this.contexts = [];
      this.contextBaseline = null;
      this.contextDoc = null;
      this.contextError = error.message;
      this.contextLoadFailed = true;
      return false;
    }
  },
  async ensureContextLoaded() {
    if (this.contextDoc) return this.contextDoc;
    if (this.contextLoadPromise) await this.contextLoadPromise;
    else if (!this.contextLoadFailed) await this.loadContext();
    if (!this.contextDoc) throw new Error(this.contextError || 'Context builder is not available.');
    return this.contextDoc;
  },
  selectContextBuilderTab(tab) {
    if (this.contextBuilderTab === tab) {
      if (tab === 'preview') this.refreshContextPreview();
      return;
    }
    this.contextBuilderTab = tab;
    this.$nextTick(() => this.resizeAutosizeTextareas());
  },
  selectContextPreviewMode(id) {
    if (!id || id === this.contextPreviewMode) return;
    this.contextPreviewMode = id;
    this.refreshContextPreview();
  },
  scheduleContextPreviewRefresh() {
    if (this.contextPreviewTimer) clearTimeout(this.contextPreviewTimer);
    this.contextPreviewTimer = setTimeout(() => {
      this.contextPreviewTimer = 0;
      this.refreshContextPreview();
    }, 350);
  },
  async buildCoreContextPreview(entry) {
    if (entry.id === 'core.generation') {
      const built = await this.assemblePrompt({
        end: this.messages.length,
        mode: 'generation',
        inputIndexMode: 'last-user',
        generationExtra: {},
        continuation: this.replyContinuation(),
        previewImages: true
      });
      const promptData = await this.renderTextPromptData(built.messages, { continuation: false });
      return {
        messages: built.messages,
        segments: built.segments,
        promptText: promptData?.text ?? null,
        promptTextSections: promptData?.sections ?? null,
        requestType: 'chat'
      };
    }
    const lastIndex = this.messages.length - 1;
    if (lastIndex < 0) return null;
    const context = await this.extensionBuildMessageContext(lastIndex, {
      includeTarget: true,
      mode: entry.id === 'core.inspect' ? 'inspect' : entry.mode,
      skipStored: true
    });
    return { ...context, requestType: 'chat' };
  },
  async buildContextPreview() {
    const entry = this.contextPreviewSelectedMode;
    if (!entry) return null;
    if (typeof entry.build === 'function') {
      return entry.build({
        chat: this.chatInfo(),
        messages: this.messages,
        characterName: this.promptCharacter?.name || this.selectedCharacter?.name || '',
        userName: this.activeUserName,
        targetIndex: this.messages.length - 1
      });
    }
    return this.buildCoreContextPreview(entry);
  },
  async refreshContextPreview() {
    if (this.contextPreviewTimer) {
      clearTimeout(this.contextPreviewTimer);
      this.contextPreviewTimer = 0;
    }
    const seq = this.contextPreviewSeq + 1;
    this.contextPreviewSeq = seq;
    if (!this.selectedChat || !this.selectedCharacter) {
      this.contextPreview = null;
      this.contextPreviewError = '';
      this.contextPreviewLoading = false;
      return;
    }
    const entry = this.contextPreviewSelectedMode;
    if (!entry) {
      this.contextPreview = null;
      this.contextPreviewError = 'No context mode is available.';
      this.contextPreviewLoading = false;
      return;
    }
    this.contextPreviewError = '';
    this.contextPreviewLoading = true;
    try {
      await this.ensureContextLoaded();
      if (seq !== this.contextPreviewSeq) return;
      const context = await this.buildContextPreview();
      if (seq !== this.contextPreviewSeq) return;
      if (!context) {
        this.contextPreview = null;
        return;
      }
      const requestType = typeof context.requestType === 'string' && context.requestType ? context.requestType : 'chat';
      const override = (this.promptCharacter || this.selectedCharacter)?.contextOverride || '';
      const overrideActive = override && override !== this.contextOriginalName && override !== this.contextActive;
      const messages = Array.isArray(context.messages) ? context.messages : [];
      let promptText = typeof context.promptText === 'string' ? context.promptText : null;
      let promptSections = Array.isArray(context.promptTextSections) ? context.promptTextSections : null;
      if (!promptText && !promptSections && this.activeProviderIsText && messages.length > 0) {
        const promptData = await this.renderTextPromptData(messages, {
          continuation: context.textContinuation === true,
          prefill: context.prefill
        });
        if (seq !== this.contextPreviewSeq) return;
        promptText = promptData?.text ?? null;
        promptSections = promptData?.sections ?? null;
      }
      const imageCount = messages.reduce((total, message) => (
        total + (Array.isArray(message.content) ? message.content.filter(part => part?.type === 'image_url').length : 0)
      ), 0);
      this.contextPreview = {
        modeId: entry.id,
        messages,
        segments: Array.isArray(context.segments) ? context.segments : [],
        imageCount,
        promptText,
        promptSections,
        requestType,
        characterName: this.promptCharacter?.name || this.selectedCharacter?.name || '',
        userName: this.activeUserName,
        chatName: this.selectedChat?.name || '',
        override: overrideActive ? override : ''
      };
    } catch (error) {
      if (seq !== this.contextPreviewSeq) return;
      this.contextPreview = null;
      this.contextPreviewError = error.message;
    } finally {
      if (seq === this.contextPreviewSeq) this.contextPreviewLoading = false;
    }
  },
  async copyContextPreviewJson() {
    const text = this.contextPreviewJson;
    if (!text) return;
    try {
      await writeClipboard(text);
    } catch (error) {
      this.showError(error.message, 'Copy failed');
    }
  },
  selectContext(name) {
    const entry = this.contexts.find(item => item.name === name);
    if (!entry) return false;
    this.contextOriginalName = entry.name;
    this.contextActive = entry.name;
    this.contextNameDraft = entry.name;
    this.contextBaseline = cloneContext(entry.doc);
    this.contextDoc = cloneContext(entry.doc);
    this.contextBlockOpen = {};
    this.resetContextPromptAuto();
    this.ensureContextBlocks(this.contextBaseline);
    this.ensureContextBlocks(this.contextDoc);
    this.ensureContextPrompts(this.contextBaseline);
    this.ensureContextPrompts(this.contextDoc);
    entry.doc = cloneContext(this.contextDoc);
    this.contextError = '';
    return true;
  },
  ensureContextPrompts(context = this.contextDoc) {
    if (!context) return;
    if (!context.systemMessage || typeof context.systemMessage !== 'object') {
      context.systemMessage = { ...DEFAULT_SYSTEM_MESSAGE };
    }
    if (!context.lorebookMessage || typeof context.lorebookMessage !== 'object') {
      context.lorebookMessage = { ...DEFAULT_LOREBOOK_MESSAGE };
    }
    if (!context.prompts || typeof context.prompts !== 'object') {
      context.prompts = {};
    }
    for (const entry of this.contextPromptEntries) {
      let current = context.prompts[entry.key];
      if (!current || typeof current !== 'object') {
        const value = { enabled: false, role: entry.role, text: entry.text };
        if (entry.wrapper) {
          value.before = entry.before;
          value.after = entry.after;
        }
        context.prompts[entry.key] = value;
        continue;
      }
      if (entry.wrapper) {
        if (typeof current.before !== 'string') current.before = entry.before;
        if (typeof current.after !== 'string') current.after = entry.after;
      }
    }
  },
  ensureContextBlocks(context) {
    if (!context || !Array.isArray(context.blocks)) return;
    const definitions = [...CORE_BLOCK_DEFINITIONS, ...registeredContextBlocks].sort(byDeclaredOrder);
    for (const definition of definitions) {
      const inferredRequires = definition.id.includes('.') ? definition.id.slice(0, definition.id.indexOf('.')) : '';
      const requires = definition.requires || inferredRequires;
      const matches = context.blocks.filter(block => block.kind === definition.id || block.id === definition.id);
      if (matches.length > 1) {
        for (const block of matches.slice(1)) {
          const index = context.blocks.indexOf(block);
          if (index !== -1) context.blocks.splice(index, 1);
        }
      }
      if (matches.length > 0) {
        const current = matches[0];
        if (current.kind !== definition.id) {
          current.kind = definition.id;
          current.label = '';
          current.field = '';
          current.before = '';
          current.after = '';
        }
        if (!current.requires) current.requires = requires;
        if (definition.mergeText && current.text) {
          current.before = `${current.before || definition.before || ''}${current.text}`;
          current.text = '';
          if (!current.after) current.after = definition.after;
        }
        if (definition.wrapper) {
          if (typeof current.before !== 'string') current.before = definition.before;
          if (typeof current.after !== 'string') current.after = definition.after;
        }
        if (typeof current.text !== 'string') current.text = definition.text;
        if (definition.item) {
          if (typeof current.itemBefore !== 'string') current.itemBefore = definition.itemBefore;
          if (typeof current.itemAfter !== 'string') current.itemAfter = definition.itemAfter;
        }
        continue;
      }
      const inputIndex = context.blocks.findIndex(block => block.kind === 'input');
      let insertAt;
      if (definition.place === 'start') insertAt = 0;
      else if (definition.place === 'afterFirst') insertAt = Math.min(1, context.blocks.length);
      else if (definition.place === 'end') insertAt = context.blocks.length;
      else if (definition.place === 'beforeKind') {
        const target = context.blocks.findIndex(block => block.kind === definition.beforeKind || block.field === definition.beforeKind);
        insertAt = target === -1 ? (inputIndex === -1 ? context.blocks.length : inputIndex) : target;
      }
      else if (definition.place === 'afterKind') {
        const target = context.blocks.findIndex(block => block.kind === definition.afterKind || block.field === definition.afterKind);
        insertAt = target === -1 ? (inputIndex === -1 ? context.blocks.length : inputIndex + 1) : target + 1;
      }
      else insertAt = inputIndex === -1 ? context.blocks.length : inputIndex;
      let id = definition.id;
      let counter = 2;
      while (context.blocks.some(block => block.id === id)) {
        id = `${definition.id}-${counter}`;
        counter += 1;
      }
      context.blocks.splice(insertAt, 0, {
        id,
        kind: definition.id,
        enabled: true,
        role: definition.role,
        label: '',
        field: '',
        before: definition.wrapper ? definition.before : '',
        after: definition.wrapper ? definition.after : '',
        itemBefore: definition.item ? definition.item.before : '',
        itemAfter: definition.item ? definition.item.after : '',
        text: definition.text,
        depth: 0,
        depthEnabled: false,
        requires
      });
    }
  },
  contextBlockDefinition(kind) {
    return coreBlockDefinition(kind) || registeredContextBlocks.find(block => block.id === kind) || null;
  },
  contextBlockIsExtension(block) {
    return isExtensionBlockKind(block?.kind);
  },
  contextBlockIsManaged(block) {
    return this.contextBlockIsExtension(block) || Boolean(coreBlockDefinition(block?.kind));
  },
  contextBlockLabel(block) {
    return this.contextBlockDefinition(block?.kind)?.label || block?.label || '';
  },
  contextBlockClass(block) {
    return classForLabel('context-block', block?.id || block?.kind || '');
  },
  contextPromptClass(entry) {
    return classForLabel('context-prompt', entry?.key || entry?.label || '');
  },
  contextBlockDescription(block) {
    return this.contextBlockDefinition(block?.kind)?.description || '';
  },
  contextBlockRendersPrompt(block) {
    return Boolean(this.contextBlockDefinition(block?.kind)?.render);
  },
  contextBlockHasWrapper(block) {
    return Boolean(this.contextBlockDefinition(block?.kind)?.wrapper);
  },
  contextBlockRenderNote(block) {
    return this.contextBlockDefinition(block?.kind)?.renderNote || '';
  },
  contextBlockHasItem(block) {
    return Boolean(this.contextBlockDefinition(block?.kind)?.item);
  },
  contextBlockItem(block) {
    return this.contextBlockDefinition(block?.kind)?.item || null;
  },
  contextBlockMergeText(block) {
    return Boolean(this.contextBlockDefinition(block?.kind)?.mergeText);
  },
  contextBlockRevertable(block) {
    const definition = this.contextBlockDefinition(block?.kind);
    if (!definition) return false;
    if (String(block.text ?? '') !== String(definition.text ?? '')) return true;
    if (definition.wrapper) {
      if (String(block.before ?? '') !== String(definition.before ?? '')) return true;
      if (String(block.after ?? '') !== String(definition.after ?? '')) return true;
    }
    if (definition.item) {
      if (String(block.itemBefore ?? '') !== String(definition.itemBefore ?? '')) return true;
      if (String(block.itemAfter ?? '') !== String(definition.itemAfter ?? '')) return true;
    }
    return false;
  },
  revertContextBlockText(block) {
    const definition = this.contextBlockDefinition(block?.kind);
    if (!definition) return;
    block.text = definition.text;
    if (definition.wrapper) {
      block.before = definition.before;
      block.after = definition.after;
    }
    if (definition.item) {
      block.itemBefore = definition.itemBefore;
      block.itemAfter = definition.itemAfter;
    }
  },
  contextBlockOffNote(block) {
    if (!block || block.enabled !== false || block.kind !== 'field') return '';
    if (block.field === 'lorebook.before_char' || block.field === 'lorebook.after_char') {
      return 'OFF: lorebook entries will not be inserted into context.';
    }
    return '';
  },
  contextBlockStatus(block) {
    const kind = block?.kind;
    if (!kind) return '';
    const statuses = this.contextBlockStatuses;
    if (Object.hasOwn(statuses, kind)) return statuses[kind];
    return this.computeContextBlockStatus(block);
  },
  computeContextBlockStatus(block) {
    const definition = this.contextBlockDefinition(block?.kind);
    if (!definition || typeof definition.inactive !== 'function') return '';
    try {
      const context = {
        mode: 'generation',
        inspect: false,
        chat: this.chatInfo(),
        targetMessage: null,
        targetIndex: -1,
        characterName: this.promptCharacter?.name || this.selectedCharacter?.name || '',
        userName: this.activeUserName
      };
      if (block?.kind === MACRO_BLOCK_ID) {
        context.inlineMacrosDisabled = this.uiSettings.inlineMacros === 'disabled';
        context.inlineToolCount = context.inlineMacrosDisabled ? 0 : this.enabledInlineTools(context).length;
      }
      const value = definition.inactive(context);
      return typeof value === 'string' ? value.trim() : '';
    } catch (error) {
      console.error(`Context block status failed for ${block.kind}`, error);
      return '';
    }
  },
  contextBlockGhosted(block) {
    if (this.isFixedContextBlock(block)) return false;
    return block?.enabled === false || Boolean(this.contextBlockStatus(block));
  },
  contextBlockMuted(block) {
    return Boolean(this.contextBlockStatus(block));
  },
  contextBlockCollapsible(block) {
    return this.contextBlockIsManaged(block) && !this.isFixedContextBlock(block);
  },
  contextBlockExpanded(block) {
    if (!this.contextBlockCollapsible(block)) return true;
    const id = block?.id;
    const explicit = id ? this.contextBlockOpen[id] : undefined;
    if (typeof explicit === 'boolean') return explicit;
    return !this.contextBlockGhosted(block);
  },
  contextBlockCollapsed(block) {
    return !this.contextBlockExpanded(block);
  },
  toggleContextBlockExpanded(block) {
    if (!this.contextBlockCollapsible(block)) return;
    this.contextBlockOpen[block.id] = !this.contextBlockExpanded(block);
  },
  contextBlockVisible(block) {
    const requires = blockRequires(block);
    if (requires && !enabledExtensionIds.has(requires)) return false;
    if (!isExtensionBlockKind(block?.kind)) return true;
    return Boolean(this.contextBlockDefinition(block.kind));
  },
  contextBlockLocked(block) {
    if (this.isFixedContextBlock(block)) return true;
    const definition = this.contextBlockDefinition(block?.kind);
    return definition ? definition.removable === false : false;
  },
  contextBlockCanToggle(block) {
    if (block?.kind === 'text' || block?.kind === 'field') return true;
    return Boolean(this.contextBlockDefinition(block?.kind));
  },
  contextBlockCanEditRole(block) {
    if (block?.kind === 'field' && block.field === INLINE_DEFINITIONS_FIELD_ID) return false;
    if (block?.kind === 'text' || block?.kind === 'field') return true;
    return Boolean(this.contextBlockDefinition(block?.kind));
  },
  contextBlockDepthAvailable(block) {
    return this.contextDepthStates.get(block)?.available === true;
  },
  contextBlockDepthOn(block) {
    return this.contextDepthStates.get(block)?.enabled === true;
  },
  toggleContextBlockDepth(block) {
    if (!this.contextBlockDepthAvailable(block)) return;
    block.depthEnabled = block.depthEnabled !== true;
  },
  clampContextBlockDepth(block) {
    if (!block) return;
    block.depth = normalizeBlockDepth(block.depth);
  },
  contextBlockReasoningHint(block) {
    if (!block || block.kind !== 'text' || block.role !== 'assistant' || block.enabled === false) return '';
    const reasoning = typeof block.reasoning === 'string' ? block.reasoning.trim() : '';
    if (!reasoning) return '';
    const provider = this.currentTokenProvider();
    if (!provider) return '';
    const backend = this.backends.find(item => item.id === (provider.type || 'generic')) || null;
    const placement = backend?.reasoningPlacement || 'unknown';
    if (provider.defaultParams?.reasoning_effort === 'none' || placement === 'none') {
      return `${provider.id} will ignore this`;
    }
    if (placement === 'trailing' && !this.contextBlockIsTrailing(block)) {
      return `${provider.id} will ignore this`;
    }
    return '';
  },
  contextBlockIsTrailing(block) {
    const blocks = (this.contextDoc?.blocks || []).filter(item => this.contextBlockVisible(item));
    const index = blocks.findIndex(item => item?.id === block?.id);
    if (index === -1) return false;
    const inputIndex = blocks.findIndex(item => item?.kind === 'input');
    if (inputIndex === -1 || index < inputIndex) return false;
    for (let cursor = index + 1; cursor < blocks.length; cursor += 1) {
      if (this.contextBlockProducesMessage(blocks[cursor])) return false;
    }
    return true;
  },
  contextBlockProducesMessage(block) {
    if (!block || block.enabled === false) return false;
    if (block.kind === 'comment') return false;
    if (block.kind === 'chat' || block.kind === 'input') return true;
    if (block.kind === 'text') {
      const text = typeof block.text === 'string' ? block.text.trim() : '';
      const reasoning = block.role === 'assistant' && typeof block.reasoning === 'string' ? block.reasoning.trim() : '';
      return Boolean(text || reasoning);
    }
    return true;
  },
  contextBlockRemovable(block) {
    return !this.contextBlockLocked(block);
  },
  async persistContexts() {
    if (this.contextSaving) return false;
    this.contextSaving = true;
    this.contextError = '';
    try {
      await httpApi.saveContexts({
        active: this.contextActive,
        contexts: this.contexts.map(entry => ({
          name: entry.name,
          context: stripManagedBlockDefaults(entry.doc, kind => this.contextBlockDefinition(kind))
        }))
      });
      return true;
    } catch (error) {
      this.contextError = error.message;
      this.showError(error.message, 'Context not saved');
      return false;
    } finally {
      this.contextSaving = false;
    }
  },
  async applyContext() {
    if (!this.contextDoc || this.contextSaving) return false;
    const name = this.contextNameDraft.trim();
    if (!name) {
      this.contextError = 'Context name is required.';
      return false;
    }
    const duplicate = this.contexts.find(entry => (
      entry.name !== this.contextOriginalName && entry.name.toLowerCase() === name.toLowerCase()
    ));
    if (duplicate) {
      this.contextError = 'A context builder with this name already exists.';
      return false;
    }

    const doc = normalizeContextDocument(this.contextDoc);
    this.ensureContextBlocks(doc);
    this.ensureContextPrompts(doc);
    const index = this.contexts.findIndex(entry => entry.name === this.contextOriginalName);
    if (index === -1) return false;

    this.contexts.splice(index, 1, { name, doc: cloneContext(doc) });
    this.contextOriginalName = name;
    this.contextActive = name;
    this.contextNameDraft = name;
    this.contextDoc = cloneContext(doc);
    this.contextBaseline = cloneContext(doc);
    this.contextPromptAutoOn = {};
    this.contextError = '';
    const saved = await this.persistContexts();
    if (saved) this.$nextTick(() => this.resizeAutosizeTextareas());
    return saved;
  },
  revertContext() {
    if (!this.contextBaseline) return;
    this.contextDoc = cloneContext(this.contextBaseline);
    this.contextNameDraft = this.contextOriginalName;
    this.resetContextPromptAuto();
    this.contextError = '';
    this.$nextTick(() => this.resizeAutosizeTextareas());
  },
  async changeContext(event) {
    const name = event.target.value;
    if (!name || name === this.contextOriginalName) return;
    if (this.contextHasChanges && !window.confirm('Discard unsaved changes?')) {
      event.target.value = this.contextOriginalName;
      return;
    }
    if (!this.selectContext(name)) return;
    await this.persistContexts();
    this.$nextTick(() => this.resizeAutosizeTextareas());
  },
  async renameContext() {
    if (!this.contextOriginalName || this.contextSaving) return false;
    const current = this.contextOriginalName;
    const value = window.prompt('Rename context builder', current);
    if (value === null) return false;
    const name = value.trim();
    if (!name) {
      this.contextError = 'Context name is required.';
      return false;
    }
    if (name === current) return false;
    if (name.length > 64) {
      this.contextError = 'Context name must be at most 64 characters.';
      return false;
    }
    if (this.contexts.some(entry => entry.name !== current && entry.name.toLowerCase() === name.toLowerCase())) {
      this.contextError = 'A context builder with this name already exists.';
      return false;
    }
    const entry = this.contexts.find(item => item.name === current);
    if (!entry) return false;

    entry.name = name;
    this.contextOriginalName = name;
    this.contextActive = name;
    this.contextNameDraft = name;
    this.contextError = '';
    const saved = await this.persistContexts();
    if (!saved) {
      entry.name = current;
      this.contextOriginalName = current;
      this.contextActive = current;
      this.contextNameDraft = current;
    }
    return saved;
  },
  async createContext() {
    if (this.contextSaving) return;
    if (this.contextHasChanges && !window.confirm('Discard unsaved changes?')) return;
    const name = uniqueContextName('New context', this.contexts);
    this.contexts.push({ name, doc: createDefaultContext() });
    this.contextActive = name;
    this.selectContext(name);
    await this.persistContexts();
    this.$nextTick(() => this.resizeAutosizeTextareas());
  },
  async deleteContext() {
    if (!this.contextOriginalName || this.contextSaving) return;
    if (!window.confirm(`Delete context builder "${this.contextOriginalName}"?`)) return;
    const index = this.contexts.findIndex(entry => entry.name === this.contextOriginalName);
    if (index === -1) return;
    this.contexts.splice(index, 1);
    if (this.contexts.length === 0) {
      this.contexts.push({ name: 'default', doc: createDefaultContext() });
    }
    const next = this.contexts[Math.min(index, this.contexts.length - 1)];
    this.contextActive = next.name;
    this.selectContext(next.name);
    await this.persistContexts();
    this.$nextTick(() => this.resizeAutosizeTextareas());
  },
  isFixedContextBlock(block) {
    return block?.kind === 'chat' || block?.kind === 'input';
  },
  contextFieldDescription(fieldId) {
    return this.contextFields.find(field => field.id === fieldId)?.description || '';
  },
  addContextBlock(kind) {
    if (!this.contextDoc) return;
    const id = `block-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    let block;
    if (kind === 'field') {
      block = { id, kind, enabled: true, role: 'user', label: '', field: 'character.description', before: '', after: '', text: '', depth: 0, depthEnabled: false };
    } else if (kind === 'comment') {
      block = { id, kind, enabled: true, role: 'user', label: '', field: '', before: '', after: '', text: '', depth: 0, depthEnabled: false };
    } else {
      block = { id, kind: 'text', enabled: true, role: 'user', label: '', field: '', before: '', after: '', text: '', reasoning: '', depth: 0, depthEnabled: false };
    }
    this.contextDoc.blocks.push(block);
    this.$nextTick(() => this.scrollToContextBlock(block.id));
  },
  scrollToContextBlock(id) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const target = this.$el?.querySelector(`[data-block-id="${id}"]`);
        target?.scrollIntoView({ block: 'nearest' });
      });
    });
  },
  removeContextBlock(block) {
    if (!this.contextDoc || !this.contextBlockRemovable(block)) return;
    const index = this.contextDoc.blocks.findIndex(item => item.id === block.id);
    if (index === -1) return;
    this.contextDoc.blocks.splice(index, 1);
  },
  reorderContextBlocks({ from, to }) {
    if (!this.contextDoc) return;
    const visible = this.contextVisibleBlocks;
    const moving = visible[from];
    if (!moving) return;
    const blocks = this.contextDoc.blocks;
    const current = blocks.indexOf(moving);
    if (current === -1) return;
    if (to === from || to === from + 1) return;
    const remainingVisible = visible.filter((block, index) => index !== from);
    const slot = Math.max(0, Math.min(remainingVisible.length, to > from ? to - 1 : to));
    const previous = slot > 0 ? remainingVisible[slot - 1] : null;
    const next = slot < remainingVisible.length ? remainingVisible[slot] : null;
    const remainingBlocks = blocks.filter(block => block !== moving);
    const start = previous ? remainingBlocks.indexOf(previous) + 1 : 0;
    const nextIndex = next ? remainingBlocks.indexOf(next) : remainingBlocks.length;
    const end = nextIndex === -1 ? remainingBlocks.length : nextIndex;
    let target = end;
    const baseline = this.contextBaseline?.blocks;
    if (Array.isArray(baseline)) {
      const baselineVisible = baseline.filter(block => this.contextBlockVisible(block));
      const baselineVisibleIndex = baselineVisible.findIndex(block => block.id === moving.id);
      if (baselineVisibleIndex !== -1) {
        const baselinePrevious = baselineVisible[baselineVisibleIndex - 1] || null;
        const baselineNext = baselineVisible[baselineVisibleIndex + 1] || null;
        if ((baselinePrevious?.id || '') === (previous?.id || '') && (baselineNext?.id || '') === (next?.id || '')) {
          const baselineIndex = new Map(baseline.map((block, index) => [block.id, index]));
          const movingBaselineIndex = baselineIndex.get(moving.id);
          let beforeCount = 0;
          for (const block of remainingBlocks.slice(start, end)) {
            const index = baselineIndex.get(block.id);
            if (typeof index === 'number' && index < movingBaselineIndex) beforeCount += 1;
          }
          target = start + beforeCount;
        }
      }
    }
    blocks.splice(current, 1);
    blocks.splice(Math.max(0, Math.min(target, blocks.length)), 0, moving);
  },
  resetContextPromptAuto() {
    this.contextPromptAutoOn = {};
  },
  toggleContextPrompt(key) {
    const entry = this.contextDoc?.prompts?.[key];
    if (!entry) return;
    entry.enabled = entry.enabled !== true;
    delete this.contextPromptAutoOn[key];
  },
  contextPromptFields(key) {
    const definition = this.contextPromptEntries.find(entry => entry.key === key);
    return definition?.wrapper ? ['before', 'after'] : ['text'];
  },
  setContextPromptField(key, field, value) {
    if (field !== 'text' && field !== 'before' && field !== 'after') return;
    const entry = this.contextDoc?.prompts?.[key];
    if (!entry) return;
    const original = this.contextBaseline?.prompts?.[key];
    const autoOn = this.contextPromptAutoOn[key] === true;
    entry[field] = typeof value === 'string' ? value : '';
    if (!original) return;
    const fields = this.contextPromptFields(key);
    const same = fields.every(name => String(entry[name] ?? '') === String(original[name] ?? ''));
    if (entry.enabled !== true && !same) {
      entry.enabled = true;
      this.contextPromptAutoOn[key] = true;
      return;
    }
    if (autoOn && entry.enabled === true && same) {
      entry.enabled = false;
      delete this.contextPromptAutoOn[key];
    }
  },
  setContextPromptText(key, value) {
    this.setContextPromptField(key, 'text', value);
  },
  revertLifecyclePrompt(key) {
    const definition = this.contextPromptEntries.find(entry => entry.key === key);
    if (!definition || !this.contextDoc) return;
    const entry = this.contextDoc.prompts[key];
    if (!entry) return;
    if (definition.wrapper) {
      entry.before = definition.before;
      entry.after = definition.after;
    } else {
      entry.text = definition.text;
    }
    const original = this.contextBaseline?.prompts?.[key];
    const fields = this.contextPromptFields(key);
    const same = original && fields.every(name => String(entry[name] ?? '') === String(original[name] ?? ''));
    if (this.contextPromptAutoOn[key] === true && entry.enabled === true && same) {
      entry.enabled = false;
      delete this.contextPromptAutoOn[key];
    }
  },
  resetSystemMessage() {
    if (!this.contextDoc) return;
    this.contextDoc.systemMessage = { ...DEFAULT_SYSTEM_MESSAGE };
  },
  resetLorebookMessage() {
    if (!this.contextDoc) return;
    this.contextDoc.lorebookMessage = { ...DEFAULT_LOREBOOK_MESSAGE };
  },
  contextBaselineBlock(block) {
    return this.contextBaseline?.blocks?.find(item => item.id === block?.id) || null;
  },
  contextBlockChanged(block) {
    if (this.contextReorderedBlockIds.has(block?.id)) return true;
    const saved = this.contextBaselineBlock(block);
    if (!saved) return true;
    return saved.kind !== block.kind
      || saved.enabled !== block.enabled
      || saved.role !== block.role
      || saved.label !== block.label
      || saved.field !== block.field
      || saved.before !== block.before
      || saved.after !== block.after
      || saved.itemBefore !== block.itemBefore
      || saved.itemAfter !== block.itemAfter
      || saved.text !== block.text
      || saved.reasoning !== block.reasoning
      || saved.requires !== block.requires
      || (saved.depthEnabled === true) !== (block.depthEnabled === true)
      || Number(saved.depth || 0) !== Number(block.depth || 0);
  },
  contextPromptChanged(key) {
    const saved = this.contextBaseline?.prompts?.[key];
    const current = this.contextDoc?.prompts?.[key];
    if (!saved || !current) return true;
    return saved.enabled !== current.enabled
      || saved.role !== current.role
      || saved.text !== current.text
      || saved.before !== current.before
      || saved.after !== current.after;
  },
  contextPromptRevertable(key) {
    const entry = this.contextDoc?.prompts?.[key];
    const definition = this.contextPromptEntries.find(item => item.key === key);
    if (!entry || !definition) return false;
    return this.contextPromptFields(key)
      .some(field => String(entry[field] ?? '') !== String(definition[field] ?? ''));
  },
  contextSystemMessageChanged() {
    const saved = this.contextBaseline?.systemMessage;
    const current = this.contextDoc?.systemMessage;
    if (!saved || !current) return true;
    return saved.before !== current.before || saved.after !== current.after;
  },
  contextLorebookMessageChanged() {
    const saved = this.contextBaseline?.lorebookMessage;
    const current = this.contextDoc?.lorebookMessage;
    if (!saved || !current) return true;
    return saved.before !== current.before || saved.after !== current.after || saved.role !== current.role;
  },
  triggerContextImport() {
    this.$refs.contextImportInput?.click();
  },
  async importContextTemplate(text, fallbackName = '') {
    const source = String(text ?? '').replace(/^\uFEFF/, '');
    let parsed = null;
    try {
      parsed = JSON.parse(source);
    } catch {}
    const sillyTavern = isSillyTavernPreset(parsed);
    const doc = sillyTavern ? convertSillyTavernPreset(parsed) : parseContextTemplate(source);
    const presetName = typeof parsed?.name === 'string' ? parsed.name.trim() : '';
    const base = sillyTavern
      ? (presetName || fallbackName || 'Imported preset')
      : (contextTemplateName(source) || fallbackName || 'Imported context');
    if (this.contextHasChanges && !window.confirm('Discard unsaved changes?')) return false;
    const name = uniqueContextName(base, this.contexts);
    this.contexts.push({ name, doc: cloneContext(doc) });
    this.contextActive = name;
    this.selectContext(name);
    const saved = await this.persistContexts();
    this.$nextTick(() => this.resizeAutosizeTextareas());
    return saved ? name : false;
  },
  async importContextFile(event) {
    const input = event.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.contextError = '';
    try {
      const text = await file.text();
      await this.importContextTemplate(text, file.name.replace(/\.json$/i, ''));
    } catch (error) {
      this.showError(error.message, 'Import failed');
    }
  },
  exportContext() {
    if (!this.contextDoc) return;
    const doc = stripManagedBlockDefaults(this.contextDoc, kind => this.contextBlockDefinition(kind));
    const template = serializeContextTemplate(doc, this.contextNameDraft);
    const blob = new Blob([JSON.stringify(template, null, 2)], { type: 'application/json' });
    downloadBlob(blob, contextFileName(this.contextNameDraft));
  },
  resolveLifecyclePrompt(key) {
    const definition = this.contextPromptEntries.find(entry => entry.key === key);
    if (!definition) throw new Error(`Unknown lifecycle prompt: ${key}`);
    const entry = this.effectiveContextDoc?.prompts?.[key];
    if (!entry || entry.enabled !== true) {
      const fallback = { role: definition.role, text: String(definition.text ?? '') };
      if (definition.wrapper) {
        fallback.before = String(definition.before ?? '');
        fallback.after = String(definition.after ?? '');
      }
      return fallback;
    }
    const role = this.contextRoleOptions.some(option => option.id === entry.role)
      ? entry.role
      : definition.role;
    const result = { role, text: String(entry.text ?? '') };
    if (definition.wrapper) {
      result.before = typeof entry.before === 'string' ? entry.before : String(definition.before ?? '');
      result.after = typeof entry.after === 'string' ? entry.after : String(definition.after ?? '');
    }
    return result;
  },
  extensionGetLifecyclePrompt(key) {
    return this.resolveLifecyclePrompt(key);
  },
};

export const contextComputed = {
  contextBlockDefinitions() {
    return registeredContextBlocks.slice();
  },
  contextPreviewJson() {
    return this.contextPreview ? JSON.stringify(this.contextPreview.messages, null, 2) : '';
  },
  contextPreviewModeEntries() {
    const extensionModes = registeredContextModes.slice().sort(byDeclaredOrder);
    return contextModeDisplayEntries([
      ...CORE_CONTEXT_MODES.map(entry => ({ ...entry })),
      ...extensionModes.map(entry => ({ ...entry }))
    ]);
  },
  contextPreviewModeOptions() {
    return this.contextPreviewModeEntries.map(entry => ({
      id: entry.id,
      label: entry.displayLabel,
      description: entry.description
    }));
  },
  contextPreviewSelectedMode() {
    const entries = this.contextPreviewModeEntries;
    return entries.find(entry => entry.id === this.contextPreviewMode) || entries[0] || null;
  },
  contextVisibleBlocks() {
    const blocks = this.contextDoc?.blocks;
    return Array.isArray(blocks) ? blocks.filter(block => this.contextBlockVisible(block)) : [];
  },
  contextBlockStatuses() {
    const statuses = {};
    const blocks = this.contextDoc?.blocks;
    if (!Array.isArray(blocks)) return statuses;
    for (const block of blocks) {
      const kind = block?.kind;
      if (!kind || Object.hasOwn(statuses, kind)) continue;
      statuses[kind] = this.computeContextBlockStatus(block);
    }
    return statuses;
  },
  contextDepthStates() {
    return contextDepthStatesFor(this.contextVisibleBlocks);
  },
  effectiveContextDoc() {
    const override = (this.promptCharacter || this.selectedCharacter)?.contextOverride;
    if (!override) return this.contextDoc;
    if (override === this.contextOriginalName || override === this.contextActive) return this.contextDoc;
    return this.contexts.find(entry => entry.name === override)?.doc || this.contextDoc;
  },
  contextPromptEntries() {
    const entries = Object.entries(this.contextPromptDefinitions).map(([key, definition]) => ({ key, ...definition }));
    const extensionPrompts = registeredContextPrompts.slice().sort(byDeclaredOrder);
    for (const prompt of extensionPrompts) {
      entries.push({
        key: prompt.id,
        label: prompt.label,
        description: prompt.description,
        role: prompt.role,
        text: prompt.text,
        before: prompt.before,
        after: prompt.after,
        wrapper: prompt.wrapper === true,
        wrapperLabel: prompt.wrapperLabel || '',
        hideRole: prompt.hideRole === true
      });
    }
    return entries;
  },
  contextNameChanged() {
    return Boolean(this.contextBaseline) && this.contextNameDraft.trim() !== this.contextOriginalName;
  },
  contextReorderedBlockIds() {
    const saved = this.contextBaseline?.blocks;
    const current = this.contextDoc?.blocks;
    if (!Array.isArray(saved) || !Array.isArray(current) || saved.length !== current.length) return new Set();
    const savedIndex = new Map(saved.map((block, index) => [block.id, index]));
    if (!current.every(block => savedIndex.has(block.id))) return new Set();
    const changed = new Set();
    current.forEach((block, index) => {
      if (savedIndex.get(block.id) !== index) changed.add(block.id);
    });
    return changed;
  },
  contextHasChanges() {
    if (!this.contextDoc || !this.contextBaseline) return false;
    return this.contextNameChanged || JSON.stringify(this.contextDoc) !== JSON.stringify(this.contextBaseline);
  },
};

export const contextWatch = {
  contextBlockDefinitions() {
    this.ensureContextBlocks(this.contextDoc);
    this.ensureContextBlocks(this.contextBaseline);
  },
  contextPromptEntries() {
    this.ensureContextPrompts(this.contextDoc);
    this.ensureContextPrompts(this.contextBaseline);
  },
  contextBuilderTab(value) {
    if (value === 'preview') this.refreshContextPreview();
  },
  contextPreviewModeEntries(value) {
    if (!value.some(entry => entry.id === this.contextPreviewMode)) {
      this.contextPreviewMode = value[0]?.id || 'core.generation';
      if (this.contextBuilderTab === 'preview') this.refreshContextPreview();
    }
  },
  contextDoc: {
    deep: true,
    handler() {
      if (this.contextBuilderTab === 'preview') this.scheduleContextPreviewRefresh();
    }
  },
  selectedChat() {
    if (this.contextBuilderTab === 'preview') this.refreshContextPreview();
  },
  'messages.length'() {
    if (this.contextBuilderTab === 'preview') this.refreshContextPreview();
  }
};
