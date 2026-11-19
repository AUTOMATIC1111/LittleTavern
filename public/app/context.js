import { api as httpApi } from '../http.js';
import { DEFAULT_SYSTEM_MESSAGE, createDefaultContext, parseContextTemplate, serializeContextTemplate } from '../context.js';
import { contextPrompts as registeredContextPrompts } from '../extension-core/registry.js';

export const contextMethods = {
  async loadContext() {
    this.contextDoc = null;
    this.contextError = '';
    try {
      const data = await httpApi.context();
      this.contextDoc = data.context;
    } catch (error) {
      this.contextDoc = createDefaultContext();
      this.contextError = error.message;
    }
    this.ensureContextPrompts();
  },
  ensureContextPrompts() {
    if (!this.contextDoc) return;
    if (!this.contextDoc.systemMessage || typeof this.contextDoc.systemMessage !== 'object') {
      this.contextDoc.systemMessage = { ...DEFAULT_SYSTEM_MESSAGE };
    }
    if (!this.contextDoc.prompts || typeof this.contextDoc.prompts !== 'object') {
      this.contextDoc.prompts = {};
    }
    for (const entry of this.contextPromptEntries) {
      const current = this.contextDoc.prompts[entry.key];
      if (!current || typeof current !== 'object') {
        this.contextDoc.prompts[entry.key] = { role: entry.role, text: entry.text };
      }
    }
  },
  async saveContext() {
    if (!this.contextDoc || this.contextSaving) return false;
    this.contextSaving = true;
    this.contextError = '';
    try {
      const data = await httpApi.saveContext(this.contextDoc);
      this.contextDoc = data.context;
      this.ensureContextPrompts();
      return true;
    } catch (error) {
      this.showError(error.message, 'Context not saved');
      return false;
    } finally {
      this.contextSaving = false;
    }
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
      block = { id, kind, enabled: true, role: 'user', field: 'character.description', before: '', after: '', text: '' };
    } else if (kind === 'comment') {
      block = { id, kind, enabled: true, role: 'user', field: '', before: '', after: '', text: '' };
    } else {
      block = { id, kind: 'text', enabled: true, role: 'user', field: '', before: '', after: '', text: '' };
    }
    this.contextDoc.blocks.push(block);
    this.$nextTick(() => this.resizeAutosizeTextareas());
  },
  removeContextBlock(block) {
    if (!this.contextDoc || this.isFixedContextBlock(block)) return;
    const index = this.contextDoc.blocks.findIndex(item => item.id === block.id);
    if (index === -1) return;
    this.contextDoc.blocks.splice(index, 1);
  },
  reorderContextBlocks({ from, to }) {
    if (!this.contextDoc) return;
    let target = to;
    if (target > from) target -= 1;
    const [block] = this.contextDoc.blocks.splice(from, 1);
    this.contextDoc.blocks.splice(target, 0, block);
  },
  resetLifecyclePrompt(key) {
    const definition = this.contextPromptEntries.find(entry => entry.key === key);
    if (!definition || !this.contextDoc) return;
    this.contextDoc.prompts[key] = { role: definition.role, text: definition.text };
  },
  resetSystemMessage() {
    if (!this.contextDoc) return;
    this.contextDoc.systemMessage = { ...DEFAULT_SYSTEM_MESSAGE };
  },
  async resetContext() {
    if (!this.contextDoc) return;
    if (!window.confirm('Reset the context builder to defaults?')) return;
    this.contextDoc = createDefaultContext();
    this.ensureContextPrompts();
    await this.saveContext();
  },
  triggerContextImport() {
    this.$refs.contextImportInput?.click();
  },
  async importContextFile(event) {
    const input = event.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.contextError = '';
    try {
      const text = await file.text();
      this.contextDoc = parseContextTemplate(text);
      this.ensureContextPrompts();
      await this.saveContext();
    } catch (error) {
      this.showError(error.message, 'Import failed');
    }
  },
  exportContext() {
    if (!this.contextDoc) return;
    const template = serializeContextTemplate(this.contextDoc);
    const blob = new Blob([JSON.stringify(template, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'littletavern-context.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  },
  resolveLifecyclePrompt(key) {
    const definition = this.contextPromptEntries.find(entry => entry.key === key);
    if (!definition) throw new Error(`Unknown lifecycle prompt: ${key}`);
    const entry = this.contextDoc?.prompts?.[key];
    const role = entry && this.contextRoleOptions.some(option => option.id === entry.role)
      ? entry.role
      : definition.role;
    return { role, text: entry ? String(entry.text ?? '') : definition.text };
  },
  extensionGetLifecyclePrompt(key) {
    return this.resolveLifecyclePrompt(key);
  },
};

export const contextComputed = {
  contextPromptEntries() {
    const entries = Object.entries(this.contextPromptDefinitions).map(([key, definition]) => ({ key, ...definition }));
    const extensionPrompts = registeredContextPrompts.slice().sort((left, right) => left.order - right.order);
    for (const prompt of extensionPrompts) {
      entries.push({
        key: prompt.id,
        label: prompt.label,
        description: prompt.description,
        role: prompt.role,
        text: prompt.text
      });
    }
    return entries;
  },
  contextMergeDescription() {
    return this.contextMergeOptions.find(option => option.id === this.contextDoc?.merge)?.description || '';
  },
};

export const contextWatch = {
  contextPromptEntries() {
    this.ensureContextPrompts();
  },
};
