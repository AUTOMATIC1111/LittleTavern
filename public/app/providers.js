import { api as httpApi } from '../http.js';
import { emptyProviderForm, providerParamsChanged as paramsChanged } from '../forms.js';
import { normalizeMergeSettings } from '../merge-settings.js';
import { providerModelSourceKey as modelSourceKey } from '../provider-model-source.js';
import { formatExtraParameters, parameterEditorToValue, parameterValueToEditor, parseExtraParameters } from '../request-parameters.js';
import { TIMEOUT_DEFAULT_SECONDS, timeoutMsFromField, timeoutSecondsFromMs } from '../provider-timeout.js';

export const providersMethods = {
  providerParamsChanged(raw, stored) {
    return paramsChanged(raw, stored);
  },
  async ensureBackendInfo() {
    const tasks = [];
    if (!this.backendsLoaded) tasks.push(this.loadBackends().catch(() => {}));
    if (!this.providersLoaded) tasks.push(this.loadProviders().catch(() => {}));
    await Promise.all(tasks);
  },
  async loadBackends() {
    try {
      const data = await httpApi.backends();
      this.backends = data.backends;
    } finally {
      this.backendsLoaded = true;
    }
  },
  async loadProviders() {
    try {
      const data = await httpApi.providers();
      this.flushQuickDraftsBeforeProviderChange(data.providers, data.defaultProvider);
      this.providers = data.providers;
      this.providerRoutes = data.routing && typeof data.routing === 'object' ? data.routing : {};
      this.activeProviderId = data.defaultProvider;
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
    if (this.visionSupportLoaded || this.visionSupportLoading) return this.visionSupported;
    this.visionSupportLoading = true;
    try {
      const data = await httpApi.visionSupport('chat');
      this.visionSupported = data?.vision === true;
    } catch {
      this.visionSupported = false;
    } finally {
      this.visionSupportLoading = false;
      this.visionSupportLoaded = true;
    }
    return this.visionSupported;
  },
  resetVisionSupport() {
    this.visionSupported = false;
    this.visionSupportLoaded = false;
    this.visionSupportLoading = false;
    if (this.persistedImages instanceof Map && this.persistedImages.size > 0) this.ensureVisionSupport();
  },
  startNewProvider() {
    this.providerOriginalId = null;
    this.providerForm = emptyProviderForm();
    this.providerApiKeyDirty = false;
    this.providerApiKeyCommitted = false;
    this.providerApiKeyLastCommitted = '';
    this.providerApiKeyFocused = false;
    this.providerApiKeyVersion = 0;
    this.parameterDialogOpen = false;
    this.providerTesting = false;
    this.providerTestResult = null;
    this.providerTestError = '';
    this.providerError = '';
  },
  editProvider(provider) {
    const backend = this.backends.find(item => item.id === (provider.type || 'generic'));
    const defaults = {};
    for (const option of backend?.connectionOptions || []) defaults[option.name] = option.default;
    this.providerOriginalId = provider.id;
    this.providerForm = {
      id: provider.id,
      type: provider.type || 'generic',
      baseUrl: provider.baseUrl,
      apiKey: '',
      defaultModel: provider.defaultModel,
      defaultParams: JSON.stringify(provider.defaultParams || {}, null, 2),
      options: { ...defaults, ...(provider.options || {}) },
      merge: normalizeMergeSettings(provider.merge),
      template: provider.template || 'alpaca',
      timeoutSeconds: timeoutSecondsFromMs(provider.timeoutMs),
      clearApiKey: false
    };
    this.providerApiKeyDirty = false;
    this.providerApiKeyCommitted = false;
    this.providerApiKeyLastCommitted = '';
    this.providerApiKeyFocused = false;
    this.providerApiKeyVersion = 0;
    this.parameterDialogOpen = false;
    this.providerTesting = false;
    this.providerTestResult = null;
    this.providerTestError = '';
    this.providerError = '';
  },
  selectProviderConnection(provider) {
    this.editProvider(provider);
    if (provider.id !== this.activeProviderId) return this.activateProvider();
  },
  onProviderApiKeyInput(event) {
    if (!this.providerApiKeyFocused) {
      event.target.value = this.providerForm.apiKey;
      return;
    }
    this.providerForm.apiKey = event.target.value;
    this.providerApiKeyDirty = true;
  },
  onProviderApiKeyBlur() {
    this.providerApiKeyFocused = false;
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
    this.parameterDialogOpen = false;
    this.providerTestResult = null;
    this.providerTestError = '';
    this.providerForm.options = {};
    if (!backend) return;
    if (backend.kind === 'text') {
      if (!this.providerForm.template) this.providerForm.template = 'alpaca';
      this.ensureInstructTemplates();
    }
    if (!this.providerForm.baseUrl.trim() && backend.defaultBaseUrl) {
      this.providerForm.baseUrl = backend.defaultBaseUrl;
    }
  },
  parameterValueToEditor,
  parameterEditorToValue,
  openParameterDialog() {
    this.parameterDialogError = '';
    this.providerError = '';
    let parsed;
    try {
      parsed = JSON.parse(this.providerForm.defaultParams || '{}');
    } catch {
      this.providerError = 'Request parameters must be valid JSON before using the editor.';
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.providerError = 'Request parameters must be a JSON object before using the editor.';
      return;
    }

    const fields = this.providerParameterFields;
    const names = new Set(fields.map(field => field.name));
    const values = {};
    for (const field of fields) {
      values[field.name] = Object.prototype.hasOwnProperty.call(parsed, field.name)
        ? this.parameterValueToEditor(field, parsed[field.name])
        : '';
    }
    const extra = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!names.has(key)) extra[key] = value;
    }

    this.parameterDialogValues = values;
    this.parameterDialogExtra = formatExtraParameters(extra);
    this.parameterDialogOpen = true;
  },
  closeParameterDialog() {
    this.parameterDialogOpen = false;
    this.parameterDialogError = '';
  },
  saveParameterDialog() {
    this.parameterDialogError = '';
    const fields = this.providerParameterFields;

    const knownValues = {};
    for (const field of fields) {
      try {
        const converted = this.parameterEditorToValue(field, this.parameterDialogValues[field.name]);
        if (converted.set) knownValues[field.name] = converted.value;
      } catch (error) {
        this.parameterDialogError = error.message;
        return;
      }
    }

    const parsedExtra = parseExtraParameters(this.parameterDialogExtra);
    if (!parsedExtra.ok) {
      this.parameterDialogError = parsedExtra.error;
      return;
    }
    const extraValues = { ...parsedExtra.value };
    for (const field of fields) delete extraValues[field.name];

    const result = {};
    for (const field of fields) {
      if (Object.prototype.hasOwnProperty.call(knownValues, field.name)) {
        result[field.name] = knownValues[field.name];
      }
    }
    for (const [key, value] of Object.entries(extraValues)) {
      result[key] = value;
    }

    this.providerForm.defaultParams = JSON.stringify(result, null, 2);
    this.parameterDialogOpen = false;
  },
  buildProviderPayload() {
    const id = this.providerForm.id.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) {
      throw new Error('Connection id must use lowercase letters, numbers, and hyphens.');
    }
    if (!this.providerOriginalId && this.providers.some(provider => provider.id === id)) {
      throw new Error('A connection with that id already exists.');
    }
    if (!this.providerForm.baseUrl.trim()) {
      throw new Error('Base URL is required.');
    }
    let defaultParams;
    try {
      defaultParams = JSON.parse(this.providerForm.defaultParams || '{}');
    } catch {
      throw new Error('Request parameters must be valid JSON.');
    }
    if (!defaultParams || typeof defaultParams !== 'object' || Array.isArray(defaultParams)) {
      throw new Error('Request parameters must be a JSON object.');
    }
    const timeout = timeoutMsFromField(this.providerForm.timeoutSeconds);
    if (!timeout.ok) throw new Error(timeout.error);
    const payload = {
      type: this.providerForm.type,
      baseUrl: this.providerForm.baseUrl.trim(),
      defaultModel: this.providerForm.defaultModel.trim(),
      defaultParams,
      merge: normalizeMergeSettings(this.providerForm.merge),
      timeoutMs: timeout.value
    };
    if (this.selectedBackend?.kind === 'text') payload.template = this.providerForm.template || 'alpaca';
    const options = {};
    for (const option of this.providerConnectionOptions) {
      options[option.name] = this.providerForm.options?.[option.name] === true;
    }
    if (this.providerConnectionOptions.length > 0) payload.options = options;
    const apiKey = this.providerForm.apiKey.trim();
    if (apiKey) payload.apiKey = apiKey;
    else if (this.providerForm.clearApiKey) payload.clearApiKey = true;
    return { id, payload };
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
    let built;
    try {
      built = this.buildProviderPayload();
    } catch (error) {
      this.providerError = error.message;
      return;
    }
    this.providerSaving = true;
    try {
      const data = await httpApi.saveProvider(built.id, built.payload);
      await this.loadProviders();
      this.resetVisionSupport();
      const saved = this.providers.find(provider => provider.id === data.provider.id);
      if (saved) this.editProvider(saved);
    } catch (error) {
      this.showError(error.message, 'Connection not saved');
    } finally {
      this.providerSaving = false;
    }
  },
  revertProviderChanges() {
    const stored = this.providers.find(provider => provider.id === this.providerOriginalId);
    if (!stored) return;
    this.editProvider(stored);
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
    if (this.quickActiveProvider?.id === id) this.clearQuickDrafts();
    this.discardQuickProviderPatches(id);
    this.providerSaving = true;
    this.providerError = '';
    try {
      const data = await httpApi.deleteProvider(id);
      this.flushQuickDraftsBeforeProviderChange(data.providers, data.defaultProvider);
      this.providers = data.providers;
      this.providerRoutes = data.routing && typeof data.routing === 'object' ? data.routing : {};
      this.activeProviderId = data.defaultProvider;
      this.resetVisionSupport();
      if (this.providers.length > 0) {
        const next = this.providers.find(provider => provider.id === this.activeProviderId) || this.providers[0];
        this.editProvider(next);
      } else {
        this.startNewProvider();
      }
    } catch (error) {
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
        this.startNewProvider();
      }
    } catch (error) {
      this.showError(error.message, 'Connections unavailable');
    }
  },
};

export const providersComputed = {
  selectedProviderHasKey() {
    return this.providers.some(provider => provider.id === this.providerOriginalId && provider.hasApiKey);
  },
  selectedProviderRequiresKey() {
    return Boolean(this.selectedBackend && this.selectedBackend.requiresApiKey);
  },
  selectedBackendApiKeyPlaceholder() {
    if (this.selectedProviderHasKey) return 'Stored. Leave blank to keep it.';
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
  parameterDialogExtraInvalid() {
    return !parseExtraParameters(this.parameterDialogExtra).ok;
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
    changes.defaultParams = this.providerParamsChanged(form.defaultParams, stored.defaultParams);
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
      formOptions[option.name] = form.options?.[option.name] === true;
      storedOptions[option.name] = stored.options?.[option.name] === true;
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
  activeProviderMerge() {
    if (this.activeProviderIsText) return { adjacent: 'keep', system: 'keep' };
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
  },
};
