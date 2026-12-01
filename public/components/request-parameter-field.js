import { computed } from 'vue';
import QuickPin from './quick-pin.js';
import SliderInput from './slider-input.js';
import { quickParamPinId } from '../quick-settings.js';
import { isSliderParameter, isWideParameter, parameterPlaceholder, parameterRows, parameterStep } from '../request-parameters.js';

export default {
  name: 'RequestParameterField',
  components: {
    QuickPin,
    SliderInput
  },
  props: {
    field: {
      type: Object,
      required: true
    },
    modelValue: {
      type: [String, Number],
      default: ''
    },
    showPin: {
      type: Boolean,
      default: true
    },
    showLabel: {
      type: Boolean,
      default: true
    },
    invalid: {
      type: Boolean,
      default: false
    }
  },
  emits: ['update:modelValue', 'commit'],
  setup(props, { emit }) {
    const value = computed({
      get() {
        return props.modelValue;
      },
      set(next) {
        emit('update:modelValue', next);
      }
    });

    const wide = computed(() => isWideParameter(props.field));
    const slider = computed(() => isSliderParameter(props.field));
    const rows = computed(() => parameterRows(props.field));
    const placeholder = computed(() => parameterPlaceholder(props.field));
    const step = computed(() => parameterStep(props.field));

    return {
      value,
      wide,
      slider,
      rows,
      placeholder,
      step,
      quickParamPinId
    };
  },
  template: `
    <label class="parameter-field" :class="{ 'parameter-field-wide': wide }" :title="field.description || null">
      <span v-if="showLabel || showPin" class="field-head">
        <span v-if="showLabel">{{ field.label }}</span>
        <quick-pin v-if="showPin" :setting-id="quickParamPinId(field.name)" :label="field.label"></quick-pin>
      </span>
      <select v-if="field.type === 'enum' || field.type === 'boolean'" v-model="value" :aria-label="field.label" @change="$emit('commit')">
        <option value="">Not set</option>
        <template v-if="field.type === 'boolean'">
          <option value="true">Enabled</option>
          <option value="false">Disabled</option>
        </template>
        <template v-else>
          <option v-for="option in field.options" :key="String(option.value)" :value="String(option.value)">{{ option.label }}</option>
        </template>
      </select>
      <textarea v-else-if="wide" v-model="value" :class="{ invalid }" :rows="rows" :placeholder="placeholder" spellcheck="false" :aria-label="field.label" :aria-invalid="invalid" @change="$emit('commit')"></textarea>
      <slider-input v-else-if="slider" v-model="value" :min="field.min" :max="field.max" :step="step" :input-label="field.label" @change="$emit('commit')"></slider-input>
      <input v-else v-model="value" :type="field.type === 'number' || field.type === 'integer' ? 'number' : 'text'" :step="step" placeholder="unset" :aria-label="field.label" @change="$emit('commit')">
    </label>
  `
};
