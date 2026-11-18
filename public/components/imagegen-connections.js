import { computed, onMounted, reactive } from 'vue';
import { api as httpApi } from '../http.js';
import { refreshImagegenStatus } from '../extension-core/imagegen-status.js';
import { ImagegenField } from './imagegen-profiles.js';

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function hasOwn(object, key) {
  return Boolean(object) && Object.prototype.hasOwnProperty.call(object, key);
}

function defaultFor(field) {
  if (field.default !== undefined) return clone(field.default);
  if (field.type === 'boolean') return false;
  if (field.type === 'number' || field.type === 'integer') return null;
  if (field.type === 'enum') return field.options?.[0]?.value ?? '';
  return '';
}

function fieldDefaults(fields) {
  const values = {};
  for (const field of fields) values[field.name] = defaultFor(field);
  return values;
}

export default {
  name: 'ImagegenConnections',
  components: {
    ImagegenField
  },
  setup() {
    const state = reactive({
      providers: [],
      connections: [],
      selectedName: '',
      originalName: '',
      draftName: '',
      draft: null,
      configuredSecrets: {},
      clearedSecrets: {},
      loading: true,
      saving: false,
      deleting: false,
      error: '',
      message: ''
    });

    const providerMap = computed(() => new Map(state.providers.map(provider => [provider.id, provider])));
    const currentProvider = computed(() => (
      state.draft ? providerMap.value.get(state.draft.provider) || null : null
    ));
    const configFields = computed(() => currentProvider.value?.configFields || []);

    function draftFor(provider, source) {
      const config = fieldDefaults(provider.configFields);
      if (source) {
        for (const field of provider.configFields) {
          if (hasOwn(source.config, field.name)) config[field.name] = clone(source.config[field.name]);
          if (field.secret) config[field.name] = '';
        }
      }
      return {
        provider: provider.id,
        config
      };
    }

    function uniqueName(base) {
      const names = new Set(state.connections.map(connection => connection.name.toLowerCase()));
      if (!names.has(base.toLowerCase())) return base;
      let index = 2;
      while (names.has(`${base} ${index}`.toLowerCase())) index += 1;
      return `${base} ${index}`;
    }

    function selectConnection(name) {
      const connection = state.connections.find(item => item.name === name);
      if (!connection) return;
      const provider = providerMap.value.get(connection.provider);
      if (!provider) {
        state.error = 'The provider for this connection is not available.';
        return;
      }
      state.originalName = name;
      state.selectedName = name;
      state.draftName = name;
      state.draft = draftFor(provider, connection);
      state.configuredSecrets = Object.fromEntries((connection.secrets || []).map(key => [key, true]));
      state.clearedSecrets = {};
      state.error = '';
      state.message = '';
    }

    function newConnection() {
      const provider = state.providers[0];
      if (!provider) return;
      state.originalName = '';
      state.selectedName = '';
      state.draftName = uniqueName('New connection');
      state.draft = draftFor(provider, null);
      state.configuredSecrets = {};
      state.clearedSecrets = {};
      state.error = '';
      state.message = '';
    }

    function onSelect(event) {
      const name = event.target.value;
      if (!name) {
        newConnection();
        return;
      }
      selectConnection(name);
    }

    function changeProvider(event) {
      const provider = providerMap.value.get(event.target.value);
      if (!provider || !state.draft) return;
      state.draft.provider = provider.id;
      state.draft.config = fieldDefaults(provider.configFields);
      state.configuredSecrets = {};
      state.clearedSecrets = {};
      state.error = '';
      state.message = '';
    }

    function secretPlaceholder(field) {
      if (field.secret && state.configuredSecrets[field.name] && !state.clearedSecrets[field.name]) {
        return 'Configured, leave blank to keep';
      }
      return '';
    }

    function clearSecret(field) {
      state.draft.config[field.name] = '';
      state.configuredSecrets[field.name] = false;
      state.clearedSecrets[field.name] = true;
    }

    function configPayload() {
      const config = {};
      for (const field of configFields.value) {
        const value = state.draft.config[field.name];
        if (field.secret) {
          if (state.clearedSecrets[field.name]) config[field.name] = null;
          else if (typeof value === 'string' && value) config[field.name] = value;
          continue;
        }
        config[field.name] = value;
      }
      return config;
    }

    async function loadProviders() {
      const data = await httpApi.imagegenProviders();
      state.providers = Array.isArray(data?.providers) ? data.providers : [];
    }

    async function loadConnections() {
      const data = await httpApi.imagegenConnections();
      state.connections = Array.isArray(data?.connections) ? data.connections : [];
    }

    async function load() {
      state.loading = true;
      state.error = '';
      try {
        await Promise.all([loadProviders(), loadConnections()]);
        refreshImagegenStatus().catch(() => {});
        if (state.connections.length > 0) selectConnection(state.connections[0].name);
        else if (state.providers.length > 0) newConnection();
      } catch (error) {
        state.error = error.message;
      } finally {
        state.loading = false;
      }
    }

    async function save() {
      if (state.saving || !state.draft) return;
      const name = state.draftName.trim();
      if (!name) {
        state.error = 'Connection name is required';
        return;
      }
      state.saving = true;
      state.error = '';
      state.message = '';
      try {
        const payload = {
          name,
          provider: state.draft.provider,
          config: configPayload()
        };
        const data = state.originalName
          ? await httpApi.updateImagegenConnection(state.originalName, payload)
          : await httpApi.createImagegenConnection(payload);
        await loadConnections();
        refreshImagegenStatus().catch(() => {});
        if (data?.connection?.name) selectConnection(data.connection.name);
        state.message = 'Connection saved.';
      } catch (error) {
        state.error = error.message;
      } finally {
        state.saving = false;
      }
    }

    async function remove() {
      if (!state.originalName || state.deleting) return;
      if (!window.confirm(`Delete connection "${state.originalName}"?`)) return;
      state.deleting = true;
      state.error = '';
      state.message = '';
      try {
        await httpApi.deleteImagegenConnection(state.originalName);
        await loadConnections();
        refreshImagegenStatus().catch(() => {});
        if (state.connections.length > 0) selectConnection(state.connections[0].name);
        else newConnection();
        state.message = 'Connection deleted.';
      } catch (error) {
        state.error = error.message;
      } finally {
        state.deleting = false;
      }
    }

    onMounted(load);

    return {
      state,
      configFields,
      onSelect,
      newConnection,
      changeProvider,
      secretPlaceholder,
      clearSecret,
      save,
      remove
    };
  },
  template: `
    <div class="imagegen-profiles">
      <p v-if="state.loading" class="muted">Loading image generation connections...</p>
      <p v-else-if="!state.providers.length" class="muted">No image generation provider extensions are enabled. Enable one in the Extensions tab first.</p>
      <template v-else>
        <div class="imagegen-profile-toolbar">
          <select :value="state.selectedName" aria-label="Image generation connection" @change="onSelect">
            <option value="">New connection</option>
            <option v-for="connection in state.connections" :key="connection.name" :value="connection.name">{{ connection.name }}</option>
          </select>
          <button type="button" class="secondary-button" @click="newConnection">New</button>
        </div>
        <p v-if="state.error" class="error">{{ state.error }}</p>
        <p v-if="state.message" class="muted">{{ state.message }}</p>
        <template v-if="state.draft">
          <div class="imagegen-profile-row">
            <label class="imagegen-field">
              <span class="settings-field-head"><span>Connection name</span></span>
              <input v-model="state.draftName" type="text" maxlength="64" aria-label="Connection name">
            </label>
            <label class="imagegen-field">
              <span class="settings-field-head"><span>Provider</span></span>
              <select :value="state.draft.provider" aria-label="Provider" @change="changeProvider">
                <option v-for="provider in state.providers" :key="provider.id" :value="provider.id">{{ provider.name }}</option>
              </select>
            </label>
          </div>

          <template v-if="configFields.length">
            <h3 class="imagegen-section-title">Connection</h3>
            <div class="imagegen-grid">
              <imagegen-field
                v-for="field in configFields"
                :key="field.name"
                v-model="state.draft.config[field.name]"
                :field="field"
                :secret-configured="Boolean(state.configuredSecrets[field.name])"
                :secret-cleared="Boolean(state.clearedSecrets[field.name])"
                :secret-hint="secretPlaceholder(field)"
                @clear="clearSecret(field)"
              ></imagegen-field>
            </div>
          </template>

          <div class="imagegen-actions">
            <button type="button" class="secondary-button" :disabled="state.saving || state.deleting" @click="save">{{ state.saving ? 'Saving...' : 'Save connection' }}</button>
            <button v-if="state.originalName" type="button" class="danger" :disabled="state.saving || state.deleting" @click="remove">{{ state.deleting ? 'Deleting...' : 'Delete' }}</button>
          </div>
        </template>
      </template>
    </div>
  `
};
