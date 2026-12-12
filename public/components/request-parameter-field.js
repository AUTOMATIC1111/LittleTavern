import RequestParameterControl from './request-parameter-control.js';
import QuickPin from './quick-pin.js';
import { quickParamPinId } from '../quick-settings.js';

export default {
  name: 'RequestParameterField',
  components: {
    QuickPin,
    RequestParameterControl
  },
  props: {
    field: {
      type: Object,
      required: true
    },
    modelValue: {
      type: null,
      default: undefined
    },
    showPin: {
      type: Boolean,
      default: true
    },
    showLabel: {
      type: Boolean,
      default: true
    },
    textareaClass: {
      type: String,
      default: ''
    },
    disabled: {
      type: Boolean,
      default: false
    }
  },
  emits: ['update:modelValue', 'commit', 'invalid'],
  setup() {
    return { quickParamPinId };
  },
  template: `
    <label class="parameter-field" :title="field.description || null">
      <span v-if="showLabel || showPin" class="field-head">
        <span v-if="showLabel">{{ field.label }}</span>
        <quick-pin v-if="showPin" :setting-id="quickParamPinId(field.name)" :label="field.label"></quick-pin>
      </span>
      <request-parameter-control
        :field="field"
        :model-value="modelValue"
        :textarea-class="textareaClass"
        :disabled="disabled"
        @update:model-value="$emit('update:modelValue', $event)"
        @commit="$emit('commit', $event)"
        @invalid="$emit('invalid', $event)"
      ></request-parameter-control>
    </label>
  `
};
