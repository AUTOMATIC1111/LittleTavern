import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

function normalizeOptions(result) {
  const list = Array.isArray(result)
    ? result
    : (Array.isArray(result?.options) ? result.options : []);

  return list.map(item => {
    if (typeof item === 'string') {
      return { value: item, label: item, description: '' };
    }
    if (!item || typeof item !== 'object') return null;

    const value = item.value ?? item.id ?? '';
    const label = item.label ?? item.name ?? value;
    let description = item.description ?? '';
    if (!description && item.id && item.name && item.id !== item.name) description = item.id;

    return {
      value: String(value),
      label: String(label),
      description: String(description)
    };
  }).filter(option => option && option.value);
}

export default {
  name: 'EditablePicker',
  props: {
    modelValue: {
      type: String,
      default: ''
    },
    loadOptions: {
      type: Function,
      default: null
    },
    canRefresh: {
      type: Boolean,
      default: true
    },
    placeholder: {
      type: String,
      default: ''
    },
    inputLabel: {
      type: String,
      default: ''
    }
  },
  emits: ['update:modelValue', 'loaded', 'error'],
  setup(props, { emit }) {
    const root = ref(null);
    const options = ref([]);
    const loading = ref(false);
    const open = ref(false);

    const value = computed({
      get() {
        return props.modelValue;
      },
      set(next) {
        emit('update:modelValue', next);
      }
    });

    function toggle() {
      if (options.value.length === 0) return;
      open.value = !open.value;
    }

    function choose(option) {
      emit('update:modelValue', option.value);
      open.value = false;
    }

    async function refresh() {
      if (loading.value || !props.canRefresh || typeof props.loadOptions !== 'function') return;
      loading.value = true;
      open.value = false;
      try {
        const result = await props.loadOptions();
        options.value = normalizeOptions(result);
        open.value = options.value.length > 0;
        emit('loaded', options.value);
      } catch (error) {
        options.value = [];
        emit('error', error?.message || String(error));
      } finally {
        loading.value = false;
      }
    }

    function handleOutsideClick(event) {
      if (!open.value) return;
      if (root.value && root.value.contains(event.target)) return;
      open.value = false;
    }

    onMounted(() => document.addEventListener('click', handleOutsideClick));
    onBeforeUnmount(() => document.removeEventListener('click', handleOutsideClick));

    return {
      root,
      options,
      loading,
      open,
      value,
      toggle,
      choose,
      refresh
    };
  },
  template: `
    <div ref="root" class="editable-picker">
      <div class="editable-picker-row">
        <div class="editable-picker-combo">
          <div class="editable-picker-input">
            <input v-model.trim="value" type="text" :placeholder="placeholder" :aria-label="inputLabel">
            <button v-if="options.length" type="button" class="editable-picker-toggle" :class="{ open }" title="Choose option" aria-label="Choose option" @click="toggle">
              <span class="icon icon-chevron" aria-hidden="true"></span>
            </button>
          </div>
          <div v-if="options.length && open" class="editable-picker-menu">
            <button v-for="option in options" :key="option.value" type="button" class="editable-picker-option" @click="choose(option)">
              <span>{{ option.label }}</span>
              <span v-if="option.description" class="editable-picker-description">{{ option.description }}</span>
            </button>
          </div>
        </div>
        <button type="button" class="icon-button" :title="canRefresh ? 'Reload options' : 'Options are not available'" aria-label="Reload options" :disabled="loading || !canRefresh" @click="refresh">
          <span class="icon icon-refresh" aria-hidden="true"></span>
        </button>
      </div>
    </div>
  `
};
