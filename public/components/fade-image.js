export default {
  name: 'FadeImage',
  props: {
    src: { type: String, default: '' },
    alt: { type: String, default: '' }
  },
  data() {
    return {
      currentSrc: this.src || '',
      previousSrc: '',
      visible: true,
      swapTimer: null,
      clearTimer: null
    };
  },
  watch: {
    src(value) {
      const next = value || '';
      clearTimeout(this.swapTimer);
      this.swapTimer = null;
      if (next === this.currentSrc) return;
      this.swapTimer = setTimeout(() => this.swap(next), 30);
    }
  },
  beforeUnmount() {
    clearTimeout(this.swapTimer);
    clearTimeout(this.clearTimer);
  },
  updated() {
    this.checkLoaded();
  },
  methods: {
    swap(next) {
      this.swapTimer = null;
      if (next === this.currentSrc) return;
      clearTimeout(this.clearTimer);
      this.clearTimer = null;
      this.previousSrc = this.currentSrc;
      this.currentSrc = next;
      this.visible = false;
      if (!next) {
        this.previousSrc = '';
        this.visible = true;
      }
    },
    checkLoaded() {
      if (this.visible || !this.currentSrc) return;
      const img = this.$el.querySelector('.fade-image-current');
      if (img && img.complete && img.naturalWidth > 0) this.reveal();
    },
    reveal() {
      if (this.visible || !this.currentSrc) return;
      const src = this.currentSrc;
      requestAnimationFrame(() => {
        if (this.currentSrc !== src) return;
        this.visible = true;
        clearTimeout(this.clearTimer);
        this.clearTimer = setTimeout(() => {
          if (this.currentSrc === src) this.previousSrc = '';
          this.clearTimer = null;
        }, 260);
      });
    },
    failed() {
      if (!this.previousSrc) {
        this.visible = true;
        return;
      }
      this.currentSrc = this.previousSrc;
      this.previousSrc = '';
      this.visible = true;
    }
  },
  template: `
    <span class="fade-image" :class="{ 'has-previous': Boolean(previousSrc) }">
      <img v-if="previousSrc" :src="previousSrc" alt="" aria-hidden="true" class="fade-image-previous">
      <img v-if="currentSrc" :key="currentSrc" :src="currentSrc" :alt="alt" class="fade-image-current" :class="{ visible }" @load="reveal" @error="failed">
    </span>
  `
};
