import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const MENU_GAP = 4;
const MENU_MARGIN = 8;
const MENU_PREFERRED_HEIGHT = 180;
const MENU_MIN_HEIGHT = 60;
const MENU_MIN_WIDTH = 120;

export function normalizeSplitButtonOptions(options) {
  const normalized = [];
  const seen = new Set();
  for (const option of Array.isArray(options) ? options : []) {
    let value;
    let label;
    let title;
    if (typeof option === 'string') {
      value = option;
      label = option;
      title = option;
    } else {
      if (!option || typeof option !== 'object') continue;
      value = String(option.value ?? option.id ?? '');
      if (!value) continue;
      label = String(option.label ?? value);
      title = String(option.title ?? label);
    }
    if (!value || seen.has(value)) continue;
    seen.add(value);
    normalized.push({ value, label, title });
  }
  return normalized;
}

export function selectedSplitButtonOption(options, value) {
  return options.find(option => option.value === value) || options[0] || null;
}

export default {
  name: 'SplitButton',
  props: {
    modelValue: {
      type: String,
      default: ''
    },
    options: {
      type: Array,
      default: () => []
    },
    icon: {
      type: String,
      default: ''
    },
    menuLabel: {
      type: String,
      default: 'More options'
    },
    disabled: {
      type: Boolean,
      default: false
    }
  },
  emits: ['update:modelValue', 'action'],
  setup(props, { emit }) {
    const root = ref(null);
    const menu = ref(null);
    const toggleButton = ref(null);
    const open = ref(false);
    const menuStyle = ref({});

    const normalizedOptions = computed(() => normalizeSplitButtonOptions(props.options));
    const selectedOption = computed(() => selectedSplitButtonOption(normalizedOptions.value, props.modelValue));
    const hasMenu = computed(() => normalizedOptions.value.length > 1);

    function isSelected(option) {
      const current = selectedOption.value;
      return Boolean(current && option.value === current.value);
    }

    function menuOptionButtons() {
      const menuElement = menu.value;
      return menuElement ? [...menuElement.querySelectorAll('.split-button-option')] : [];
    }

    function focusToggle() {
      toggleButton.value?.focus();
    }

    function scrollSelectedIntoView() {
      const menuElement = menu.value;
      if (!menuElement) return;
      const selected = menuElement.querySelector('.split-button-option.active');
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
      const maxWidth = Math.max(0, viewportWidth - MENU_MARGIN * 2);
      const minWidth = Math.min(Math.max(rect.width, MENU_MIN_WIDTH), maxWidth);
      const measuredWidth = menu.value ? menu.value.getBoundingClientRect().width : 0;
      const width = Math.min(Math.max(measuredWidth, minWidth), maxWidth);
      const left = Math.min(
        Math.max(rect.right - width, MENU_MARGIN),
        Math.max(MENU_MARGIN, viewportWidth - MENU_MARGIN - width)
      );
      menuStyle.value = {
        left: `${left}px`,
        minWidth: `${minWidth}px`,
        maxWidth: `${maxWidth}px`,
        maxHeight: `${available}px`,
        top: up ? 'auto' : `${rect.bottom + MENU_GAP}px`,
        bottom: up ? `${viewportHeight - rect.top + MENU_GAP}px` : 'auto'
      };
    }

    function closeMenu(restoreFocus = false) {
      if (!open.value) return;
      open.value = false;
      if (restoreFocus) focusToggle();
    }

    async function openMenu() {
      open.value = true;
      updateMenuPosition();
      await nextTick();
      updateMenuPosition();
      const options = menuOptionButtons();
      const target = options.find(option => option.classList.contains('active')) || options[0];
      target?.focus();
      scrollSelectedIntoView();
    }

    function toggle() {
      if (props.disabled || !hasMenu.value) return;
      if (open.value) {
        closeMenu();
        return;
      }
      openMenu();
    }

    function runSelected() {
      if (props.disabled) return;
      const current = selectedOption.value;
      if (!current) return;
      open.value = false;
      emit('action', current.value);
    }

    function choose(option) {
      if (props.disabled) return;
      open.value = false;
      focusToggle();
      emit('update:modelValue', option.value);
    }

    function handleToggleKeydown(event) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      if (props.disabled || !hasMenu.value || open.value) return;
      event.preventDefault();
      openMenu();
    }

    function handleMenuKeydown(event) {
      if (!open.value) return;
      const options = menuOptionButtons();
      if (!options.length) return;
      const current = options.indexOf(document.activeElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        options[(current + 1 + options.length) % options.length].focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        options[current <= 0 ? options.length - 1 : current - 1].focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        options[0].focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        options[options.length - 1].focus();
      } else if (event.key === 'Tab') {
        closeMenu(true);
      }
    }

    function handleOutsideClick(event) {
      if (!open.value) return;
      if (root.value && root.value.contains(event.target)) return;
      if (menu.value && menu.value.contains(event.target)) return;
      closeMenu();
    }

    function handleViewportChange() {
      if (open.value) updateMenuPosition();
    }

    function handleKeydown(event) {
      if (!open.value || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    }

    onMounted(() => {
      document.addEventListener('click', handleOutsideClick);
      document.addEventListener('scroll', handleViewportChange, true);
      document.addEventListener('keydown', handleKeydown);
      window.addEventListener('resize', handleViewportChange);
    });

    onBeforeUnmount(() => {
      document.removeEventListener('click', handleOutsideClick);
      document.removeEventListener('scroll', handleViewportChange, true);
      document.removeEventListener('keydown', handleKeydown);
      window.removeEventListener('resize', handleViewportChange);
    });

    watch(() => props.disabled, value => {
      if (value) closeMenu();
    });

    watch(hasMenu, value => {
      if (!value) closeMenu();
    });

    return {
      root,
      menu,
      toggleButton,
      open,
      menuStyle,
      normalizedOptions,
      selectedOption,
      hasMenu,
      isSelected,
      toggle,
      runSelected,
      choose,
      handleToggleKeydown,
      handleMenuKeydown
    };
  },
  template: `
    <div ref="root" class="split-button" :class="{ 'split-button-disabled': disabled }">
      <button
        type="button"
        class="btn btn-secondary split-button-main"
        :title="selectedOption ? selectedOption.title : ''"
        :aria-label="selectedOption ? selectedOption.title : ''"
        :disabled="disabled || !selectedOption"
        @click="runSelected"
      >
        <span class="split-button-label">{{ selectedOption ? selectedOption.label : '' }}</span>
        <span v-if="icon" class="icon" :class="icon" aria-hidden="true"></span>
      </button>
      <button
        v-if="hasMenu"
        ref="toggleButton"
        type="button"
        class="btn btn-secondary split-button-toggle"
        :class="{ open }"
        :disabled="disabled"
        :title="menuLabel"
        :aria-label="menuLabel"
        aria-haspopup="menu"
        :aria-expanded="open ? 'true' : 'false'"
        @click="toggle"
        @keydown="handleToggleKeydown"
      >
        <span class="icon icon-chevron" aria-hidden="true"></span>
      </button>
      <teleport to="body">
        <div v-if="open" ref="menu" class="split-button-menu" :style="menuStyle" role="menu" :aria-label="menuLabel" @keydown="handleMenuKeydown">
          <button
            v-for="option in normalizedOptions"
            :key="option.value"
            type="button"
            class="split-button-option"
            :class="{ active: isSelected(option) }"
            role="menuitemradio"
            :aria-checked="isSelected(option) ? 'true' : 'false'"
            :title="option.title"
            tabindex="-1"
            @mousedown.prevent
            @click="choose(option)"
          >
            <span>{{ option.label }}</span>
          </button>
        </div>
      </teleport>
    </div>
  `
};
