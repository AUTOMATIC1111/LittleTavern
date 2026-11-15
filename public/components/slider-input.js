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
    }
  },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    const sliderValue = computed(() => {
      const value = Number(props.modelValue);
      if (!Number.isFinite(value)) return props.min;
      return Math.min(props.max, Math.max(props.min, value));
    });

    function edit(event) {
      emit('update:modelValue', event.target.value);
    }

    function slide(event) {
      emit('update:modelValue', event.target.value);
    }

    return { sliderValue, edit, slide };
  },
  template: `
    <div class="slider-input">
      <input class="slider-input-edit" type="number" step="any" :value="modelValue" :placeholder="placeholder" :aria-label="inputLabel" @input="edit">
      <input class="slider-input-range" type="range" :min="min" :max="max" :step="step" :value="sliderValue" :aria-label="inputLabel" @input="slide">
    </div>
  `
};
