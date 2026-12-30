import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { getOptionSource, loadOptionSource, subscribeOptionSource } from '../option-source-cache.js';

const SOURCE_REFRESH_DELAY = 400;
const FRESH_SOURCE_MS = 30000;
const MENU_GAP = 4;
const MENU_MARGIN = 8;
const MENU_PREFERRED_HEIGHT = 220;
const MENU_MIN_HEIGHT = 60;
let pickerSequence = 0;

export function filterPickerOptions(options, query) {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return options;
  const exactName = options.some(option => (
    String(option.label ?? '').trim().toLowerCase() === needle
    || String(option.value ?? '').trim().toLowerCase() === needle
  ));
  if (exactName) return options;
  return options.filter(option => (
    String(option.label ?? '').toLowerCase().includes(needle)
    || String(option.value ?? '').toLowerCase().includes(needle)
    || String(option.description ?? '').toLowerCase().includes(needle)
  ));
}

export function normalizeOptions(result) {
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
    sourceKey: {
      type: String,
      default: ''
    },
    canRefresh: {
      type: Boolean,
      default: true
    },
    showRefresh: {
      type: Boolean,
      default: true
    },
    disabled: {
      type: Boolean,
      default: false
    },
    placeholder: {
      type: String,
      default: ''
    },
    inputLabel: {
      type: String,
      default: ''
    },
    inputClass: {
      type: String,
      default: ''
    },
    autocomplete: {
      type: String,
      default: 'off'
    }
  },
  emits: ['update:modelValue', 'loaded', 'error', 'commit'],
  setup(props, { emit }) {
    const fallbackKey = `picker:${++pickerSequence}`;
    const sourceKey = computed(() => props.sourceKey || fallbackKey);
    const root = ref(null);
    const menu = ref(null);
    const options = ref([]);
    const loading = ref(false);
    const open = ref(false);
    const visible = ref(false);
    const dropUp = ref(false);
    const filterText = ref('');
    const menuStyle = ref({});

    let sourceListener = null;
    let observer = null;
    let refreshTimer = null;
    let sourceChangedAt = 0;
    let pendingSourceRefresh = false;

    const value = computed({
      get() {
        return props.modelValue;
      },
      set(next) {
        emit('update:modelValue', next);
      }
    });

    const filteredOptions = computed(() => filterPickerOptions(options.value, filterText.value));

    const refreshTitle = computed(() => {
      if (props.disabled) return 'Unavailable';
      if (!props.canRefresh) return 'Options are not available';
      return loading.value ? 'Loading options...' : 'Reload options';
    });

    function canLoad() {
      return !props.disabled && props.canRefresh && typeof props.loadOptions === 'function';
    }

    function elementIsVisible() {
      const element = root.value;
      if (!element) return false;
      if (typeof element.offsetParent !== 'undefined') return element.offsetParent !== null;
      return typeof element.getClientRects === 'function' && element.getClientRects().length > 0;
    }

    function applySource(source) {
      options.value = normalizeOptions(source.options);
      loading.value = source.loading;
    }

    function subscribeToSource() {
      if (sourceListener) {
        sourceListener();
        sourceListener = null;
      }
      const key = sourceKey.value;
      const source = getOptionSource(key);
      applySource(source);
      sourceListener = subscribeOptionSource(key, applySource);
    }

    function ensureSourceLoaded() {
      if (!visible.value || !elementIsVisible() || !canLoad()) return;
      const source = getOptionSource(sourceKey.value);
      const fresh = source.loaded && Date.now() - source.updatedAt < FRESH_SOURCE_MS;
      const needsLoad = !source.loaded;
      const needsRefresh = pendingSourceRefresh && !fresh && source.updatedAt < sourceChangedAt;
      if (!needsLoad && !needsRefresh) {
        pendingSourceRefresh = false;
        return;
      }
      requestOptions(needsRefresh);
    }

    function scheduleSourceLoad() {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        ensureSourceLoaded();
      }, SOURCE_REFRESH_DELAY);
    }

    function handleVisibility(next) {
      visible.value = Boolean(next) && elementIsVisible();
      if (visible.value) ensureSourceLoaded();
    }

    async function requestOptions(force, notifyError = false) {
      if (!canLoad() || loading.value) return null;
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      const key = sourceKey.value;
      open.value = false;
      filterText.value = '';
      try {
        const result = await loadOptionSource(key, props.loadOptions, { force });
        if (key !== sourceKey.value) return null;
        pendingSourceRefresh = false;
        emit('loaded', normalizeOptions(result));
        return result;
      } catch (error) {
        if (notifyError) emit('error', error?.message || String(error));
        return null;
      }
    }

    function scrollSelectedIntoView() {
      const menuElement = menu.value;
      if (!menuElement) return;
      const selected = menuElement.querySelector('.editable-picker-option.active');
      if (!selected) return;
      const menuRect = menuElement.getBoundingClientRect();
      const optionRect = selected.getBoundingClientRect();
      if (optionRect.top < menuRect.top) {
        menuElement.scrollTop -= menuRect.top - optionRect.top;
      } else if (optionRect.bottom > menuRect.bottom) {
        menuElement.scrollTop += optionRect.bottom - menuRect.bottom;
      }
    }

    function updateMenuPosition() {
      const element = root.value;
      if (!element || typeof window === 'undefined') return;
      const rect = element.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      const viewportWidth = document.documentElement?.clientWidth || window.innerWidth;
      const below = Math.max(0, viewportHeight - rect.bottom - MENU_GAP - MENU_MARGIN);
      const above = Math.max(0, rect.top - MENU_GAP - MENU_MARGIN);
      const up = below < MENU_PREFERRED_HEIGHT && above > below;
      const available = Math.max(MENU_MIN_HEIGHT, Math.min(up ? above : below, viewportHeight - MENU_MARGIN * 2));
      const width = Math.max(0, Math.min(rect.width, viewportWidth - MENU_MARGIN * 2));
      const left = Math.min(
        Math.max(rect.left, MENU_MARGIN),
        Math.max(MENU_MARGIN, viewportWidth - MENU_MARGIN - width)
      );
      dropUp.value = up;
      menuStyle.value = {
        left: `${left}px`,
        width: `${width}px`,
        maxHeight: `${available}px`,
        top: up ? 'auto' : `${rect.bottom + MENU_GAP}px`,
        bottom: up ? `${viewportHeight - rect.top + MENU_GAP}px` : 'auto'
      };
    }

    async function openMenu() {
      filterText.value = '';
      open.value = true;
      updateMenuPosition();
      await nextTick();
      scrollSelectedIntoView();
    }

    async function toggle() {
      if (props.disabled || options.value.length === 0) return;
      if (open.value) {
        open.value = false;
        return;
      }
      await openMenu();
    }

    function handleInput(event) {
      if (props.disabled) return;
      filterText.value = String(event.target.value ?? '').trim();
      if (options.value.length === 0) return;
      const wasOpen = open.value;
      open.value = true;
      updateMenuPosition();
      if (!wasOpen) nextTick(() => scrollSelectedIntoView());
    }

    function choose(option) {
      if (props.disabled) return;
      emit('update:modelValue', option.value);
      emit('commit', option.value);
      filterText.value = '';
      open.value = false;
    }

    function commit(event) {
      if (props.disabled) return;
      emit('commit', event.target.value);
    }

    async function refresh() {
      if (props.disabled || loading.value || !canLoad()) return;
      const key = sourceKey.value;
      const result = await requestOptions(true, true);
      if (!result || key !== sourceKey.value || options.value.length === 0) return;
      await openMenu();
    }

    function handleOutsideClick(event) {
      if (!open.value) return;
      if (root.value && root.value.contains(event.target)) return;
      if (menu.value && menu.value.contains(event.target)) return;
      open.value = false;
    }

    function handleViewportChange() {
      if (open.value) updateMenuPosition();
    }

    onMounted(() => {
      document.addEventListener('click', handleOutsideClick);
      document.addEventListener('scroll', handleViewportChange, true);
      window.addEventListener('resize', handleViewportChange);
      subscribeToSource();
      if (typeof IntersectionObserver === 'function' && root.value) {
        observer = new IntersectionObserver(entries => {
          const entry = entries[entries.length - 1];
          if (entry) handleVisibility(entry.isIntersecting);
        }, { threshold: 0 });
        observer.observe(root.value);
      } else {
        handleVisibility(true);
      }
    });

    onBeforeUnmount(() => {
      document.removeEventListener('click', handleOutsideClick);
      document.removeEventListener('scroll', handleViewportChange, true);
      window.removeEventListener('resize', handleViewportChange);
      observer?.disconnect();
      if (sourceListener) sourceListener();
      if (refreshTimer) clearTimeout(refreshTimer);
    });

    watch(sourceKey, () => {
      open.value = false;
      sourceChangedAt = Date.now();
      pendingSourceRefresh = true;
      subscribeToSource();
      if (visible.value) scheduleSourceLoad();
    });

    watch(() => props.canRefresh, value => {
      if (value) ensureSourceLoaded();
    });

    watch(() => props.disabled, value => {
      if (value) open.value = false;
      else ensureSourceLoaded();
    });

    return {
      root,
      menu,
      options,
      filteredOptions,
      loading,
      open,
      dropUp,
      menuStyle,
      value,
      refreshTitle,
      toggle,
      handleInput,
      choose,
      commit,
      refresh
    };
  },
  template: `
    <div ref="root" class="editable-picker">
      <div class="editable-picker-row">
        <div class="editable-picker-combo">
          <div class="editable-picker-input">
            <input v-model.trim="value" type="text" :class="inputClass" :placeholder="placeholder" :aria-label="inputLabel" :autocomplete="autocomplete" data-form-type="other" data-lpignore="true" data-1p-ignore data-bwignore :disabled="disabled" @input="handleInput" @change="commit">
            <button
              v-if="showRefresh"
              type="button"
              class="editable-picker-refresh"
              :class="{ loading }"
              :disabled="disabled || loading || !canRefresh"
              :title="refreshTitle"
              aria-label="Reload options"
              @click="refresh"
            >
              <span class="icon icon-refresh" aria-hidden="true"></span>
            </button>
            <button v-if="disabled || options.length" type="button" class="editable-picker-toggle" :class="{ open }" :disabled="disabled" title="Choose option" aria-label="Choose option" @click="toggle">
              <span class="icon icon-chevron" aria-hidden="true"></span>
            </button>
          </div>
        </div>
      </div>
      <teleport to="body">
        <div v-if="!disabled && options.length && open" ref="menu" class="editable-picker-menu" :class="{ 'drop-up': dropUp }" :style="menuStyle">
          <span v-if="!filteredOptions.length" class="editable-picker-empty">No matching options</span>
          <button
            v-for="option in filteredOptions"
            :key="option.value"
            type="button"
            class="editable-picker-option"
            :class="{ active: option.value === value }"
            @mousedown.prevent
            @click="choose(option)"
          >
            <span>{{ option.label }}</span>
            <span v-if="option.description" class="editable-picker-description">{{ option.description }}</span>
          </button>
        </div>
      </teleport>
    </div>
  `
};
