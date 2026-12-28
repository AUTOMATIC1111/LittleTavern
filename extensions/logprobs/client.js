import { reactive, toRaw } from 'vue';
import { activeSwipeOf } from '@tavern/message-view';
import { projectSwipeLogprobTokens } from '@tavern/message-projections';
import {
  DEFAULT_LOGPROB_RECENT_MESSAGES,
  DEFAULT_LOGPROB_STORAGE_MODE,
  LOGPROB_STORAGE_OPTIONS,
  MAX_LOGPROB_RECENT_MESSAGES,
  MIN_LOGPROB_RECENT_MESSAGES,
  clampLogprobRecentMessages,
  registerLogprobStoragePolicy
} from '@tavern/logprob-storage';
import { tabSlot } from '@tavern/tabs';

const DEFAULT_COUNT = 5;
const REPLY_SOURCES = new Set(['assistant-message', 'continue', 'swipe-redo', 'logprobs', 'logprobs-redo']);
export const logprobsTab = tabSlot();

function clampCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_COUNT;
  return Math.min(20, Math.max(1, Math.round(number)));
}

let lastProjectedSwipe = null;

function latestSwipe(messages) {
  const message = Array.isArray(messages) ? messages[messages.length - 1] : null;
  const swipe = activeSwipeOf(message);
  return swipe ? toRaw(swipe) : null;
}

function latestTokens(swipe) {
  return projectSwipeLogprobTokens(swipe);
}

function sameToken(left, right) {
  if (!left || !right || left.token !== right.token) return false;
  if (Number.isFinite(left.logprob) && Number.isFinite(right.logprob)) {
    return Math.abs(left.logprob - right.logprob) < 1e-9;
  }
  return true;
}

function displayToken(value) {
  const text = String(value ?? '');
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, '↵')
    .replace(/\t/g, '⇥')
    .replace(/ /g, '·') || '·';
}

export async function setup(api, extension) {
  const settings = await api.settings.define({
    id: extension.id,
    defaults: {
      count: DEFAULT_COUNT,
      showReasoning: false,
      storage: DEFAULT_LOGPROB_STORAGE_MODE,
      recentMessages: DEFAULT_LOGPROB_RECENT_MESSAGES
    },
    normalize: value => ({
      count: clampCount(value.count),
      showReasoning: value.showReasoning === true,
      storage: LOGPROB_STORAGE_OPTIONS.some(option => option.id === value.storage) ? value.storage : DEFAULT_LOGPROB_STORAGE_MODE,
      recentMessages: clampLogprobRecentMessages(value.recentMessages)
    }),
    fields: [
      {
        path: 'showReasoning',
        label: 'Show reasoning tokens',
        type: 'boolean',
        description: 'Include reasoning tokens in the logprobs view.'
      },
      {
        path: 'count',
        label: 'Alternatives per token',
        type: 'integer',
        min: 1,
        max: 20,
        step: 1,
        hint: 'How many alternative tokens to request for each generated token.'
      },
      {
        path: 'storage',
        label: 'Storing logprobs',
        type: 'enum',
        options: LOGPROB_STORAGE_OPTIONS,
        description: 'Choose where token logprobs are kept. Logprobs include each generated token and its alternatives, which take a lot of space in chat files.'
      },
      {
        path: 'recentMessages',
        label: 'Messages to keep logprobs for',
        type: 'integer',
        min: MIN_LOGPROB_RECENT_MESSAGES,
        max: MAX_LOGPROB_RECENT_MESSAGES,
        step: 1,
        unit: 'messages',
        disabled: draft => draft.storage === 'all',
        description: 'How many recent messages keep their logprobs. Older messages stay without token probabilities.'
      }
    ]
  });
  const state = reactive({
    tokens: [],
    selected: -1,
    working: false,
    visible: false
  });

  function visibleTokens() {
    return settings.applied.showReasoning
      ? state.tokens
      : state.tokens.filter(token => token.tool || !token.reasoning);
  }

  function hasVisibleTokens() {
    return visibleTokens().length > 0;
  }

  function applyLatest(messages, source) {
    const swipe = latestSwipe(messages);
    if (swipe !== lastProjectedSwipe) {
      lastProjectedSwipe = swipe;
      state.tokens = latestTokens(swipe);
    }
    state.selected = -1;
    if (hasVisibleTokens()) {
      state.visible = true;
      return;
    }
    if (REPLY_SOURCES.has(source) && state.tokens.length === 0) {
      state.visible = false;
    }
  }

  function probability(value) {
    return Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : 'n/a';
  }

  const LogprobsPanel = {
    template: `
      <div class="logprobs-panel">
        <empty-state v-if="!tokens.length" icon="icon-logprobs" compact>No logprobs recorded.</empty-state>
        <template v-else>
          <div class="logprobs-scroll">
            <pre class="logprobs-text"><template v-for="(token, index) in tokens" :key="index"><icon-button icon="icon-regenerate" label="Redo generation from here" class="is-sm logprobs-redo" v-if="hasPrefix && index === firstTokenIndex" :disabled="!canRedo" @click="redo"></icon-button><span
              v-if="token.tool"
              class="logprobs-tool"
              :title="'Tool call: ' + token.name"
            >{{ token.name }}</span><span
              v-else-if="token.prefix && !token.replacement"
              class="logprobs-prefix"
            >{{ token.token }}</span><span
              v-else
              class="logprobs-token"
              :class="{ selected: selected === index, replacement: token.replacement }"
              title="Show alternatives"
              @click="select(index)"
            >{{ token.token }}</span></template></pre>
          </div>
          <div v-if="selectedToken" class="logprobs-details">
            <div class="logprobs-grid">
              <div
                v-for="(cell, index) in cells"
                :key="index"
                class="logprobs-cell"
                :class="{ chosen: cell.chosen, others: cell.others, clickable: canApply && !cell.others }"
                :title="canApply && !cell.others ? 'Replace with this token and continue' : ''"
                @click="choose(cell)"
              >
                <span class="logprobs-cell-token">{{ cell.label }}</span>
                <span class="logprobs-cell-probability">{{ formatProbability(cell.probability) }}</span>
              </div>
            </div>
          </div>
        </template>
      </div>
    `,
    computed: {
      tokens() {
        return visibleTokens();
      },
      selected() {
        return state.selected;
      },
      selectedToken() {
        const token = this.tokens[state.selected] || null;
        return token && !token.tool ? token : null;
      },
      canApply() {
        const token = this.selectedToken;
        if (!token || (token.prefix && !token.replacement) || token.reasoning || state.working || api.activity.isBusy()) return false;
        return Array.isArray(token.alternatives) && token.alternatives.length > 0;
      },
      hasPrefix() {
        return state.tokens.some(token => token.prefix);
      },
      firstTokenIndex() {
        return this.tokens.findIndex(token => !token.prefix);
      },
      canRedo() {
        return this.hasPrefix && !state.working && !api.activity.isBusy();
      },
      cells() {
        const token = this.selectedToken;
        if (!token) return [];
        const alternatives = Array.isArray(token.alternatives) ? token.alternatives : [];
        const cells = alternatives.map(alternative => ({
          token: alternative.token,
          logprob: alternative.logprob,
          probability: alternative.probability,
          chosen: sameToken(alternative, token)
        }));
        if (!cells.some(cell => cell.chosen)) {
          cells.push({ token: token.token, logprob: token.logprob, probability: token.probability, chosen: true });
        }
        if (!cells.some(cell => Number.isFinite(cell.probability))) {
          return cells.map(cell => ({ ...cell, label: displayToken(cell.token) }));
        }
        cells.sort((left, right) => {
          const leftValue = Number.isFinite(left.probability) ? left.probability : -1;
          const rightValue = Number.isFinite(right.probability) ? right.probability : -1;
          return rightValue - leftValue;
        });
        const covered = cells.reduce((sum, cell) => sum + (Number.isFinite(cell.probability) ? cell.probability : 0), 0);
        const remaining = 1 - covered;
        if (remaining > 0.0001) {
          cells.push({ token: '<others>', probability: remaining, others: true });
        }
        return cells.map(cell => ({ ...cell, label: displayToken(cell.token) }));
      }
    },
    methods: {
      select(index) {
        const token = this.tokens[index];
        if (!token || token.tool) return;
        state.selected = state.selected === index ? -1 : index;
      },
      async choose(cell) {
        if (!this.canApply || !cell || cell.others || state.working) return;
        const messages = api.messages.get();
        const index = messages.length - 1;
        const selected = this.selectedToken;
        if (!selected || selected.segmentType !== 'text') return;
        state.working = true;
        try {
          await api.messages.continueAt(index, {
            source: 'logprobs',
            tokenReroll: {
              roundIndex: selected.roundIndex,
              segmentIndex: selected.segmentIndex,
              tokenIndex: selected.tokenIndex,
              replacementToken: { token: cell.token, logprob: cell.logprob }
            }
          });
          state.selected = -1;
        } catch (error) {
          api.ui.notify(error.message);
        } finally {
          state.working = false;
        }
      },
      async redo() {
        if (!this.canRedo) return;
        const messages = api.messages.get();
        const index = messages.length - 1;
        const message = messages[index];
        const swipe = activeSwipeOf(message);
        const cut = swipe?.continueFrom;
        if (!cut || typeof api.messages.continueAt !== 'function') {
          api.ui.notify('Cannot find the generation start point');
          return;
        }
        state.working = true;
        try {
          state.selected = -1;
          await api.messages.continueAt(index, {
            source: 'logprobs-redo',
            cut: { round: cut.round, segment: cut.segment }
          });
        } catch (error) {
          api.ui.notify(error.message);
        } finally {
          state.working = false;
        }
      },
      formatProbability(value) {
        return probability(value);
      }
    }
  };

  logprobsTab.provide({
    component: LogprobsPanel,
    when: () => Boolean(api.chat.get()) && (state.visible || hasVisibleTokens())
  });

  const disposers = [
    api.generate.registerOptions(() => ({ logprobs: settings.applied.count })),
    registerLogprobStoragePolicy(() => ({
      mode: settings.applied.storage,
      recentMessages: settings.applied.recentMessages
    })),
    api.ui.registerSettingsPanel({
      extension,
      settings,
      order: 25
    }),
    settings.dispose,
    api.events.on('chatOpened', payload => applyLatest(payload.messages, 'chatOpened')),
    api.events.on('messagesChanged', payload => applyLatest(payload.messages, payload.source)),
    api.events.on('chatClosed', () => {
      lastProjectedSwipe = null;
      state.tokens = [];
      state.selected = -1;
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
