import { markRaw } from 'vue';
import { api as httpApi } from '../http.js';
import { emptyProviderForm, providerParamsChanged as paramsChanged } from '../forms.js';
import { normalizeMergeSettings } from '../merge-settings.js';
import { providerBaseUrlOptions } from '../provider-base-urls.js';
import { providerModelSourceKey as modelSourceKey } from '../provider-model-source.js';
import { quickParamPinId } from '../settings.js';
import { classForLabel } from '../tab-label.js';
import { cloneParameters, extractExtraParameters, parametersObject } from '../request-parameters.js';
import { createSettingsController, valuesEqual } from '../settings-controller.js';
import { TIMEOUT_DEFAULT_SECONDS, timeoutMsFromField, timeoutSecondsFromMs } from '../provider-timeout.js';

const visionSupportRequests = new WeakMap();

function resetProviderEditorState(vm) {
  vm.providerApiKeyDirty = false;
  vm.providerApiKeyCommitted = false;
  vm.providerApiKeyLastCommitted = '';
  vm.providerApiKeyVersion = 0;
  vm.providerTesting = false;
  vm.providerTestResult = null;
  vm.providerTestError = '';
  vm.providerError = '';
  vm.connectionParameterInvalid = {};
}

export const providersMethods = {
  connectionParameterClass(field) {
    return classForLabel('connection-parameter', field?.name || field?.label || '');
  },
  connectionParameterGroupClass(group) {
    return classForLabel('connection-parameter-group', group?.name || '');
  },
  connectionOptionClass(option) {
    return classForLabel('connection-option', option?.name || option?.label || '');
  },
  providerParamsChanged(raw, stored) {
    return paramsChanged(raw, stored);
  },
  async ensureBackendInfo() {
    const tasks = [];
    if (!this.backendsLoaded) tasks.push(this.loadBackends().catch(() => {}));
    if (!this.providersLoaded) tasks.push(this.loadProviders().catch(() => {}));
    if (!this.requestTypesLoaded) tasks.push(this.loadRequestTypes().catch(() => {}));
    await Promise.all(tasks);
  },
  async loadRequestTypes() {
    try {
      const data = await httpApi.llmRequestTypes();
      this.requestTypes = Array.isArray(data?.requestTypes) ? data.requestTypes : [];
    } finally {
      this.requestTypesLoaded = true;
    }
  },
  async loadBackends() {
    try {
      const data = await httpApi.backends();
      this.backends = data.backends;
    } finally {
      this.backendsLoaded = true;
    }
    this.refreshConnectionControllers();
  },
  async loadProviders() {
    try {
      const data = await httpApi.providers();
      const previousActive = this.connectionControllers.get(this.activeProviderId);
      if (previousActive && data.defaultProvider !== this.activeProviderId) {
        try {
          await previousActive.flush();
        } catch (error) {
          this.showError(error.message, 'Connection not saved');
        }
      }
      this.providers = data.providers;
      this.providerRoutes = data.routing && typeof data.routing === 'object' ? data.routing : {};
      this.activeProviderId = data.defaultProvider;
      this.syncConnectionControllers();
    } finally {
      this.providersLoaded = true;
    }
  },
  async reloadProviderRouting() {
    try {
      const data = await httpApi.providers();
      this.providerRoutes = data.routing && typeof data.routing === 'object' ? data.routing : {};
      this.resetVisionSupport();
    } catch {}
  },
  async ensureVisionSupport() {
    if (this.visionSupportLoaded) return this.visionSupported;
    // Share one in-flight request: composer uploads and chat opens start it without awaiting, and prompt assembly awaits the same promise.
    const pending = visionSupportRequests.get(this);
    if (pending) return pending;
    const request = httpApi.visionSupport('chat')
      .then(data => data?.vision === true, () => false)
      .then(vision => {
        if (visionSupportRequests.get(this) === request) {
          visionSupportRequests.delete(this);
          this.visionSupported = vision;
          this.visionSupportLoading = false;
          this.visionSupportLoaded = true;
        }
        return vision;
      });
    visionSupportRequests.set(this, request);
    this.visionSupportLoading = true;
    return request;
  },
  resetVisionSupport() {
    // Drop the shared promise so an older response cannot overwrite a newer route check.
    visionSupportRequests.delete(this);
    this.visionSupported = false;
    this.visionSupportLoaded = false;
    this.visionSupportLoading = false;
    if (this.persistedImages instanceof Map && this.persistedImages.size > 0) this.ensureVisionSupport();
  },
  connectionFormFromProvider(provider) {
    const backend = this.backends.find(item => item.id === (provider.type || 'generic'));
    const defaults = {};
    for (const option of backend?.connectionOptions || []) defaults[option.name] = option.default;
    const options = { ...defaults, ...(provider.options || {}) };
    for (const option of backend?.connectionOptions || []) {
      if (option.type === 'enum' && !(option.options || []).some(item => item.value === options[option.name])) {
        options[option.name] = option.default;
      }
    }
    const known = new Set((backend?.requestParameters || []).map(field => field.name));
    const defaultParams = {};
    const extraParams = {};
    for (const [key, value] of Object.entries(cloneParameters(provider.defaultParams))) {
      if (known.has(key)) defaultParams[key] = value;
      else extraParams[key] = value;
    }
    return {
      id: provider.id,
      type: provider.type || 'generic',
      baseUrl: provider.baseUrl || '',
      apiKey: '',
      defaultModel: provider.defaultModel || '',
      defaultParams,
      extraParams,
      options,
      merge: normalizeMergeSettings(provider.merge),
      template: provider.template || 'alpaca',
      timeoutSeconds: timeoutSecondsFromMs(provider.timeoutMs),
      clearApiKey: false
    };
  },
  splitProviderParams(form) {
    const backend = this.backends.find(item => item.id === (form.type || 'generic'));
    const known = new Set((backend?.requestParameters || []).map(field => field.name));
    const merged = { ...cloneParameters(form.extraParams), ...cloneParameters(form.defaultParams) };
    const defaultParams = {};
    const extraParams = {};
    for (const [key, value] of Object.entries(merged)) {
      if (known.has(key)) defaultParams[key] = value;
      else extraParams[key] = value;
    }
    form.defaultParams = defaultParams;
    form.extraParams = extraParams;
  },
  createConnectionController(providerId, form, { isNew = false } = {}) {
    let savedProvider = null;
    const controller = createSettingsController({
      id: `connection:${providerId}`,
      initial: form,
      normalize: value => value,
      save: async value => {
        const built = this.buildProviderPayload(value, isNew ? null : providerId);
        const data = await httpApi.saveProvider(built.id, built.payload);
        if (!data?.provider) throw new Error('Connection not saved.');
        savedProvider = data.provider;
        return this.connectionFormFromProvider(data.provider);
      },
      onApply: value => this.applySavedConnection(savedProvider, value, { isNew })
    });
    return markRaw(controller);
  },
  connectionControllerFor(provider) {
    if (!provider) return null;
    return this.connectionControllers.get(provider.id) || null;
  },
  ensureConnectionController(provider) {
    if (!provider) return null;
    const existing = this.connectionControllers.get(provider.id);
    if (existing) return existing;
    const controller = this.createConnectionController(provider.id, this.connectionFormFromProvider(provider));
    this.connectionControllers.set(provider.id, controller);
    return controller;
  },
  syncConnectionControllers() {
    const ids = new Set(this.providers.map(provider => provider.id));
    for (const [id, controller] of [...this.connectionControllers]) {
      if (ids.has(id)) continue;
      controller.dispose();
      this.connectionControllers.delete(id);
      if (this.connectionFormController === controller) {
        this.connectionFormController = null;
        this.providerOriginalId = null;
      }
    }
    for (const provider of this.providers) {
      const existing = this.connectionControllers.get(provider.id);
      if (!existing) {
        this.connectionControllers.set(provider.id, this.createConnectionController(provider.id, this.connectionFormFromProvider(provider)));
        continue;
      }
      if (!existing.hasChanges()) existing.replaceAll(this.connectionFormFromProvider(provider));
    }
  },
  refreshConnectionControllers() {
    for (const provider of this.providers) {
      const controller = this.connectionControllers.get(provider.id);
      if (!controller || controller.hasChanges()) continue;
      controller.replaceAll(this.connectionFormFromProvider(provider));
    }
  },
  applySavedConnection(provider, value, { isNew = false } = {}) {
    if (!provider) return;
    const index = this.providers.findIndex(item => item.id === provider.id);
    if (index === -1) this.providers.push(provider);
    else this.providers.splice(index, 1, provider);
    this.resetVisionSupport();
    if (isNew) {
      this.activeProviderId = provider.id;
      this.connectionFormController = this.ensureConnectionController(provider);
      this.providerOriginalId = provider.id;
      const draft = this.connectionNewController;
      this.connectionNewController = null;
      draft?.dispose();
    }
    if (this.providerSaving) resetProviderEditorState(this);
  },
  discardNewProvider() {
    const controller = this.connectionNewController;
    if (!controller) return;
    this.connectionNewController = null;
    if (this.connectionFormController === controller) this.connectionFormController = null;
    controller.dispose();
    this.connectionParameterInvalid = {};
  },
  connectionOptionChoices(option) {
    return (option.options || []).map(item => ({ id: item.value, label: item.label }));
  },
  connectionOptionDefaults(backend, existing = {}) {
    const options = {};
    for (const option of backend?.connectionOptions || []) {
      if (option.type === 'enum') {
        const value = existing[option.name];
        options[option.name] = (option.options || []).some(item => item.value === value) ? value : option.default;
      } else {
        options[option.name] = existing[option.name] === true;
      }
    }
    return options;
  },
  async startNewProvider() {
    const current = this.connectionFormController;
    if (current && current !== this.connectionNewController) {
      try {
        await current.flush();
      } catch (error) {
        this.showError(error.message, 'Connection not saved');
      }
    }
    this.discardNewProvider();
    const form = emptyProviderForm();
    const backend = this.backends.find(item => item.id === form.type);
    form.options = this.connectionOptionDefaults(backend, form.options);
    const controller = this.createConnectionController('new', form, { isNew: true });
    this.connectionNewController = controller;
    this.connectionFormController = controller;
    this.providerOriginalId = null;
    resetProviderEditorState(this);
  },
  editProvider(provider) {
    if (!provider) return;
    const controller = this.ensureConnectionController(provider);
    controller.replaceAll(this.connectionFormFromProvider(provider));
    this.connectionFormController = controller;
    this.providerOriginalId = provider.id;
    resetProviderEditorState(this);
  },
  async selectProviderConnection(provider) {
    if (!provider) return;
    if (this.connectionNewController) this.discardNewProvider();
    const pending = new Set([this.connectionFormController, this.connectionControllers.get(this.activeProviderId)]);
    for (const controller of pending) {
      if (!controller) continue;
      try {
        await controller.flush();
      } catch (error) {
        this.showError(error.message, 'Connection not saved');
      }
    }
    this.editProvider(provider);
    if (provider.id !== this.activeProviderId) return this.activateProvider();
  },
  onProviderApiKeyInput(value) {
    this.providerForm.apiKey = value;
    this.providerApiKeyDirty = true;
  },
  onProviderApiKeyBlur() {
    if (!this.providerApiKeyDirty || this.providerForm.apiKey === this.providerApiKeyLastCommitted) return;
    this.providerApiKeyCommitted = true;
    this.providerApiKeyLastCommitted = this.providerForm.apiKey;
    this.providerApiKeyVersion += 1;
  },
  onProviderTypeChange() {
    const backend = this.selectedBackend;
    this.providerApiKeyDirty = false;
    this.providerApiKeyCommitted = false;
    this.providerApiKeyLastCommitted = '';
    this.providerApiKeyVersion = 0;
    this.providerTestResult = null;
    this.providerTestError = '';
    this.connectionParameterInvalid = {};
    this.providerForm.options = this.connectionOptionDefaults(backend);
    this.splitProviderParams(this.providerForm);
    if (!backend) return;
    if (backend.kind === 'text') {
      if (!this.providerForm.template) this.providerForm.template = 'alpaca';
      this.ensureInstructTemplates();
    }
    if (!this.providerForm.baseUrl.trim() && backend.defaultBaseUrl) {
      this.providerForm.baseUrl = backend.defaultBaseUrl;
    }
  },
  providerParamsObject() {
    return {
      ...cloneParameters(this.providerForm.extraParams),
      ...cloneParameters(this.providerForm.defaultParams)
    };
  },
  providerParameterPinId(field) {
    return quickParamPinId(field.name);
  },
  setConnectionParameterInvalid(name, invalid) {
    const next = { ...this.connectionParameterInvalid };
    if (invalid) next[name] = true;
    else delete next[name];
    this.connectionParameterInvalid = next;
  },
  providerParameterChanged(field) {
    if (this.providerOriginalId === null) return false;
    const stored = this.providers.find(provider => provider.id === this.providerOriginalId);
    if (!stored) return false;
    const formParams = parametersObject(this.providerForm.defaultParams);
    const storedParams = parametersObject(stored.defaultParams);
    const formHas = Object.prototype.hasOwnProperty.call(formParams, field.name);
    const storedHas = Object.prototype.hasOwnProperty.call(storedParams, field.name);
    if (formHas !== storedHas) return true;
    return formHas && !valuesEqual(formParams[field.name], storedParams[field.name]);
  },
  setProviderParameterValue(field, converted) {
    if (!converted) return;
    const value = converted.set ? converted.value : undefined;
    this.connectionFormController?.setValue(`defaultParams.${field.name}`, value);
  },
  setProviderExtraValue(converted) {
    if (!this.connectionFormController || !converted) return;
    this.connectionFormController.setValue('extraParams', converted.set ? converted.value : {});
  },
  providerParameterExtras(params = this.providerParamsObject()) {
    return extractExtraParameters(params, this.providerParameterFields);
  },
  buildProviderPayloadFromForm(form, originalId) {
    const id = String(form?.id ?? '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) {
      throw new Error('Connection id must use lowercase letters, numbers, and hyphens.');
    }
    if (originalId === null && this.providers.some(provider => provider.id === id)) {
      throw new Error('A connection with that id already exists.');
    }
    const baseUrl = String(form.baseUrl ?? '').trim();
    if (!baseUrl) {
      throw new Error('Base URL is required.');
    }
    const backend = this.backends.find(item => item.id === (form.type || 'generic')) || null;
    const known = new Set((backend?.requestParameters || []).map(field => field.name));
    const extraParams = cloneParameters(form.extraParams);
    for (const key of Object.keys(extraParams)) {
      if (known.has(key)) delete extraParams[key];
    }
    const defaultParams = {
      ...extraParams,
      ...cloneParameters(form.defaultParams)
    };
    const timeout = timeoutMsFromField(form.timeoutSeconds);
    if (!timeout.ok) throw new Error(timeout.error);
    const payload = {
      type: form.type,
      baseUrl,
      defaultModel: String(form.defaultModel ?? '').trim(),
      defaultParams,
      merge: normalizeMergeSettings(form.merge),
      timeoutMs: timeout.value
    };
    if (backend?.kind === 'text') payload.template = form.template || 'alpaca';
    const options = {};
    for (const option of backend?.connectionOptions || []) {
      if (option.type === 'enum') {
        const value = form.options?.[option.name];
        options[option.name] = (option.options || []).some(item => item.value === value) ? value : option.default;
      } else {
        options[option.name] = form.options?.[option.name] === true;
      }
    }
    if ((backend?.connectionOptions || []).length > 0) payload.options = options;
    const apiKey = String(form.apiKey ?? '').trim();
    if (apiKey) payload.apiKey = apiKey;
    else if (form.clearApiKey) payload.clearApiKey = true;
    return { id, payload };
  },
  buildProviderPayload(form = this.providerForm, originalId = this.providerOriginalId) {
    return this.buildProviderPayloadFromForm(form, originalId);
  },
  loadProviderBaseUrlOptions() {
    return this.providerBaseUrlOptions;
  },
  async loadProviderModelOptions() {
    this.providerError = '';
    this.providerTestError = '';
    const built = this.buildProviderPayload();
    const data = await httpApi.providerModels(built.id, built.payload);
    return Array.isArray(data.models) ? data.models : [];
  },
  handleProviderPickerError(message) {
    this.providerError = '';
    this.providerTestResult = null;
    this.providerTestError = message;
  },
  async testProviderConnection() {
    this.providerError = '';
    this.providerTestError = '';
    this.providerTestResult = null;
    let built;
    try {
      built = this.buildProviderPayload();
    } catch (error) {
      this.providerTestError = error.message;
      return;
    }
    this.providerTesting = true;
    try {
      this.providerTestResult = await httpApi.testProvider(built.id, built.payload);
    } catch (error) {
      this.providerTestError = error.message;
    } finally {
      this.providerTesting = false;
    }
  },
  parameterLabel(key) {
    const spaced = String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2');
    return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
  },
  parameterValue(key, value) {
    if (key === 'sizeBytes' && Number.isFinite(value)) return `${(value / 1e9).toFixed(1)} GB`;
    if (key === 'parameterCount' && Number.isFinite(value)) return `${(value / 1e9).toFixed(1)}B`;
    return String(value);
  },
  async saveProvider() {
    this.providerError = '';
    if (this.providerParametersInvalid) {
      this.providerParametersOpen = true;
      this.providerError = 'Fix the invalid request parameter values before saving.';
      return;
    }
    const controller = this.connectionFormController;
    if (!controller) return;
    this.providerSaving = true;
    try {
      await controller.apply();
    } catch (error) {
      this.providerError = error.message;
    } finally {
      this.providerSaving = false;
    }
  },
  revertProviderChanges() {
    const controller = this.connectionFormController;
    if (!controller) return;
    controller.revert();
    resetProviderEditorState(this);
  },
  async activateProvider() {
    if (!this.providerOriginalId) return;
    this.providerSaving = true;
    this.providerError = '';
    try {
      await httpApi.saveProvider(this.providerOriginalId, { makeDefault: true });
      await this.loadProviders();
      this.resetVisionSupport();
    } catch (error) {
      this.showError(error.message, 'Connection not activated');
    } finally {
      this.providerSaving = false;
    }
  },
  async deleteProvider() {
    if (!this.providerOriginalId) return;
    if (!window.confirm(`Delete connection "${this.providerOriginalId}"?`)) return;
    const id = this.providerOriginalId;
    const controller = this.connectionControllers.get(id);
    if (controller) {
      controller.dispose();
      this.connectionControllers.delete(id);
    }
    if (this.connectionFormController === controller) this.connectionFormController = null;
    this.providerSaving = true;
    this.providerError = '';
    try {
      const data = await httpApi.deleteProvider(id);
      this.providers = data.providers;
      this.providerRoutes = data.routing && typeof data.routing === 'object' ? data.routing : {};
      this.activeProviderId = data.defaultProvider;
      this.syncConnectionControllers();
      this.resetVisionSupport();
      if (this.providers.length > 0) {
        const next = this.providers.find(provider => provider.id === this.activeProviderId) || this.providers[0];
        this.editProvider(next);
      } else {
        await this.startNewProvider();
      }
    } catch (error) {
      const stored = this.providers.find(provider => provider.id === id);
      if (stored && !this.connectionFormController) this.editProvider(stored);
      this.showError(error.message, 'Connection not deleted');
    } finally {
      this.providerSaving = false;
    }
  },
  async openConnections() {
    this.providerError = '';
    this.providerSaving = false;
    try {
      await this.loadBackends();
      await this.loadProviders();
      await this.loadInstructTemplates();
      if (this.providers.length > 0) {
        const preferred = this.providers.find(provider => provider.id === this.activeProviderId) || this.providers[0];
        this.editProvider(preferred);
      } else {
        await this.startNewProvider();
      }
    } catch (error) {
      this.showError(error.message, 'Connections unavailable');
    }
  },
  async flushConnectionControllers() {
    const controllers = [...this.connectionControllers.values()];
    if (this.connectionNewController && !controllers.includes(this.connectionNewController)) {
      controllers.push(this.connectionNewController);
    }
    await Promise.all(controllers.map(controller => controller.flush().catch(() => {})));
  },
};

export const providersComputed = {
  providerForm: {
    get() {
      return this.connectionFormController ? this.connectionFormController.draft : this.connectionFallbackForm;
    },
    set(value) {
      if (this.connectionFormController) this.connectionFormController.replaceAll(value);
      else this.connectionFallbackForm = value;
    }
  },
  activeConnectionController() {
    return this.connectionControllerFor(this.quickActiveProvider);
  },
  selectedProviderHasKey() {
    return this.providers.some(provider => provider.id === this.providerOriginalId && provider.hasApiKey);
  },
  selectedProviderRequiresKey() {
    return Boolean(this.selectedBackend && this.selectedBackend.requiresApiKey);
  },
  selectedBackendApiKeyPlaceholder() {
    const hint = this.selectedBackend?.apiKeyPlaceholder;
    if (hint) return hint;
    return this.selectedProviderRequiresKey ? 'Required by this backend' : 'Optional for local providers';
  },
  selectedBackend() {
    return this.backends.find(backend => backend.id === this.providerForm.type) || null;
  },
  selectedBackendPlaceholder() {
    return this.selectedBackend ? this.selectedBackend.baseUrlPlaceholder : 'http://localhost:8000/v1';
  },
  providerBaseUrlOptions() {
    return providerBaseUrlOptions(this.selectedBackend);
  },
  providerBaseUrlSourceKey() {
    const backendId = this.selectedBackend ? this.selectedBackend.id : '';
    return `base-url:${backendId}:${this.providerForm.type || 'generic'}`;
  },
  providerBackendSupportsModelListing() {
    return Boolean(this.selectedBackend && this.selectedBackend.supportsModelListing);
  },
  providerParameterFields() {
    return this.selectedBackend && Array.isArray(this.selectedBackend.requestParameters)
      ? this.selectedBackend.requestParameters
      : [];
  },
  providerConnectionOptions() {
    return this.selectedBackend && Array.isArray(this.selectedBackend.connectionOptions)
      ? this.selectedBackend.connectionOptions
      : [];
  },
  extraParametersField() {
    return Object.freeze({
      name: '__extra',
      label: 'Extra parameters',
      description: 'Parameters not declared by the backend, as a JSON object.',
      type: 'json-object',
      options: []
    });
  },
  providerExtraDroppedKeys() {
    const known = new Set(this.providerParameterFields.map(field => field.name));
    return Object.keys(cloneParameters(this.providerForm.extraParams)).filter(key => known.has(key));
  },
  providerExtraChanged() {
    if (this.providerOriginalId === null) return false;
    const stored = this.providers.find(provider => provider.id === this.providerOriginalId);
    if (!stored) return false;
    const formExtras = cloneParameters(this.providerForm.extraParams);
    const storedExtras = this.providerParameterExtras(parametersObject(stored.defaultParams));
    return !valuesEqual(formExtras, storedExtras);
  },
  providerParameterSetCount() {
    return Object.keys(this.providerParamsObject()).length;
  },
  providerParametersInvalid() {
    return Object.values(this.connectionParameterInvalid).some(Boolean);
  },
  providerModelSourceKey() {
    return modelSourceKey({
      id: this.providerOriginalId || this.providerForm.id,
      type: this.providerForm.type,
      baseUrl: this.providerForm.baseUrl,
      options: this.providerForm.options,
      hasKey: this.selectedProviderHasKey,
      keyDirty: this.providerApiKeyCommitted,
      keyRevision: this.providerApiKeyVersion,
      clearKey: this.providerForm.clearApiKey
    });
  },
  providerParameterGroups() {
    const groups = [];
    for (const field of this.providerParameterFields) {
      const name = field.group || 'Parameters';
      let group = groups.find(item => item.name === name);
      if (!group) {
        group = { name, fields: [] };
        groups.push(group);
      }
      group.fields.push(field);
    }
    return groups;
  },
  providerFieldChanges() {
    const changes = {
      type: false,
      baseUrl: false,
      apiKey: false,
      defaultModel: false,
      defaultParams: false,
      options: false,
      merge: false,
      template: false,
      timeout: false
    };
    if (this.providerOriginalId === null) return changes;

    const stored = this.providers.find(provider => provider.id === this.providerOriginalId);
    if (!stored) return changes;

    const form = this.providerForm;
    changes.type = (form.type || 'generic') !== (stored.type || 'generic');
    changes.baseUrl = form.baseUrl.trim() !== (stored.baseUrl || '');
    changes.apiKey = (Boolean(form.apiKey.trim()) && this.providerApiKeyDirty) || form.clearApiKey === true;
    changes.defaultModel = form.defaultModel.trim() !== (stored.defaultModel || '');
    const known = new Set(this.providerParameterFields.map(field => field.name));
    const storedKnown = {};
    for (const [key, value] of Object.entries(parametersObject(stored.defaultParams))) {
      if (known.has(key)) storedKnown[key] = value;
    }
    changes.defaultParams = this.providerParamsChanged(form.defaultParams, storedKnown)
      || this.providerExtraChanged
      || this.providerParametersInvalid;
    changes.template = this.selectedBackend?.kind === 'text'
      && (form.template || 'alpaca') !== (stored.template || 'alpaca');
    const formTimeout = timeoutMsFromField(form.timeoutSeconds);
    const storedTimeout = Number.isFinite(stored.timeoutMs) ? stored.timeoutMs / 1000 : TIMEOUT_DEFAULT_SECONDS;
    changes.timeout = !formTimeout.ok || formTimeout.value / 1000 !== storedTimeout;

    const formMerge = normalizeMergeSettings(form.merge);
    const storedMerge = normalizeMergeSettings(stored.merge);
    changes.merge = formMerge.adjacent !== storedMerge.adjacent || formMerge.system !== storedMerge.system;

    const formOptions = {};
    const storedOptions = {};
    for (const option of this.providerConnectionOptions) {
      if (option.type === 'enum') {
        const valid = value => (option.options || []).some(item => item.value === value);
        const formValue = form.options?.[option.name];
        const storedValue = stored.options?.[option.name];
        formOptions[option.name] = valid(formValue) ? formValue : option.default;
        storedOptions[option.name] = valid(storedValue) ? storedValue : option.default;
      } else {
        formOptions[option.name] = form.options?.[option.name] === true;
        storedOptions[option.name] = stored.options?.[option.name] === true;
      }
    }
    changes.options = JSON.stringify(formOptions) !== JSON.stringify(storedOptions);
    return changes;
  },
  providerMergeFieldChanges() {
    const stored = this.providerOriginalId === null
      ? undefined
      : this.providers.find(provider => provider.id === this.providerOriginalId);
    const saved = normalizeMergeSettings(stored?.merge);
    const form = normalizeMergeSettings(this.providerForm.merge);
    return {
      adjacent: stored !== undefined && form.adjacent !== saved.adjacent,
      system: stored !== undefined && form.system !== saved.system
    };
  },
  providerHasChanges() {
    if (this.providerOriginalId === null) return true;
    if (this.connectionFormController) return this.connectionFormController.hasChanges() || this.providerParametersInvalid;
    return Object.values(this.providerFieldChanges).some(Boolean);
  },
  activeProviderBackend() {
    const provider = this.currentTokenProvider();
    return this.backends.find(backend => backend.id === (provider?.type || 'generic')) || null;
  },
  activeProviderIsText() {
    return this.activeProviderBackend?.kind === 'text';
  },
  activeProviderToolSupport() {
    const backend = this.activeProviderBackend;
    if (!backend) return { supported: true, reason: '' };
    const supported = typeof backend.supportsTools === 'boolean'
      ? backend.supportsTools
      : backend.kind !== 'text';
    if (supported) return { supported: true, reason: '' };
    const reason = typeof backend.toolsUnsupportedReason === 'string' && backend.toolsUnsupportedReason.trim()
      ? backend.toolsUnsupportedReason.trim()
      : (backend.kind === 'text'
        ? 'Function tools are not implemented for text completion.'
        : 'This backend does not currently support function tools.');
    return { supported: false, reason };
  },
  activeProviderSupportsTools() {
    return this.activeProviderToolSupport.supported;
  },
  activeProviderPrefillSupport() {
    const backend = this.activeProviderBackend;
    return Object.freeze({
      reasoning: backend?.supportsReasoningPrefill === true,
      reasoning_text: backend?.supportsReasoningTextPrefill === true
    });
  },
  activeProviderMerge() {
    return normalizeMergeSettings(this.currentTokenProvider()?.merge);
  },
};

export const providersWatch = {
  activeProviderId() {
    this.scheduleCharacterTokenCounts(0);
  },
  activeProviderIsText(value) {
    if (!value && this.activeTab === 'templates') this.activeTab = 'chat';
  },
  providers() {
    this.scheduleCharacterTokenCounts(0);
  },
  providerRoutes() {
    this.scheduleCharacterTokenCounts(0);
  },
  backends() {
    this.scheduleCharacterTokenCounts(0);
    this.refreshConnectionControllers();
  },
};
