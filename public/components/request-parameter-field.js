import RequestParameterControl from './request-parameter-control.js';
import SettingHelp from './setting-help.js';
import QuickPin from './quick-pin.js';
import { quickParamPinId } from '../settings.js';
import { settingHelpState, splitSettingLabel } from '../setting-help.js';

export default {
  name: 'RequestParameterField',
  components: {
    QuickPin,
    RequestParameterControl,
    SettingHelp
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
    },
    sensitive: {
      type: Boolean,
      default: false
    }
  },
  emits: ['update:modelValue', 'commit', 'invalid'],
  computed: {
    helpMode() {
      return settingHelpState.mode;
    },
    explanationText() {
      return String(this.field.description || '');
    },
    labelParts() {
      return splitSettingLabel(this.field.label);
    }
  },
  setup() {
    return { quickParamPinId };
  },
  template: `
    <label class="parameter-field" :title="helpMode === 'tooltip' && explanationText ? explanationText : null">
      <span v-if="showLabel || showPin" class="field-head">
        <span v-if="showLabel"><template v-if="explanationText && helpMode === 'question'">{{ labelParts.head }}<span class="setting-help-tail">{{ labelParts.tail }}<setting-help :text="explanationText" :label="field.label"></setting-help></span></template><template v-else>{{ field.label }}</template></span>
        <quick-pin v-if="showPin" :setting-id="quickParamPinId(field.name)" :label="field.label"></quick-pin>
      </span>
      <small v-if="explanationText && helpMode === 'below'" class="settings-field-explanation">{{ explanationText }}</small>
      <request-parameter-control
        :field="field"
        :model-value="modelValue"
        :textarea-class="textareaClass"
        :disabled="disabled"
        :sensitive="sensitive"
        @update:model-value="$emit('update:modelValue', $event)"
        @commit="$emit('commit', $event)"
        @invalid="$emit('invalid', $event)"
      ></request-parameter-control>
    </label>
  `
};
