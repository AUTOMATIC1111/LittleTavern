import { api as httpApi } from '../http.js';
import { MERGE_ADJACENT_OPTIONS, MERGE_SYSTEM_OPTIONS, normalizeMergeSettings } from '../merge-settings.js';
import { isPlainObject } from '../primitives.js';
import { providerModelSourceKey as modelSourceKey } from '../provider-model-source.js';
import { QUICK_PIN_PREFIX, QUICK_SELECTION_PINS, coreSettingByPinId, parseExtensionPin } from '../settings.js';
import { isFieldDisabled } from '../field-descriptors.js';
import { settingFieldExplanation, splitSettingLabel } from '../setting-help.js';
import { findSettingField } from '../setting-fields.js';
import { TIMEOUT_MAX_SECONDS, TIMEOUT_MIN_SECONDS, timeoutMsFromField } from '../provider-timeout.js';
import { classForLabel } from '../tab-label.js';

function quickPinsOf(settings) {
  return Array.isArray(settings?.quickSettings) ? settings.quickSettings : [];
}

function scheduleConnectionPath(controller, path, value) {
  const changed = controller.setValue(path, value);
  if (!changed && !controller.changed(path)) return Promise.resolve(false);
  return controller.scheduleCommit(path);
}

export const quickSettingsMethods = {
  quickEntryClass(entry) {
    return classForLabel('quick-entry', entry?.id || entry?.label || '');
  },
  isQuickPinned(id) {
    return quickPinsOf(this.settingsDraft).includes(id);
  },
  toggleQuickPinned(id) {
    if (typeof id !== 'string' || !id) return;
    const pins = [...quickPinsOf(this.settingsDraft)];
    const index = pins.indexOf(id);
    if (index === -1) pins.push(id);
    else pins.splice(index, 1);
    return this.applyQuickPins(pins);
  },
  applyQuickPins(pins) {
    const next = Array.isArray(pins) ? [...pins] : [];
    return this.coreSettingsController.commitValue('quickSettings', next)
      .catch(error => this.showError(error.message, 'Quick settings not saved'));
  },
  reorderQuickSettings({ from, to }) {
    // Reorder by visible entry ids, not pin indices: hidden pins keep their relative place.
    const entries = this.quickSettingEntries;
    const moved = entries[from];
    if (!moved) return;
    const pins = quickPinsOf(this.settingsDraft).filter(id => id !== moved.id);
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
    return this.applyQuickPins(pins);
  },
  setQuickCore(entry, raw) {
    if (entry?.disabled) return Promise.resolve(false);
    const setting = entry.setting;
    return this.coreSettingsController.commitValue(setting.path, raw)
      .catch(error => this.showError(error.message, 'Quick settings not saved'));
  },
  commitQuickCore(entry, event) {
    const saved = this.setQuickCore(entry, event.target.value);
    event.target.value = this.coreSettingsController.value(entry.setting.path) ?? '';
    return saved;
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
    const controller = this.activeConnectionController;
    if (!controller) return;
    return scheduleConnectionPath(controller, 'defaultModel', String(value ?? '').trim())
      .catch(error => this.showError(error.message, 'Connection not saved'));
  },
  flushQuickModel() {
    const controller = this.activeConnectionController;
    if (!controller) return;
    return controller.flush('defaultModel')
      .catch(error => this.showError(error.message, 'Connection not saved'));
  },
  setQuickMerge(part, value) {
    const controller = this.activeConnectionController;
    if (!controller) return;
    const merge = normalizeMergeSettings({ ...(controller.value('merge') || {}), [part]: value });
    return controller.commitValue('merge', merge)
      .catch(error => this.showError(error.message, 'Connection not saved'));
  },
  setQuickTimeout(value) {
    const controller = this.activeConnectionController;
    if (!controller) return;
    const timeout = timeoutMsFromField(value);
    if (!timeout.ok) return;
    return scheduleConnectionPath(controller, 'timeoutSeconds', timeout.value === 0 ? '' : timeout.value / 1000)
      .catch(error => this.showError(error.message, 'Connection not saved'));
  },
  setQuickParameter(entry, converted) {
    const controller = entry.controller;
    if (!controller || !entry.field) return;
    const path = `defaultParams.${entry.field.name}`;
    return scheduleConnectionPath(controller, path, converted?.set ? converted.value : undefined)
      .catch(error => this.showError(error.message, 'Connection not saved'));
  },
  flushQuickParameter(entry) {
    const controller = entry.controller;
    if (!controller || !entry.field) return;
    return controller.flush(`defaultParams.${entry.field.name}`)
      .catch(error => this.showError(error.message, 'Connection not saved'));
  },
  setQuickExtra(entry, converted) {
    const controller = entry.controller;
    if (!controller || !this.quickActiveBackend) return;
    const value = converted?.set && isPlainObject(converted.value) ? converted.value : {};
    return scheduleConnectionPath(controller, 'extraParams', value)
      .catch(error => this.showError(error.message, 'Connection not saved'));
  },
  flushQuickExtra(entry) {
    const controller = entry.controller;
    if (!controller) return;
    return controller.flush('extraParams')
      .catch(error => this.showError(error.message, 'Connection not saved'));
  },
  setQuickExtension(entry, raw) {
    if (entry?.disabled || !entry?.field || !entry.settings?.setValue) return;
    if (!entry.settings.setValue(entry.field.path, raw)) return;
    const scheduled = typeof entry.settings.scheduleCommit === 'function'
      ? entry.settings.scheduleCommit(entry.field.path)
      : entry.settings.commitPath(entry.field.path);
    return Promise.resolve(scheduled)
      .catch(error => this.showError(error.message, 'Setting not saved'));
  }
};

export const quickSettingsComputed = {
  quickSettingsVisible() {
    return quickPinsOf(this.settingsDraft).length > 0;
  },
  quickActiveProvider() {
    return this.providers.find(provider => provider.id === this.activeProviderId) || this.providers[0] || null;
  },
  quickActiveBackend() {
    const controller = this.activeConnectionController;
    const type = controller?.draft?.type || this.quickActiveProvider?.type;
    if (!type) return null;
    return this.backends.find(backend => backend.id === type) || null;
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
    const pins = quickPinsOf(this.settingsDraft);
    const provider = this.quickActiveProvider;
    const controller = this.activeConnectionController;
    const fields = new Map((this.quickActiveBackend?.requestParameters || []).map(field => [field.name, field]));
    const extras = controller ? controller.value('extraParams') || {} : {};
    const merge = normalizeMergeSettings(controller?.value('merge'));
    const entries = [];

    for (const id of pins) {
      const core = coreSettingByPinId(id);
      if (core) {
        entries.push({
          id,
          kind: 'core',
          setting: core,
          label: core.label,
          description: settingFieldExplanation(core),
          value: this.coreSettingsController.value(core.path),
          disabled: isFieldDisabled(core, this.settingsDraft)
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
        const description = settingFieldExplanation(found.field);
        entries.push({
          id,
          kind: 'extension',
          field: found.field,
          settings: found.settings,
          label: found.field.label,
          description: active ? description : `${description} Not active in the current mode.`.trim(),
          unit: found.field.unit || '',
          value: found.settings.value(extension.path),
          disabled: isFieldDisabled(found.field, found.settings.draft)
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
      if (!provider || !controller) continue;
      if (id === QUICK_PIN_PREFIX.model) {
        entries.push({
          id,
          kind: 'model',
          controller,
          label: 'Model',
          description: 'Leave empty to use the server default.',
          value: controller.value('defaultModel') || ''
        });
        continue;
      }
      if (id === QUICK_PIN_PREFIX.timeout) {
        entries.push({
          id,
          kind: 'timeout',
          controller,
          label: 'Timeout',
          description: 'Idle timeout for requests to this connection. Clear the value for no timeout.',
          value: controller.value('timeoutSeconds'),
          min: TIMEOUT_MIN_SECONDS,
          max: TIMEOUT_MAX_SECONDS
        });
        continue;
      }
      if (id === QUICK_PIN_PREFIX.adjacent) {
        entries.push({
          id,
          kind: 'merge',
          controller,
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
          controller,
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
          controller,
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
        controller,
        label: field.label,
        description: field.description || '',
        field,
        value: controller.value(`defaultParams.${name}`)
      });
    }

    return entries.map(entry => ({ ...entry, ...splitSettingLabel(entry.label) }));
  }
};
