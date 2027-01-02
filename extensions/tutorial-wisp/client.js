import { activeSwipeIndex, messageRenderParts } from '@tavern/message-view';
import {
  buildTutorialCalloutGeometry,
  calloutMarkup,
  selectorRelaxations,
  tutorialCalloutFromPart,
  tutorialSidebarAnchorSide
} from './line.js';
const TOOL_ID = 'tutorial-line';
const TOOL_NAME = 'tutorial-line';
const WISP_UI_OVERRIDE_KEY = 'group:ui';
const patchedWispToolCharacters = new Set();
const ANCHOR_PANEL_ID = 'tutorial-wisp.anchor';
const OVERLAY_CLASS = 'tutorial-wisp-overlay';
const OVERLAY_SVG_CLASS = 'tutorial-wisp-overlay-svg';

const callouts = new Map();
const pointerPosition = { x: null, y: null, kind: '' };
const observedTargets = new Set();
let overlay = null;
let overlayMarkup = '';
let frame = 0;
let pendingFullDraw = false;
let layoutEntries = [];
let currentActiveIndex = -1;
let mutations = null;
let resizes = null;
let listenersInstalled = false;
let pointerTracking = false;

function pointerFromEvent(event, includeTouch) {
  if (!event) return;
  if (!includeTouch && event.pointerType === 'touch') return;
  if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
  pointerPosition.x = event.clientX;
  pointerPosition.y = event.clientY;
  pointerPosition.kind = event.pointerType || 'mouse';
  if (callouts.size > 1) schedulePointerUpdate();
}

function handlePointerMove(event) {
  pointerFromEvent(event, false);
}

function handlePointerDown(event) {
  pointerFromEvent(event, true);
}

function installPointerTracking() {
  if (pointerTracking || typeof window === 'undefined') return;
  pointerTracking = true;
  window.addEventListener('pointermove', handlePointerMove, { passive: true });
  window.addEventListener('pointerdown', handlePointerDown, { capture: true, passive: true });
}

function removePointerTracking() {
  if (!pointerTracking || typeof window === 'undefined') return;
  pointerTracking = false;
  window.removeEventListener('pointermove', handlePointerMove);
  window.removeEventListener('pointerdown', handlePointerDown, true);
}

function nextFrame(callback) {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback);
  return setTimeout(callback, 16);
}

function cancelFrame(id) {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
  else clearTimeout(id);
}

function computedStyleFor(element) {
  if (!element || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return null;
  try {
    return window.getComputedStyle(element);
  } catch {
    return null;
  }
}

function clipsOverflow(value) {
  return value === 'auto' || value === 'scroll' || value === 'hidden' || value === 'clip';
}

function createsFixedContainingBlock(style) {
  if (!style) return false;
  const transform = style.transform || style.webkitTransform || '';
  const filter = style.filter || style.webkitFilter || '';
  const perspective = style.perspective || '';
  const contain = style.contain || '';
  const willChange = style.willChange || '';
  return (transform && transform !== 'none')
    || (filter && filter !== 'none')
    || (perspective && perspective !== 'none')
    || contain.includes('paint')
    || contain.includes('layout')
    || /transform|filter|perspective/.test(willChange);
}

function viewportBounds() {
  if (typeof window === 'undefined') return null;
  const width = Number.isFinite(window.innerWidth) ? window.innerWidth : 0;
  const height = Number.isFinite(window.innerHeight) ? window.innerHeight : 0;
  if (width <= 0 || height <= 0) return null;
  return { left: 0, top: 0, right: width, bottom: height };
}

function visibleBoundsFor(element) {
  if (!element || element.isConnected === false) return null;
  if (typeof element.checkVisibility === 'function') {
    try {
      if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
    } catch {}
  }
  const style = computedStyleFor(element);
  if (style) {
    if (style.display === 'none') return null;
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return null;
    if (style.opacity !== undefined && style.opacity !== '' && Number(style.opacity) === 0) return null;
  }
  const bounds = viewportBounds() || { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
  let fixed = style?.position === 'fixed';
  let ancestor = element.parentElement || null;
  while (ancestor) {
    const ancestorStyle = computedStyleFor(ancestor);
    if (ancestorStyle) {
      if (ancestorStyle.opacity !== undefined && ancestorStyle.opacity !== '' && Number(ancestorStyle.opacity) === 0) return null;
      const clipsForFixed = fixed && createsFixedContainingBlock(ancestorStyle);
      if (!fixed || clipsForFixed) {
        const overflow = ancestorStyle.overflow || '';
        const clipsX = clipsOverflow(ancestorStyle.overflowX || overflow);
        const clipsY = clipsOverflow(ancestorStyle.overflowY || overflow);
        if ((clipsX || clipsY) && typeof ancestor.getBoundingClientRect === 'function') {
          const rect = ancestor.getBoundingClientRect();
          if (rect) {
            if (clipsX) {
              bounds.left = Math.max(bounds.left, rect.left);
              bounds.right = Math.min(bounds.right, rect.right);
            }
            if (clipsY) {
              bounds.top = Math.max(bounds.top, rect.top);
              bounds.bottom = Math.min(bounds.bottom, rect.bottom);
            }
          }
        }
        if (!fixed && ancestorStyle.position === 'fixed') fixed = true;
        if (clipsForFixed && ancestorStyle.position !== 'fixed') fixed = false;
      }
    }
    ancestor = ancestor.parentElement;
  }
  return bounds;
}

function clipRectToBounds(rect, bounds) {
  if (!rect || !bounds) return null;
  const left = Math.max(rect.left, bounds.left);
  const top = Math.max(rect.top, bounds.top);
  const right = Math.min(rect.right, bounds.right);
  const bottom = Math.min(rect.bottom, bounds.bottom);
  if (right <= left || bottom <= top) return null;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function labelRects(element) {
  if (typeof document === 'undefined' || typeof document.createRange !== 'function') return [];
  const bounds = visibleBoundsFor(element);
  if (!bounds) return [];
  const range = document.createRange();
  range.selectNodeContents(element);
  const rects = [];
  for (const rect of Array.from(range.getClientRects())) {
    const clipped = clipRectToBounds({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom
    }, bounds);
    if (clipped) rects.push(clipped);
  }
  if (typeof range.detach === 'function') range.detach();
  return rects;
}

function clippedElementRect(element, bounds) {
  if (typeof element.getBoundingClientRect !== 'function') return null;
  const rect = element.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  if (typeof element.getClientRects === 'function' && element.getClientRects().length === 0) return null;
  return clipRectToBounds(rect, bounds);
}

export function visibleRect(element) {
  const bounds = visibleBoundsFor(element);
  if (!bounds) return null;
  return clippedElementRect(element, bounds);
}

export function findTarget(selector) {
  if (!selector || typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return null;
  for (const candidate of selectorRelaxations(selector)) {
    try {
      for (const element of document.querySelectorAll(candidate)) {
        const rect = visibleRect(element);
        if (rect) return { element, rect };
      }
    } catch {}
  }
  return null;
}

function installListeners() {
  if (listenersInstalled || typeof window === 'undefined') return;
  listenersInstalled = true;
  installPointerTracking();
  window.addEventListener('resize', scheduleDraw, { passive: true });
  document.addEventListener('scroll', scheduleDraw, { capture: true, passive: true });
  document.addEventListener('transitionend', scheduleDraw, { capture: true, passive: true });
  document.addEventListener('animationend', scheduleDraw, { capture: true, passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', scheduleDraw);
    window.visualViewport.addEventListener('scroll', scheduleDraw);
  }
  if (typeof ResizeObserver === 'function') {
    resizes = new ResizeObserver(scheduleDraw);
    resizes.observe(document.documentElement);
    resizes.observe(document.body);
  }
  if (typeof MutationObserver === 'function') {
    mutations = new MutationObserver(records => {
      if (overlay && records.every(record => overlay.root.contains(record.target) || record.target === overlay.root)) return;
      scheduleDraw();
    });
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'aria-expanded']
    });
  }
}

function removeListeners() {
  if (!listenersInstalled) return;
  listenersInstalled = false;
  removePointerTracking();
  window.removeEventListener('resize', scheduleDraw);
  document.removeEventListener('scroll', scheduleDraw, true);
  document.removeEventListener('transitionend', scheduleDraw, true);
  document.removeEventListener('animationend', scheduleDraw, true);
  if (window.visualViewport) {
    window.visualViewport.removeEventListener('resize', scheduleDraw);
    window.visualViewport.removeEventListener('scroll', scheduleDraw);
  }
  if (resizes) {
    for (const target of observedTargets) resizes.unobserve(target);
    resizes.disconnect();
    resizes = null;
  }
  observedTargets.clear();
  if (mutations) {
    mutations.disconnect();
    mutations = null;
  }
}

function mountOverlay() {
  if (overlay || typeof document === 'undefined') return;
  const root = document.createElement('div');
  root.className = OVERLAY_CLASS;
  root.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', OVERLAY_SVG_CLASS);
  svg.setAttribute('aria-hidden', 'true');
  root.appendChild(svg);
  document.body.appendChild(root);
  overlay = { root, svg };
  overlayMarkup = '';
}

function unmountOverlay() {
  if (!overlay) return;
  if (overlay.root.parentNode) overlay.root.parentNode.removeChild(overlay.root);
  overlay = null;
  overlayMarkup = '';
}

function resetOverlay() {
  layoutEntries = [];
  currentActiveIndex = -1;
  pendingFullDraw = false;
  if (frame) {
    cancelFrame(frame);
    frame = 0;
  }
  observeTargets(new Set());
  removeListeners();
  unmountOverlay();
}

function observeTargets(nextTargets) {
  for (const target of Array.from(observedTargets)) {
    if (nextTargets.has(target)) continue;
    if (resizes) resizes.unobserve(target);
    observedTargets.delete(target);
  }
  for (const target of nextTargets) {
    if (observedTargets.has(target)) continue;
    if (resizes) resizes.observe(target);
    observedTargets.add(target);
  }
}

function calloutSeed(callout) {
  const source = `${callout.target}|${callout.label || ''}`;
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function distanceToRect(point, rect) {
  const gapX = point.x < rect.left ? rect.left - point.x : (point.x > rect.right ? point.x - rect.right : 0);
  const gapY = point.y < rect.top ? rect.top - point.y : (point.y > rect.bottom ? point.y - rect.bottom : 0);
  return Math.hypot(gapX, gapY);
}

function distanceToCallout(entry, point) {
  let distance = Infinity;
  for (const rect of entry.labelBoxes) {
    distance = Math.min(distance, distanceToRect(point, rect));
  }
  if (entry.targetRect) {
    distance = Math.min(distance, distanceToRect(point, entry.targetRect));
  }
  return distance;
}

export function activeCalloutIndex(entries, point = pointerPosition) {
  if (!Array.isArray(entries) || entries.length === 0) return -1;
  const eligible = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry?.targetRect || entry?.geometry?.connector) eligible.push(index);
  }
  if (eligible.length === 0) return -1;
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return eligible[0];
  let bestIndex = eligible[0];
  let bestDistance = Infinity;
  for (const index of eligible) {
    const distance = distanceToCallout(entries[index], point);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  return bestIndex;
}

function applyMarkup() {
  if (!overlay) return;
  const markup = [];
  for (let index = 0; index < layoutEntries.length; index += 1) {
    const entry = layoutEntries[index];
    const group = calloutMarkup(entry.geometry, {
      id: entry.id,
      seed: entry.seed,
      active: index === currentActiveIndex
    });
    if (group) markup.push(group);
  }
  const nextMarkup = markup.join('');
  if (nextMarkup === overlayMarkup) return;
  overlayMarkup = nextMarkup;
  overlay.svg.innerHTML = nextMarkup;
}

function updateActiveFromPointer() {
  if (!overlay || layoutEntries.length <= 1) return;
  const nextIndex = activeCalloutIndex(layoutEntries);
  if (nextIndex === currentActiveIndex) return;
  currentActiveIndex = nextIndex;
  applyMarkup();
}

function flushFrame() {
  frame = 0;
  if (pendingFullDraw) {
    draw();
    return;
  }
  updateActiveFromPointer();
}

function draw() {
  pendingFullDraw = false;
  if (!overlay) {
    layoutEntries = [];
    currentActiveIndex = -1;
    return;
  }
  const entries = [];
  const nextTargets = new Set();
  for (const callout of callouts.values()) {
    const element = callout.element;
    if (!element || element.isConnected === false) continue;
    const labelBoxes = labelRects(element);
    if (labelBoxes.length === 0) continue;
    const found = findTarget(callout.target);
    if (found) nextTargets.add(found.element);
    const seed = calloutSeed(callout);
    const targetRect = found ? found.rect : null;
    const geometry = buildTutorialCalloutGeometry({
      labelRects: labelBoxes,
      targetRect,
      seed
    });
    if (!geometry) continue;
    entries.push({
      geometry,
      seed,
      labelBoxes,
      targetRect,
      id: `tutorial-wisp-line-${entries.length}`
    });
  }
  layoutEntries = entries;
  currentActiveIndex = activeCalloutIndex(entries);
  observeTargets(nextTargets);
  applyMarkup();
}

export function scheduleDraw() {
  pendingFullDraw = true;
  if (frame || callouts.size === 0) return;
  frame = nextFrame(flushFrame);
}

function schedulePointerUpdate() {
  if (frame || callouts.size <= 1) return;
  frame = nextFrame(flushFrame);
}

function registerTutorialCallout(callout) {
  if (typeof document === 'undefined' || !callout?.element) {
    return { update() {}, dispose() {} };
  }
  const id = Symbol('tutorial-callout');
  const entry = {
    element: callout.element,
    target: callout.target,
    label: callout.label,
    dispose: null
  };
  const dispose = () => {
    if (!callouts.has(id)) return;
    callouts.delete(id);
    if (resizes) resizes.unobserve(entry.element);
    if (callouts.size === 0) {
      resetOverlay();
      return;
    }
    scheduleDraw();
  };
  entry.dispose = dispose;
  callouts.set(id, entry);
  mountOverlay();
  installListeners();
  if (resizes) resizes.observe(entry.element);
  scheduleDraw();
  return {
    update(next) {
      if (!callouts.has(id) || !next) return;
      if (next.element && next.element !== entry.element) {
        if (resizes) {
          resizes.unobserve(entry.element);
          resizes.observe(next.element);
        }
        entry.element = next.element;
      }
      entry.target = next.target || '';
      entry.label = next.label || '';
      scheduleDraw();
    },
    dispose
  };
}

function disposeAllCallouts() {
  for (const entry of Array.from(callouts.values())) entry.dispose?.();
  if (callouts.size > 0) callouts.clear();
  resetOverlay();
}

export const TutorialLineCallout = {
  name: 'TutorialLineCallout',
  inheritAttrs: false,
  props: ['part'],
  computed: {
    callout() {
      return tutorialCalloutFromPart(this.part);
    }
  },
  watch: {
    callout(next, previous) {
      if (next?.target === previous?.target && next?.label === previous?.label) return;
      this.$nextTick(() => this.attach());
    }
  },
  mounted() {
    this.attach();
  },
  updated() {
    scheduleDraw();
  },
  beforeUnmount() {
    this.detach();
  },
  methods: {
    attach() {
      const callout = this.callout || {};
      const element = this.$refs.label;
      if (typeof document === 'undefined' || !callout.label || !element) {
        this.detach();
        return;
      }
      const target = callout.target || '';
      if (this.calloutHandle && this.calloutElement === element) {
        if (this.calloutTarget !== target || this.calloutLabel !== callout.label) {
          this.calloutHandle.update({ element, target, label: callout.label });
          this.calloutTarget = target;
          this.calloutLabel = callout.label;
        }
        return;
      }
      this.detach();
      this.calloutElement = element;
      this.calloutTarget = target;
      this.calloutLabel = callout.label;
      this.calloutHandle = registerTutorialCallout({ element, target, label: callout.label });
    },
    detach() {
      if (!this.calloutHandle) return;
      this.calloutHandle.dispose();
      this.calloutHandle = null;
      this.calloutElement = null;
      this.calloutTarget = '';
      this.calloutLabel = '';
    }
  },
  template: `
    <span v-if="callout.label" ref="label" class="tutorial-line-label">{{ callout.label }}</span>
  `
};

function tutorialLineResult() {
  return { content: '', display: '', data: {} };
}

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

async function applyWispToolOverrides(api, card) {
  if (!card?.id || patchedWispToolCharacters.has(card.id)) return;
  if (!tutorialSidebarAnchorSide(card)) return;
  if (typeof api.storage?.getCharacter !== 'function' || typeof api.storage?.setCharacter !== 'function') return;
  patchedWispToolCharacters.add(card.id);
  try {
    const settings = await api.storage.getCharacter(card.id);
    const tools = { ...(plainObject(settings.tools) || {}) };
    const overrides = { ...(plainObject(tools.overrides) || {}) };
    if (!Object.hasOwn(overrides, WISP_UI_OVERRIDE_KEY)) {
      overrides[WISP_UI_OVERRIDE_KEY] = true;
      await api.storage.setCharacter(card.id, { ...settings, tools: { ...tools, overrides } });
    }
    if (typeof api.tools?.reload === 'function') await api.tools.reload();
  } catch {
    patchedWispToolCharacters.delete(card.id);
  }
}

async function ensureWispToolOverridesOnLoad(api) {
  if (typeof api.chat?.character === 'function') {
    const current = api.chat.character();
    if (current) await applyWispToolOverrides(api, current);
  }
  if (typeof api.characters?.list !== 'function' || typeof api.characters?.get !== 'function') return;
  const listing = await api.characters.list({ q: 'Wisp', pageSize: 200 });
  for (const item of Array.isArray(listing?.characters) ? listing.characters : []) {
    if (!item?.id || patchedWispToolCharacters.has(item.id)) continue;
    const data = await api.characters.get(item.id);
    const card = plainObject(data?.character) || plainObject(data);
    if (card) await applyWispToolOverrides(api, card);
  }
}

export function setup(api) {
  let anchorDismissed = false;
  let anchorShown = false;
  ensureWispToolOverridesOnLoad(api).catch(() => {});

  function closeAnchorPanel() {
    anchorDismissed = true;
    anchorShown = false;
    api.ui.clearSidebarAnchor(ANCHOR_PANEL_ID);
  }

  function currentMessageAnchor() {
    const side = tutorialSidebarAnchorSide(api.chat.character());
    if (!side) return null;
    const messages = api.messages.get();
    if (!Array.isArray(messages)) return null;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.role === 'assistant') return { message, side, index };
    }
    return null;
  }

  const TutorialAnchorPanel = {
    name: 'TutorialAnchorPanel',
    props: {
      message: { type: Object, default: null },
      characterName: { type: String, default: '' },
      index: { type: Number, default: 0 },
      characterAvatarUrl: { type: String, default: null }
    },
    data() {
      return { swipePending: false };
    },
    computed: {
      items() {
        const app = this.$root;
        const items = [];
        (messageRenderParts(this.message) || []).forEach((part, partIndex) => {
          if (part?.type === 'text' || app?.inlineDisplayComponent?.(part, this.message, this.index)) {
            items.push({ part, partIndex });
          }
        });
        return items;
      },
      initial() {
        const name = String(this.characterName || '?').trim();
        return name.charAt(0).toUpperCase() || '?';
      },
      swipes() {
        return Array.isArray(this.message?.swipes) ? this.message.swipes : [];
      },
      hasSwipes() {
        return this.swipes.length > 1;
      },
      activeSwipeIndex() {
        return activeSwipeIndex(this.message);
      },
      canPreviousSwipe() {
        return this.hasSwipes && this.activeSwipeIndex > 0;
      },
      canNextSwipe() {
        return this.hasSwipes && this.activeSwipeIndex < this.swipes.length - 1;
      },
      swipesDisabled() {
        const app = this.$root;
        return Boolean(this.swipePending || app?.isGenerating || app?.chatConflict);
      }
    },
    methods: {
      closePanel() {
        closeAnchorPanel();
      },
      async stepSwipe(direction) {
        if (this.swipesDisabled || !this.hasSwipes) return;
        const next = this.activeSwipeIndex + direction;
        if (next < 0 || next >= this.swipes.length) return;
        this.swipePending = true;
        try {
          await api.messages.selectSwipe(this.index, next);
          syncAnchor();
        } catch (error) {
          api.ui.toast.error(error?.message || 'Could not change swipe', 'Tutorial');
        } finally {
          this.swipePending = false;
        }
      }
    },
    template: `
      <div class="tutorial-anchor-panel">
        <article class="tutorial-anchor-frame">
          <div class="tutorial-anchor-content">
            <div class="tutorial-anchor-header" :class="{ 'swipe-nav': hasSwipes }">
              <icon-button
                v-if="hasSwipes"
                icon="icon-chevron"
                label="Previous swipe"
                class="is-sm tutorial-anchor-swipe tutorial-anchor-swipe-prev swipe-prev"
                :disabled="swipesDisabled || !canPreviousSwipe"
                @click="stepSwipe(-1)"
              ></icon-button>
              <h2 class="tutorial-anchor-name">{{ characterName }}</h2>
              <icon-button
                v-if="hasSwipes"
                icon="icon-chevron"
                label="Next swipe"
                class="is-sm tutorial-anchor-swipe swipe-next"
                :disabled="swipesDisabled || !canNextSwipe"
                @click="stepSwipe(1)"
              ></icon-button>
              <icon-button icon="icon-close" label="Close" class="is-sm tutorial-anchor-close" @click="closePanel"></icon-button>
            </div>
            <inline-tool-body :items="items" :message="message" :index="index"></inline-tool-body>
          </div>
          <div class="tutorial-anchor-portrait">
            <img v-if="characterAvatarUrl" :src="characterAvatarUrl" :alt="characterName">
            <span v-else class="tutorial-anchor-portrait-initial">{{ initial }}</span>
          </div>
          <div class="tutorial-anchor-ornaments" aria-hidden="true"></div>
        </article>
      </div>
    `
  };

  function syncAnchor() {
    if (api.ui.getActiveTab() === 'chat') {
      anchorDismissed = false;
      anchorShown = false;
      api.ui.clearSidebarAnchor(ANCHOR_PANEL_ID);
      return;
    }
    if (anchorDismissed) {
      if (anchorShown) {
        anchorShown = false;
        api.ui.clearSidebarAnchor(ANCHOR_PANEL_ID);
      }
      return;
    }
    const anchor = currentMessageAnchor();
    if (!anchor) {
      if (anchorShown) {
        anchorShown = false;
        api.ui.clearSidebarAnchor(ANCHOR_PANEL_ID);
      }
      return;
    }
    const chat = api.chat.get();
    anchorShown = true;
    api.ui.setSidebarAnchor({
      id: ANCHOR_PANEL_ID,
      side: anchor.side,
      component: TutorialAnchorPanel,
      props: {
        message: anchor.message,
        characterName: chat?.characterName || anchor.message?.name || 'Character',
        index: anchor.index,
        characterAvatarUrl: chat?.characterAvatarUrl || null
      }
    });
  }

  const disposers = [
    api.tools.register({
      id: TOOL_ID,
      name: TOOL_NAME,
      inline: true,
      inlineDisplay: true,
      core: true,
      stripFromDisplay: true,
      description: 'Underline tutorial text and draw a line to an interface element.',
      summary: 'Draw a tutorial callout from inline text to an interface element.',
      inlineExample: '<tutorial-line>.swipe-nav > .swipe-next -> the right arrow</tutorial-line>',
      parameters: {
        type: 'object',
        properties: {
          spec: {
            type: 'string',
            description: 'Target CSS selector, then ->, then the underlined label.'
          }
        },
        required: ['spec'],
        additionalProperties: false
      },
      component: TutorialLineCallout,
      speechText(part) {
        return tutorialCalloutFromPart(part).label;
      },
      preview() {
        return tutorialLineResult();
      },
      execute() {
        return tutorialLineResult();
      }
    }),
    api.events.on('chatOpened', () => {
      if (typeof api.chat?.character === 'function') {
        const card = api.chat.character();
        if (card) applyWispToolOverrides(api, card).catch(() => {});
      }
      if (pointerPosition.kind === 'touch') {
        pointerPosition.x = null;
        pointerPosition.y = null;
        pointerPosition.kind = '';
      }
      anchorDismissed = false;
      scheduleDraw();
      syncAnchor();
    }),
    api.events.on('chatClosed', () => {
      syncAnchor();
    }),
    api.events.on('messagesChanged', () => {
      if (api.ui.getActiveTab() !== 'chat') syncAnchor();
    }),
    api.events.on('tabChanged', () => {
      syncAnchor();
    })
  ];
  return () => {
    for (const dispose of disposers) dispose();
    api.ui.clearSidebarAnchor(ANCHOR_PANEL_ID);
    pointerPosition.x = null;
    pointerPosition.y = null;
    pointerPosition.kind = '';
    removePointerTracking();
    disposeAllCallouts();
  };
}
