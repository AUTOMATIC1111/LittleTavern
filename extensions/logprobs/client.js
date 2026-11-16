import { reactive } from 'vue';

const DEFAULT_COUNT = 5;

function clampCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_COUNT;
  return Math.min(20, Math.max(1, Math.round(number)));
}

function latestTokens(messages) {
  const message = Array.isArray(messages) ? messages[messages.length - 1] : null;
  return Array.isArray(message?.extra?.logprobs) ? message.extra.logprobs : [];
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
  if (text.trim()) return text.trim();
  if (text.includes('\n')) return '↵';
  if (text.includes('\t')) return '⇥';
  return '·';
}

export async function setup(api, extension) {
  const settings = reactive({ count: DEFAULT_COUNT, showReasoning: false });
  const state = reactive({
    tokens: [],
    selected: -1
  });

  try {
    const stored = await api.storage.get(extension.id);
    if (stored.count !== undefined) settings.count = clampCount(stored.count);
    settings.showReasoning = stored.showReasoning === true;
  } catch (error) {
    console.error('Failed to load logprobs settings', error);
  }

  function visibleTokens() {
    return settings.showReasoning
      ? state.tokens
      : state.tokens.filter(token => token.prefix || !token.reasoning);
  }

  function applyLatest(messages) {
    state.tokens = latestTokens(messages);
    state.selected = -1;
  }

  function probability(value) {
    return Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : 'n/a';
  }

  const LogprobsPanel = {
    template: `
      <div class="logprobs-panel">
        <div class="logprobs-scroll">
          <pre class="logprobs-text"><template v-for="(token, index) in tokens" :key="index"><span
            v-if="token.prefix"
            class="logprobs-prefix"
          >{{ token.token }}</span><span
            v-else
            class="logprobs-token"
            :class="{ selected: selected === index }"
            title="Show alternatives"
            @click="select(index)"
          >{{ token.token }}</span></template></pre>
        </div>
        <div class="logprobs-details">
          <p v-if="!selectedToken" class="muted">Select a token to see alternatives.</p>
          <div v-else class="logprobs-grid">
            <div
              v-for="(cell, index) in cells"
              :key="index"
              class="logprobs-cell"
              :class="{ chosen: cell.chosen, others: cell.others }"
            >
              <span class="logprobs-cell-token">{{ cell.label }}</span>
              <span class="logprobs-cell-probability">{{ formatProbability(cell.probability) }}</span>
            </div>
          </div>
        </div>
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
        return this.tokens[state.selected] || null;
      },
      cells() {
        const token = this.selectedToken;
        if (!token) return [];
        const alternatives = Array.isArray(token.alternatives) ? token.alternatives : [];
        const cells = alternatives.map(alternative => ({
          token: alternative.token,
          probability: alternative.probability,
          chosen: sameToken(alternative, token)
        }));
        if (!cells.some(cell => cell.chosen)) {
          cells.push({ token: token.token, probability: token.probability, chosen: true });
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
        state.selected = state.selected === index ? -1 : index;
      },
      formatProbability(value) {
        return probability(value);
      }
    }
  };

  const SettingsPanel = {
    template: `
      <div class="logprobs-settings">
        <label class="settings-option">
          <input type="checkbox" :checked="showReasoning" aria-label="Show reasoning tokens" @change="setShowReasoning">
          <span class="settings-option-text">
            <span class="settings-option-title">Show reasoning tokens</span>
            <span class="settings-option-description">Include reasoning tokens in the logprobs view.</span>
          </span>
        </label>
        <label class="settings-field">
          <span class="settings-field-head">
            <span>Alternatives per token</span>
            <span class="muted">{{ count }}</span>
          </span>
          <input type="range" min="1" max="20" step="1" :value="count" aria-label="Alternatives per token" @input="setCount" @change="save">
        </label>
        <p class="muted">How many alternative tokens to request for each generated token.</p>
      </div>
    `,
    computed: {
      count() {
        return settings.count;
      },
      showReasoning() {
        return settings.showReasoning;
      }
    },
    methods: {
      setCount(event) {
        settings.count = clampCount(event.target.value);
      },
      setShowReasoning(event) {
        settings.showReasoning = event.target.checked;
        state.selected = -1;
        this.save();
      },
      async save() {
        try {
          await api.storage.set(extension.id, { count: settings.count, showReasoning: settings.showReasoning });
        } catch (error) {
          api.ui.notify(error.message);
        }
      }
    }
  };

  const disposers = [
    api.messages.registerSwipeExtraKey('logprobs'),
    api.generate.registerOptions(() => ({ logprobs: settings.count })),
    api.ui.registerSidebarTab({
      id: 'logprobs',
      label: 'Logprobs',
      icon: 'icon-logprobs',
      component: LogprobsPanel,
      order: 10,
      when: () => visibleTokens().some(token => !token.prefix)
    }),
    api.ui.registerSettingsPanel({
      extension,
      component: SettingsPanel,
      order: 25
    }),
    api.events.on('chatOpened', payload => applyLatest(payload.messages)),
    api.events.on('messagesChanged', payload => applyLatest(payload.messages)),
    api.events.on('chatClosed', () => {
      state.tokens = [];
      state.selected = -1;
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
