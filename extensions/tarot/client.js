import { messageToolParts } from '@tavern/message-view';
import { CARDS, DEFAULT_STYLE, MAJOR_CARDS, STYLES, cardById, styleById } from './deck.js';

function shuffledDeck(minor = false) {
  const ids = (minor ? CARDS : MAJOR_CARDS).map(card => card.index);
  for (let index = ids.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [ids[index], ids[swap]] = [ids[swap], ids[index]];
  }
  return ids;
}

export function deckFromMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let messageIndex = list.length - 1; messageIndex >= 0; messageIndex -= 1) {
    const parts = messageToolParts(list[messageIndex]);
    for (let partIndex = parts.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = parts[partIndex];
      if (!part || part.type !== 'tool' || part.error) continue;
      if (part.name !== 'tarot_draw' && part.name !== 'tarot_shuffle') continue;
      if (!Array.isArray(part.data?.deck)) continue;
      return part.data.deck.filter(id => Number.isInteger(id) && id >= 0 && id < CARDS.length);
    }
  }
  return null;
}

function normalizeCount(value) {
  if (value === undefined || value === null || value === '') return 1;
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > CARDS.length) {
    throw new Error(`count must be an integer between 1 and ${CARDS.length}`);
  }
  return count;
}

const DSF_RENDERERS = {
  s14: ({ num, name, arcana }) => `
    <div class="s14-frame"></div>
    <div class="s14-shade"></div>
    <div class="s14-sprig tl"></div>
    <div class="s14-sprig br"></div>
    ${num ? `<div class="s14-num">${num}</div>` : ''}
    <div class="s14-title">
      <span class="s14-kicker">${arcana}</span>
      <span class="s14-name">${name}</span>
    </div>`,
  s16: ({ num, name, arcana }) => `
    <div class="s16-veil"></div>
    <div class="s16-top"><span>The ${arcana}</span>${num ? `<i>${num}</i>` : ''}</div>
    <div class="s16-foot">
      <span class="s16-no">${num ? `Card ${num} · ` : ''}${arcana}</span>
      <span class="s16-name">${name}<i>✦</i></span>
    </div>`,
  s20: ({ num, name, arcana }) => `
    <div class="s20-vignette"></div>
    <div class="s20-sky" aria-hidden="true"></div>
    <div class="s20-orbit" aria-hidden="true"></div>
    <div class="s20-top"><i>✦</i>${num ? `<span class="s20-num">${num}</span>` : ''}<i>✦</i></div>
    <div class="s20-title">
      <span class="s20-kicker">The ${arcana}</span>
      <span class="s20-name">${name}</span>
    </div>`
};

function drawSolmax(canvas, style, card) {
  const width = 600;
  const height = 800;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.save();

  const accent = style.accent;
  const serif = '"Cormorant Garamond", Georgia, serif';
  const editorial = '"Cormorant Garamond", Georgia, serif';
  const sans = 'Arial, sans-serif';

  const bottomShade = ctx.createLinearGradient(0, 480, 0, 800);
  bottomShade.addColorStop(0, 'rgba(12,8,24,0)');
  bottomShade.addColorStop(0.68, 'rgba(12,8,24,.24)');
  bottomShade.addColorStop(1, style.designIndex === 19 ? 'rgba(12,8,24,.52)' : 'rgba(12,8,24,.76)');
  ctx.fillStyle = bottomShade;
  ctx.fillRect(0, 480, 600, 320);

  const topShade = ctx.createLinearGradient(0, 0, 0, 200);
  topShade.addColorStop(0, 'rgba(13,9,25,.31)');
  topShade.addColorStop(1, 'rgba(13,9,25,0)');
  ctx.fillStyle = topShade;
  ctx.fillRect(0, 0, 600, 200);

  function line(x1, y1, x2, y2, color = accent, thickness = 1.5) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = color;
    ctx.lineWidth = thickness;
    ctx.stroke();
  }

  function frame(inset, color = accent, thickness = 1.5) {
    ctx.strokeStyle = color;
    ctx.lineWidth = thickness;
    ctx.strokeRect(inset, inset, 600 - inset * 2, 800 - inset * 2);
  }

  function text(value, x, y, size, family = serif, color = accent, options = {}) {
    const { align = 'center', weight = '400', italic = false, tracking = 0, max = 530 } = options;
    ctx.save();
    const content = String(value);
    let fontSize = size;
    const setFont = () => {
      ctx.font = `${italic ? 'italic ' : ''}${weight} ${fontSize}px ${family}`;
    };
    const measuredWidth = () => (tracking
      ? [...content].reduce((sum, letter) => sum + ctx.measureText(letter).width, 0) + Math.max(0, content.length - 1) * tracking
      : ctx.measureText(content).width);
    setFont();
    while (fontSize > 10 && measuredWidth() > max) {
      fontSize -= 1;
      setFont();
    }
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.shadowColor = 'rgba(13,6,22,.5)';
    ctx.shadowBlur = 7;
    ctx.shadowOffsetY = 1;
    if (tracking) {
      const letters = [...content];
      const total = letters.reduce((sum, letter) => sum + ctx.measureText(letter).width, 0) + (letters.length - 1) * tracking;
      let position = align === 'left' ? x : align === 'right' ? x - total : x - total / 2;
      ctx.textAlign = 'left';
      for (const letter of letters) {
        ctx.fillText(letter, position, y);
        position += ctx.measureText(letter).width + tracking;
      }
    } else {
      ctx.fillText(content, x, y);
    }
    ctx.restore();
  }

  const name = card.name;
  const number = card.roman;

  if (style.designIndex === 1) {
    text(number, 34, 48, 27, sans, accent, { align: 'left', weight: '500', max: 100 });
    line(34, 79, 87, 79, accent, 2);
    text(name.toUpperCase(), 34, 735, 37, sans, accent, { align: 'left', weight: '500', tracking: 3.3, max: 530 });
  } else if (style.designIndex === 4) {
    text(number, 36, 51, 38, editorial, accent, { align: 'left', max: 140 });
    line(38, 83, 95, 83, accent, 1);
    text(name, 32, 733, 78, editorial, accent, { align: 'left', italic: true, max: 535 });
  } else if (style.designIndex === 10) {
    frame(12, accent, 1);
    text(number, 39, 747, 29, serif, accent, { align: 'left', max: 70 });
    line(116, 726, 116, 767, accent, 0.9);
    text(name.toUpperCase(), 139, 747, 29, serif, accent, { align: 'left', tracking: 2.1, max: 420 });
  } else if (style.designIndex === 19) {
    line(31, 718, 569, 718, accent, 0.8);
    text(name.toLowerCase(), 31, 754, 30, sans, accent, { align: 'left', weight: '400', max: 436 });
    text(number, 569, 754, 24, sans, accent, { align: 'right', weight: '400', max: 78 });
  }

  ctx.restore();
}

const cardStyles = new Map();

function ensureCardStyle(styleId) {
  if (typeof document === 'undefined' || !styleId) return Promise.resolve();
  if (cardStyles.has(styleId)) return cardStyles.get(styleId);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL(`./styles/${encodeURIComponent(styleId)}.css`, import.meta.url).href;
  link.dataset.tarotStyle = styleId;
  const loading = new Promise((resolve, reject) => {
    link.onload = () => resolve();
    link.onerror = () => {
      cardStyles.delete(styleId);
      link.remove();
      reject(new Error(`Failed to load tarot card style ${styleId}`));
    };
  });
  cardStyles.set(styleId, loading);
  document.head.append(link);
  return loading;
}

async function fetchCardOptions(extensionId) {
  try {
    const response = await fetch(`/api/extensions/${encodeURIComponent(extensionId)}/sources`, { cache: 'no-store' });
    if (!response.ok) return [];
    const data = await response.json().catch(() => null);
    return (Array.isArray(data?.sources) ? data.sources : [])
      .filter(source => source && typeof source.id === 'string' && source.id && typeof source.name === 'string' && source.name)
      .map(source => ({ id: source.id, label: source.name }));
  } catch {
    return [];
  }
}

export async function setup(api, extension) {
  let baseData = {};
  let initialStyle = DEFAULT_STYLE;
  const optionsPromise = fetchCardOptions(extension.id);

  try {
    const stored = await api.storage.get(extension.id);
    baseData = stored && typeof stored === 'object' ? stored : {};
    delete baseData.decks;
    if (typeof baseData.style === 'string' && STYLES.some(style => style.id === baseData.style)) {
      initialStyle = baseData.style;
    }
  } catch (error) {
    console.error('Failed to load tarot settings', error);
  }

  let cardOptions = await optionsPromise;
  if (cardOptions.length === 0) cardOptions = [{ id: 'default', label: 'Default' }];
  const storedCardSet = typeof baseData.cardSet === 'string' ? baseData.cardSet : '';
  const fallbackCardSet = cardOptions.some(option => option.id === 'default') ? 'default' : cardOptions[0].id;
  const initialCardSet = cardOptions.some(option => option.id === storedCardSet) ? storedCardSet : fallbackCardSet;

  const TarotCard = {
    props: ['card', 'style'],
    template: `
      <div class="tarot-sheet" :class="'tarot-style-' + style.id">
        <article
          class="tcard card tarot tarot-card preview-card"
          :class="cardClasses"
          :style="cardVars"
          role="img"
          :aria-label="card.name + ' - ' + style.name"
        >
          <div class="art-wrap artwork-layer">
            <div class="art card-img card-art artwork" :style="artStyle"></div>
          </div>
          <div class="wash shade card-wash"></div>
          <div class="frame deco trim frame-treatment"></div>
          <div class="content card-overlay card-design">
            <div v-if="numeral" class="num number card-number tarot-number"><span class="num-text">{{ numeral }}</span></div>
            <div class="name title card-name tarot-name card-title">
              <span class="kicker title-kicker">{{ arcanaLabel }}</span>
              <span v-if="prefix" class="prefix">{{ prefix }}</span>
              <span class="name-text title-name">{{ displayName }}</span>
            </div>
            <div class="ornament design-accent"></div>
            <div v-if="style.kind === 'dsflash'" class="tarot-dsf" v-html="dsfExtra"></div>
          </div>
          <canvas v-if="style.kind === 'solmax'" ref="canvas" class="tcanvas" aria-hidden="true"></canvas>
        </article>
      </div>
    `,
    computed: {
      cardClasses() {
        const classes = [];
        if (this.style.family === 'gptluna') classes.push('show-kicker');
        if (this.style.family === 'gpt62sol') classes.push('is-loaded');
        return classes;
      },
      imageUrl() {
        const cardSet = encodeURIComponent(settings.cardSet || 'default');
        return `/api/extensions/tarot/cards/${cardSet}/${encodeURIComponent(this.card.file)}`;
      },
      artStyle() {
        return { backgroundImage: `url("${this.imageUrl}")` };
      },
      numeral() {
        if (this.card.numberless) return '';
        if (this.style.family === 'gpt62sol' && this.style.arabic) {
          return this.card.arabic || String(this.card.index).padStart(2, '0');
        }
        return this.card.roman;
      },
      arcanaName() {
        return this.card.index < MAJOR_CARDS.length ? 'Major Arcana' : 'Minor Arcana';
      },
      arcanaLabel() {
        return this.arcanaName.toUpperCase();
      },
      displayName() {
        if (this.style.family === 'gpt62sol' && this.style.split && /^The /.test(this.card.name)) {
          return this.card.name.slice(4);
        }
        return this.card.name;
      },
      prefix() {
        return this.style.family === 'gpt62sol' && this.style.split && /^The /.test(this.card.name) ? 'The' : '';
      },
      cardVars() {
        if (this.style.family !== 'gpt62sol') return {};
        const tail = this.card.name.replace(/^The /, '');
        const longest = Math.max(...tail.split(' ').map(word => word.length));
        const fit = Math.min(1, 12 / this.card.name.length);
        const tailFit = Math.min(1, 6.7 / longest, 12 / tail.length);
        return { '--fit': fit.toFixed(3), '--tail-fit': tailFit.toFixed(3) };
      },
      dsfExtra() {
        const render = DSF_RENDERERS[this.style.cls];
        return render ? render({ num: this.numeral, name: this.card.name, arcana: this.arcanaName, index: this.card.index }) : '';
      }
    },
    methods: {
      loadStyle() {
        ensureCardStyle(this.style.id).catch(error => console.error(error));
      },
      drawCanvas() {
        const canvas = this.$refs.canvas;
        if (!canvas || this.style.kind !== 'solmax') return;
        drawSolmax(canvas, this.style, { ...this.card, roman: this.numeral });
      },
      scheduleDraw() {
        requestAnimationFrame(() => this.drawCanvas());
      }
    },
    watch: {
      'style.id'() {
        this.loadStyle();
      }
    },
    mounted() {
      this.loadStyle();
      this.scheduleDraw();
      if (document.fonts?.ready) document.fonts.ready.then(() => this.drawCanvas()).catch(() => {});
    },
    updated() {
      this.scheduleDraw();
    }
  };

  const TarotDraw = {
    props: ['part'],
    components: { TarotCard },
    template: `
      <div v-if="visible && cards.length" class="tarot-draw">
        <tarot-card v-for="card in cards" :key="card.index" :card="card" :style="style" />
      </div>
    `,
    computed: {
      data() {
        return this.part?.data && typeof this.part.data === 'object' ? this.part.data : {};
      },
      cards() {
        const list = Array.isArray(this.data.cards) ? this.data.cards : [];
        return list.map(item => cardById(item.index)).filter(Boolean);
      },
      visible() {
        return this.data.hidden !== true;
      },
      style() {
        return styleById(settings.styleId);
      }
    }
  };

  const TarotStyleGrid = {
    components: { TarotCard },
    props: {
      value: { type: String, default: '' },
      field: { type: Object, default: null },
      settings: { type: Object, default: null }
    },
    emits: ['update:modelValue'],
    computed: {
      styles() {
        return STYLES;
      },
      selectedStyle() {
        return styleById(this.value);
      }
    },
    methods: {
      previewCard(index) {
        return CARDS[index % CARDS.length];
      },
      choose(id) {
        this.$emit('update:modelValue', id);
      }
    },
    template: `
      <div class="tarot-settings">
        <p class="settings-panel-current">Currently selected: {{ selectedStyle.name }}</p>
        <div class="tarot-style-grid">
          <div
            v-for="(item, index) in styles"
            :key="item.id"
            class="tarot-style-option"
            :class="{ selected: item.id === value }"
            role="button"
            tabindex="0"
            :aria-pressed="item.id === value ? 'true' : 'false'"
            @click="choose(item.id)"
            @keydown.enter.prevent="choose(item.id)"
            @keydown.space.prevent="choose(item.id)"
          >
            <tarot-card :card="previewCard(index)" :style="item" />
          </div>
        </div>
      </div>
    `
  };

  const TarotStyleSelect = {
    props: {
      value: { type: String, default: '' },
      field: { type: Object, default: null },
      settings: { type: Object, default: null }
    },
    emits: ['update:modelValue'],
    computed: {
      styles() {
        return STYLES;
      }
    },
    methods: {
      choose(event) {
        this.$emit('update:modelValue', event.target.value);
      }
    },
    template: `
      <select :value="value" aria-label="Card style" @change="choose">
        <option v-for="item in styles" :key="item.id" :value="item.id">{{ item.name }}</option>
      </select>
    `
  };

  const settingsState = await api.settings.define({
    id: extension.id,
    defaults: { styleId: initialStyle, cardSet: initialCardSet },
    normalize: value => ({
      styleId: STYLES.some(style => style.id === value.styleId) ? value.styleId : DEFAULT_STYLE,
      cardSet: cardOptions.some(option => option.id === value.cardSet) ? value.cardSet : initialCardSet
    }),
    fields: [
      {
        path: 'cardSet',
        label: 'Card set',
        type: 'enum',
        control: 'segmented',
        options: cardOptions,
        show: () => cardOptions.length > 1,
        description: 'Choose which card artwork set to use.'
      },
      {
        path: 'styleId',
        label: 'Card style',
        type: 'custom',
        description: 'Choose the artwork and frame style used for drawn cards.',
        panelControl: TarotStyleGrid,
        quickControl: TarotStyleSelect
      }
    ],
    async save(value) {
      await api.storage.set(extension.id, { ...baseData, style: value.styleId, cardSet: value.cardSet });
    }
  });
  const settings = settingsState.applied;

  function drawText(cards) {
    if (!cards.length) return '';
    const label = cards.length === 1 ? 'card' : 'cards';
    return `Drew ${cards.length} ${label}:\n${cards.map(card => `- ${card.name}`).join('\n')}`;
  }

  const disposers = [
    api.tools.register({
      id: 'tarot-draw',
      name: 'tarot_draw',
      description: 'Draw one or more cards from a tarot deck. The deck starts already shuffled with only the 22 Major Arcana. Cards do not repeat until the deck is shuffled with tarot_shuffle. The drawn cards are shown to the user as card images unless hidden is true.',
      summary: 'Draw tarot cards from a deck without repeats.',
      group: {
        id: 'tarot',
        name: 'Tarot',
        description: 'Draw and shuffle tarot cards.',
        summary: 'Draw tarot cards and shuffle the deck.'
      },
      parameters: {
        type: 'object',
        properties: {
          count: {
            type: 'integer',
            minimum: 1,
            maximum: CARDS.length,
            description: 'How many cards to draw.'
          },
          hidden: {
            type: 'boolean',
            description: 'When true, the cards are shown only to you and not to the user.'
          }
        },
        required: ['count'],
        additionalProperties: false
      },
      component: TarotDraw,
      async execute(args) {
        const count = normalizeCount(args?.count);
        const stored = deckFromMessages(api.messages.get());
        const deck = stored ? [...stored] : shuffledDeck();
        const hidden = args?.hidden === true;
        if (count > deck.length) {
          const remaining = deck.length;
          const message = remaining
            ? `Only ${remaining} card${remaining === 1 ? '' : 's'} remain in the deck. Shuffle the deck with tarot_shuffle first.`
            : 'The deck has no cards left. Shuffle the deck with tarot_shuffle first.';
          return { content: message, display: message, data: { cards: [], hidden, deck } };
        }
        const drawn = deck.splice(0, count).map(cardById).filter(Boolean);
        const content = drawText(drawn);
        return {
          content,
          display: content,
          data: {
            hidden,
            cards: drawn.map(card => ({ index: card.index, name: card.name, roman: card.roman })),
            deck
          }
        };
      }
    }),
    api.tools.register({
      id: 'tarot-shuffle',
      name: 'tarot_shuffle',
      description: 'Shuffle the tarot deck, returning every card of the chosen set to it. With minor false (the default) the deck contains only the 22 Major Arcana. With minor true the 56 Minor Arcana are included too. Use when the deck runs out or a fresh spread is needed. This is never shown to the user.',
      summary: 'Shuffle the tarot deck, optionally adding the Minor Arcana.',
      hidden: true,
      group: {
        id: 'tarot',
        name: 'Tarot',
        description: 'Draw and shuffle tarot cards.',
        summary: 'Draw tarot cards and shuffle the deck.'
      },
      parameters: {
        type: 'object',
        properties: {
          minor: {
            type: 'boolean',
            description: 'When true, include the 56 Minor Arcana in the shuffled deck.'
          }
        },
        required: [],
        additionalProperties: false
      },
      async execute(args) {
        const minor = args?.minor === true;
        const deck = shuffledDeck(minor);
        return {
          content: minor ? 'Deck shuffled with all 78 cards.' : 'Deck shuffled with only the 22 Major Arcana.',
          data: { minor, deck }
        };
      }
    }),
    api.ui.registerSettingsPanel({
      extension,
      settings: settingsState,
      order: 40
    }),
    settingsState.dispose
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
