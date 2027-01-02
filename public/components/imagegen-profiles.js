import { getCurrentInstance, onActivated, onBeforeUnmount, onMounted } from 'vue';
import { registerSettingsDraft } from '../settings-definition.js';
import {
  applyImagegenProfile,
  changeImagegenProfileConnection,
  deleteImagegenProfile,
  imagegenProfileAvailableConnections,
  imagegenProfileChanged,
  imagegenProfileEditor as state,
  imagegenProfileHasChanges,
  imagegenProfileHasResolution,
  imagegenProfileParameterGroups,
  imagegenProfilePinId,
  refreshImagegenProfiles,
  revertImagegenProfile,
  startNewImagegenProfile
} from '../imagegen-profile-editor.js';
import QuickPin from './quick-pin.js';
import SecretField from './secret-field.js';
import SliderInput from './slider-input.js';
import { classForLabel } from '../tab-label.js';

export const ImagegenField = {
  name: 'ImagegenField',
  components: {
    QuickPin,
    SecretField,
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
    pinId: {
      type: String,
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
      return this.field.type === 'url' ? 'url' : 'text';
    },
    showSecretClear() {
      return Boolean(this.field.secret) && this.secretConfigured && !this.secretCleared;
    },
    usesSlider() {
      if (this.field.type !== 'number' && this.field.type !== 'integer') return false;
      if (this.field.nullable) return false;
      return Number.isFinite(this.field.min) && Number.isFinite(this.field.max);
    },
    fieldClass() {
      return classForLabel('imagegen-field', this.field?.name || this.field?.label || '');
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
    <div class="ui-card imagegen-field" :class="[fieldClass, { 'changed-field': changed }]">
      <div class="settings-field-head">
        <span>{{ field.label }}</span>
        <span class="settings-field-tail">
          <span v-if="showSecretClear" class="muted">Configured</span>
          <quick-pin v-if="pinId" :setting-id="pinId" :label="field.label"></quick-pin>
        </span>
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
      <secret-field
        v-else-if="field.type === 'password'"
        v-model="value"
        :label="field.label"
        :saved="showSecretClear"
        :placeholder="field.placeholder || ''"
        :saved-placeholder="secretHint || field.placeholder || ''"
        :clear-label="'Clear ' + field.label"
        @clear="$emit('clear')"
      ></secret-field>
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
    ImagegenField,
    QuickPin
  },
  setup() {
    const instance = getCurrentInstance();
    const root = () => instance.proxy.$root;

    const availableConnections = imagegenProfileAvailableConnections;
    const parameterGroups = imagegenProfileParameterGroups;
    const hasResolution = imagegenProfileHasResolution;

    const editor = registerSettingsDraft({
      id: 'imagegen-profiles',
      hasChanges: imagegenProfileHasChanges,
      changed: imagegenProfileChanged,
      apply: async () => {
        await applyImagegenProfile();
        root().persistImagegenProfileSelection(state.originalName);
      },
      revert: revertImagegenProfile
    });

    onBeforeUnmount(() => editor.dispose());

    onMounted(async () => {
      try {
        await root().ensureImagegenProfileEditor();
      } catch {}
    });

    onActivated(async () => {
      if (!state.loaded) return;
      try {
        await refreshImagegenProfiles();
        if (!state.draft) await root().ensureImagegenProfileEditor();
      } catch (error) {
        state.error = error.message;
      }
    });

    function canDiscardChanges() {
      return !imagegenProfileHasChanges() || window.confirm('Discard unsaved changes?');
    }

    async function selectProfile(name) {
      return root().selectImagegenProfileByName(name);
    }

    async function onSelect(event) {
      const name = event.target.value;
      if (!canDiscardChanges()) {
        event.target.value = state.selectedName;
        return;
      }
      if (!name) {
        startNewImagegenProfile();
        return;
      }
      const selected = await selectProfile(name);
      if (!selected) event.target.value = state.selectedName;
    }

    function newProfile() {
      if (!canDiscardChanges()) return;
      startNewImagegenProfile();
    }

    function changeConnection(event) {
      if (!canDiscardChanges()) {
        event.target.value = state.draft?.connection || '';
        return;
      }
      changeImagegenProfileConnection(event.target.value);
    }

    async function remove() {
      if (!state.originalName || state.deleting) return;
      if (!window.confirm(`Delete profile "${state.originalName}"?`)) return;
      const deleted = await deleteImagegenProfile();
      if (deleted) root().persistImagegenProfileSelection(state.originalName);
    }

    function fieldPin(path) {
      return state.originalName ? imagegenProfilePinId(path) : '';
    }

    return {
      state,
      parameterGroups,
      hasResolution,
      availableConnections,
      onSelect,
      newProfile,
      changeConnection,
      editor,
      remove,
      fieldPin
    };
  },
  template: `
    <div class="imagegen-profiles">
      <p v-if="state.error" class="error">{{ state.error }}</p>
      <p v-if="state.loading">Loading image generation profiles...</p>
      <empty-state v-else-if="!state.providers.length" icon="icon-tab-extensions">No image generation provider extensions are enabled.<template #hint>Enable one in the Extensions tab first.</template></empty-state>
      <empty-state v-else-if="!state.connections.length" icon="icon-tab-connections">No image generation connections.<template #hint>Create one in Settings > Image generation > Connections first.</template></empty-state>
      <template v-else>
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
            <label class="ui-card imagegen-field imagegen-field-profile-name" :class="{ 'changed-field': editor.changed('draftName') }">
              <span class="settings-field-head"><span>Profile name</span></span>
              <input v-model="state.draftName" type="text" maxlength="64" aria-label="Profile name">
            </label>
            <label class="ui-card imagegen-field imagegen-field-connection" :class="{ 'changed-field': editor.changed('draft.connection') }">
              <span class="settings-field-head"><span>Connection</span></span>
              <select :value="state.draft.connection" aria-label="Connection" @change="changeConnection">
                <option v-for="connection in availableConnections" :key="connection.name" :value="connection.name">{{ connection.name }}</option>
              </select>
            </label>

            <h3 class="section-heading imagegen-section-title">Prompt</h3>
            <label class="ui-card imagegen-field imagegen-field-prompt-prefix" :class="{ 'changed-field': editor.changed('draft.promptPrefix') }">
              <span class="settings-field-head">
                <span>Prompt prefix</span>
                <quick-pin v-if="state.originalName" :setting-id="fieldPin('promptPrefix')" label="Prompt prefix"></quick-pin>
              </span>
              <textarea v-model="state.draft.promptPrefix" rows="3" placeholder="Text prepended to every prompt" aria-label="Prompt prefix"></textarea>
              <small>Added before the generated image prompt.</small>
            </label>
            <label class="ui-card imagegen-field imagegen-field-prompt-suffix" :class="{ 'changed-field': editor.changed('draft.promptSuffix') }">
              <span class="settings-field-head">
                <span>Prompt suffix</span>
                <quick-pin v-if="state.originalName" :setting-id="fieldPin('promptSuffix')" label="Prompt suffix"></quick-pin>
              </span>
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
                :pin-id="fieldPin('params.' + field.name)"
                :changed="editor.changed(['draft', 'params', field.name])"
              ></imagegen-field>
            </template>

            <template v-if="hasResolution">
              <h3 class="section-heading imagegen-section-title">Resolution</h3>
              <label class="option-card settings-option imagegen-field-lock-aspect-ratio" :class="{ 'changed-field': editor.changed('draft.lockAspectRatio') }">
                <input type="checkbox" v-model="state.draft.lockAspectRatio" aria-label="Lock aspect ratio">
                <span class="settings-option-text">
                  <span class="settings-option-title">Lock aspect ratio</span>
                  <span class="settings-option-description">Ignore aspect ratio overrides from the IMG tab and extensions. Every generation uses the width and height above.</span>
                </span>
                <quick-pin v-if="state.originalName" :setting-id="fieldPin('lockAspectRatio')" label="Lock aspect ratio"></quick-pin>
              </label>
            </template>
          </template>
        </div>
      </template>
    </div>
  `
};
