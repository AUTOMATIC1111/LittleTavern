export default {
  name: 'ReorderableList',
  props: {
    items: { type: Array, required: true },
    itemSelector: { type: String, required: true },
    layout: { type: String, default: 'list' }
  },
  emits: ['reorder'],
  template: `
    <div class="reorderable-list" @dragover.prevent="onDragOver" @drop.prevent="onDrop">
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
    start(index, event) {
      if (index < 0 || index >= this.items.length) return;
      this.dragIndex = index;
      this.dropIndex = null;
      this.dragging = true;
      if (event?.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(index));
      }
    },
    end() {
      this.dragIndex = null;
      this.dropIndex = null;
      this.dragging = false;
      this.dropIndicatorTop = 0;
    },
    onDragOver(event) {
      if (!this.dragging) return;
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      if (this.layout === 'grid') this.updateGridDrop(event);
      else this.updateListDrop(event);
    },
    updateListDrop(event) {
      const elements = [...event.currentTarget.querySelectorAll(this.itemSelector)];
      const rects = elements.map(element => element.getBoundingClientRect());
      if (!rects.length) return;
      const listRect = event.currentTarget.getBoundingClientRect();
      const scrollTop = event.currentTarget.scrollTop || 0;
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
    updateGridDrop(event) {
      const elements = [...event.currentTarget.querySelectorAll(this.itemSelector)];
      const rects = elements.map(element => element.getBoundingClientRect());
      if (!rects.length) return;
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
      const to = this.dropIndex;
      this.end();
      this.$emit('reorder', { from, to });
    }
  }
};
