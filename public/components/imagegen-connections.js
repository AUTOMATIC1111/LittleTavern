import { computed, onBeforeUnmount, onMounted, reactive, shallowRef } from 'vue';
import { api as httpApi } from '../http.js';
import { refreshImagegenStatus } from '../extension-core/imagegen-status.js';
import { registerSettingsDraft, valueAtPath, valuesEqual } from '../settings-definition.js';
import { clone, fieldDefaults, hasOwn, loadConnections, loadProviders, uniqueName as sharedUniqueName } from '../imagegen-helpers.js';
import { ImagegenField } from './imagegen-profiles.js';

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
      error: ''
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
      return sharedUniqueName(base, state.connections.map(connection => connection.name));
    }

    function snapshot() {
      return {
        draftName: state.draftName,
        draft: state.draft,
        clearedSecrets: state.clearedSecrets
      };
    }

    const baseline = shallowRef(clone(snapshot()));

    function resetBaseline() {
      baseline.value = clone(snapshot());
    }

    const editor = registerSettingsDraft({
      id: 'imagegen-connections',
      hasChanges: () => !valuesEqual(snapshot(), baseline.value),
      changed: path => !valuesEqual(valueAtPath(snapshot(), path), valueAtPath(baseline.value, path)),
      reset: resetBaseline,
      async apply() {
        await persist();
        resetBaseline();
      },
      revert() {
        const value = clone(baseline.value);
        state.draftName = value.draftName;
        state.draft = value.draft;
        state.clearedSecrets = value.clearedSecrets;
      }
    });

    onBeforeUnmount(() => editor.dispose());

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
      resetBaseline();
    }

    function startNewConnection() {
      const provider = state.providers[0];
      if (!provider) return;
      state.originalName = '';
      state.selectedName = '';
      state.draftName = uniqueName('New connection');
      state.draft = draftFor(provider, null);
      state.configuredSecrets = {};
      state.clearedSecrets = {};
      state.error = '';
      resetBaseline();
    }

    function canDiscardChanges() {
      return !editor.hasChanges() || window.confirm('Discard unsaved changes?');
    }

    function newConnection() {
      if (!canDiscardChanges()) return;
      startNewConnection();
    }

    function onSelect(event) {
      const name = event.target.value;
      if (!canDiscardChanges()) {
        event.target.value = state.selectedName;
        return;
      }
      if (!name) {
        startNewConnection();
        return;
      }
      selectConnection(name);
    }

    function changeProvider(event) {
      if (!canDiscardChanges()) {
        event.target.value = state.draft?.provider || '';
        return;
      }
      const provider = providerMap.value.get(event.target.value);
      if (!provider || !state.draft) return;
      state.draft.provider = provider.id;
      state.draft.config = fieldDefaults(provider.configFields);
      state.configuredSecrets = {};
      state.clearedSecrets = {};
      state.error = '';
    }

    function secretPlaceholder(field) {
      if (field.secret && state.configuredSecrets[field.name] && !state.clearedSecrets[field.name]) {
        return 'Leave blank to keep';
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

    async function load() {
      state.loading = true;
      state.error = '';
      try {
        await Promise.all([loadProviders(state), loadConnections(state)]);
        refreshImagegenStatus().catch(() => {});
        if (state.connections.length > 0) selectConnection(state.connections[0].name);
        else if (state.providers.length > 0) newConnection();
      } catch (error) {
        state.error = error.message;
      } finally {
        state.loading = false;
      }
    }

    async function persist() {
      if (state.saving || !state.draft) return;
      const name = state.draftName.trim();
      if (!name) {
        state.error = 'Connection name is required';
        throw new Error('Connection name is required');
      }
      state.saving = true;
      state.error = '';
      try {
        const payload = {
          name,
          provider: state.draft.provider,
          config: configPayload()
        };
        const data = state.originalName
          ? await httpApi.updateImagegenConnection(state.originalName, payload)
          : await httpApi.createImagegenConnection(payload);
        await loadConnections(state);
        refreshImagegenStatus({ force: true }).catch(() => {});
        if (data?.connection?.name) selectConnection(data.connection.name);
      } catch (error) {
        state.error = error.message;
        throw error;
      } finally {
        state.saving = false;
      }
    }

    async function remove() {
      if (!state.originalName || state.deleting) return;
      if (!window.confirm(`Delete connection "${state.originalName}"?`)) return;
      state.deleting = true;
      state.error = '';
      try {
        await httpApi.deleteImagegenConnection(state.originalName);
        await loadConnections(state);
        refreshImagegenStatus({ force: true }).catch(() => {});
        if (state.connections.length > 0) selectConnection(state.connections[0].name);
        else newConnection();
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
      editor,
      remove
    };
  },
  template: `
    <div class="imagegen-profiles">
      <p v-if="state.loading" class="muted">Loading image generation connections...</p>
      <empty-state v-else-if="!state.providers.length" icon="icon-tab-extensions">No image generation provider extensions are enabled.<template #hint>Enable one in the Extensions tab first.</template></empty-state>
      <template v-else>
        <p v-if="state.error" class="error">{{ state.error }}</p>
        <div class="imagegen-panel">
          <div class="ui-card imagegen-profile-toolbar">
            <select :value="state.selectedName" aria-label="Image generation connection" @change="onSelect">
              <option value="">New connection</option>
              <option v-for="connection in state.connections" :key="connection.name" :value="connection.name">{{ connection.name }}</option>
            </select>
            <div class="imagegen-toolbar-actions">
              <icon-button class="is-bordered is-lg" icon="icon-new-connection" label="New connection" :disabled="state.saving || state.deleting" @click="newConnection"></icon-button>
              <icon-button v-if="state.originalName" class="is-bordered is-lg is-danger" icon="icon-delete" label="Delete connection" :disabled="state.saving || state.deleting" @click="remove"></icon-button>
            </div>
          </div>
          <template v-if="state.draft">
            <label class="ui-card imagegen-field imagegen-field-connection-name" :class="{ 'changed-field': editor.changed('draftName') }">
              <span class="settings-field-head"><span>Connection name</span></span>
              <input v-model="state.draftName" type="text" maxlength="64" aria-label="Connection name">
            </label>
            <label class="ui-card imagegen-field imagegen-field-provider" :class="{ 'changed-field': editor.changed('draft.provider') }">
              <span class="settings-field-head"><span>Provider</span></span>
              <select :value="state.draft.provider" aria-label="Provider" @change="changeProvider">
                <option v-for="provider in state.providers" :key="provider.id" :value="provider.id">{{ provider.name }}</option>
              </select>
            </label>

            <template v-if="configFields.length">
              <h3 class="section-heading imagegen-section-title">Connection</h3>
              <imagegen-field
                v-for="field in configFields"
                :key="field.name"
                v-model="state.draft.config[field.name]"
                :field="field"
                :secret-configured="Boolean(state.configuredSecrets[field.name])"
                :secret-cleared="Boolean(state.clearedSecrets[field.name])"
                :secret-hint="secretPlaceholder(field)"
                :changed="editor.changed(['draft', 'config', field.name]) || editor.changed(['clearedSecrets', field.name])"
                @clear="clearSecret(field)"
              ></imagegen-field>
            </template>
          </template>
        </div>
      </template>
    </div>
  `
};
