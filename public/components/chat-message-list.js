import { buildOffsets, estimateMessageHeight, findWindow } from '../virtual-window.js';
import { scrollIntent } from '../scroll-intent.js';

const MIN_MOUNTED_MESSAGES = 120;
const AVG_MESSAGE_HEIGHT = 200;
const MIN_MOUNTED_HEIGHT = 20000;
const OVERSCAN = 1000;
const MIN_VIEWPORT = 320;

// Observer-driven writes are deferred to animation frames; writing spacers or scroll positions inside ResizeObserver callbacks triggers loop errors.
function nextFrame(callback) {
  return typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame(callback)
    : setTimeout(callback, 0);
}

function cancelFrame(handle) {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
  else clearTimeout(handle);
}

export default {
  name: 'ChatMessageList',
  props: {
    messages: { type: Array, required: true },
    chatKey: { type: [String, Number], default: '' },
    layoutKey: { type: String, default: '' },
    minMountedMessages: { type: Number, default: MIN_MOUNTED_MESSAGES },
    selectedMessageIndex: { type: Number, default: null },
    messageMenuIndex: { type: Number, default: null },
    draftOpen: { type: Boolean, default: false },
    follow: { type: Boolean, default: false }
  },
  directives: {
    measure: {
      mounted(element, binding) {
        binding.instance?.registerItem(binding.value, element);
      },
      updated(element, binding) {
        if (binding.value === binding.oldValue) return;
        binding.instance?.unregisterItem(binding.oldValue, element);
        binding.instance?.registerItem(binding.value, element);
      },
      unmounted(element, binding) {
        binding.instance?.unregisterItem(binding.value, element);
      }
    }
  },
  data() {
    return {
      range: { start: 0, end: 0 },
      topSpacer: 0,
      bottomSpacer: 0
    };
  },
  computed: {
    visibleMessages() {
      const end = Math.min(this.range.end, this.messages.length);
      return this.messages.slice(this.range.start, end);
    }
  },
  created() {
    this.model = { items: [], heights: [], baseHeights: [], measured: [], offsets: [0], total: 0, factor: 1 };
    this.disposed = false;
    this.scroller = null;
    this.itemObserver = null;
    this.scrollerObserver = null;
    this.elementByIndex = new Map();
    this.indexByElement = new Map();
    this.measureQueue = new Map();
    this.measureScheduled = false;
    this.measureFrame = 0;
    this.scrollFrame = 0;
    this.revealing = false;
    this.editAnchorIndex = null;
    this.layoutChangePending = false;
    this.windowChangePending = false;
    this.lastScrollerWidth = 0;
    this.lastScrollerHeight = 0;
    this.overlapObserver = null;
    this.avatarOverlapScheduled = false;
    this.avatarOverlapFrame = 0;
    this.$watch(() => [this.messages, this.messages.length], () => this.onMessagesChanged());
  },
  mounted() {
    this.scroller = this.$el.closest('.messages');
    this.attachScroller();
    this.syncModel(true);
    if (this.messages.length > 0) {
      this.updateWindow(true);
      this.$nextTick(() => {
        this.observeMountedItems();
        this.pinBottom();
        this.scheduleAvatarOverlapUpdate();
      });
    }
  },
  beforeUnmount() {
    this.disposed = true;
    this.scroller?.removeEventListener('scroll', this.onScroll);
    this.itemObserver?.disconnect();
    this.overlapObserver?.disconnect();
    this.scrollerObserver?.disconnect();
    if (this.scrollFrame) cancelFrame(this.scrollFrame);
    if (this.measureFrame) cancelFrame(this.measureFrame);
    if (this.avatarOverlapFrame) cancelFrame(this.avatarOverlapFrame);
    this.scroller = null;
  },
  watch: {
    chatKey() {
      this.onChatChanged();
    },
    layoutKey() {
      this.onLayoutChanged();
    },
    draftOpen() {
      this.scheduleAvatarOverlapUpdate();
    },
    minMountedMessages() {
      if (!this.hasVisibleScroller()) {
        this.windowChangePending = true;
        return;
      }
      this.updateWindow(false);
    }
  },
  methods: {
    attachScroller() {
      if (!this.scroller) return;
      this.scroller.addEventListener('scroll', this.onScroll, { passive: true });
      this.lastScrollerWidth = this.scroller.clientWidth;
      this.lastScrollerHeight = this.scroller.clientHeight;
      if (typeof ResizeObserver === 'function') {
        this.scrollerObserver = new ResizeObserver(() => this.onScrollerResize());
        this.scrollerObserver.observe(this.scroller);
      }
    },
    ensureObserver() {
      if (this.disposed) return false;
      if (typeof ResizeObserver !== 'function') return false;
      if (!this.itemObserver) {
        this.itemObserver = new ResizeObserver(entries => this.onItemsResized(entries));
      }
      return true;
    },
    ensureOverlapObserver() {
      if (this.disposed) return false;
      if (typeof ResizeObserver !== 'function') return false;
      if (!this.overlapObserver) {
        this.overlapObserver = new ResizeObserver(() => this.scheduleAvatarOverlapUpdate());
      }
      return true;
    },
    onScrollerResize() {
      if (!this.scroller) return;
      const width = this.scroller.clientWidth;
      const height = this.scroller.clientHeight;
      // Hidden tabs report zero sizes; ignore them so measurements survive tab switches.
      if (width <= 0 || height <= 0) return;
      if (this.layoutChangePending) {
        this.layoutChangePending = false;
        this.windowChangePending = false;
        this.lastScrollerWidth = width;
        this.lastScrollerHeight = height;
        this.onLayoutChanged();
        return;
      }
      if (this.windowChangePending) {
        this.windowChangePending = false;
        this.lastScrollerWidth = width;
        this.lastScrollerHeight = height;
        this.updateWindow(false);
        return;
      }
      if (width !== this.lastScrollerWidth) {
        this.lastScrollerWidth = width;
        this.lastScrollerHeight = height;
        this.onLayoutChanged();
        return;
      }
      if (height !== this.lastScrollerHeight) {
        this.lastScrollerHeight = height;
        this.updateWindow(false);
      }
      this.scheduleAvatarOverlapUpdate();
    },
    onScroll() {
      if (this.scrollFrame) return;
      this.scrollFrame = nextFrame(() => {
        this.scrollFrame = 0;
        this.updateWindow(false);
      });
    },
    shouldPinBottom() {
      // Trust follow alone and do not recheck scroll position: growth raises scrollHeight before the observer runs, so a bottom gap would look like unfollow.
      return this.follow && !this.revealing && !Number.isInteger(this.editAnchorIndex);
    },
    viewportHeight() {
      const height = this.lastScrollerHeight > 0 ? this.lastScrollerHeight : (this.scroller?.clientHeight || 0);
      return Math.max(MIN_VIEWPORT, height);
    },
    hasVisibleScroller() {
      return Boolean(this.scroller && this.scroller.clientWidth > 0 && this.scroller.clientHeight > 0);
    },
    syncModel(reset = false) {
      const messages = this.messages;
      const count = messages.length;
      const previous = this.model;
      const sameLength = !reset && previous.items.length === count;
      const items = [];
      const heights = [];
      const baseHeights = [];
      const measured = [];
      const factor = reset ? 1 : (previous.factor || 1);
      let remeasureMounted = false;
      for (let index = 0; index < count; index += 1) {
        const message = messages[index];
        items.push(message);
        if (!reset && index < previous.items.length && previous.items[index] === message) {
          baseHeights.push(previous.baseHeights[index] ?? previous.heights[index]);
          heights.push(previous.heights[index]);
          measured.push(previous.measured[index] === true);
        } else {
          const base = estimateMessageHeight(message);
          baseHeights.push(base);
          const carried = sameLength && previous.measured[index] ? previous.heights[index] : null;
          heights.push(carried !== null ? carried : Math.max(90, Math.min(20000, base * factor)));
          measured.push(false);
          // A reused mounted article can keep its old size, so ResizeObserver alone would leave the stale estimate.
          if (!reset && this.elementByIndex.has(index)) remeasureMounted = true;
        }
      }
      const offsets = buildOffsets(heights);
      this.model = {
        items,
        heights,
        baseHeights,
        measured,
        offsets,
        total: count > 0 ? offsets[count] : 0,
        factor
      };
      if (remeasureMounted) {
        this.$nextTick(() => this.measureMountedItems());
      }
    },
    onMessagesChanged() {
      this.syncModel(false);
      this.scheduleAvatarOverlapUpdate();
      if (this.shouldPinBottom()) {
        this.updateWindow(true);
        this.scheduleBottomAndMeasure();
        return;
      }
      this.updateWindow(false);
    },
    onChatChanged() {
      this.revealing = false;
      this.editAnchorIndex = null;
      this.layoutChangePending = false;
      this.windowChangePending = false;
      this.measureQueue.clear();
      this.elementByIndex.clear();
      this.indexByElement.clear();
      this.itemObserver?.disconnect();
      this.itemObserver = null;
      this.overlapObserver?.disconnect();
      this.overlapObserver = null;
      this.syncModel(true);
      if (this.messages.length === 0) return;
      this.updateWindow(true);
      this.scheduleBottomAndMeasure();
      this.scheduleAvatarOverlapUpdate();
    },
    onLayoutChanged() {
      if (this.scroller && (this.scroller.clientWidth <= 0 || this.scroller.clientHeight <= 0)) {
        this.layoutChangePending = true;
        return;
      }
      const pin = this.shouldPinBottom();
      const anchor = pin ? null : this.captureAnchor();
      this.model.factor = 1;
      for (let index = 0; index < this.model.heights.length; index += 1) {
        const base = estimateMessageHeight(this.model.items[index]);
        this.model.baseHeights[index] = base;
        this.model.heights[index] = base;
        this.model.measured[index] = false;
      }
      this.model.offsets = buildOffsets(this.model.heights);
      this.model.total = this.model.offsets[this.model.offsets.length - 1] || 0;
      this.measureQueue.clear();
      if (anchor) {
        const targetScrollTop = Math.max(0, this.model.offsets[anchor.index] - anchor.top);
        this.setWindowForOffset(targetScrollTop, anchor.index);
      } else {
        this.updateWindow(pin);
      }
      this.$nextTick(() => {
        if (this.disposed) return;
        if (pin) this.pinBottom();
        else if (anchor) this.restoreAnchor(anchor);
        this.measureMountedItems();
      });
    },
    scheduleBottomAndMeasure() {
      this.$nextTick(() => {
        this.observeMountedItems();
        this.pinBottom();
      });
    },
    updateWindow(startAtEnd = false) {
      const count = this.messages.length;
      if (count === 0) {
        if (this.range.start !== 0 || this.range.end !== 0) this.range = { start: 0, end: 0 };
        this.topSpacer = 0;
        this.bottomSpacer = 0;
        return;
      }
      const viewport = this.viewportHeight();
      let scrollTop = this.scroller?.scrollTop || 0;
      if (startAtEnd) scrollTop = Math.max(0, this.model.total - viewport);
      this.setWindowForOffset(scrollTop);
    },
    scheduleFallbackMeasure() {
      if (typeof ResizeObserver === 'function') return;
      this.$nextTick(() => this.measureMountedItems());
    },
    registerItem(index, element) {
      if (!Number.isInteger(index) || !element) return;
      const previous = this.elementByIndex.get(index);
      if (previous && previous !== element) this.unregisterItem(index, previous);
      this.elementByIndex.set(index, element);
      this.indexByElement.set(element, index);
      const meta = element.querySelector?.('.message-gutter-meta');
      if (meta && this.ensureOverlapObserver()) this.overlapObserver.observe(meta);
      if (!this.ensureObserver()) return;
      this.itemObserver.observe(element);
    },
    unregisterItem(index, element) {
      this.indexByElement.delete(element);
      if (this.elementByIndex.get(index) === element) this.elementByIndex.delete(index);
      const meta = element.querySelector?.('.message-gutter-meta');
      if (meta) this.overlapObserver?.unobserve(meta);
      this.itemObserver?.unobserve(element);
    },
    observeMountedItems() {
      if (!this.ensureObserver()) {
        this.measureMountedItems();
        this.scheduleAvatarOverlapUpdate();
        return;
      }
      for (const element of this.elementByIndex.values()) {
        this.itemObserver.observe(element);
        const meta = element.querySelector?.('.message-gutter-meta');
        if (meta && this.ensureOverlapObserver()) this.overlapObserver.observe(meta);
      }
      this.scheduleAvatarOverlapUpdate();
    },
    measureMountedItems() {
      if (this.disposed) return;
      for (const [index, element] of this.elementByIndex) {
        const height = element.getBoundingClientRect().height;
        if (Number.isFinite(height) && height > 0) this.measureQueue.set(index, height);
      }
      if (this.measureQueue.size > 0) this.scheduleMeasure();
    },
    onItemsResized(entries) {
      for (const entry of entries) {
        const index = this.indexByElement.get(entry.target);
        if (!Number.isInteger(index)) continue;
        const block = entry.borderBoxSize?.[0]?.blockSize
          ?? entry.borderBoxSize?.blockSize
          ?? entry.contentRect?.height;
        if (!Number.isFinite(block) || block <= 0) continue;
        this.measureQueue.set(index, block);
      }
      this.scheduleMeasure();
      this.scheduleAvatarOverlapUpdate();
    },
    scheduleAvatarOverlapUpdate() {
      if (this.disposed || this.avatarOverlapScheduled) return;
      this.avatarOverlapScheduled = true;
      this.avatarOverlapFrame = nextFrame(() => {
        this.avatarOverlapFrame = 0;
        this.avatarOverlapScheduled = false;
        if (!this.disposed) this.updateAvatarOverlaps();
      });
    },
    updateAvatarOverlaps() {
      const root = this.scroller || this.$el;
      if (!root || typeof root.querySelectorAll !== 'function') return;
      let previousMetaBottom = -Infinity;
      for (const gutter of root.querySelectorAll('.message-gutter')) {
        const avatar = gutter.querySelector('.avatar');
        if (avatar) {
          const avatarRect = avatar.getBoundingClientRect();
          const overlaps = avatarRect.height > 0 && previousMetaBottom > avatarRect.top + 0.5;
          if (overlaps) {
            if (gutter.dataset.avatarGlass !== 'true') gutter.dataset.avatarGlass = 'true';
          } else if (gutter.hasAttribute('data-avatar-glass')) {
            gutter.removeAttribute('data-avatar-glass');
          }
        }
        const meta = gutter.querySelector('.message-gutter-meta');
        if (meta) {
          const metaRect = meta.getBoundingClientRect();
          previousMetaBottom = metaRect.height > 0 ? metaRect.bottom : -Infinity;
        }
      }
    },
    scheduleMeasure() {
      if (this.measureScheduled) return;
      this.measureScheduled = true;
      this.measureFrame = nextFrame(() => {
        this.measureFrame = 0;
        this.measureScheduled = false;
        this.applyMeasurements();
      });
    },
    recalculateEstimates() {
      // Changing estimates above an edit anchor would move the message being edited.
      if (Number.isInteger(this.editAnchorIndex)) return;
      let baseTotal = 0;
      let measuredTotal = 0;
      for (let index = 0; index < this.model.heights.length; index += 1) {
        if (!this.model.measured[index]) continue;
        baseTotal += this.model.baseHeights[index];
        measuredTotal += this.model.heights[index];
      }
      const factor = baseTotal > 0
        ? Math.min(6, Math.max(0.4, measuredTotal / baseTotal))
        : 1;
      this.model.factor = factor;
      for (let index = 0; index < this.model.heights.length; index += 1) {
        if (this.model.measured[index]) continue;
        this.model.heights[index] = Math.max(90, Math.min(20000, this.model.baseHeights[index] * factor));
      }
    },
    applyMeasurements() {
      if (this.disposed || !this.scroller || this.measureQueue.size === 0) return;
      const changes = this.measureQueue;
      this.measureQueue = new Map();
      const updates = [];
      for (const [index, height] of changes) {
        if (index < 0 || index >= this.model.heights.length) continue;
        if (this.model.measured[index] && Math.abs(this.model.heights[index] - height) < 0.5) continue;
        updates.push([index, height]);
      }
      if (updates.length === 0) return;
      const pin = this.shouldPinBottom();
      const anchorIndex = pin ? null : this.viewportAnchorIndex();
      const aboveChanged = anchorIndex !== null && updates.some(([index]) => index < anchorIndex);
      // When every message above the viewport is measured, an offsets delta avoids reading layout during the correction.
      const offsetAnchor = aboveChanged
        && !Number.isInteger(this.editAnchorIndex)
        && !this.scrollerHasFocus()
        && this.mountedAboveAreMeasured(anchorIndex, updates);
      const anchor = aboveChanged && !offsetAnchor ? this.captureAnchor() : null;
      const previousOffset = offsetAnchor ? this.model.offsets[anchorIndex] : 0;
      for (const [index, height] of updates) {
        this.model.heights[index] = height;
        this.model.measured[index] = true;
      }
      this.recalculateEstimates();
      this.model.offsets = buildOffsets(this.model.heights);
      this.model.total = this.model.offsets[this.model.offsets.length - 1] || 0;
      this.scheduleAvatarOverlapUpdate();
      const delta = offsetAnchor ? this.model.offsets[anchorIndex] - previousOffset : 0;
      const viewport = this.viewportHeight();
      const targetScrollTop = pin
        ? Math.max(0, this.model.total - viewport)
        : (anchor
          ? Math.max(0, this.model.offsets[anchor.index] - anchor.top)
          : Math.max(0, this.scroller.scrollTop + delta));
      this.setWindowForOffset(targetScrollTop, pin ? null : (anchor?.index ?? anchorIndex));
      if (pin || anchor) {
        this.$nextTick(() => {
          if (pin) this.pinBottom();
          else if (anchor) this.restoreAnchor(anchor);
        });
      } else if (delta !== 0) {
        this.$nextTick(() => {
          if (this.disposed) return;
          this.scroller.scrollTop += delta;
          scrollIntent.noteProgrammatic(this.scroller.scrollTop);
        });
      }
    },
    viewportAnchorIndex() {
      if (!this.scroller) return null;
      return findWindow(this.model.offsets, this.scroller.scrollTop, 0, 0).start;
    },
    mountedAboveAreMeasured(anchorIndex, updates) {
      const pending = new Set(updates.map(update => update[0]));
      for (const index of this.elementByIndex.keys()) {
        if (index < anchorIndex && !this.model.measured[index] && !pending.has(index)) return false;
      }
      return true;
    },
    scrollerHasFocus() {
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      return Boolean(active && this.scroller && this.scroller.contains(active));
    },
    captureAnchor() {
      const scroller = this.scroller;
      if (!scroller) return null;
      const scrollerRect = scroller.getBoundingClientRect();
      if (Number.isInteger(this.editAnchorIndex)) {
        const element = this.elementByIndex.get(this.editAnchorIndex);
        if (element) {
          return {
            index: this.editAnchorIndex,
            top: element.getBoundingClientRect().top - scrollerRect.top
          };
        }
      }
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      if (active && scroller.contains(active)) {
        const article = active.closest?.('[data-message-index]');
        const index = article ? this.indexByElement.get(article) : undefined;
        if (Number.isInteger(index) && this.elementByIndex.get(index) === article) {
          return { index, top: article.getBoundingClientRect().top - scrollerRect.top };
        }
      }
      let best = null;
      for (const [index, element] of this.elementByIndex) {
        const rect = element.getBoundingClientRect();
        if (rect.bottom <= scrollerRect.top + 1) continue;
        const top = rect.top - scrollerRect.top;
        if (!best || top < best.top) best = { index, top };
      }
      return best;
    },
    restoreAnchor(anchor) {
      const scroller = this.scroller;
      if (!scroller) return;
      const element = this.elementByIndex.get(anchor.index);
      if (!element) return;
      const scrollerRect = scroller.getBoundingClientRect();
      const top = element.getBoundingClientRect().top - scrollerRect.top;
      const delta = top - anchor.top;
      if (Math.abs(delta) < 0.5) return;
      scroller.scrollTop += delta;
      scrollIntent.noteProgrammatic(scroller.scrollTop);
    },
    pinBottom() {
      if (this.disposed) return;
      const scroller = this.scroller;
      if (!scroller) return;
      scroller.scrollTop = scroller.scrollHeight;
      scrollIntent.noteProgrammatic(scroller.scrollTop);
    },
    setWindowForOffset(scrollTop, keepIndex = null) {
      const viewport = this.viewportHeight();
      // Cap the extra mounted messages when messages are tall; raising this limit or minMountedMessages requires re-measuring heavy chats.
      const maxHeight = Math.max(MIN_MOUNTED_HEIGHT, this.minMountedMessages * AVG_MESSAGE_HEIGHT);
      const window = findWindow(this.model.offsets, scrollTop, viewport, OVERSCAN, this.minMountedMessages, maxHeight);
      let start = window.start;
      let end = window.end;
      if (Number.isInteger(keepIndex) && keepIndex >= 0 && keepIndex < this.messages.length) {
        start = Math.min(start, keepIndex);
        end = Math.max(end, keepIndex + 1);
      }
      const changed = start !== this.range.start || end !== this.range.end;
      if (changed) this.range = { start, end };
      this.topSpacer = this.model.offsets[start];
      this.bottomSpacer = this.model.total - this.model.offsets[end];
      if (changed) {
        this.scheduleFallbackMeasure();
        this.scheduleAvatarOverlapUpdate();
      }
    },
    scrollToIndex(index) {
      if (!Number.isInteger(index) || index < 0 || index >= this.messages.length) return;
      const scroller = this.scroller;
      if (!scroller) return;
      const existing = this.elementByIndex.get(index)
        || this.$el.querySelector(`[data-message-index="${index}"]`);
      if (existing) {
        if (typeof existing.scrollIntoView === 'function') {
          existing.scrollIntoView({ block: 'nearest' });
          scrollIntent.noteProgrammatic(scroller.scrollTop);
        }
        this.updateWindow(false);
        return;
      }
      this.revealing = true;
      this.syncModelIfNeeded();
      const targetTop = this.model.offsets[index];
      const viewport = this.viewportHeight();
      const margin = Math.min(80, Math.round(viewport / 4));
      scroller.scrollTop = Math.max(0, targetTop - margin);
      scrollIntent.noteProgrammatic(scroller.scrollTop);
      this.setWindowForOffset(scroller.scrollTop, index);
      this.attemptReveal(index, 0, this.chatKey);
    },
    attemptReveal(index, pass, chatKey = this.chatKey) {
      this.$nextTick(() => {
        if (this.disposed || this.chatKey !== chatKey) {
          this.revealing = false;
          return;
        }
        const scroller = this.scroller;
        const element = this.elementByIndex.get(index);
        if (!scroller || !element) {
          if (pass < 2) this.attemptReveal(index, pass + 1, chatKey);
          else this.revealing = false;
          return;
        }
        const scrollerRect = scroller.getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        const top = rect.top - scrollerRect.top;
        const bottom = rect.bottom - scrollerRect.top;
        let delta = 0;
        if (top < 0) delta = top - 24;
        else if (rect.height <= scroller.clientHeight && bottom > scroller.clientHeight) {
          delta = bottom - scroller.clientHeight + 24;
        }
        if (Math.abs(delta) >= 1) {
          scroller.scrollTop += delta;
          scrollIntent.noteProgrammatic(scroller.scrollTop);
        }
        if (Math.abs(delta) >= 1 && pass < 2) this.attemptReveal(index, pass + 1, chatKey);
        else this.revealing = false;
      });
    },
    syncModelIfNeeded() {
      if (this.model.items.length !== this.messages.length) this.syncModel(false);
    },
    setAnchor(index) {
      this.editAnchorIndex = Number.isInteger(index) ? index : null;
    }
  },
  template: `
    <div class="message-list">
      <div class="message-list-spacer" :style="{ height: topSpacer + 'px' }" aria-hidden="true"></div>
      <chat-message
        v-for="(message, offset) in visibleMessages"
        :key="chatKey + ':' + (range.start + offset)"
        :message="message"
        :index="range.start + offset"
        :selected="selectedMessageIndex === range.start + offset"
        :menu-open="messageMenuIndex === range.start + offset"
        :last="!draftOpen && range.start + offset === messages.length - 1"
        v-measure="range.start + offset"
      ></chat-message>
      <div class="message-list-spacer" :style="{ height: bottomSpacer + 'px' }" aria-hidden="true"></div>
    </div>
  `
};
