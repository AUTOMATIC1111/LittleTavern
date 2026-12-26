import { computed } from 'vue';

export default {
  name: 'SliderInput',
  props: {
    modelValue: {
      type: [String, Number],
      default: ''
    },
    min: {
      type: Number,
      required: true
    },
    max: {
      type: Number,
      required: true
    },
    step: {
      type: [Number, String],
      default: 'any'
    },
    inputLabel: {
      type: String,
      default: ''
    },
    placeholder: {
      type: String,
      default: 'unset'
    },
    unit: {
      type: String,
      default: ''
    },
    unitTitle: {
      type: String,
      default: ''
    },
    disabled: {
      type: Boolean,
      default: false
    }
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const sliderValue = computed(() => {
      const value = Number(props.modelValue);
      if (!Number.isFinite(value)) return props.min;
      return Math.min(props.max, Math.max(props.min, value));
    });

    const hasValue = computed(() => (
      props.modelValue !== undefined && props.modelValue !== null && props.modelValue !== ''
    ));

    const hasUnit = computed(() => Boolean(props.unit));
    const showUnit = computed(() => hasUnit.value && hasValue.value);

    function edit(event) {
      if (props.disabled) return;
      emit('update:modelValue', event.target.value);
    }

    function slide(event) {
      if (props.disabled) return;
      emit('update:modelValue', event.target.value);
    }

    function change(event) {
      if (props.disabled) return;
      emit('update:modelValue', event.target.value);
      emit('change', event.target.value);
    }

    return { sliderValue, hasUnit, showUnit, edit, slide, change };
  },
  template: `
    <div class="slider-input" :class="{ 'has-unit': hasUnit, 'is-disabled': disabled }">
      <span class="slider-input-edit" :title="unitTitle || null">
        <input class="slider-input-edit-input" type="number" step="any" :value="modelValue" :placeholder="placeholder" :disabled="disabled" :aria-label="inputLabel" @input="edit" @change="change">
        <span v-if="showUnit" class="slider-input-unit" aria-hidden="true">{{ unit }}</span>
      </span>
      <input class="slider-input-range" type="range" :min="min" :max="max" :step="step" :value="sliderValue" :disabled="disabled" :aria-label="inputLabel" @input="slide" @change="change">
    </div>
  `
};
