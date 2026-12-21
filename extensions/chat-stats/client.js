import { reactive, watch } from 'vue';
import { messageIsUser, messageSpeakerOf, swipeGenerationChain } from '@tavern/message-view';

const DEFAULTS = { contextWindow: 0, warnPercent: 70, dangerPercent: 90 };
const WINDOW_CACHE_MS = 5 * 60 * 1000;
const TABLE_LIMIT = 20;

const CATEGORY_INFO = {
  group: { label: 'Group', color: 'rgb(var(--chat-stats-group-rgb))' },
  card: { label: 'Character card', color: 'rgb(var(--chat-stats-card-rgb))' },
  system: { label: 'System', color: 'rgb(var(--chat-stats-system-rgb))' },
  persona: { label: 'Persona', color: 'rgb(var(--chat-stats-persona-rgb))' },
  character: { label: 'Character messages', color: 'rgb(var(--chat-stats-character-rgb))' },
  user: { label: 'User messages', color: 'rgb(var(--chat-stats-user-rgb))' },
  reasoning: { label: 'Reasoning', color: 'rgb(var(--chat-stats-reasoning-rgb))' },
  lorebook: { label: 'Lorebook', color: 'rgb(var(--chat-stats-lorebook-rgb))' },
  'author-note': { label: 'Author note', color: 'rgb(var(--chat-stats-author-note-rgb))' },
  extension: { label: 'Extensions', color: 'rgb(var(--chat-stats-extension-rgb))' },
  'tool-call': { label: 'Tool calls', color: 'rgb(var(--chat-stats-tool-call-rgb))' },
  tool: { label: 'Tool results', color: 'rgb(var(--chat-stats-tool-rgb))' },
  tools: { label: 'Tools', color: 'rgb(var(--chat-stats-tools-rgb))' },
  continuation: { label: 'Continuation', color: 'rgb(var(--chat-stats-continuation-rgb))' },
  other: { label: 'Other', color: 'rgb(var(--chat-stats-other-rgb))' }
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function firstNumber(...values) {
  for (const value of values) {
    const number = numberOrNull(value);
    if (number !== null) return number;
  }
  return null;
}

function emptyUsage() {
  return { prompt: null, completion: null, reasoning: null, cacheRead: null, cacheWrite: null, cost: null };
}

function usageShape(usage, timings) {
  return {
    prompt: firstNumber(usage.prompt_tokens, usage.input_tokens, timings.prompt_n),
    completion: firstNumber(usage.completion_tokens, usage.output_tokens, timings.predicted_n),
    reasoning: firstNumber(
      usage.completion_tokens_details?.reasoning_tokens,
      usage.output_tokens_details?.reasoning_tokens,
      usage.reasoning_tokens
    ),
    cacheRead: firstNumber(
      usage.prompt_tokens_details?.cached_tokens,
      usage.cache_read_input_tokens,
      timings.cache_n
    ),
    cacheWrite: firstNumber(
      usage.cache_creation_input_tokens,
      usage.prompt_tokens_details?.cache_write_tokens
    ),
    cost: firstNumber(usage.cost)
  };
}

export function currentUsage(extra) {
  if (!isPlainObject(extra)) return emptyUsage();
  const usage = isPlainObject(extra.usage) ? extra.usage : {};
  const timings = isPlainObject(extra.timings) ? extra.timings : {};
  const current = usageShape(usage, timings);
  if (current.prompt !== null || current.completion !== null) return current;
  const start = usageShape(
    isPlainObject(extra.startUsage) ? extra.startUsage : {},
    isPlainObject(extra.startTimings) ? extra.startTimings : {}
  );
  if (start.prompt !== null || start.completion !== null) return start;
  if (isPlainObject(extra.usageTotal)) return usageShape(extra.usageTotal, {});
  return current;
}

export function totalUsage(extra) {
  if (!isPlainObject(extra)) return emptyUsage();
  if (isPlainObject(extra.usageTotal)) return usageShape(extra.usageTotal, {});
  return currentUsage(extra);
}

function speakerName(message, chat) {
  if (messageIsUser(message)) return chat?.userName || 'You';
  const speaker = messageSpeakerOf(message);
  if (speaker?.name) return speaker.name;
  if (typeof message.name === 'string' && message.name.trim()) return message.name.trim();
  return chat?.characterName || 'Character';
}

function emptyTotals() {
  return { prompt: 0, completion: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0, costed: 0, replies: 0, swipes: 0 };
}

function chainUsage(message) {
  const chain = swipeGenerationChain(message);
  const summed = emptyUsage();
  let found = false;
  for (const generation of chain) {
    const usage = totalUsage(generation);
    if (usage.prompt === null && usage.completion === null) continue;
    found = true;
    for (const key of ['prompt', 'completion', 'reasoning', 'cacheRead', 'cacheWrite', 'cost']) {
      if (usage[key] === null) continue;
      summed[key] = summed[key] === null ? usage[key] : summed[key] + usage[key];
    }
  }
  return { summed, current: chain.length > 0 ? currentUsage(chain[0]) : emptyUsage(), found };
}

export function collectMessageUsage(messages, chat) {
  const list = Array.isArray(messages) ? messages : [];
  const totals = emptyTotals();
  const rows = [];
  let last = null;

  for (let index = 0; index < list.length; index += 1) {
    const message = list[index];
    if (!message || typeof message !== 'object') continue;
    const swipes = Array.isArray(message.swipes) ? message.swipes.length : 0;
    totals.swipes += Math.max(0, swipes - 1);
    const { summed, current, found } = chainUsage(message);
    if (!found) continue;

    totals.prompt += summed.prompt ?? 0;
    totals.completion += summed.completion ?? 0;
    totals.reasoning += summed.reasoning ?? 0;
    totals.cacheRead += summed.cacheRead ?? 0;
    totals.cacheWrite += summed.cacheWrite ?? 0;
    if (summed.cost !== null) {
      totals.cost += summed.cost;
      totals.costed += 1;
    }
    totals.replies += 1;

    const row = {
      index,
      name: speakerName(message, chat),
      prompt: current.prompt ?? summed.prompt,
      completion: current.completion ?? summed.completion,
      cacheRead: current.cacheRead ?? summed.cacheRead,
      cost: summed.cost
    };
    rows.push(row);
    if (row.prompt !== null || row.completion !== null) last = { ...row };
  }

  return { totals, rows, last };
}

function countWords(text) {
  const matches = String(text ?? '').match(/[\p{L}\p{N}]+/gu);
  return matches ? matches.length : 0;
}

export function categoryShares(segments, tools) {
  const counts = new Map();
  const add = (category, text) => {
    const words = countWords(text);
    if (!words) return;
    counts.set(category, (counts.get(category) || 0) + words);
  };

  for (const segment of Array.isArray(segments) ? segments : []) {
    if (!segment || typeof segment.text !== 'string') continue;
    add(segment.category || 'other', segment.text);
  }
  if (Array.isArray(tools) && tools.length > 0) {
    try {
      add('tools', JSON.stringify(tools));
    } catch {}
  }

  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  const items = [...counts.entries()]
    .map(([id, words]) => {
      const info = CATEGORY_INFO[id] || CATEGORY_INFO.other;
      return {
        id,
        label: info.label,
        color: info.color,
        words,
        percent: total > 0 ? (words / total) * 100 : 0
      };
    })
    .sort((left, right) => right.words - left.words);

  const visible = items.filter(item => item.percent >= 1);
  const hidden = items.filter(item => item.percent < 1);
  if (hidden.length > 0) {
    const other = visible.find(item => item.id === 'other') || {
      id: 'other',
      label: CATEGORY_INFO.other.label,
      color: CATEGORY_INFO.other.color,
      words: 0,
      percent: 0
    };
    other.words += hidden.reduce((sum, item) => sum + item.words, 0);
    other.percent += hidden.reduce((sum, item) => sum + item.percent, 0);
    if (!visible.includes(other)) visible.push(other);
    visible.sort((left, right) => right.words - left.words);
  }

  return { total, items: visible };
}

export function normalizeSettings(value) {
  const source = isPlainObject(value) ? value : {};
  const window = Number(source.contextWindow);
  const warn = Number(source.warnPercent);
  const danger = Number(source.dangerPercent);
  return {
    contextWindow: Number.isFinite(window) ? Math.min(1000000, Math.max(0, Math.round(window))) : DEFAULTS.contextWindow,
    warnPercent: Number.isFinite(warn) ? Math.min(100, Math.max(1, Math.round(warn))) : DEFAULTS.warnPercent,
    dangerPercent: Number.isFinite(danger) ? Math.min(100, Math.max(1, Math.round(danger))) : DEFAULTS.dangerPercent
  };
}

export function formatTokens(value) {
  if (!Number.isFinite(value)) return 'n/a';
  const number = Math.max(0, value);
  if (number >= 1000000) return `${(number / 1000000).toFixed(1).replace(/\.0$/, '')}m`;
  if (number >= 10000) return `${Math.round(number / 1000)}k`;
  if (number >= 1000) return `${(number / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(number));
}

export function formatCost(value) {
  if (!Number.isFinite(value) || value < 0) return 'n/a';
  if (value === 0) return '$0.00';
  if (value >= 1) return `$${value.toFixed(2)}`;
  if (value >= 0.01) return `$${value.toFixed(3)}`;
  if (value >= 0.0001) return `$${value.toFixed(4)}`;
  if (value >= 0.000001) return `$${value.toFixed(6)}`;
  return `$${value.toFixed(8)}`;
}

export function gaugeState(prompt, windowValue, applied) {
  const tokens = Number.isFinite(prompt) && prompt >= 0 ? prompt : null;
  const window = Number.isFinite(windowValue) && windowValue > 0 ? windowValue : null;
  const percent = tokens !== null && window !== null ? (tokens / window) * 100 : null;
  const warn = Number(applied?.warnPercent) || DEFAULTS.warnPercent;
  const danger = Number(applied?.dangerPercent) || DEFAULTS.dangerPercent;
  let tone = '';
  if (percent !== null && percent >= danger) tone = 'is-danger';
  else if (percent !== null && percent >= warn) tone = 'is-warning';
  return { tokens, window, percent, tone };
}

function formatExact(value) {
  return Number.isFinite(value) ? Math.round(value).toLocaleString() : 'n/a';
}

export async function setup(api, extension) {
  const settings = await api.settings.define({
    id: extension.id,
    defaults: DEFAULTS,
    normalize: normalizeSettings,
    fields: [
      {
        path: 'contextWindow',
        label: 'Context window override',
        type: 'integer',
        min: 0,
        max: 1000000,
        step: 1000,
        hint: 'Used when the backend reports no context length for the chat model. 0 uses the reported length.'
      },
      {
        path: 'warnPercent',
        label: 'Warning at',
        type: 'integer',
        min: 1,
        max: 100,
        step: 1,
        unit: '%',
        hint: 'Color the gauge when the last request used this share of the context window.'
      },
      {
        path: 'dangerPercent',
        label: 'Danger at',
        type: 'integer',
        min: 1,
        max: 100,
        step: 1,
        unit: '%',
        hint: 'Color the gauge red when the last request used this share of the context window.'
      }
    ]
  });

  const state = reactive({
    chat: null,
    messageCount: 0,
    usage: { totals: emptyTotals(), rows: [], last: null },
    window: null,
    model: ''
  });
  let windowSeq = 0;
  let windowCache = { key: '', at: 0, value: null };

  function applyUsage(messages) {
    const chat = state.chat;
    if (!chat || !Array.isArray(messages)) {
      state.usage = { totals: emptyTotals(), rows: [], last: null };
      state.messageCount = 0;
      return;
    }
    state.usage = collectMessageUsage(messages, chat);
    state.messageCount = messages.length;
  }

  async function resolveWindow() {
    const seq = ++windowSeq;
    const override = Number(settings.applied.contextWindow) || 0;
    if (override > 0) {
      state.window = { value: override, source: 'override', model: state.model, provider: '' };
      return;
    }

    let data = null;
    try {
      data = await api.providers.list();
    } catch {}
    if (seq !== windowSeq) return;

    const routes = isPlainObject(data?.routing) ? data.routing : {};
    const route = isPlainObject(routes.chat) ? routes.chat : null;
    const providers = Array.isArray(data?.providers) ? data.providers : [];
    const provider = providers.find(item => item.id === (route?.provider || data.defaultProvider)) || providers[0] || null;
    if (!provider) {
      state.window = null;
      state.model = '';
      return;
    }

    const model = route?.model && route.provider === provider.id ? route.model : (provider.defaultModel || '');
    state.model = model;
    if (!model) {
      state.window = null;
      return;
    }

    const key = `${provider.id}\n${model}\n${provider.baseUrl || ''}`;
    if (windowCache.key === key && Date.now() - windowCache.at < WINDOW_CACHE_MS) {
      state.window = windowCache.value;
      return;
    }

    let value = null;
    try {
      const listed = await api.providers.models(provider.id, provider);
      const entry = (Array.isArray(listed?.models) ? listed.models : [])
        .find(item => item.id === model || item.name === model);
      const length = Number(entry?.parameters?.contextLength);
      if (Number.isFinite(length) && length > 0) value = Math.floor(length);
    } catch {}
    if (seq !== windowSeq) return;

    const resolved = {
      value,
      source: value ? 'model' : 'unknown',
      model,
      provider: provider.id
    };
    windowCache = { key, at: Date.now(), value: resolved };
    state.window = resolved;
  }

  async function buildReport() {
    const chat = api.chat.get();
    if (!chat) throw new Error('No chat is open');
    const messages = api.messages.get();
    const collected = collectMessageUsage(messages, chat);
    let composition = { total: 0, items: [] };
    if (messages.length > 0) {
      try {
        const context = await api.context.forMessage(messages.length - 1, { includeTarget: true });
        composition = categoryShares(context?.segments, context?.tools);
      } catch {}
    }
    return {
      chat: {
        name: chat.name,
        characterName: chat.characterName,
        userName: chat.userName
      },
      messageCount: messages.length,
      usage: {
        totals: collected.totals,
        last: collected.last,
        rows: collected.rows.slice(-TABLE_LIMIT)
      },
      composition,
      window: {
        value: state.window?.value ?? null,
        source: state.window?.source || 'unknown',
        model: state.window?.model || state.model || '',
        provider: state.window?.provider || ''
      }
    };
  }

  async function openStats() {
    if (!api.chat.get()) return;
    try {
      if (!state.window) await resolveWindow();
      const report = await buildReport();
      api.ui.openTemporaryTab({
        label: 'Chat stats',
        icon: 'icon-chat-stats',
        component: StatsTab,
        props: { report }
      });
    } catch (error) {
      api.ui.notify(error.message);
    }
  }

  const GaugeButton = {
    template: `
      <button
        type="button"
        class="chat-stats-gauge"
        :class="tone"
        :title="title"
        aria-label="Chat token stats"
        @click="open"
      >
        <span class="chat-stats-gauge-ring" :style="{ '--stats-fill': fillPercent + '%' }"></span>
        <span v-if="showPercent" class="chat-stats-gauge-percent">{{ percentText }}</span>
        <span v-else class="chat-stats-gauge-tokens">{{ tokensText }}</span>
      </button>
    `,
    computed: {
      gauge() {
        return gaugeState(state.usage.last?.prompt ?? null, state.window?.value ?? null, settings.applied);
      },
      tone() {
        return this.gauge.tone;
      },
      hasWindow() {
        return this.gauge.window !== null;
      },
      showPercent() {
        return this.hasWindow && this.gauge.percent !== null;
      },
      percentText() {
        return `${Math.round(this.gauge.percent ?? 0)}%`;
      },
      fillPercent() {
        return this.gauge.percent === null ? 0 : Math.max(0, Math.min(100, this.gauge.percent));
      },
      tokensText() {
        return this.gauge.tokens === null ? 'n/a' : formatTokens(this.gauge.tokens);
      },
      title() {
        const gauge = this.gauge;
        let text;
        if (gauge.tokens === null) {
          text = gauge.window === null
            ? 'No token usage recorded for this chat'
            : `No token usage recorded for this chat. Window: ${formatExact(gauge.window)} tokens.`;
        } else if (gauge.window === null) {
          text = `Context ${formatExact(gauge.tokens)} tokens. No context window is reported for this model.`;
        } else {
          text = `Context ${formatExact(gauge.tokens)} of ${formatExact(gauge.window)} tokens (${Math.round(gauge.percent)}%)`;
        }
        const cost = state.usage.last?.cost;
        if (Number.isFinite(cost)) text += ` Last reply cost ${formatCost(cost)}.`;
        return text;
      }
    },
    methods: {
      open() {
        return openStats();
      }
    }
  };

  const StatsTab = {
    props: ['report'],
    template: `
      <div class="tab-scroll chat-stats-tab">
        <header class="chat-stats-head">
          <div>
            <h2>Chat stats</h2>
            <p>{{ subtitle }}</p>
          </div>
          <span class="badge badge-plain">{{ windowBadge }}</span>
        </header>

        <section class="chat-stats-overview" :class="gauge.tone">
          <div class="chat-stats-ring-wrap">
            <span
              v-if="hasWindow"
              class="chat-stats-ring"
              :style="{ '--stats-fill': fillPercent + '%' }"
            ></span>
            <span class="chat-stats-ring-value" :class="{ 'chat-stats-ring-value-plain': !showPercent }">{{ contextValue }}</span>
          </div>
          <div class="chat-stats-overview-text">
            <div class="chat-stats-context">
              <strong>{{ contextText }}</strong>
              <span v-if="gauge.percent !== null" class="chat-stats-muted">{{ contextPercent }} of the window</span>
            </div>
            <p class="chat-stats-muted">{{ contextHint }}</p>
            <div v-if="cache" class="chat-stats-cache">
              <div class="chat-stats-cache-meter" :title="cache.title">
                <span :style="{ width: cache.percent + '%' }"></span>
              </div>
              <p class="chat-stats-muted">{{ cache.label }}</p>
            </div>
            <p v-if="lastCost !== null" class="chat-stats-muted chat-stats-last-cost">Last reply cost {{ lastCostText }}</p>
          </div>
        </section>

        <div class="chat-stats-tiles">
          <div v-for="tile in tiles" :key="tile.label" class="chat-stats-tile" :title="tile.title">
            <span>{{ tile.label }}</span>
            <strong>{{ tile.value }}</strong>
          </div>
        </div>

        <section v-if="composition.items.length > 0" class="chat-stats-block">
          <div class="chat-stats-block-head">
            <h3>Context composition</h3>
            <span>Share of prompt text</span>
          </div>
          <div class="chat-stats-bar">
            <span
              v-for="item in composition.items"
              :key="item.id"
              :style="{ width: item.percent + '%', backgroundColor: item.color }"
              :title="item.label + ': ' + Math.round(item.percent) + '%'"
            ></span>
          </div>
          <div class="chat-stats-legend">
            <span v-for="item in composition.items" :key="item.id" class="chat-stats-legend-item">
              <i :style="{ backgroundColor: item.color }"></i>
              <span>{{ item.label }}</span>
              <em>{{ Math.round(item.percent) }}%</em>
            </span>
          </div>
        </section>

        <section v-if="rows.length > 0" class="chat-stats-block">
          <div class="chat-stats-block-head">
            <h3>Recent replies</h3>
            <span>Prompt, generated, cached tokens, and cost</span>
          </div>
          <div class="chat-stats-table">
            <div class="chat-stats-row chat-stats-row-head" :class="{ 'chat-stats-row-cost': hasCost }">
              <span>#</span>
              <span>Message</span>
              <span class="chat-stats-num">Prompt</span>
              <span class="chat-stats-num">Gen</span>
              <span class="chat-stats-num">Cache</span>
              <span v-if="hasCost" class="chat-stats-num">Cost</span>
            </div>
            <div v-for="row in rows" :key="row.index" class="chat-stats-row" :class="{ 'chat-stats-row-cost': hasCost }">
              <span class="chat-stats-num">{{ row.index + 1 }}</span>
              <span class="chat-stats-name">{{ row.name }}</span>
              <span class="chat-stats-num">{{ row.prompt }}</span>
              <span class="chat-stats-num">{{ row.completion }}</span>
              <span class="chat-stats-num">{{ row.cache }}</span>
              <span v-if="hasCost" class="chat-stats-num">{{ row.cost }}</span>
            </div>
          </div>
        </section>
      </div>
    `,
    computed: {
      gauge() {
        return gaugeState(this.report.usage.last?.prompt ?? null, this.report.window.value, settings.applied);
      },
      hasWindow() {
        return this.report.window.value !== null;
      },
      showPercent() {
        return this.hasWindow && this.gauge.percent !== null;
      },
      subtitle() {
        const count = this.report.messageCount;
        return `${this.report.chat.characterName} · ${count} ${count === 1 ? 'message' : 'messages'}`;
      },
      windowBadge() {
        const value = this.report.window.value;
        return value ? `${formatTokens(value)} window` : 'Window unknown';
      },
      fillPercent() {
        return this.gauge.percent === null ? 0 : Math.max(0, Math.min(100, this.gauge.percent));
      },
      contextValue() {
        if (this.gauge.tokens === null) return 'n/a';
        return this.showPercent ? `${Math.round(this.gauge.percent)}%` : this.tokensText;
      },
      tokensText() {
        return formatTokens(this.gauge.tokens);
      },
      contextText() {
        if (this.gauge.tokens === null) return 'No token usage recorded';
        if (this.gauge.window === null) return `${formatTokens(this.gauge.tokens)} tokens in the last request`;
        return `${formatTokens(this.gauge.tokens)} of ${formatTokens(this.gauge.window)} tokens`;
      },
      contextPercent() {
        return `${Math.round(this.gauge.percent)}%`;
      },
      contextHint() {
        if (this.gauge.tokens === null) return 'No token usage has been recorded in this chat.';
        const window = this.report.window;
        if (window.value) {
          const source = window.source === 'override' ? 'the settings override' : 'the model catalog';
          return window.model ? `Last request · ${window.model} · window from ${source}` : `Last request · window from ${source}`;
        }
        return 'No context window is reported for this model. Set an override in the extension settings.';
      },
      cache() {
        const last = this.report.usage.last;
        const prompt = last?.prompt;
        const cached = last?.cacheRead;
        if (!Number.isFinite(prompt) || prompt <= 0 || !Number.isFinite(cached) || cached <= 0) return null;
        const percent = Math.max(0, Math.min(100, (cached / prompt) * 100));
        return {
          percent,
          title: `${formatExact(cached)} of ${formatExact(prompt)} prompt tokens came from cache`,
          label: `${formatTokens(cached)} of ${formatTokens(prompt)} prompt tokens cached`
        };
      },
      tiles() {
        const totals = this.report.usage.totals;
        const list = [
          {
            label: 'Input',
            value: formatTokens(totals.prompt),
            title: `${formatExact(totals.prompt)} prompt tokens across all recorded requests`
          },
          {
            label: 'Output',
            value: formatTokens(totals.completion),
            title: `${formatExact(totals.completion)} generated tokens`
          }
        ];
        if (totals.costed > 0) {
          list.push({
            label: 'Cost',
            value: formatCost(totals.cost),
            title: `${formatCost(totals.cost)} recorded across ${formatExact(totals.costed)} replies with cost data`
          });
        }
        if (totals.reasoning > 0) {
          list.push({
            label: 'Reasoning',
            value: formatTokens(totals.reasoning),
            title: `${formatExact(totals.reasoning)} reasoning tokens`
          });
        }
        if (totals.cacheRead > 0) {
          list.push({
            label: 'Cache read',
            value: formatTokens(totals.cacheRead),
            title: `${formatExact(totals.cacheRead)} prompt tokens read from cache`
          });
        }
        if (totals.cacheWrite > 0) {
          list.push({
            label: 'Cache write',
            value: formatTokens(totals.cacheWrite),
            title: `${formatExact(totals.cacheWrite)} prompt tokens written to cache`
          });
        }
        if (totals.prompt > 0 && totals.cacheRead > 0) {
          list.push({
            label: 'Cache hit',
            value: `${Math.round((totals.cacheRead / totals.prompt) * 100)}%`,
            title: 'Share of prompt tokens read from cache'
          });
        }
        list.push({
          label: 'Replies',
          value: String(totals.replies),
          title: 'Messages with recorded usage'
        });
        list.push({
          label: 'Messages',
          value: String(this.report.messageCount),
          title: 'Messages in this chat'
        });
        if (totals.swipes > 0) {
          list.push({
            label: 'Swipes',
            value: String(totals.swipes),
            title: 'Alternative swipes stored on messages'
          });
        }
        return list;
      },
      composition() {
        return this.report.composition;
      },
      lastCost() {
        const value = this.report.usage.last?.cost;
        return Number.isFinite(value) ? value : null;
      },
      lastCostText() {
        return this.lastCost === null ? '' : formatCost(this.lastCost);
      },
      hasCost() {
        return this.report.usage.rows.some(row => Number.isFinite(row.cost));
      },
      rows() {
        return this.report.usage.rows.map(row => ({
          index: row.index,
          name: row.name,
          prompt: formatTokens(row.prompt),
          completion: formatTokens(row.completion),
          cache: formatTokens(row.cacheRead),
          cost: formatCost(row.cost)
        }));
      }
    }
  };

  const disposers = [
    api.events.on('chatOpened', payload => {
      state.chat = payload?.chat || api.chat.get();
      state.messageCount = 0;
      state.usage = { totals: emptyTotals(), rows: [], last: null };
      state.window = null;
      state.model = '';
      applyUsage(payload?.messages || api.messages.get());
      resolveWindow();
    }),
    api.events.on('chatClosed', () => {
      windowSeq += 1;
      state.chat = null;
      state.messageCount = 0;
      state.usage = { totals: emptyTotals(), rows: [], last: null };
      state.window = null;
      state.model = '';
    }),
    api.events.on('messagesChanged', payload => {
      applyUsage(payload?.messages || api.messages.get());
    }),
    api.events.on('generationFinished', () => {
      applyUsage(api.messages.get());
      resolveWindow();
    }),
    api.ui.registerAnchor({
      id: 'chat-stats.gauge',
      anchor: 'chat.header.actions',
      component: GaugeButton,
      when: () => Boolean(api.chat.get()) && !api.chat.get().archived,
      order: 30
    }),
    api.ui.registerSettingsPanel({
      extension,
      settings,
      category: 'context',
      order: 30
    }),
    watch(() => settings.applied.contextWindow, () => {
      resolveWindow();
    }),
    settings.dispose
  ];

  state.chat = api.chat.get();
  if (state.chat) {
    applyUsage(api.messages.get());
    resolveWindow();
  }

  return () => {
    for (const dispose of disposers) dispose();
  };
}
