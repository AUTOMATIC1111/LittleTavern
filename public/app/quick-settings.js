import { api as httpApi } from '../http.js';
import { MERGE_ADJACENT_OPTIONS, MERGE_SYSTEM_OPTIONS, normalizeMergeSettings } from '../merge-settings.js';
import { isPlainObject } from '../primitives.js';
import { providerModelSourceKey as modelSourceKey } from '../provider-model-source.js';
import { QUICK_PIN_PREFIX, QUICK_SELECTION_PINS, parseExtensionPin, quickCoreSetting } from '../quick-settings.js';
import { findSettingField } from '../setting-fields.js';
import { formatExtraParameters, parameterEditorToValue, parameterValueToEditor, parseExtraParameters } from '../request-parameters.js';
import { TIMEOUT_MAX_SECONDS, TIMEOUT_MIN_SECONDS, timeoutMsFromField, timeoutSecondsFromMs } from '../provider-timeout.js';
import { clampNumericUiSetting } from '../ui-settings-schema.js';

const SAVE_DELAY = 300;

function quickPinsOf(settings) {
  return Array.isArray(settings?.quickSettings) ? settings.quickSettings : [];
}

export const quickSettingsMethods = {
  coreSettingOptions(id) {
    return quickCoreSetting(id)?.options || [];
  },
  isQuickPinned(id) {
    return quickPinsOf(this.uiSettings).includes(id);
  },
  toggleQuickPinned(id) {
    if (typeof id !== 'string' || !id) return;
    const pins = [...quickPinsOf(this.uiSettings)];
    const index = pins.indexOf(id);
    if (index === -1) pins.push(id);
    else pins.splice(index, 1);
    this.applyQuickPins(pins);
  },
  applyQuickPins(pins) {
    const next = Array.isArray(pins) ? [...pins] : [];
    this.uiSettings = { ...this.uiSettings, quickSettings: next };
    this.syncSettingsValue({ quickSettings: next });
    this.persistQuickPins(next);
    if (next.length === 0 && this.sidebarTab === 'quick') {
      this.sidebarTab = 'chats';
      this.savePanelState();
    }
  },
  reorderQuickSettings({ from, to }) {
    const entries = this.quickSettingEntries;
    const moved = entries[from];
    if (!moved) return;
    const pins = quickPinsOf(this.uiSettings).filter(id => id !== moved.id);
    let insertAt;
    if (to >= entries.length) {
      const last = entries.filter(entry => entry.id !== moved.id).at(-1);
      insertAt = last ? pins.indexOf(last.id) + 1 : pins.length;
    } else {
      const target = entries[to];
      if (!target || target.id === moved.id) return;
      insertAt = pins.indexOf(target.id);
    }
    if (insertAt === -1) return;
    pins.splice(insertAt, 0, moved.id);
    this.applyQuickPins(pins);
  },
  saveUiSettingsQueued(patch, errorTitle) {
    const run = async () => {
      try {
        await httpApi.saveUiSettings(patch);
      } catch (error) {
        this.showError(error.message, errorTitle);
      }
    };
    const previous = this.quickUiSaveChain || Promise.resolve();
    this.quickUiSaveChain = previous.then(run, run);
    return this.quickUiSaveChain;
  },
  persistQuickPins(pins) {
    return this.saveUiSettingsQueued({ quickSettings: pins }, 'Quick settings not saved');
  },
  setQuickCore(entry, raw) {
    const setting = entry.setting;
    let value;
    if (setting.kind === 'boolean') {
      value = Boolean(raw);
    } else if (setting.kind === 'enum') {
      if (!setting.options.some(option => option.id === raw)) return;
      value = raw;
    } else {
      if (raw === '' || raw === null || raw === undefined) return;
      let number = Number(raw);
      if (!Number.isFinite(number)) return;
      if (setting.integer) number = Math.round(number);
      value = clampNumericUiSetting(setting.key, number);
      if (value === undefined) return;
    }
    if (this.uiSettings[setting.key] === value) return;
    const previousPageSize = this.uiSettings.characterPageSize;
    this.uiSettings = { ...this.uiSettings, [setting.key]: value };
    this.syncSettingsValue({ [setting.key]: value });
    this.applyUiSettings();
    if (setting.key === 'characterPageSize' && this.uiSettings.characterPageSize !== previousPageSize) {
      this.characterPage = 1;
      this.loadCharacters().catch(error => this.showError(error.message));
    }
    this.queueQuickUiSave({ [setting.key]: value });
  },
  commitQuickCore(entry, event) {
    this.setQuickCore(entry, event.target.value);
    event.target.value = this.uiSettings[entry.setting.key] ?? '';
  },
  queueQuickUiSave(patch) {
    this.quickUiPatch = { ...(this.quickUiPatch || {}), ...patch };
    if (this.quickUiTimer) clearTimeout(this.quickUiTimer);
    this.quickUiTimer = setTimeout(() => this.flushQuickUiSave(), SAVE_DELAY);
  },
  async flushQuickUiSave() {
    this.quickUiTimer = null;
    const patch = this.quickUiPatch;
    this.quickUiPatch = null;
    if (!patch) return;
    await this.saveUiSettingsQueued(patch, 'Quick settings not saved');
  },
  async loadQuickProviderModelOptions() {
    const provider = this.quickActiveProvider;
    if (!provider) return [];
    const data = await httpApi.providerModels(provider.id, {});
    return Array.isArray(data.models) ? data.models : [];
  },
  async setQuickSelection(entry, event) {
    const value = event.target.value;
    let changed = false;
    if (entry.group === 'connection') changed = await this.setQuickConnection(value);
    else if (entry.group === 'context') changed = await this.setQuickContext(value);
    else if (entry.group === 'template') changed = this.setQuickTemplate(value);
    if (!changed) event.target.value = entry.value;
  },
  async setQuickConnection(id) {
    const provider = this.providers.find(item => item.id === id);
    if (!provider || provider.id === this.activeProviderId) return false;
    await this.selectProviderConnection(provider);
    return this.activeProviderId === id;
  },
  async setQuickContext(name) {
    if (!name || name === this.contextOriginalName) return false;
    if (this.contextHasChanges && !window.confirm('Discard unsaved changes?')) return false;
    if (!this.selectContext(name)) return false;
    await this.persistContexts();
    this.$nextTick(() => this.resizeAutosizeTextareas());
    return true;
  },
  setQuickTemplate(id) {
    if (!id || id === this.instructTemplateActiveId) return false;
    if (!this.confirmInstructTemplateDiscard()) return false;
    this.editInstructTemplate(id);
    this.setActiveInstructTemplate(id);
    return true;
  },
  setQuickModel(value) {
    const provider = this.quickActiveProvider;
    if (!provider) return;
    const model = String(value ?? '').trim();
    this.applyQuickProviderPatch(provider.id, { defaultModel: model });
    if (this.providerOriginalId === provider.id) this.providerForm.defaultModel = model;
  },
  flushQuickModel() {
    const provider = this.quickActiveProvider;
    if (provider) this.flushQuickProviderPatch(provider.id);
  },
  setQuickMerge(part, value) {
    const provider = this.quickActiveProvider;
    if (!provider) return;
    const merge = normalizeMergeSettings({ ...(provider.merge || {}), [part]: value });
    this.applyQuickProviderPatch(provider.id, { merge }, { immediate: true });
    if (this.providerOriginalId === provider.id) this.providerForm.merge = merge;
  },
  setQuickTimeout(value) {
    const provider = this.quickActiveProvider;
    if (!provider) return;
    const timeout = timeoutMsFromField(value);
    if (!timeout.ok) return;
    this.applyQuickProviderPatch(provider.id, { timeoutMs: timeout.value });
    if (this.providerOriginalId === provider.id) {
      this.providerForm.timeoutSeconds = timeoutSecondsFromMs(timeout.value);
    }
  },
  quickDraftEditorValue(entry) {
    if (Object.prototype.hasOwnProperty.call(this.quickDrafts, entry.id)) return this.quickDrafts[entry.id];
    return entry.kind === 'extra'
      ? formatExtraParameters(entry.value)
      : parameterValueToEditor(entry.field, entry.value);
  },
  setQuickDraft(entry, raw) {
    this.quickDrafts = { ...this.quickDrafts, [entry.id]: String(raw ?? '') };
    if (this.quickDraftTimers[entry.id]) clearTimeout(this.quickDraftTimers[entry.id]);
    this.quickDraftTimers = {
      ...this.quickDraftTimers,
      [entry.id]: setTimeout(() => this.flushQuickDraft(entry, { clearDraft: false }), SAVE_DELAY)
    };
  },
  flushQuickDraft(entry, { clearDraft = true } = {}) {
    if (entry.kind === 'extra') this.flushQuickExtra(entry, { clearDraft });
    else if (entry.kind === 'param') this.flushQuickParam(entry, { clearDraft });
  },
  flushQuickParam(entry, { clearDraft = true } = {}) {
    const raw = this.quickDrafts[entry.id];
    if (raw === undefined) return;
    let converted;
    try {
      converted = parameterEditorToValue(entry.field, raw);
    } catch {
      return;
    }
    if (clearDraft) this.clearQuickDraft(entry.id);
    const provider = this.quickActiveProvider;
    if (!provider) return;
    const params = { ...(isPlainObject(provider.defaultParams) ? provider.defaultParams : {}) };
    if (converted.set) params[entry.field.name] = converted.value;
    else delete params[entry.field.name];
    this.applyQuickProviderPatch(provider.id, { defaultParams: params }, { immediate: true });
    if (this.providerOriginalId === provider.id) {
      this.providerForm.defaultParams = { ...params };
      this.dropProviderParameterDraft(entry.field.name);
    }
  },
  clearQuickDraft(id) {
    if (this.quickDraftTimers[id]) clearTimeout(this.quickDraftTimers[id]);
    const timers = { ...this.quickDraftTimers };
    delete timers[id];
    this.quickDraftTimers = timers;
    const drafts = { ...this.quickDrafts };
    delete drafts[id];
    this.quickDrafts = drafts;
  },
  quickProviderExtras(provider) {
    const known = new Set((this.quickActiveBackend?.requestParameters || []).map(field => field.name));
    const params = isPlainObject(provider?.defaultParams) ? provider.defaultParams : {};
    const extras = {};
    for (const [key, value] of Object.entries(params)) {
      if (!known.has(key)) extras[key] = value;
    }
    return extras;
  },
  quickExtraInvalid(entry) {
    return !parseExtraParameters(this.quickDraftEditorValue(entry)).ok;
  },
  quickParamInvalid(entry) {
    try {
      parameterEditorToValue(entry.field, this.quickDraftEditorValue(entry));
      return false;
    } catch {
      return true;
    }
  },
  flushQuickExtra(entry, { clearDraft = true } = {}) {
    const raw = this.quickDrafts[entry.id];
    if (raw === undefined) return;
    const parsed = parseExtraParameters(raw);
    if (!parsed.ok) return;
    const backend = this.quickActiveBackend;
    if (!backend) return;
    if (clearDraft) this.clearQuickDraft(entry.id);
    const provider = this.quickActiveProvider;
    if (!provider) return;
    const known = new Set((backend.requestParameters || []).map(field => field.name));
    const params = {};
    for (const [key, value] of Object.entries(isPlainObject(provider.defaultParams) ? provider.defaultParams : {})) {
      if (known.has(key)) params[key] = value;
    }
    for (const [key, value] of Object.entries(parsed.value)) {
      if (!known.has(key)) params[key] = value;
    }
    this.applyQuickProviderPatch(provider.id, { defaultParams: params }, { immediate: true });
    if (this.providerOriginalId === provider.id) {
      this.providerForm.defaultParams = { ...params };
      this.providerExtraDraft = null;
    }
  },
  clearQuickDrafts() {
    for (const timer of Object.values(this.quickDraftTimers)) clearTimeout(timer);
    this.quickDraftTimers = {};
    this.quickDrafts = {};
  },
  flushQuickDraftSaves() {
    for (const entry of this.quickSettingEntries) {
      if (entry.kind === 'param' || entry.kind === 'extra') this.flushQuickDraft(entry);
    }
  },
  setQuickExtension(entry, raw) {
    if (!entry?.field || !entry.settings?.setValue) return;
    if (!entry.settings.setValue(entry.field.path, raw)) return;
    if (this.quickExtensionTimers[entry.id]) clearTimeout(this.quickExtensionTimers[entry.id]);
    this.quickExtensionTimers = {
      ...this.quickExtensionTimers,
      [entry.id]: setTimeout(() => this.flushQuickExtension(entry), SAVE_DELAY)
    };
  },
  async flushQuickExtension(entry) {
    if (!entry?.field || !entry.settings?.commitPath) return;
    if (this.quickExtensionTimers[entry.id]) clearTimeout(this.quickExtensionTimers[entry.id]);
    const timers = { ...this.quickExtensionTimers };
    delete timers[entry.id];
    this.quickExtensionTimers = timers;
    try {
      await entry.settings.commitPath(entry.field.path);
    } catch (error) {
      this.showError(error.message, 'Setting not saved');
    }
  },
  flushQuickExtensionSaves() {
    for (const entry of this.quickSettingEntries) {
      if (entry.kind === 'extension' && this.quickExtensionTimers[entry.id]) this.flushQuickExtension(entry);
    }
  },
  clearQuickExtensionTimers() {
    for (const timer of Object.values(this.quickExtensionTimers)) clearTimeout(timer);
    this.quickExtensionTimers = {};
  },
  discardQuickProviderPatches(id) {
    if (!id) return;
    if (this.quickProviderTimers[id]) clearTimeout(this.quickProviderTimers[id]);
    const patches = { ...this.quickProviderPatches };
    delete patches[id];
    const timers = { ...this.quickProviderTimers };
    delete timers[id];
    this.quickProviderPatches = patches;
    this.quickProviderTimers = timers;
  },
  flushQuickDraftsBeforeProviderChange(providers, defaultProvider) {
    const previous = this.quickActiveProvider;
    if (!previous) return;
    const list = Array.isArray(providers) ? providers : [];
    const next = list.find(provider => provider.id === defaultProvider) || list[0] || null;
    if (next && next.id === previous.id) return;
    if (!list.some(provider => provider.id === previous.id)) {
      this.discardQuickProviderPatches(previous.id);
      this.clearQuickDrafts();
      return;
    }
    this.flushQuickDraftSaves();
    this.clearQuickDrafts();
  },
  applyQuickProviderPatch(id, patch, { immediate = false } = {}) {
    const index = this.providers.findIndex(provider => provider.id === id);
    if (index !== -1) {
      const current = this.providers[index];
      const next = { ...current };
      if (Object.prototype.hasOwnProperty.call(patch, 'defaultModel')) next.defaultModel = patch.defaultModel;
      if (Object.prototype.hasOwnProperty.call(patch, 'defaultParams')) next.defaultParams = { ...patch.defaultParams };
      if (Object.prototype.hasOwnProperty.call(patch, 'merge')) next.merge = normalizeMergeSettings(patch.merge);
      if (Object.prototype.hasOwnProperty.call(patch, 'timeoutMs')) next.timeoutMs = patch.timeoutMs;
      this.providers.splice(index, 1, next);
    }
    this.quickProviderPatches = {
      ...this.quickProviderPatches,
      [id]: { ...(this.quickProviderPatches[id] || {}), ...patch }
    };
    if (this.quickProviderTimers[id]) clearTimeout(this.quickProviderTimers[id]);
    if (immediate) {
      this.flushQuickProviderPatch(id);
      return;
    }
    this.quickProviderTimers = {
      ...this.quickProviderTimers,
      [id]: setTimeout(() => this.flushQuickProviderPatch(id), SAVE_DELAY)
    };
  },
  async flushQuickProviderPatch(id) {
    if (this.quickProviderSaving[id]) return;
    const patch = this.quickProviderPatches[id];
    if (!patch) return;
    if (this.quickProviderTimers[id]) clearTimeout(this.quickProviderTimers[id]);
    const pending = { ...this.quickProviderPatches };
    delete pending[id];
    const timers = { ...this.quickProviderTimers };
    delete timers[id];
    this.quickProviderPatches = pending;
    this.quickProviderTimers = timers;
    this.quickProviderSaving = { ...this.quickProviderSaving, [id]: true };
    try {
      const data = await httpApi.saveProvider(id, patch);
      this.resetVisionSupport();
      if (!this.quickProviderPatches[id] && data?.provider) {
        const index = this.providers.findIndex(provider => provider.id === id);
        if (index !== -1) this.providers.splice(index, 1, data.provider);
      }
    } catch (error) {
      this.showError(error.message, 'Connection not saved');
      if (!this.quickProviderPatches[id] && this.providers.some(provider => provider.id === id)) {
        this.loadProviders().catch(() => {});
      }
    } finally {
      const saving = { ...this.quickProviderSaving };
      delete saving[id];
      this.quickProviderSaving = saving;
      if (this.quickProviderPatches[id]) this.flushQuickProviderPatch(id);
    }
  },
  flushQuickSaves() {
    this.flushQuickDraftSaves();
    this.flushQuickExtensionSaves();
    if (this.quickUiPatch) this.flushQuickUiSave();
    for (const id of Object.keys(this.quickProviderPatches)) this.flushQuickProviderPatch(id);
  }
};

export const quickSettingsComputed = {
  quickSettingsVisible() {
    return quickPinsOf(this.uiSettings).length > 0;
  },
  quickActiveProvider() {
    return this.providers.find(provider => provider.id === this.activeProviderId) || this.providers[0] || null;
  },
  quickActiveBackend() {
    const provider = this.quickActiveProvider;
    if (!provider) return null;
    return this.backends.find(backend => backend.id === (provider.type || 'generic')) || null;
  },
  quickActiveProviderSupportsModelListing() {
    return Boolean(this.quickActiveProvider && this.quickActiveBackend?.supportsModelListing);
  },
  quickModelSourceKey() {
    const provider = this.quickActiveProvider;
    if (!provider) return '';
    return modelSourceKey({
      id: provider.id,
      type: provider.type,
      baseUrl: provider.baseUrl,
      options: provider.options,
      hasKey: provider.hasApiKey
    });
  },
  quickSettingEntries() {
    const pins = quickPinsOf(this.uiSettings);
    const provider = this.quickActiveProvider;
    const fields = new Map((this.quickActiveBackend?.requestParameters || []).map(field => [field.name, field]));
    const extras = provider ? this.quickProviderExtras(provider) : {};
    const merge = provider ? normalizeMergeSettings(provider.merge) : null;
    const entries = [];

    for (const id of pins) {
      const core = quickCoreSetting(id);
      if (core) {
        entries.push({
          id,
          kind: 'core',
          setting: core,
          label: core.label,
          description: core.description || '',
          value: this.uiSettings[core.key]
        });
        continue;
      }
      const extension = parseExtensionPin(id);
      if (extension) {
        const found = findSettingField(extension.extensionId, extension.path);
        if (!found) continue;
        let active = true;
        if (typeof found.field.show === 'function') {
          try {
            active = Boolean(found.field.show(found.settings.draft));
          } catch {
            active = true;
          }
        }
        const description = found.field.description || found.field.hint || '';
        entries.push({
          id,
          kind: 'extension',
          field: found.field,
          settings: found.settings,
          label: found.field.label,
          description: active ? description : `${description} Not active in the current mode.`.trim(),
          unit: found.field.unit || '',
          value: found.settings.value(extension.path)
        });
        continue;
      }
      if (id === QUICK_SELECTION_PINS.connection) {
        if (this.providers.length === 0) continue;
        entries.push({
          id,
          kind: 'selection',
          group: 'connection',
          label: 'Connection',
          description: 'The connection new requests use. Request type routes still override it.',
          value: provider?.id || this.providers[0].id,
          options: this.providers.map(item => ({ id: item.id, label: item.id }))
        });
        continue;
      }
      if (id === QUICK_SELECTION_PINS.context) {
        entries.push({
          id,
          kind: 'selection',
          group: 'context',
          label: 'Context',
          description: 'The context builder used to assemble prompts.',
          value: this.contextActive,
          options: this.contexts.map(item => ({ id: item.name, label: item.name }))
        });
        continue;
      }
      if (id === QUICK_SELECTION_PINS.template) {
        entries.push({
          id,
          kind: 'selection',
          group: 'template',
          label: 'Template',
          description: 'The instruct template text completion backends use.',
          value: this.instructTemplateActiveId,
          options: this.instructTemplates.map(item => ({
            id: item.id,
            label: item.builtin ? `${item.name} (built-in)` : item.name
          }))
        });
        continue;
      }
      if (!provider) continue;
      if (id === QUICK_PIN_PREFIX.model) {
        entries.push({
          id,
          kind: 'model',
          label: 'Model',
          description: 'Leave empty to use the server default.',
          value: provider.defaultModel || ''
        });
        continue;
      }
      if (id === QUICK_PIN_PREFIX.timeout) {
        entries.push({
          id,
          kind: 'timeout',
          label: 'Timeout',
          description: 'Idle timeout for requests to this connection. Clear the value for no timeout.',
          value: timeoutSecondsFromMs(provider.timeoutMs),
          min: TIMEOUT_MIN_SECONDS,
          max: TIMEOUT_MAX_SECONDS
        });
        continue;
      }
      if (id === QUICK_PIN_PREFIX.adjacent) {
        entries.push({
          id,
          kind: 'merge',
          part: 'adjacent',
          label: 'Adjacent messages from same role',
          description: 'Controls whether consecutive messages from the same role are kept separate or merged.',
          value: merge.adjacent,
          options: MERGE_ADJACENT_OPTIONS
        });
        continue;
      }
      if (id === QUICK_PIN_PREFIX.system) {
        entries.push({
          id,
          kind: 'merge',
          part: 'system',
          label: 'System message in the middle of chat',
          description: 'Controls where system messages that appear after the start of the chat are placed.',
          value: merge.system,
          options: MERGE_SYSTEM_OPTIONS
        });
        continue;
      }
      if (id === QUICK_PIN_PREFIX.extras) {
        entries.push({
          id,
          kind: 'extra',
          label: 'Extra parameters',
          description: 'Additional request parameters as a JSON object.',
          value: extras
        });
        continue;
      }
      const name = id.startsWith(QUICK_PIN_PREFIX.param) ? id.slice(QUICK_PIN_PREFIX.param.length) : '';
      if (!name) continue;
      const field = fields.get(name);
      if (!field) continue;
      entries.push({
        id,
        kind: 'param',
        label: field.label,
        description: field.description || '',
        field,
        value: provider.defaultParams?.[name]
      });
    }

    return entries;
  }
};
