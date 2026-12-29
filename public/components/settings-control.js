import AsyncSelect from './async-select.js';
import SegmentedControl from './segmented-control.js';
import SliderInput from './slider-input.js';

export default {
  name: 'SettingsControl',
  components: {
    AsyncSelect,
    SegmentedControl,
    SliderInput
  },
  props: {
    field: { type: Object, required: true },
    value: { type: [String, Number, Boolean, Object, Array], default: null },
    settings: { type: Object, default: null },
    disabled: { type: Boolean, default: false },
    surface: { type: String, default: 'panel' }
  },
  emits: ['update:modelValue'],
  computed: {
    control() {
      if (this.surface === 'quick') return this.field.quickControl || this.field.panelControl || null;
      return this.field.panelControl || this.field.quickControl || null;
    },
    options() {
      return Array.isArray(this.field.options) ? this.field.options : [];
    },
    useSegmented() {
      if (this.field.control === 'segmented') return true;
      if (this.field.control === 'select') return false;
      return this.options.length > 1 && this.options.length <= 4;
    },
    useSlider() {
      return (this.field.type === 'number' || this.field.type === 'integer')
        && this.field.slider !== false
        && Number.isFinite(this.field.min)
        && Number.isFinite(this.field.max);
    }
  },
  methods: {
    set(value) {
      this.$emit('update:modelValue', value);
    },
    setFromEvent(event) {
      this.set(event.target.value);
    },
    setChecked(event) {
      this.set(event.target.checked);
    }
  },
  template: `
    <component v-if="control" :is="control" :field="field" :value="value" :settings="settings" :disabled="disabled" @update:model-value="set"></component>
    <async-select v-else-if="field.loadOptions" :field="field" :value="value" :settings="settings" :disabled="disabled" @update:model-value="set"></async-select>
    <label v-else-if="field.type === 'boolean' && !useSegmented" class="quick-check">
      <input type="checkbox" :checked="value === true" :disabled="disabled" :aria-label="field.label" @change="setChecked">
    </label>
    <segmented-control v-else-if="field.type === 'boolean'" :model-value="value === true" :options="options" :label="field.label" :disabled="disabled" @update:model-value="set"></segmented-control>
    <segmented-control v-else-if="field.type === 'enum' && useSegmented" :model-value="value" :options="options" :label="field.label" :disabled="disabled" @update:model-value="set"></segmented-control>
    <select v-else-if="field.type === 'enum'" :value="value" :disabled="disabled" :aria-label="field.label" @change="setFromEvent">
      <option v-for="option in options" :key="option.id" :value="option.id">{{ option.label }}</option>
    </select>
    <slider-input v-else-if="useSlider" :model-value="value" :min="field.min" :max="field.max" :step="field.step === undefined ? (field.type === 'integer' ? 1 : 'any') : field.step" :unit="field.unit || ''" :unit-title="field.unitTitle || ''" :input-label="field.label" :disabled="disabled" @update:model-value="set"></slider-input>
    <input v-else-if="field.type === 'number' || field.type === 'integer'" type="number" :min="field.min" :max="field.softMax ? undefined : field.max" :step="field.step === undefined ? (field.type === 'integer' ? 1 : 'any') : field.step" :value="value" :disabled="disabled" :aria-label="field.label" @change="setFromEvent">
    <textarea v-else-if="field.type === 'textarea'" :value="value" :rows="field.rows || 4" :placeholder="field.placeholder || ''" :disabled="disabled" :aria-label="field.label" @input="setFromEvent"></textarea>
    <input v-else type="text" :value="value" :placeholder="field.placeholder || ''" :disabled="disabled" :aria-label="field.label" @input="setFromEvent">
  `
};
