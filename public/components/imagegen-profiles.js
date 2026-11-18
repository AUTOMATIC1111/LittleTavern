import { computed, onMounted, reactive } from 'vue';
import { api as httpApi } from '../http.js';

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

const ImagegenField = {
  name: 'ImagegenField',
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
    }
  },
  methods: {
    chooseOption(event) {
      const value = event.target.value;
      const option = (this.field.options || []).find(item => String(item.value) === value);
      this.$emit('update:modelValue', option ? option.value : value);
    }
  },
  template: `
    <div class="imagegen-field">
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
      <input
        v-else
        v-model="value"
        :type="inputType"
        :placeholder="secretHint || field.placeholder || ''"
        :aria-label="field.label"
      >
      <button v-if="showSecretClear" type="button" class="imagegen-clear-secret" @click="$emit('clear')">Clear</button>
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
      profiles: [],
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

    function draftFor(provider, source) {
      const config = fieldDefaults(provider.configFields);
      const params = fieldDefaults(provider.parameters);
      if (source) {
        for (const field of provider.configFields) {
          if (hasOwn(source.config, field.name)) config[field.name] = clone(source.config[field.name]);
          if (field.secret) config[field.name] = '';
        }
        for (const field of provider.parameters) {
          if (hasOwn(source.params, field.name)) params[field.name] = clone(source.params[field.name]);
        }
      }
      return {
        provider: provider.id,
        config,
        params
      };
    }

    function uniqueName(base) {
      const names = new Set(state.profiles.map(profile => profile.name.toLowerCase()));
      if (!names.has(base.toLowerCase())) return base;
      let index = 2;
      while (names.has(`${base} ${index}`.toLowerCase())) index += 1;
      return `${base} ${index}`;
    }

    function selectProfile(name) {
      const profile = state.profiles.find(item => item.name === name);
      if (!profile) return;
      const provider = providerMap.value.get(profile.provider);
      if (!provider) {
        state.error = 'The provider for this profile is not available.';
        return;
      }
      state.originalName = name;
      state.selectedName = name;
      state.draftName = name;
      state.draft = draftFor(provider, profile);
      state.configuredSecrets = Object.fromEntries((profile.secrets || []).map(key => [key, true]));
      state.clearedSecrets = {};
      state.error = '';
      state.message = '';
    }

    function newProfile() {
      const provider = state.providers[0];
      if (!provider) return;
      state.originalName = '';
      state.selectedName = '';
      state.draftName = uniqueName('New profile');
      state.draft = draftFor(provider, null);
      state.configuredSecrets = {};
      state.clearedSecrets = {};
      state.error = '';
      state.message = '';
    }

    function onSelect(event) {
      const name = event.target.value;
      if (!name) {
        newProfile();
        return;
      }
      selectProfile(name);
    }

    function changeProvider(event) {
      const provider = providerMap.value.get(event.target.value);
      if (!provider || !state.draft) return;
      state.draft.provider = provider.id;
      state.draft.config = fieldDefaults(provider.configFields);
      state.draft.params = fieldDefaults(provider.parameters);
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

    function paramsPayload() {
      const params = {};
      for (const field of currentProvider.value.parameters) {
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

    async function loadProviders() {
      const data = await httpApi.imagegenProviders();
      state.providers = Array.isArray(data?.providers) ? data.providers : [];
    }

    async function loadProfiles() {
      const data = await httpApi.imagegenProfiles();
      state.profiles = Array.isArray(data?.profiles) ? data.profiles : [];
    }

    async function load() {
      state.loading = true;
      state.error = '';
      try {
        await Promise.all([loadProviders(), loadProfiles()]);
        if (state.profiles.length > 0) {
          selectProfile(state.profiles[0].name);
        } else if (state.providers.length > 0) {
          newProfile();
        }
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
        state.error = 'Profile name is required';
        return;
      }
      state.saving = true;
      state.error = '';
      state.message = '';
      try {
        const payload = {
          name,
          provider: state.draft.provider,
          config: configPayload(),
          params: paramsPayload()
        };
        const data = state.originalName
          ? await httpApi.updateImagegenProfile(state.originalName, payload)
          : await httpApi.createImagegenProfile(payload);
        await loadProfiles();
        if (data?.profile?.name) selectProfile(data.profile.name);
        state.message = 'Profile saved.';
      } catch (error) {
        state.error = error.message;
      } finally {
        state.saving = false;
      }
    }

    async function remove() {
      if (!state.originalName || state.deleting) return;
      if (!window.confirm(`Delete profile "${state.originalName}"?`)) return;
      state.deleting = true;
      state.error = '';
      state.message = '';
      try {
        await httpApi.deleteImagegenProfile(state.originalName);
        await loadProfiles();
        if (state.profiles.length > 0) selectProfile(state.profiles[0].name);
        else newProfile();
        state.message = 'Profile deleted.';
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
      parameterGroups,
      onSelect,
      newProfile,
      changeProvider,
      secretPlaceholder,
      clearSecret,
      save,
      remove
    };
  },
  template: `
    <div class="imagegen-profiles">
      <p v-if="state.loading" class="muted">Loading image generation settings...</p>
      <p v-else-if="!state.providers.length" class="muted">No image generation provider extensions are enabled. Enable one in the Extensions tab first.</p>
      <template v-else>
        <div class="imagegen-profile-toolbar">
          <select :value="state.selectedName" aria-label="Image generation profile" @change="onSelect">
            <option value="">New profile</option>
            <option v-for="profile in state.profiles" :key="profile.name" :value="profile.name">{{ profile.name }}</option>
          </select>
          <button type="button" class="secondary-button" @click="newProfile">New</button>
        </div>
        <p v-if="state.error" class="error">{{ state.error }}</p>
        <p v-if="state.message" class="muted">{{ state.message }}</p>
        <template v-if="state.draft">
          <div class="imagegen-profile-row">
            <label class="imagegen-field">
              <span class="settings-field-head"><span>Profile name</span></span>
              <input v-model="state.draftName" type="text" maxlength="64" aria-label="Profile name">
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

          <template v-for="group in parameterGroups" :key="group.name">
            <h3 class="imagegen-section-title">{{ group.name }}</h3>
            <div class="imagegen-grid">
              <imagegen-field
                v-for="field in group.fields"
                :key="field.name"
                v-model="state.draft.params[field.name]"
                :field="field"
              ></imagegen-field>
            </div>
          </template>

          <div class="imagegen-actions">
            <button type="button" class="secondary-button" :disabled="state.saving || state.deleting" @click="save">{{ state.saving ? 'Saving...' : 'Save profile' }}</button>
            <button v-if="state.originalName" type="button" class="danger" :disabled="state.saving || state.deleting" @click="remove">{{ state.deleting ? 'Deleting...' : 'Delete' }}</button>
          </div>
        </template>
      </template>
    </div>
  `
};
