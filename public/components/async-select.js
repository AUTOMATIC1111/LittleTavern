export default {
  name: 'AsyncSelect',
  props: {
    field: { type: Object, required: true },
    value: { type: [String, Number], default: '' },
    settings: { type: Object, default: null },
    disabled: { type: Boolean, default: false }
  },
  emits: ['update:modelValue'],
  data() {
    return {
      options: [],
      loading: true,
      error: ''
    };
  },
  watch: {
    'field.loadOptions'() {
      this.load();
    }
  },
  mounted() {
    this.load();
  },
  methods: {
    async load() {
      if (typeof this.field.loadOptions !== 'function') return;
      this.loading = true;
      this.error = '';
      try {
        const list = await this.field.loadOptions();
        this.options = (Array.isArray(list) ? list : []).map(option => ({
          id: option.id === undefined ? option.value : option.id,
          label: option.label
        }));
      } catch (error) {
        this.error = error.message;
      } finally {
        this.loading = false;
      }
    },
    choose(event) {
      this.$emit('update:modelValue', event.target.value);
    }
  },
  template: `
    <div class="async-select">
      <select :value="value" :disabled="loading || disabled" :aria-label="field.label" @change="choose">
        <option v-if="field.emptyLabel !== undefined" value="">{{ field.emptyLabel }}</option>
        <option v-for="option in options" :key="option.id" :value="option.id">{{ option.label }}</option>
      </select>
      <p v-if="error" class="error">{{ error }}</p>
      <p v-else-if="!loading && !options.length && field.emptyText" class="muted">{{ field.emptyText }}</p>
    </div>
  `
};
