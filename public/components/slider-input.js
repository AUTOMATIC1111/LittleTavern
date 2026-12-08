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

    const showUnit = computed(() => Boolean(props.unit) && hasValue.value);

    function edit(event) {
      emit('update:modelValue', event.target.value);
    }

    function slide(event) {
      emit('update:modelValue', event.target.value);
    }

    function change(event) {
      emit('update:modelValue', event.target.value);
      emit('change', event.target.value);
    }

    return { sliderValue, showUnit, edit, slide, change };
  },
  template: `
    <div class="slider-input" :class="{ 'has-unit': showUnit }">
      <span class="slider-input-edit" :title="unitTitle || null">
        <input class="slider-input-edit-input" type="number" step="any" :value="modelValue" :placeholder="placeholder" :aria-label="inputLabel" @input="edit" @change="change">
        <span v-if="showUnit" class="slider-input-unit" aria-hidden="true">{{ unit }}</span>
      </span>
      <input class="slider-input-range" type="range" :min="min" :max="max" :step="step" :value="sliderValue" :aria-label="inputLabel" @input="slide" @change="change">
    </div>
  `
};
