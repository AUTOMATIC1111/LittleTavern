import { nextTick, onBeforeUnmount, ref } from 'vue';

let openHelp = null;
let helpSequence = 0;

export default {
  name: 'SettingHelp',
  props: {
    text: {
      type: String,
      required: true
    },
    label: {
      type: String,
      default: ''
    }
  },
  setup() {
    const button = ref(null);
    const popover = ref(null);
    const open = ref(false);
    const placed = ref(false);
    const placement = ref('below');
    const popoverStyle = ref({});
    const helpId = `setting-help-${++helpSequence}`;
    let pinned = false;
    let hovering = false;

    function removeListeners() {
      if (typeof document === 'undefined') return;
      document.removeEventListener('click', outsideClick, true);
      document.removeEventListener('keydown', onKeydown);
      document.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    }

    function hide() {
      pinned = false;
      if (!open.value) return;
      open.value = false;
      placed.value = false;
      removeListeners();
      if (openHelp === api) openHelp = null;
    }

    function close() {
      hovering = false;
      hide();
    }

    function outsideClick(event) {
      if (button.value?.contains(event.target) || popover.value?.contains(event.target)) return;
      close();
    }

    function onKeydown(event) {
      if (event.key === 'Escape') close();
    }

    function installListeners() {
      if (typeof document === 'undefined') return;
      removeListeners();
      document.addEventListener('click', outsideClick, true);
      document.addEventListener('keydown', onKeydown);
      document.addEventListener('scroll', close, true);
      window.addEventListener('resize', close);
    }

    function place() {
      const anchor = button.value?.getBoundingClientRect?.();
      if (!anchor || typeof window === 'undefined') {
        placed.value = true;
        return;
      }
      popoverStyle.value = {
        left: `${anchor.left}px`,
        top: `${anchor.bottom + 8}px`
      };
      nextTick(() => {
        if (!open.value) return;
        const element = popover.value;
        if (!element) return;
        const margin = 8;
        const gap = 5;
        const border = 1;
        const arrowSize = 8;
        const width = element.offsetWidth;
        const height = element.offsetHeight;
        const maxLeft = Math.max(margin, window.innerWidth - width - margin);
        const maxTop = Math.max(margin, window.innerHeight - height - margin);
        const anchorCenterX = anchor.left + anchor.width / 2;
        const anchorCenterY = anchor.top + anchor.height / 2;
        const belowLeft = anchor.left - 18;
        const fitsBelow = anchor.bottom + gap + height <= window.innerHeight - margin;
        const fitsAbove = anchor.top - gap - height >= margin;
        const belowClamped = belowLeft < margin || belowLeft + width > window.innerWidth - margin;
        const sideCenteredVertically = anchorCenterY - height / 2 >= margin && anchorCenterY + height / 2 <= window.innerHeight - margin;
        const fitsRight = sideCenteredVertically && anchor.right + gap + width <= window.innerWidth - margin;
        const fitsLeft = sideCenteredVertically && anchor.left - gap - width >= margin;
        const nearLeft = anchor.left < 96;
        const nearRight = window.innerWidth - anchor.right < 96;
        let nextPlacement = 'below';
        if (nearLeft && fitsRight) nextPlacement = 'right';
        else if (nearRight && fitsLeft) nextPlacement = 'left';
        else if (!fitsBelow && fitsAbove) nextPlacement = 'above';
        else if (belowClamped && fitsRight) nextPlacement = 'right';
        else if (belowClamped && fitsLeft) nextPlacement = 'left';
        else if (!fitsBelow && fitsRight) nextPlacement = 'right';
        else if (!fitsBelow && fitsLeft) nextPlacement = 'left';
        let left;
        let top;
        let arrowOffset;
        if (nextPlacement === 'right') {
          left = Math.min(anchor.right + gap, maxLeft);
          top = Math.min(Math.max(margin, anchorCenterY - height / 2), maxTop);
          arrowOffset = Math.min(Math.max(10, anchorCenterY - top - border - arrowSize / 2), Math.max(10, height - arrowSize - 10));
        } else if (nextPlacement === 'left') {
          left = Math.max(margin, anchor.left - gap - width);
          top = Math.min(Math.max(margin, anchorCenterY - height / 2), maxTop);
          arrowOffset = Math.min(Math.max(10, anchorCenterY - top - border - arrowSize / 2), Math.max(10, height - arrowSize - 10));
        } else {
          left = Math.min(Math.max(margin, belowLeft), maxLeft);
          top = nextPlacement === 'above'
            ? Math.max(margin, anchor.top - gap - height)
            : Math.min(anchor.bottom + gap, maxTop);
          arrowOffset = Math.min(Math.max(10, anchorCenterX - left - border - arrowSize / 2), Math.max(10, width - arrowSize - 10));
        }
        popoverStyle.value = {
          left: `${left}px`,
          top: `${top}px`,
          '--setting-help-arrow-offset': `${arrowOffset}px`
        };
        placement.value = nextPlacement;
        placed.value = true;
      });
    }

    function show() {
      if (open.value) return;
      if (openHelp) openHelp.close();
      open.value = true;
      placed.value = false;
      openHelp = api;
      place();
      nextTick(() => {
        if (open.value) installListeners();
      });
    }

    function onPointerEnter(event) {
      if (event.pointerType === 'touch') return;
      hovering = true;
      show();
    }

    function onPointerLeave(event) {
      if (event.pointerType === 'touch') return;
      hovering = false;
      if (!pinned) hide();
    }

    function onFocus() {
      if (!hovering) show();
    }

    function onBlur() {
      if (!pinned && !hovering) hide();
    }

    function toggle(event) {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      if (open.value) {
        if (!pinned) {
          pinned = true;
          return;
        }
        hide();
        return;
      }
      pinned = true;
      show();
    }

    const api = { close };
    onBeforeUnmount(close);

    return {
      button,
      popover,
      open,
      placed,
      placement,
      popoverStyle,
      helpId,
      toggle,
      onPointerEnter,
      onPointerLeave,
      onFocus,
      onBlur
    };
  },
  template: `
    <span class="setting-help">
      <button
        ref="button"
        type="button"
        class="setting-help-button"
        :aria-expanded="open"
        :aria-controls="helpId"
        :aria-label="label ? 'Show explanation for ' + label : 'Show explanation'"
        @pointerenter="onPointerEnter"
        @pointerleave="onPointerLeave"
        @focus="onFocus"
        @blur="onBlur"
        @click.prevent.stop="toggle"
        @mousedown.prevent.stop
      >
        <span class="icon icon-question" aria-hidden="true"></span>
      </button>
      <teleport to="body">
        <div
          v-if="open"
          :id="helpId"
          ref="popover"
          class="setting-help-popover"
          :class="{ 'is-placed': placed, 'is-above': placement === 'above', 'is-right': placement === 'right', 'is-left': placement === 'left' }"
          role="tooltip"
          :style="popoverStyle"
          @click.stop
        >{{ text }}</div>
      </teleport>
    </span>
  `
};
