import SettingsControl from './settings-control.js';
import { extensionPinId } from '../quick-settings.js';

export default {
  name: 'SettingsFields',
  components: {
    SettingsControl
  },
  props: {
    settings: { type: Object, required: true },
    fields: { type: Array, default: null }
  },
  computed: {
    items() {
      const fields = this.fields || this.settings.fields || [];
      return fields
        .map((field, index) => ({ field, index }))
        .filter(({ field }) => this.visible(field))
        .sort((left, right) => (left.field.order || 0) - (right.field.order || 0) || left.index - right.index)
        .map(({ field }) => field);
    }
  },
  methods: {
    visible(field) {
      if (typeof field.show !== 'function') return true;
      try {
        return Boolean(field.show(this.settings.draft));
      } catch {
        return true;
      }
    },
    pinId(field) {
      return extensionPinId(this.settings.id, field.path);
    },
    changed(field) {
      return this.settings.changed(field.path);
    },
    value(field) {
      return this.settings.value(field.path);
    },
    hint(field) {
      return field.hint || field.description || '';
    },
    fieldTag(field) {
      if (field.head || field.panelControl || field.loadOptions || field.type === 'custom') return 'div';
      if (field.type === 'enum') {
        const options = field.options || [];
        const segmented = field.control === 'segmented'
          || (field.control !== 'select' && options.length > 1 && options.length <= 4);
        if (segmented) return 'div';
      }
      return 'label';
    },
    set(field, value) {
      this.settings.setValue(field.path, value);
    }
  },
  template: `
    <template v-for="field in items" :key="field.path">
      <settings-toggle
        v-if="field.type === 'boolean'"
        :model-value="value(field) === true"
        :label="field.label"
        :description="field.description || ''"
        :title="field.tooltip || null"
        :setting-id="pinId(field)"
        :keywords="field.keywords || ''"
        :pin="field.canPin !== false"
        :changed="changed(field)"
        @update:model-value="set(field, $event)"
      ></settings-toggle>
      <settings-field
        v-else
        :tag="fieldTag(field)"
        :label="field.label"
        :title="field.tooltip || null"
        :setting-id="pinId(field)"
        :keywords="field.keywords || ''"
        :pin="field.canPin !== false"
        :changed="changed(field)"
      >
        <template #head>
          <component v-if="field.head" :is="field.head"></component>
        </template>
        <small v-if="hint(field)">{{ hint(field) }}</small>
        <settings-control :field="field" :value="value(field)" :settings="settings" surface="panel" @update:model-value="set(field, $event)"></settings-control>
      </settings-field>
    </template>
  `
};
