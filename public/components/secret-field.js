import IconButton from './icon-button.js';

export default {
  name: 'SecretField',
  components: {
    IconButton
  },
  props: {
    modelValue: { type: String, default: '' },
    label: { type: String, default: '' },
    name: { type: String, default: '' },
    inputClass: { type: String, default: '' },
    saved: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    placeholder: { type: String, default: 'Not set' },
    savedPlaceholder: { type: String, default: 'Saved' },
    clearLabel: { type: String, default: 'Clear saved value' }
  },
  emits: ['update:modelValue', 'clear', 'focus', 'blur'],
  methods: {
    onInput(event) {
      if (document.activeElement !== event.target) {
        event.target.value = this.modelValue ?? '';
        return;
      }
      this.$emit('update:modelValue', event.target.value);
    }
  },
  template: `
    <div class="secret-field">
      <input type="password" :name="name" :class="inputClass" :value="modelValue" :disabled="disabled" :placeholder="saved ? savedPlaceholder : placeholder" :aria-label="label" autocomplete="new-password" data-sensitive data-lpignore="true" data-1p-ignore data-bwignore data-form-type="other" @input="onInput" @focus="$emit('focus')" @blur="$emit('blur')">
      <icon-button v-if="saved && !disabled" icon="icon-delete" :label="clearLabel" class="secret-clear is-sm" @click="$emit('clear')"></icon-button>
    </div>
  `
};
