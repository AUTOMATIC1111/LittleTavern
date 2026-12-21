import { reactive } from 'vue';
import { createSwipe } from '@tavern/message-schema';
import { activeSwipeOf } from '@tavern/message-view';
import { DEFAULT_MIN_FONT_SIZE, fitArtifactText, normalizeMinFontSize } from './fit.js';
import {
  createArtifactResolver,
  describeArtifactObjects,
  describeArtifactTags,
  normalizeKey,
  objectAliases,
  parseArtifact
} from './format.js';

const TOOL_ID = 'artifact';
const TOOL_NAME = 'artifact';
const PARAMETER = 'content';
const CATALOG_URL = '/api/extensions/artifacts/catalog';
const SKINS_URL = '/api/extensions/artifacts/skins';
const MAX_STYLE_CHOICES = 10;

function uniqueTagLine(tags) {
  const found = new Set((Array.isArray(tags) ? tags : []).map(tag => normalizeKey(tag)).filter(Boolean));
  return [...found].sort((left, right) => left.localeCompare(right)).join(', ');
}

function createSkinStore(objects, skins, tagSynonyms) {
  return reactive({
    ready: skins.length > 0,
    resolver: createArtifactResolver(objects, skins, tagSynonyms),
    styles: new Map(skins.map(skin => [skin.className, skin.css]))
  });
}

function applySkins(store, objects, skins, tagSynonyms) {
  store.resolver = createArtifactResolver(objects, skins, tagSynonyms);
  store.styles = new Map(skins.map(skin => [skin.className, skin.css]));
  store.ready = true;
}

function normalizeStyleChoices(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(MAX_STYLE_CHOICES, Math.max(0, Math.trunc(number))) : 0;
}

const EXAMPLE = `<artifact>
receipt: thermal, folded
# STARLIGHT DINER
2x Black Coffee          $6.00
1x Cherry Pie            $5.50
------------------------------
TOTAL                   $11.50
footer: Thank you, come again!
</artifact>`;

const injectedStyles = new Map();
const ANIMATION_DECLARATION = /(?:^|[;{])\s*(?:-webkit-)?(?:animation|transition)(?:-[a-z-]+)?\s*:/i;
const SMIL_ANIMATION = /%3Canimate|%3Cset|<animate|<set\b/i;
const SVG_DATA_URI = /url\(\s*(["'])data:image\/svg\+xml([^,]*),([\s\S]*?)\1\s*\)/gi;

function freezeRule(className) {
  const selector = `body.freeze .artifact.${className}`;
  return `${selector}, ${selector}::before, ${selector}::after, ${selector} *, ${selector} *::before, ${selector} *::after { animation: none !important; transition: none !important; }`;
}

export function stripSmil(css) {
  return css.replace(SVG_DATA_URI, (match, quote, parameters, body) => {
    let svg;
    try {
      svg = decodeURIComponent(body);
    } catch {
      return match;
    }
    if (!/<animate|<set\b/i.test(svg)) return match;
    const stripped = svg
      .replace(/<animate(?:Transform|Motion|Color)?\b[^>]*\/>/gi, '')
      .replace(/<set\b[^>]*\/>/gi, '')
      .replace(/<animate(?:Transform|Motion|Color)?\b[^>]*>[\s\S]*?<\/animate(?:Transform|Motion|Color)?>/gi, '')
      .replace(/<set\b[^>]*>[\s\S]*?<\/set>/gi, '');
    if (stripped === svg) return match;
    return `url(${quote}data:image/svg+xml${parameters},${encodeURIComponent(stripped)}${quote})`;
  });
}

function freezeActive() {
  return typeof document !== 'undefined' && Boolean(document.body?.classList?.contains('freeze'));
}

function injectStyle(className, css) {
  if (!className || !css || injectedStyles.has(className)) return;
  if (typeof document === 'undefined') return;

  const animated = ANIMATION_DECLARATION.test(css);
  const raw = document.createElement('style');
  raw.dataset.artifactSkin = className;
  raw.textContent = animated ? `${css}\n${freezeRule(className)}` : css;
  document.head.appendChild(raw);

  let frozen = null;
  if (SMIL_ANIMATION.test(css)) {
    const stripped = stripSmil(css);
    if (stripped !== css) {
      frozen = document.createElement('style');
      frozen.dataset.artifactSkin = className;
      frozen.dataset.artifactFrozen = '';
      frozen.textContent = `${stripped}\n${freezeRule(className)}`;
      const freeze = freezeActive();
      raw.disabled = freeze;
      frozen.disabled = !freeze;
      document.head.appendChild(frozen);
    }
  }

  injectedStyles.set(className, { raw, frozen });
}

function syncFrozenStyles(freeze) {
  for (const record of injectedStyles.values()) {
    if (!record.frozen) continue;
    record.raw.disabled = freeze;
    record.frozen.disabled = !freeze;
  }
}

function clearInjectedStyles() {
  for (const record of injectedStyles.values()) {
    record.raw.remove?.();
    record.frozen?.remove?.();
  }
  injectedStyles.clear();
}

function description(objectList, tagList) {
  return `Place an in-world artifact such as a note, receipt, sign, screen, tag, ticket, or label. The user sees it rendered as one physical object.

Write one inline macro in the shape shown in the example. First line: object id, then optional tags after a colon. Tags are visual hints for color, material, wear, typeface, or mood. Prefer the tag words listed below; other obvious words are matched approximately. If no skin fits a tag, the closest one is used.

The title, body, and footer are all part of the object itself, as if it were being photographed: the title is its heading, the body its main text, and the footer its final printed or displayed line. The title and footer are optional; omit either if the object wouldn't have one. When present, the footer must be text the object would actually carry: fine print, totals, serial numbers, dates, addresses, disclaimers, sign-offs, or the equivalent. It must never describe, label, caption, or explain the object, its origin, its condition, or its significance to the reader. The title follows the same rule: it must be a heading printed on the object, not a label for it. No invisible narrator: if a line would only make sense as a note beside the object or a message from the author, it does not belong in the artifact at all.

Second line: optional title, only when it starts with "# ".
Last line: optional footer, only when it starts with "footer: ".
Everything between is the body. Spaces and line breaks are preserved, so align columns with spaces. Do not use Markdown, code fences, tables, or images. Keep artifacts short, under about 15 lines.
Do not repeat the artifact text in your reply, and do not use the title or footer for narration or commentary.

Objects:
${objectList}

Tags: ${tagList}`;
}

function artifactContent(part) {
  const raw = typeof part?.arguments === 'string' ? part.arguments.trim() : '';
  if (!raw) return '';
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (typeof value.content === 'string') return value.content;
      if (typeof value.artifact === 'string') return value.artifact;
      if (typeof value.text === 'string') return value.text;
    }
  } catch {}
  return raw;
}

function createArtifactCard({ aliases, store, settings, api }) {
  return {
    name: 'ArtifactCard',
    props: {
      part: Object,
      partIndex: Number,
      message: Object,
      index: Number,
      preview: Boolean
    },
    data() {
      return { pickerOpen: false, pickerStyle: {}, buttonStyle: {}, styleButtonShown: false };
    },
    computed: {
      artifact() {
        const content = artifactContent(this.part);
        const parsed = parseArtifact(content, aliases);
        const seed = this.part?.callId || parsed.candidate || parsed.type || '';
        const ready = store.ready;
        if (!ready) return { ...parsed, skin: '', ranked: [] };
        const ranked = store.resolver.rank(parsed, seed);
        const pinnedStored = typeof this.part?.artifactSkin === 'string'
          ? this.part.artifactSkin
          : (typeof this.part?.data?.artifactSkin === 'string' ? this.part.data.artifactSkin : '');
        const pinned = typeof pinnedStored === 'string' ? pinnedStored : '';
        const skin = pinned && store.styles.has(pinned) ? pinned : store.resolver.resolve(parsed, seed);
        return { ...parsed, skin, ranked: ranked.classes };
      },
      skinsReady() {
        return store.ready;
      },
      visible() {
        return Boolean(this.artifact.header || this.artifact.body || this.artifact.footer || this.part?.partial === true);
      },
      minFontSize() {
        const value = typeof settings?.minFontSize === 'string' ? settings.minFontSize : '';
        return value || DEFAULT_MIN_FONT_SIZE;
      },
      autoFit() {
        return settings?.autoFit !== false;
      },
      styleChoices() {
        const value = Number(settings?.styleChoices);
        return Number.isFinite(value) ? Math.max(0, Math.min(MAX_STYLE_CHOICES, Math.trunc(value))) : 0;
      },
      choices() {
        const limit = this.styleChoices;
        if (!limit) return [];
        const ranked = this.artifact.ranked || [];
        const current = this.artifact.skin || '';
        const alternatives = ranked.filter(className => className !== current).slice(0, limit);
        const classes = current ? [current, ...alternatives] : alternatives;
        return classes.map(className => ({
          className,
          part: { ...this.part, artifactSkin: className }
        }));
      }
    },
    watch: {
      'artifact.skin': {
        immediate: true,
        handler(skin) {
          injectStyle(skin, store.styles.get(skin));
          if (this.$refs?.card) this.queueFit(true);
        }
      },
      minFontSize() {
        this.queueFit(true);
      },
      autoFit() {
        this.queueFit(true);
      },
      styleChoices() {
        if (!this.styleChoices) {
          this.closePicker();
          this.cancelStyleButtonHide();
          this.styleButtonShown = false;
        } else if (this.pickerOpen) {
          this.injectChoices();
        }
      }
    },
    methods: {
      fitBody() {
        const body = this.$refs.body;
        const card = this.$refs.card;
        if (!body) return;
        const width = card ? card.clientWidth : body.clientWidth;
        const forced = this.fitForce;
        this.fitForce = false;
        if (!forced && width === this.fitWidth && this.artifact.body === this.fitText) return;
        this.fitWidth = width;
        this.fitText = this.artifact.body;
        fitArtifactText(body, { minFontSize: this.minFontSize, autoFit: this.autoFit });
      },
      queueFit(force) {
        if (force) this.fitForce = true;
        if (this.fitFrame) return;
        if (typeof requestAnimationFrame !== 'function') {
          this.fitBody();
          return;
        }
        this.fitFrame = requestAnimationFrame(() => {
          this.fitFrame = 0;
          this.fitBody();
        });
      },
      watchSize() {
        const card = this.$refs.card;
        const body = this.$refs.body;
        if (this.fitCard === card && this.fitBodyElement === body) {
          this.measureButton();
          this.queueFit();
          return;
        }
        this.releaseFit();
        this.fitCard = card;
        this.fitBodyElement = body;
        if (card && typeof ResizeObserver === 'function') {
          this.fitObserver = new ResizeObserver(() => {
            this.measureButton();
            this.queueFit();
          });
          this.fitObserver.observe(card);
        }
        this.measureButton();
        this.queueFit();
      },
      measureButton() {
        const card = this.$refs.card;
        if (!card) return;
        const top = `${card.offsetTop}px`;
        const left = `${card.offsetLeft + card.offsetWidth}px`;
        if (this.buttonStyle?.top === top && this.buttonStyle?.left === left) return;
        this.buttonStyle = { top, left };
      },
      releaseFit() {
        if (this.fitObserver) this.fitObserver.disconnect();
        this.fitObserver = null;
        this.fitCard = null;
        this.fitBodyElement = null;
        this.fitWidth = -1;
        this.fitText = '';
        this.fitForce = false;
        if (this.fitFrame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.fitFrame);
        this.fitFrame = 0;
      },
      injectChoices() {
        for (const choice of this.choices) injectStyle(choice.className, store.styles.get(choice.className));
      },
      cancelStyleButtonHide() {
        if (this.styleButtonHideTimer) {
          clearTimeout(this.styleButtonHideTimer);
          this.styleButtonHideTimer = 0;
        }
      },
      showStyleButton() {
        if (this.preview) return;
        this.cancelStyleButtonHide();
        if (this.choices.length > 1) this.styleButtonShown = true;
      },
      scheduleStyleButtonHide() {
        if (this.preview) return;
        this.cancelStyleButtonHide();
        if (!this.styleButtonShown) return;
        this.styleButtonHideTimer = setTimeout(() => {
          this.styleButtonHideTimer = 0;
          this.styleButtonShown = false;
        }, 500);
      },
      positionPicker() {
        const frame = this.$refs.frame;
        if (!frame || typeof window === 'undefined') return false;
        const chat = frame.closest('.message-main') || frame.closest('.messages-inner') || frame.parentElement;
        if (!chat) return false;
        const padding = 16;
        const gap = 8;
        const frameRect = frame.getBoundingClientRect();
        const chatRect = chat.getBoundingClientRect();
        const contentLeft = chatRect.left;
        const contentRight = chatRect.left + chatRect.width;
        const contentTop = frameRect.top;
        const left = Math.max(gap, contentLeft - padding);
        const right = Math.min(window.innerWidth - gap, contentRight + padding);
        const top = Math.max(gap, contentTop - padding);
        this.pickerStyle = {
          left: `${left}px`,
          top: `${top}px`,
          width: `${Math.max(0, right - left)}px`,
          maxHeight: `${Math.max(160, window.innerHeight - top - gap)}px`,
          padding: `${Math.max(0, contentTop - top)}px ${Math.max(0, right - contentRight)}px ${padding}px ${Math.max(0, contentLeft - left)}px`
        };
        return true;
      },
      openPicker() {
        if (this.preview) return;
        if (!this.positionPicker()) return;
        this.injectChoices();
        this.pickerOpen = true;
        const frame = this.$refs.frame;
        const scroller = frame?.closest('.messages');
        if (scroller) {
          this.pickerChat = scroller;
          this.pickerScroll = () => this.closePicker();
          scroller.addEventListener('scroll', this.pickerScroll, { passive: true });
        }
        this.pickerResize = () => this.closePicker();
        window.addEventListener('resize', this.pickerResize);
      },
      closePicker() {
        this.pickerOpen = false;
        if (this.pickerChat && this.pickerScroll) {
          this.pickerChat.removeEventListener('scroll', this.pickerScroll);
        }
        if (typeof window !== 'undefined' && this.pickerResize) {
          window.removeEventListener('resize', this.pickerResize);
        }
        this.pickerChat = null;
        this.pickerScroll = null;
        this.pickerResize = null;
      },
      togglePicker() {
        if (this.pickerOpen) this.closePicker();
        else this.openPicker();
      },
      async chooseSkin(className) {
        this.closePicker();
        if (!className || className === this.artifact.skin) return;
        const messageIndex = Number.isInteger(this.index) ? this.index : -1;
        const message = api.messages.get()[messageIndex];
        if (!message) return;
        const active = activeSwipeOf(message);
        if (!active) return;
        let updatedExecution = false;
        const rounds = active.rounds.map(round => ({
          ...round,
          ...(Array.isArray(round.inlineExecutions) ? {
            inlineExecutions: round.inlineExecutions.map(execution => {
              if (execution.id !== this.part?.callId && execution.name !== TOOL_NAME) return execution;
              if (this.part?.callId && execution.id !== this.part.callId) return execution;
              updatedExecution = true;
              return {
                ...execution,
                data: { ...(execution.data && typeof execution.data === 'object' ? execution.data : {}), artifactSkin: className }
              };
            })
          } : {})
        }));
        if (!updatedExecution) return;
        let nextMessage;
        try {
          const nextSwipe = createSwipe({ ...active, rounds });
          nextMessage = {
            ...message,
            swipes: message.swipes.map(item => (item.id === active.id ? nextSwipe : item))
          };
        } catch (error) {
          api.ui?.notify?.(error.message);
          return;
        }
        try {
          await api.messages.update(messageIndex, nextMessage, { source: 'artifact-style', scroll: false });
        } catch (error) {
          api.ui?.notify?.(error.message);
        }
      }
    },
    mounted() {
      this.fitObserver = null;
      this.fitCard = null;
      this.fitBodyElement = null;
      this.fitWidth = -1;
      this.fitText = '';
      this.fitForce = false;
      this.fitFrame = 0;
      this.fontListener = null;
      this.pickerChat = null;
      this.pickerScroll = null;
      this.pickerResize = null;
      this.styleButtonHideTimer = 0;
      if (typeof document !== 'undefined' && document.fonts) {
        this.fontListener = () => this.queueFit(true);
        document.fonts.addEventListener?.('loadingdone', this.fontListener);
        document.fonts.addEventListener?.('loadingerror', this.fontListener);
        document.fonts.ready?.then?.(this.fontListener);
      }
      if (!this.preview) {
        this.outsideClick = event => {
          if (!this.pickerOpen) return;
          if (this.$refs.frame?.contains(event.target)) return;
          if (this.$refs.picker?.contains(event.target)) return;
          this.closePicker();
        };
        this.escapeKey = event => {
          if (event.key === 'Escape') this.closePicker();
        };
        document.addEventListener('pointerdown', this.outsideClick, true);
        document.addEventListener('keydown', this.escapeKey);
      }
      this.watchSize();
      if (this.preview) this.fitBody();
    },
    updated() {
      this.watchSize();
    },
    beforeUnmount() {
      if (this.fontListener && typeof document !== 'undefined' && document.fonts?.removeEventListener) {
        document.fonts.removeEventListener('loadingdone', this.fontListener);
        document.fonts.removeEventListener('loadingerror', this.fontListener);
      }
      this.fontListener = null;
      if (!this.preview) {
        document.removeEventListener('pointerdown', this.outsideClick, true);
        document.removeEventListener('keydown', this.escapeKey);
      }
      this.cancelStyleButtonHide();
      this.closePicker();
      this.releaseFit();
    },
    template: `
      <div v-if="visible" class="artifact-message" :class="{ 'artifact-preview': preview }">
        <div v-if="!skinsReady" class="artifact-placeholder" aria-hidden="true"></div>
        <div v-else ref="frame" class="artifact-frame" @mouseenter="showStyleButton" @mouseleave="scheduleStyleButtonHide">
          <div ref="card" class="artifact" :class="artifact.skin">
            <div class="artifact__surface">
              <div v-if="artifact.header" class="artifact__header">{{ artifact.header }}</div>
              <div v-if="artifact.body" ref="body" class="artifact__body">{{ artifact.body }}</div>
              <div v-if="artifact.footer" class="artifact__footer">{{ artifact.footer }}</div>
            </div>
          </div>
          <icon-button
            icon="icon-artifact-style"
            label="Choose artifact style"
            class="artifact-style-button"
            v-if="!preview && choices.length > 1"
            :class="{ 'is-visible': styleButtonShown }"
            :style="buttonStyle"
            :aria-expanded="pickerOpen ? 'true' : 'false'"
            @mouseenter="showStyleButton"
            @mouseleave="scheduleStyleButtonHide"
            @focus="showStyleButton"
            @blur="scheduleStyleButtonHide"
            @click.stop="togglePicker"
          ></icon-button>
          <teleport to="body">
            <div v-if="!preview && pickerOpen" ref="picker" class="artifact-style-menu" :style="pickerStyle" @click.stop>
              <div class="artifact-style-stack">
                <div
                  v-for="choice in choices"
                  :key="choice.className"
                  class="artifact-style-choice"
                  role="button"
                  tabindex="0"
                  :aria-pressed="choice.className === artifact.skin ? 'true' : 'false'"
                  @click="chooseSkin(choice.className)"
                  @keydown.enter.prevent="chooseSkin(choice.className)"
                  @keydown.space.prevent="chooseSkin(choice.className)"
                >
                  <artifact-card
                    :part="choice.part"
                    :part-index="partIndex"
                    :message="message"
                    :index="index"
                    :preview="true"
                  ></artifact-card>
                </div>
              </div>
            </div>
          </teleport>
        </div>
      </div>
    `
  };
}

export function createArtifactTool(catalog, options = {}) {
  const objects = Array.isArray(catalog?.objects) ? catalog.objects : [];
  const skins = Array.isArray(catalog?.skins) ? catalog.skins : [];
  const tagSynonyms = catalog?.tagSynonyms && typeof catalog.tagSynonyms === 'object' ? catalog.tagSynonyms : {};
  const aliases = objectAliases(objects);
  const store = options.store || createSkinStore(objects, skins, tagSynonyms);
  const tagLine = Array.isArray(catalog?.tags) && catalog.tags.length
    ? uniqueTagLine(catalog.tags)
    : describeArtifactTags(skins);
  const settings = options.settings ?? null;
  const api = options.api ?? null;

  return {
    id: TOOL_ID,
    name: TOOL_NAME,
    inline: true,
    blockBreak: true,
    partialPreview: true,
    description: description(describeArtifactObjects(objects), tagLine),
    summary: 'Place an in-world artifact rendered as a themed object in the chat.',
    pendingLabel: 'Placing artifact',
    parameters: {
      type: 'object',
      properties: {
        [PARAMETER]: {
          type: 'string',
          description: 'Object and tags line, optional # title, plain-text body, optional footer: line.'
        }
      },
      required: [PARAMETER],
      additionalProperties: false
    },
    inlineExample: EXAMPLE,
    component: createArtifactCard({ aliases, store, settings, api }),
    preview() {
      return { content: '', display: '' };
    },
    execute() {
      return { content: '', display: '' };
    }
  };
}

async function fetchCatalog() {
  const response = await fetch(CATALOG_URL, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Artifact catalog request failed with ${response.status}`);
  return response.json();
}

async function fetchSkins() {
  const response = await fetch(SKINS_URL, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Artifact skins request failed with ${response.status}`);
  const payload = await response.json();
  return Array.isArray(payload?.skins) ? payload.skins : [];
}

export async function setup(api, extension) {
  let catalog;
  try {
    catalog = await fetchCatalog();
  } catch (error) {
    console.error('Failed to load the artifact catalog', error);
    return () => {};
  }

  const objects = Array.isArray(catalog?.objects) ? catalog.objects : [];
  const skins = Array.isArray(catalog?.skins) ? catalog.skins : [];
  const tagSynonyms = catalog?.tagSynonyms && typeof catalog.tagSynonyms === 'object' ? catalog.tagSynonyms : {};
  const tags = Array.isArray(catalog?.tags) ? catalog.tags : null;
  const hasSkins = skins.length > 0;
  if (!hasSkins && (!tags || tags.length === 0)) return () => {};

  let settings = null;
  if (api.settings?.define && extension?.id) {
    settings = await api.settings.define({
      id: extension.id,
      defaults: { autoFit: true, minFontSize: DEFAULT_MIN_FONT_SIZE, styleChoices: 0 },
      normalize: value => ({
        autoFit: value?.autoFit !== false,
        minFontSize: normalizeMinFontSize(value?.minFontSize),
        styleChoices: normalizeStyleChoices(value?.styleChoices)
      }),
      fields: [
        {
          path: 'autoFit',
          label: 'Shrink body text to fit',
          type: 'boolean',
          description: 'When on, wide body lines shrink so most of them fit the card. Turn off to keep the skin text size and let lines wrap.'
        },
        {
          path: 'minFontSize',
          label: 'Minimum text size',
          type: 'text',
          hint: 'Accepts CSS sizes such as 6pt, 8px, or 0.5rem. The fit will not go below this size.'
        },
        {
          path: 'styleChoices',
          label: 'Style alternatives',
          type: 'integer',
          min: 0,
          max: 10,
          step: 1,
          hint: 'How many alternate skins to offer when hovering an artifact. 0 hides the style button.'
        }
      ]
    });
  }

  const appliedSettings = settings
    ? settings.applied
    : { autoFit: true, minFontSize: DEFAULT_MIN_FONT_SIZE, styleChoices: 0 };
  const store = createSkinStore(objects, skins, tagSynonyms);
  const disposers = [api.tools.register(createArtifactTool(
    { objects, skins, tags, tagSynonyms },
    { settings: appliedSettings, api, store }
  ))];

  let disposed = false;
  if (!hasSkins) {
    fetchSkins()
      .then(list => {
        if (disposed) return;
        if (list.length > 0) applySkins(store, objects, list, tagSynonyms);
        else store.ready = true;
      })
      .catch(error => {
        console.error('Failed to load artifact skins', error);
        if (!disposed) store.ready = true;
      });
  }

  if (settings) {
    disposers.push(api.ui.registerSettingsPanel({
      extension,
      settings,
      order: 45
    }));
    disposers.push(settings.dispose);
  }

  const freezeListener = () => syncFrozenStyles(freezeActive());
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('tavern:freeze', freezeListener);
  }

  return () => {
    disposed = true;
    for (const dispose of disposers) dispose();
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('tavern:freeze', freezeListener);
    }
    clearInjectedStyles();
  };
}
