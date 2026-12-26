// Keep overdrag inside a horizontal band so dragging into an unrelated column does not reorder.
const OVERDRAG_X_MARGIN = 120;

export default {
  name: 'ReorderableList',
  props: {
    items: { type: Array, required: true },
    itemSelector: { type: String, required: true },
    layout: { type: String, default: 'list' }
  },
  emits: ['reorder'],
  template: `
    <div ref="root" class="reorderable-list" @dragover.prevent="onDragOver" @drop.prevent="onDrop">
      <slot
        :dragging-index="dragIndex"
        :drop-index="dropIndex"
        :drop-marker="dropMarker"
        :would-move="wouldMove"
        :dragging="dragging"
        :start="start"
        :end="end"
      ></slot>
      <div v-if="layout === 'list' && dragging && wouldMove" class="reorder-drop-indicator" :style="{ top: dropIndicatorTop + 'px' }" aria-hidden="true"></div>
    </div>
  `,
  data() {
    return {
      dragIndex: null,
      dropIndex: null,
      dragging: false,
      dropIndicatorTop: 0
    };
  },
  computed: {
    wouldMove() {
      if (this.dragIndex === null || this.dropIndex === null) return false;
      return this.dropIndex !== this.dragIndex && this.dropIndex !== this.dragIndex + 1;
    },
    dropMarker() {
      if (!this.wouldMove) return null;
      const count = this.items.length;
      if (this.dropIndex >= count) return { index: count - 1, side: 'after' };
      return { index: this.dropIndex, side: 'before' };
    }
  },
  methods: {
    rootElement() {
      return this.$refs.root || null;
    },
    itemRects() {
      const root = this.rootElement();
      if (!root) return [];
      return [...root.querySelectorAll(this.itemSelector)].map(element => element.getBoundingClientRect());
    },
    start(index, event) {
      if (index < 0 || index >= this.items.length) return;
      this.removeDocumentListeners();
      this.dragIndex = index;
      this.dropIndex = null;
      this.dragging = true;
      this.attachDocumentListeners();
      if (event?.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(index));
      }
    },
    end() {
      this.removeDocumentListeners();
      this.dragIndex = null;
      this.dropIndex = null;
      this.dragging = false;
      this.dropIndicatorTop = 0;
    },
    attachDocumentListeners() {
      document.addEventListener('dragover', this.onDocumentDragOver);
      document.addEventListener('drop', this.onDocumentDrop);
    },
    removeDocumentListeners() {
      document.removeEventListener('dragover', this.onDocumentDragOver);
      document.removeEventListener('drop', this.onDocumentDrop);
    },
    onDragOver(event) {
      if (!this.dragging) return;
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      this.updateDrop(event);
    },
    onDocumentDragOver(event) {
      if (!this.dragging) return;
      const root = this.rootElement();
      if (!root || root.contains?.(event.target)) return;
      const rect = root.getBoundingClientRect();
      if (event.clientX < rect.left - OVERDRAG_X_MARGIN || event.clientX > rect.right + OVERDRAG_X_MARGIN) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      this.updateDrop(event);
    },
    onDocumentDrop(event) {
      if (!this.dragging) return;
      const root = this.rootElement();
      if (!root || root.contains?.(event.target)) return;
      const rect = root.getBoundingClientRect();
      if (event.clientX < rect.left - OVERDRAG_X_MARGIN || event.clientX > rect.right + OVERDRAG_X_MARGIN) return;
      event.preventDefault();
      this.onDrop();
    },
    updateDrop(event) {
      const root = this.rootElement();
      if (!root) return;
      const rects = this.itemRects();
      if (!rects.length) return;
      const listRect = root.getBoundingClientRect();
      const scrollTop = root.scrollTop || 0;

      if (event.clientY < listRect.top) {
        this.dropIndex = 0;
        this.dropIndicatorTop = rects[0].top - listRect.top + scrollTop;
        return;
      }
      if (event.clientY > listRect.bottom) {
        this.dropIndex = rects.length;
        this.dropIndicatorTop = rects[rects.length - 1].bottom - listRect.top + scrollTop;
        return;
      }

      if (this.layout === 'grid') this.updateGridDrop(event, rects);
      else this.updateListDrop(event, rects, listRect, scrollTop);
    },
    updateListDrop(event, rects, listRect, scrollTop) {
      let index = rects.length;
      for (let itemIndex = 0; itemIndex < rects.length; itemIndex += 1) {
        if (event.clientY < rects[itemIndex].top + rects[itemIndex].height / 2) {
          index = itemIndex;
          break;
        }
      }
      let top = 0;
      if (index === 0) {
        top = rects[0].top - listRect.top + scrollTop;
      } else if (index >= rects.length) {
        top = rects[rects.length - 1].bottom - listRect.top + scrollTop;
      } else {
        top = ((rects[index - 1].bottom + rects[index].top) / 2) - listRect.top + scrollTop;
      }
      this.dropIndex = index;
      this.dropIndicatorTop = top;
    },
    updateGridDrop(event, rects) {
      let nearest = 0;
      let nearestDistance = Infinity;
      rects.forEach((rect, index) => {
        const dx = event.clientX - (rect.left + rect.width / 2);
        const dy = event.clientY - (rect.top + rect.height / 2);
        const distance = dx * dx + dy * dy;
        if (distance < nearestDistance) {
          nearest = index;
          nearestDistance = distance;
        }
      });
      const rect = rects[nearest];
      const dx = event.clientX - (rect.left + rect.width / 2);
      const dy = event.clientY - (rect.top + rect.height / 2);
      const insertAfter = Math.abs(dx) >= Math.abs(dy) ? dx > 0 : dy > 0;
      this.dropIndex = nearest + (insertAfter ? 1 : 0);
    },
    onDrop() {
      if (!this.dragging || this.dragIndex === null || this.dropIndex === null || !this.wouldMove) {
        this.end();
        return;
      }
      const from = this.dragIndex;
      // `to` is the pre-removal insertion slot (0 through items.length); moveItem compensates for the removed item.
      const to = this.dropIndex;
      this.end();
      this.$emit('reorder', { from, to });
    }
  },
  beforeUnmount() {
    this.removeDocumentListeners();
  }
};
