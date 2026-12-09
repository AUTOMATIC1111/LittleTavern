import { computed, onBeforeUnmount, onMounted, reactive, shallowRef } from 'vue';
import { api as httpApi } from '../http.js';
import { refreshImagegenStatus } from '../extension-core/imagegen-status.js';
import { registerSettingsDraft, valueAtPath, valuesEqual } from '../settings-definition.js';
import { clone, defaultFor, fieldDefaults, hasOwn, loadConnections, loadProviders, uniqueName as sharedUniqueName } from './imagegen-helpers.js';
import SliderInput from './slider-input.js';

export const ImagegenField = {
  name: 'ImagegenField',
  components: {
    SliderInput
  },
  props: {
    field: {
      type: Object,
      required: true
    },
    modelValue: {
      default: ''
    },
    secretConfigured: {
      type: Boolean,
      default: false
    },
    secretCleared: {
      type: Boolean,
      default: false
    },
    secretHint: {
      type: String,
      default: ''
    },
    changed: {
      type: Boolean,
      default: false
    }
  },
  emits: ['update:modelValue', 'clear'],
  computed: {
    value: {
      get() {
        return this.modelValue;
      },
      set(value) {
        this.$emit('update:modelValue', value);
      }
    },
    inputType() {
      if (this.field.type === 'password') return 'password';
      if (this.field.type === 'url') return 'url';
      return 'text';
    },
    showSecretClear() {
      return Boolean(this.field.secret) && this.secretConfigured && !this.secretCleared;
    },
    usesSlider() {
      if (this.field.type !== 'number' && this.field.type !== 'integer') return false;
      if (this.field.nullable) return false;
      return Number.isFinite(this.field.min) && Number.isFinite(this.field.max);
    }
  },
  methods: {
    chooseOption(event) {
      const value = event.target.value;
      const option = (this.field.options || []).find(item => String(item.value) === value);
      this.$emit('update:modelValue', option ? option.value : value);
    },
    onTextInput(event) {
      if (document.activeElement !== event.target) {
        event.target.value = this.modelValue ?? '';
        return;
      }
      this.$emit('update:modelValue', event.target.value);
    }
  },
  template: `
    <div class="ui-card imagegen-field" :class="{ 'changed-field': changed }">
      <div class="settings-field-head">
        <span>{{ field.label }}</span>
        <span v-if="showSecretClear" class="muted">Configured</span>
      </div>
      <textarea
        v-if="field.type === 'textarea'"
        v-model="value"
        rows="3"
        :placeholder="field.placeholder || ''"
        :aria-label="field.label"
      ></textarea>
      <label v-else-if="field.type === 'boolean'" class="imagegen-checkbox">
        <input type="checkbox" :checked="modelValue === true" :aria-label="field.label" @change="$emit('update:modelValue', $event.target.checked)">
        <span>Enabled</span>
      </label>
      <select
        v-else-if="field.type === 'enum'"
        :value="modelValue"
        :aria-label="field.label"
        @change="chooseOption"
      >
        <option v-for="option in field.options" :key="String(option.value)" :value="String(option.value)">{{ option.label }}</option>
      </select>
      <slider-input
        v-else-if="usesSlider"
        v-model="value"
        :min="field.min"
        :max="field.max"
        :step="field.step ?? (field.type === 'integer' ? 1 : 'any')"
        :unit="field.unit || ''"
        :unit-title="field.unitTitle || ''"
        :input-label="field.label"
      ></slider-input>
      <input
        v-else-if="field.type === 'number' || field.type === 'integer'"
        v-model.number="value"
        type="number"
        :min="field.min"
        :max="field.max"
        :step="field.step ?? (field.type === 'integer' ? 1 : 'any')"
        :placeholder="field.placeholder || (field.nullable ? 'Random' : '')"
        :aria-label="field.label"
      >
      <div v-else-if="field.type === 'password'" class="secret-field">
        <input
          :value="modelValue"
          :type="inputType"
          autocomplete="new-password"
          data-lpignore="true"
          data-1p-ignore
          data-bwignore
          data-form-type="other"
          :placeholder="secretHint || field.placeholder || ''"
          :aria-label="field.label"
          @input="onTextInput"
        >
        <icon-button v-if="showSecretClear" icon="icon-delete" :label="'Clear ' + field.label" class="secret-clear" @click="$emit('clear')"></icon-button>
      </div>
      <input
        v-else
        :value="modelValue"
        :type="inputType"
        autocomplete="off"
        data-lpignore="true"
        data-1p-ignore
        data-bwignore
        data-form-type="other"
        :placeholder="field.placeholder || ''"
        :aria-label="field.label"
        @input="onTextInput"
      >
      <small v-if="field.description">{{ field.description }}</small>
    </div>
  `
};

export default {
  name: 'ImagegenProfiles',
  components: {
    ImagegenField
  },
  setup() {
    const state = reactive({
      providers: [],
      connections: [],
      profiles: [],
      selectedName: '',
      originalName: '',
      draftName: '',
      draft: null,
      loading: true,
      saving: false,
      deleting: false,
      error: ''
    });

    const providerMap = computed(() => new Map(state.providers.map(provider => [provider.id, provider])));
    const connectionMap = computed(() => new Map(state.connections.map(connection => [connection.name, connection])));
    const availableConnections = computed(() => state.connections.filter(connection => connection.available !== false));
    const currentConnection = computed(() => (
      state.draft ? connectionMap.value.get(state.draft.connection) || null : null
    ));
    const currentProvider = computed(() => {
      if (!currentConnection.value) return null;
      return providerMap.value.get(currentConnection.value.provider) || null;
    });
    const parameterGroups = computed(() => {
      const groups = [];
      const byName = new Map();
      for (const field of currentProvider.value?.parameters || []) {
        const name = field.group || 'Parameters';
        if (!byName.has(name)) {
          const group = { name, fields: [] };
          byName.set(name, group);
          groups.push(group);
        }
        byName.get(name).fields.push(field);
      }
      return groups;
    });
    const hasResolution = computed(() => Boolean(currentProvider.value?.resolution));

    function draftFor(connection, source) {
      const provider = providerMap.value.get(connection.provider);
      const params = fieldDefaults(provider?.parameters || []);
      if (source) {
        for (const field of provider?.parameters || []) {
          if (hasOwn(source.params, field.name)) params[field.name] = clone(source.params[field.name]);
        }
      }
      return {
        connection: connection.name,
        promptPrefix: source && typeof source.promptPrefix === 'string' ? source.promptPrefix : '',
        promptSuffix: source && typeof source.promptSuffix === 'string' ? source.promptSuffix : '',
        lockAspectRatio: source?.lockAspectRatio === true,
        params
      };
    }

    function uniqueName(base) {
      return sharedUniqueName(base, state.profiles.map(profile => profile.name));
    }

    function snapshot() {
      return { draftName: state.draftName, draft: state.draft };
    }

    const baseline = shallowRef(clone(snapshot()));

    function resetBaseline() {
      baseline.value = clone(snapshot());
    }

    const editor = registerSettingsDraft({
      id: 'imagegen-profiles',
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
      }
    });

    onBeforeUnmount(() => editor.dispose());

    function selectProfile(name) {
      const profile = state.profiles.find(item => item.name === name);
      if (!profile) return;
      const connection = connectionMap.value.get(profile.connection);
      if (!connection || connection.available === false || !providerMap.value.get(connection.provider)) {
        state.error = 'The connection for this profile is not available.';
        return;
      }
      state.originalName = name;
      state.selectedName = name;
      state.draftName = name;
      state.draft = draftFor(connection, profile);
      state.error = '';
      resetBaseline();
    }

    function startNewProfile() {
      const connection = availableConnections.value[0];
      if (!connection) return;
      state.originalName = '';
      state.selectedName = '';
      state.draftName = uniqueName('New profile');
      state.draft = draftFor(connection, null);
      state.error = '';
      resetBaseline();
    }

    function canDiscardChanges() {
      return !editor.hasChanges() || window.confirm('Discard unsaved changes?');
    }

    function newProfile() {
      if (!canDiscardChanges()) return;
      startNewProfile();
    }

    function onSelect(event) {
      const name = event.target.value;
      if (!canDiscardChanges()) {
        event.target.value = state.selectedName;
        return;
      }
      if (!name) {
        startNewProfile();
        return;
      }
      selectProfile(name);
    }

    function changeConnection(event) {
      if (!canDiscardChanges()) {
        event.target.value = state.draft?.connection || '';
        return;
      }
      const connection = connectionMap.value.get(event.target.value);
      if (!connection || !state.draft) return;
      state.draft = draftFor(connection, null);
      state.error = '';
    }

    function paramsPayload() {
      const params = {};
      for (const field of currentProvider.value?.parameters || []) {
        let value = state.draft.params[field.name];
        if (field.type === 'number' || field.type === 'integer') {
          if (value === '' || value === null || value === undefined) {
            value = field.nullable ? null : defaultFor(field);
          } else {
            value = Number(value);
          }
        } else if (field.type === 'boolean') {
          value = value === true;
        } else if (field.type === 'enum') {
          const option = (field.options || []).find(item => (
            Object.is(item.value, value) || String(item.value) === String(value)
          ));
          value = option ? option.value : defaultFor(field);
        } else {
          value = String(value ?? '');
        }
        params[field.name] = value;
      }
      return params;
    }

    async function loadProfiles() {
      const data = await httpApi.imagegenProfiles();
      state.profiles = Array.isArray(data?.profiles) ? data.profiles : [];
    }

    async function load() {
      state.loading = true;
      state.error = '';
      try {
        await Promise.all([loadProviders(state), loadConnections(state), loadProfiles()]);
        refreshImagegenStatus().catch(() => {});
        if (state.profiles.length > 0) selectProfile(state.profiles[0].name);
        else if (availableConnections.value.length > 0) newProfile();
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
        state.error = 'Profile name is required';
        throw new Error('Profile name is required');
      }
      state.saving = true;
      state.error = '';
      try {
        const payload = {
          name,
          connection: state.draft.connection,
          promptPrefix: state.draft.promptPrefix,
          promptSuffix: state.draft.promptSuffix,
          lockAspectRatio: state.draft.lockAspectRatio === true,
          params: paramsPayload()
        };
        const data = state.originalName
          ? await httpApi.updateImagegenProfile(state.originalName, payload)
          : await httpApi.createImagegenProfile(payload);
        await loadProfiles();
        refreshImagegenStatus({ force: true }).catch(() => {});
        if (data?.profile?.name) selectProfile(data.profile.name);
      } catch (error) {
        state.error = error.message;
        throw error;
      } finally {
        state.saving = false;
      }
    }

    async function remove() {
      if (!state.originalName || state.deleting) return;
      if (!window.confirm(`Delete profile "${state.originalName}"?`)) return;
      state.deleting = true;
      state.error = '';
      try {
        await httpApi.deleteImagegenProfile(state.originalName);
        await loadProfiles();
        refreshImagegenStatus({ force: true }).catch(() => {});
        if (state.profiles.length > 0) selectProfile(state.profiles[0].name);
        else newProfile();
      } catch (error) {
        state.error = error.message;
      } finally {
        state.deleting = false;
      }
    }

    onMounted(load);

    return {
      state,
      parameterGroups,
      hasResolution,
      availableConnections,
      onSelect,
      newProfile,
      changeConnection,
      editor,
      remove
    };
  },
  template: `
    <div class="imagegen-profiles">
      <p v-if="state.loading" class="muted">Loading image generation profiles...</p>
      <empty-state v-else-if="!state.providers.length" icon="icon-tab-extensions">No image generation provider extensions are enabled.<template #hint>Enable one in the Extensions tab first.</template></empty-state>
      <empty-state v-else-if="!state.connections.length" icon="icon-tab-connections">No image generation connections.<template #hint>Create one in Settings > Image generation > Connections first.</template></empty-state>
      <template v-else>
        <p v-if="state.error" class="error">{{ state.error }}</p>
        <div class="imagegen-panel">
          <div class="ui-card imagegen-profile-toolbar">
            <select :value="state.selectedName" aria-label="Image generation profile" @change="onSelect">
              <option value="">New profile</option>
              <option v-for="profile in state.profiles" :key="profile.name" :value="profile.name">{{ profile.name }}</option>
            </select>
            <div class="imagegen-toolbar-actions">
              <icon-button class="is-bordered is-lg" icon="icon-new-profile" label="New profile" :disabled="state.saving || state.deleting" @click="newProfile"></icon-button>
              <icon-button v-if="state.originalName" class="is-bordered is-lg is-danger" icon="icon-delete" label="Delete profile" :disabled="state.saving || state.deleting" @click="remove"></icon-button>
            </div>
          </div>
          <template v-if="state.draft">
            <label class="ui-card imagegen-field" :class="{ 'changed-field': editor.changed('draftName') }">
              <span class="settings-field-head"><span>Profile name</span></span>
              <input v-model="state.draftName" type="text" maxlength="64" aria-label="Profile name">
            </label>
            <label class="ui-card imagegen-field" :class="{ 'changed-field': editor.changed('draft.connection') }">
              <span class="settings-field-head"><span>Connection</span></span>
              <select :value="state.draft.connection" aria-label="Connection" @change="changeConnection">
                <option v-for="connection in availableConnections" :key="connection.name" :value="connection.name">{{ connection.name }}</option>
              </select>
            </label>

            <h3 class="section-heading imagegen-section-title">Prompt</h3>
            <label class="ui-card imagegen-field" :class="{ 'changed-field': editor.changed('draft.promptPrefix') }">
              <span class="settings-field-head"><span>Prompt prefix</span></span>
              <textarea v-model="state.draft.promptPrefix" rows="3" placeholder="Text prepended to every prompt" aria-label="Prompt prefix"></textarea>
              <small>Added before the generated image prompt.</small>
            </label>
            <label class="ui-card imagegen-field" :class="{ 'changed-field': editor.changed('draft.promptSuffix') }">
              <span class="settings-field-head"><span>Prompt suffix</span></span>
              <textarea v-model="state.draft.promptSuffix" rows="3" placeholder="Text appended to every prompt" aria-label="Prompt suffix"></textarea>
              <small>Added after the generated image prompt.</small>
            </label>

            <template v-for="group in parameterGroups" :key="group.name">
              <h3 class="section-heading imagegen-section-title">{{ group.name }}</h3>
              <imagegen-field
                v-for="field in group.fields"
                :key="field.name"
                v-model="state.draft.params[field.name]"
                :field="field"
                :changed="editor.changed(['draft', 'params', field.name])"
              ></imagegen-field>
            </template>

            <template v-if="hasResolution">
              <h3 class="section-heading imagegen-section-title">Resolution</h3>
              <label class="option-card settings-option" :class="{ 'changed-field': editor.changed('draft.lockAspectRatio') }">
                <input type="checkbox" v-model="state.draft.lockAspectRatio" aria-label="Lock aspect ratio">
                <span class="settings-option-text">
                  <span class="settings-option-title">Lock aspect ratio</span>
                  <span class="settings-option-description">Ignore aspect ratio overrides from the IMG tab and extensions. Every generation uses the width and height above.</span>
                </span>
              </label>
            </template>
          </template>
        </div>
      </template>
    </div>
  `
};
