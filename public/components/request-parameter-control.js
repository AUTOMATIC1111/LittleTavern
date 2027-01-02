import { computed, ref, watch } from 'vue';
import SegmentedControl from './segmented-control.js';
import SliderInput from './slider-input.js';
import { isSliderParameter, isWideParameter, parameterEditorToValue, parameterPlaceholder, parameterRows, parameterStep, parameterValueToEditor } from '../request-parameters.js';

export default {
  name: 'RequestParameterControl',
  components: {
    SegmentedControl,
    SliderInput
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
  setup(props, { emit }) {
    const text = ref('');
    const editing = ref(false);
    const localInvalid = ref(false);

    function parse(raw, notify = true) {
      try {
        const converted = parameterEditorToValue(props.field, raw);
        localInvalid.value = false;
        if (notify) emit('invalid', false);
        return converted;
      } catch {
        localInvalid.value = true;
        if (notify) emit('invalid', true);
        return null;
      }
    }

    function refresh() {
      if (editing.value && !localInvalid.value) return;
      const wasInvalid = localInvalid.value;
      editing.value = false;
      text.value = parameterValueToEditor(props.field, props.modelValue);
      parse(text.value, false);
      if (wasInvalid) emit('invalid', localInvalid.value);
    }

    watch(() => props.modelValue, refresh, { deep: true, immediate: true });

    function update(raw) {
      editing.value = true;
      text.value = String(raw ?? '');
      const converted = parse(text.value);
      if (converted) emit('update:modelValue', converted);
    }

    function commit() {
      const wasEditing = editing.value;
      editing.value = false;
      const converted = parse(text.value, wasEditing);
      if (!converted || !wasEditing) return;
      emit('update:modelValue', converted);
      emit('commit', converted);
    }

    function choose(raw) {
      update(raw);
      commit();
    }

    const choices = computed(() => {
      const next = [{ id: '', label: 'Not set' }];
      if (props.field.type === 'boolean') {
        next.push({ id: 'true', label: 'Enabled' }, { id: 'false', label: 'Disabled' });
      } else {
        for (const option of props.field.options || []) {
          next.push({ id: String(option.value), label: option.label });
        }
      }
      return next;
    });
    const wide = computed(() => isWideParameter(props.field));
    const slider = computed(() => isSliderParameter(props.field));
    const rows = computed(() => parameterRows(props.field));
    const placeholder = computed(() => parameterPlaceholder(props.field));
    const step = computed(() => parameterStep(props.field));

    return {
      text,
      localInvalid,
      wide,
      slider,
      rows,
      placeholder,
      step,
      choices,
      update,
      commit,
      choose
    };
  },
  template: `
    <segmented-control v-if="field.type === 'enum' || field.type === 'boolean'" :model-value="text" :options="choices" :label="field.label" small class="parameter-segmented" @update:model-value="choose"></segmented-control>
    <textarea v-else-if="wide" :value="text" :class="[textareaClass, { invalid: localInvalid }]" :rows="rows" :placeholder="placeholder" :disabled="disabled" spellcheck="false" :aria-label="field.label" :aria-invalid="localInvalid" :data-sensitive="sensitive || null" @input="update($event.target.value)" @change="commit"></textarea>
    <slider-input v-else-if="slider" :model-value="text" :min="field.min" :max="field.max" :step="step" :input-label="field.label" @update:model-value="update" @change="commit"></slider-input>
    <input v-else :value="text" :type="field.type === 'number' || field.type === 'integer' ? 'number' : 'text'" :class="{ invalid: localInvalid }" :step="step" placeholder="unset" :disabled="disabled" :aria-label="field.label" :aria-invalid="localInvalid" :data-sensitive="sensitive || null" @input="update($event.target.value)" @change="commit">
  `
};
