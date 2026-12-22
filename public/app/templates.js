import { api as httpApi } from '../http.js';
import { downloadBlob } from '../download.js';
import { deriveInstructStops, emptyInstructTemplate, findInstructTemplateForModel, instructPromptNames, normalizeInstructTemplate, renderInstructPromptSections } from '../instruct-template.js';

function cloneTemplate(value) {
  return JSON.parse(JSON.stringify(value));
}

function previewMessages() {
  return [
    { role: 'system', name: 'System', content: 'You are a helpful character in a fictional conversation.' },
    { role: 'user', name: 'User', content: 'Hello there.' },
    { role: 'assistant', name: 'Character', content: 'Greetings. What brings you here?' },
    { role: 'user', name: 'User', content: 'I wanted to ask you something.' }
  ];
}

function templateFileName(name) {
  const base = String(name ?? '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return `${base || 'template'}.json`;
}

export const templatesMethods = {
  async loadInstructTemplates() {
    this.instructTemplateError = '';
    try {
      const data = await httpApi.instructTemplates();
      this.instructTemplates = Array.isArray(data.templates) ? data.templates : [];
      this.instructTemplateActiveId = typeof data.active === 'string' ? data.active : '';
      this.instructTemplatesLoaded = true;
      if (!this.instructTemplateDraft && this.instructTemplates.length > 0) {
        const active = this.instructTemplates.find(entry => entry.id === data.active);
        const entry = active || this.instructTemplates[0];
        this.editInstructTemplate(entry.id);
        if (!active) this.setActiveInstructTemplate(entry.id);
      }
      this.maybeAutoSelectInstructTemplate();
    } catch (error) {
      this.instructTemplateError = error.message;
      this.instructTemplatesLoaded = true;
    }
  },
  ensureInstructTemplates() {
    if (!this.instructTemplatesLoaded) return this.loadInstructTemplates();
    return Promise.resolve();
  },
  instructTemplateEntry(id) {
    return this.instructTemplates.find(entry => entry.id === id) || null;
  },
  setInstructTemplateBaseline() {
    this.instructTemplateBaseline = JSON.stringify(this.instructTemplateDraft ?? null);
  },
  confirmInstructTemplateDiscard() {
    return !this.instructTemplateHasChanges || window.confirm('Discard unsaved template changes?');
  },
  instructTemplateFieldChanged(field) {
    if (!this.instructTemplateBaseline || !this.instructTemplateDraft) return false;
    let baseline;
    try {
      baseline = JSON.parse(this.instructTemplateBaseline);
    } catch {
      return false;
    }
    return JSON.stringify(baseline?.[field]) !== JSON.stringify(this.instructTemplateDraft[field]);
  },
  setInstructTemplateFlag(field, value) {
    if (!this.instructTemplateDraft) return;
    this.instructTemplateDraft[field] = value;
    this.instructTemplateDraftChanged();
  },
  changeInstructTemplate(event) {
    const id = event.target.value;
    if (!id) return;
    if (!this.confirmInstructTemplateDiscard()) {
      event.target.value = this.instructTemplateSelectedId;
      return;
    }
    this.editInstructTemplate(id);
    this.setActiveInstructTemplate(id);
  },
  requestNewInstructTemplate() {
    if (!this.confirmInstructTemplateDiscard()) return;
    const name = this.promptInstructTemplateName('');
    if (!name) return;
    this.startNewInstructTemplate(name);
  },
  promptInstructTemplateName(initial) {
    const value = window.prompt('Template name', initial ?? '');
    if (value === null) return null;
    const name = value.trim();
    if (!name) {
      this.instructTemplateError = 'Template name is required.';
      return null;
    }
    if (name.length > 100) {
      this.instructTemplateError = 'Template name must be at most 100 characters.';
      return null;
    }
    return name;
  },
  startNewInstructTemplate(name) {
    this.instructTemplateOriginalId = '';
    this.instructTemplateSelectedId = '';
    this.instructTemplateDraft = emptyInstructTemplate(name);
    this.instructTemplateProbeInfo = null;
    this.setInstructTemplateBaseline();
    this.refreshInstructTemplatePreview();
  },
  editInstructTemplate(id) {
    const entry = this.instructTemplateEntry(id);
    if (!entry) return;
    this.instructTemplateOriginalId = entry.builtin ? '' : entry.id;
    this.instructTemplateSelectedId = entry.id;
    this.instructTemplateDraft = cloneTemplate(entry.template);
    this.instructTemplateProbeInfo = null;
    this.setInstructTemplateBaseline();
    this.refreshInstructTemplatePreview();
  },
  renameInstructTemplate() {
    if (!this.instructTemplateDraft) return;
    const name = this.promptInstructTemplateName(this.instructTemplateDraft.name);
    if (!name) return;
    this.instructTemplateDraft.name = name;
    this.instructTemplateDraftChanged();
  },
  revertInstructTemplateDraft() {
    if (!this.instructTemplateBaseline) return;
    this.instructTemplateDraft = JSON.parse(this.instructTemplateBaseline);
    this.refreshInstructTemplatePreview();
  },
  duplicateInstructTemplate(id) {
    const entry = this.instructTemplateEntry(id);
    if (!entry || !this.confirmInstructTemplateDiscard()) return;
    this.instructTemplateOriginalId = '';
    this.instructTemplateSelectedId = '';
    this.instructTemplateDraft = cloneTemplate(entry.template);
    this.instructTemplateDraft.name = `${entry.name} copy`;
    this.instructTemplateProbeInfo = null;
    this.setInstructTemplateBaseline();
    this.refreshInstructTemplatePreview();
  },
  async saveInstructTemplateDraft() {
    if (!this.instructTemplateDraft || this.instructTemplateSaving) return;
    this.instructTemplateSaving = true;
    this.instructTemplateError = '';
    try {
      const data = await httpApi.saveInstructTemplate(this.instructTemplateDraft, this.instructTemplateOriginalId);
      await this.loadInstructTemplates();
      const saved = data.template;
      this.instructTemplateOriginalId = saved.id;
      this.instructTemplateSelectedId = saved.id;
      this.instructTemplateDraft = cloneTemplate(saved.template);
      this.setInstructTemplateBaseline();
      this.setActiveInstructTemplate(saved.id);
      this.refreshInstructTemplatePreview();
      this.showToast({ type: 'success', title: 'Template saved' });
    } catch (error) {
      this.instructTemplateError = error.message;
    } finally {
      this.instructTemplateSaving = false;
    }
  },
  extensionActiveInstructTemplate() {
    const entry = this.instructTemplateEntry(this.instructTemplateActiveId);
    if (!entry?.template) return null;
    return normalizeInstructTemplate(entry.template, entry.name);
  },
  setActiveInstructTemplate(id) {
    this.instructTemplateActiveId = id;
    httpApi.setActiveInstructTemplate(id).catch(error => {
      this.instructTemplateError = error.message;
    });
  },
  async resolveTextProviderModel(provider) {
    const backend = this.backends.find(item => item.id === (provider?.type || 'generic'));
    if (!backend?.supportsModelListing) return '';
    try {
      const data = await httpApi.providerModels(provider.id, {});
      const models = Array.isArray(data?.models) ? data.models : [];
      const first = models[0];
      return String(first?.id || first?.name || '').trim();
    } catch {
      return '';
    }
  },
  activateAutoInstructTemplate(id) {
    if (!id || id === this.instructTemplateActiveId) return false;
    this.setActiveInstructTemplate(id);
    const entry = this.instructTemplateEntry(id);
    if (entry && !this.instructTemplateHasChanges) this.editInstructTemplate(id);
    return true;
  },
  async maybeAutoSelectInstructTemplate() {
    const provider = this.requestTypeProvider('chat');
    if (!provider || !this.activeProviderIsText) {
      this.instructTemplateAutoProviderKey = '';
      this.instructTemplateAutoModel = '';
      return;
    }
    if (!this.instructTemplatesLoaded) {
      this.ensureInstructTemplates()
        .then(() => this.maybeAutoSelectInstructTemplate())
        .catch(() => {});
      return;
    }
    const route = this.requestTypeRoute('chat');
    const routeModel = route?.provider === provider.id ? String(route.model || '').trim() : '';
    const providerKey = [
      provider.id,
      provider.type || 'generic',
      provider.baseUrl || '',
      provider.defaultModel || '',
      routeModel
    ].join('|');
    if (this.instructTemplateAutoProviderKey === providerKey) return;
    this.instructTemplateAutoProviderKey = providerKey;
    const configuredModel = routeModel || String(provider.defaultModel || '').trim();
    const model = configuredModel || await this.resolveTextProviderModel(provider);
    if (this.instructTemplateAutoProviderKey !== providerKey) return;
    const name = String(model || '').trim();
    if (!name || name === this.instructTemplateAutoModel) return;
    this.instructTemplateAutoModel = name;
    const selected = findInstructTemplateForModel(this.instructTemplates, name, this.instructTemplateActiveId);
    if (selected) this.activateAutoInstructTemplate(selected.id);
  },
  async renderTextPromptData(messages, options = {}) {
    if (!this.activeProviderIsText) return null;
    try {
      await this.ensureInstructTemplates();
      const entry = this.instructTemplateEntry(this.instructTemplateActiveId);
      if (!entry) return null;
      const template = normalizeInstructTemplate(entry.template, entry.name);
      const sourceMessages = Array.isArray(messages) ? messages : [];
      const names = instructPromptNames(sourceMessages);
      const prefill = typeof options.prefill === 'string' ? options.prefill : '';
      const discardReasoningPrefill = prefill === 'reasoning'
        && !template.reasoning_start
        && !template.reasoning_end;
      const promptMessages = discardReasoningPrefill ? sourceMessages.slice(0, -1) : sourceMessages;
      const effectivePrefill = discardReasoningPrefill ? '' : prefill;
      const lastMessage = sourceMessages[sourceMessages.length - 1];
      const continuation = (options.continuation === true || effectivePrefill !== '')
        && !(template.user_continuation_unsupported === true && lastMessage?.role === 'user');
      return renderInstructPromptSections(promptMessages, template, {
        ...names,
        group: this.isGroupChat,
        continuation,
        ...(effectivePrefill === 'reasoning' ? { openReasoning: true } : {}),
        mergeAdjacent: this.activeProviderMerge.adjacent === 'merge'
      });
    } catch {
      return null;
    }
  },
  async renderTextPrompt(messages, options = {}) {
    const data = await this.renderTextPromptData(messages, options);
    return data ? data.text : null;
  },
  async deleteInstructTemplateById(id) {
    const entry = this.instructTemplateEntry(id);
    if (!entry || entry.builtin) return;
    if (!window.confirm(`Delete template "${entry.name}"?`)) return;
    this.instructTemplateError = '';
    try {
      await httpApi.deleteInstructTemplate(id);
      if (this.instructTemplateOriginalId === id || this.instructTemplateSelectedId === id) {
        this.instructTemplateOriginalId = '';
        this.instructTemplateSelectedId = '';
        this.instructTemplateDraft = null;
        this.setInstructTemplateBaseline();
      }
      await this.loadInstructTemplates();
      if (!this.instructTemplateDraft && this.instructTemplates.length > 0) {
        this.editInstructTemplate(this.instructTemplates[0].id);
      }
    } catch (error) {
      this.instructTemplateError = error.message;
    }
  },
  exportInstructTemplate(id) {
    const entry = this.instructTemplateEntry(id);
    if (!entry) return;
    const data = JSON.stringify(normalizeInstructTemplate(entry.template), null, 4);
    downloadBlob(new Blob([data], { type: 'application/json;charset=utf-8' }), templateFileName(entry.name));
  },
  downloadInstructTemplateDraft() {
    if (!this.instructTemplateDraft) return;
    const template = normalizeInstructTemplate(this.instructTemplateDraft);
    const data = JSON.stringify(template, null, 4);
    downloadBlob(new Blob([data], { type: 'application/json;charset=utf-8' }), templateFileName(template.name));
  },
  async importInstructTemplateFile(event) {
    const file = event.target?.files?.[0];
    if (!file) return;
    if (!this.confirmInstructTemplateDiscard()) {
      if (event.target) event.target.value = '';
      return;
    }
    this.instructTemplateError = '';
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      const response = await httpApi.importInstructTemplate(data, file.name);
      await this.loadInstructTemplates();
      this.instructTemplateOriginalId = response.template.id;
      this.instructTemplateSelectedId = response.template.id;
      this.instructTemplateDraft = cloneTemplate(response.template.template);
      this.setInstructTemplateBaseline();
      this.setActiveInstructTemplate(response.template.id);
      this.refreshInstructTemplatePreview();
      this.showToast({ type: 'success', title: 'Template imported' });
    } catch (error) {
      this.instructTemplateError = error.message;
    } finally {
      if (event.target) event.target.value = '';
    }
  },
  scheduleInstructTemplatePreview() {
    if (this.instructTemplatePreviewTimer) clearTimeout(this.instructTemplatePreviewTimer);
    this.instructTemplatePreviewTimer = setTimeout(() => {
      this.instructTemplatePreviewTimer = null;
      this.refreshInstructTemplatePreview();
    }, 250);
  },
  async refreshInstructTemplatePreview() {
    if (!this.instructTemplateDraft) {
      this.instructTemplatePreview = null;
      return;
    }
    const messages = previewMessages();
    try {
      const template = normalizeInstructTemplate(this.instructTemplateDraft);
      const data = await httpApi.previewInstructTemplate({ template, messages });
      this.instructTemplatePreview = {
        prompt: data.prompt,
        stops: Array.isArray(data.stops) ? data.stops : [],
        serverPrompt: ''
      };
      this.instructTemplatePreviewError = '';
    } catch (error) {
      const template = normalizeInstructTemplate(this.instructTemplateDraft);
      this.instructTemplatePreview = {
        prompt: '',
        stops: deriveInstructStops(template, { charName: 'Character', userName: 'User' }),
        serverPrompt: ''
      };
      this.instructTemplatePreviewError = error.message;
    }
  },
  async probeInstructTemplateFromProvider(providerId = '') {
    const targetId = providerId || this.activeProviderId;
    if (!targetId) {
      this.instructTemplateError = 'Save a llama.cpp text connection before importing its prompt format.';
      return;
    }
    if (!this.confirmInstructTemplateDiscard()) return;
    this.instructTemplateProbing = true;
    this.instructTemplateError = '';
    try {
      const data = await httpApi.probeProviderTemplate(targetId);
      const template = normalizeInstructTemplate(data.template);
      await this.ensureInstructTemplates();
      const name = template.name.toLowerCase();
      const existing = this.instructTemplates.find(entry => entry.name.toLowerCase() === name) || null;
      const baseline = existing ? normalizeInstructTemplate(cloneTemplate(existing.template)) : null;
      const changed = !baseline || JSON.stringify(baseline) !== JSON.stringify(template);
      this.instructTemplateOriginalId = existing ? existing.id : '';
      this.instructTemplateSelectedId = existing ? existing.id : '';
      this.instructTemplateDraft = template;
      if (baseline) this.instructTemplateBaseline = JSON.stringify(baseline);
      else this.setInstructTemplateBaseline();
      this.instructTemplateProbeInfo = {
        source: data.source || '',
        match: data.match === true,
        difference: data.difference || null
      };
      this.instructTemplatePreview = {
        prompt: data.actual || '',
        stops: deriveInstructStops(template, { charName: 'Character', userName: 'User' }),
        serverPrompt: data.expected || ''
      };
      this.activeTab = 'templates';
      if (existing && !changed) {
        this.setActiveInstructTemplate(existing.id);
      } else {
        this.showToast({
          type: 'success',
          title: existing ? 'Template differs' : 'Prompt format imported',
          message: existing ? 'Review the probe changes, then apply them.' : 'Review the template, then save it.'
        });
      }
    } catch (error) {
      this.instructTemplateError = error.message;
      this.showToast({ type: 'error', title: 'Prompt import failed', message: error.message });
    } finally {
      this.instructTemplateProbing = false;
    }
  },
  instructTemplateDraftChanged() {
    this.scheduleInstructTemplatePreview();
  },
  setInstructTemplateNamesBehavior(value) {
    if (!this.instructTemplateDraft) return;
    this.instructTemplateDraft.names_behavior = value;
    this.instructTemplateDraftChanged();
  },
  setInstructTemplateReasoningPast(value) {
    if (!this.instructTemplateDraft) return;
    this.instructTemplateDraft.include_past_reasoning = value === 'included';
    this.instructTemplateDraftChanged();
  }
};

export const templatesComputed = {
  templateNamesBehaviorOptions() {
    return [
      { id: 'none', label: 'None' },
      { id: 'force', label: 'Characters in groups' },
      { id: 'always', label: 'Always' }
    ];
  },
  templateReasoningPastOptions() {
    return [
      { id: 'included', label: 'Included' },
      { id: 'excluded', label: 'Excluded' }
    ];
  },
  canProbeInstructTemplate() {
    return Boolean(this.activeProviderIsText && this.activeProviderBackend?.supportsTemplateProbe);
  },
  selectedInstructTemplate() {
    return this.instructTemplateEntry(this.instructTemplateSelectedId);
  },
  instructTemplateHasChanges() {
    if (!this.instructTemplateDraft) return false;
    return JSON.stringify(this.instructTemplateDraft) !== this.instructTemplateBaseline;
  },
  instructTemplateCanApply() {
    if (!this.instructTemplateDraft) return false;
    return this.instructTemplateHasChanges || this.instructTemplateOriginalId === '';
  },
  activeInstructTemplate() {
    return this.instructTemplateEntry(this.instructTemplateOriginalId);
  },
  instructTemplateCanDelete() {
    return Boolean(this.instructTemplateOriginalId && this.activeInstructTemplate && !this.activeInstructTemplate.builtin);
  },
  instructTemplateProbeMismatch() {
    return Boolean(this.instructTemplateProbeInfo && !this.instructTemplateProbeInfo.match);
  },
  instructTemplateAutoKey() {
    const provider = this.requestTypeProvider('chat');
    if (!provider || !this.activeProviderIsText) return '';
    const route = this.requestTypeRoute('chat');
    const routeModel = route?.provider === provider.id ? String(route.model || '').trim() : '';
    return [
      provider.id,
      provider.type || 'generic',
      provider.baseUrl || '',
      provider.defaultModel || '',
      routeModel
    ].join('|');
  }
};

export const templatesWatch = {
  instructTemplateAutoKey() {
    this.maybeAutoSelectInstructTemplate();
  }
};

