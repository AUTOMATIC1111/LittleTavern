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
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, '↵')
    .replace(/\t/g, '⇥')
    .replace(/ /g, '·') || '·';
}

function cloneObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? JSON.parse(JSON.stringify(value)) : {};
}

function messageTokens(tokens) {
  return tokens.filter(token => token.prefix || !token.reasoning);
}

function withAlternative(message, tokens, position, alternative) {
  if (!message || !Array.isArray(tokens) || !alternative) return null;
  const textTokens = messageTokens(tokens);
  const token = textTokens[position];
  if (!token || token.prefix || token.reasoning) return null;
  const joined = textTokens.map(item => item.token).join('');
  const offset = textTokens.slice(0, position).reduce((sum, item) => sum + item.token.length, 0);
  const leading = joined.length - joined.trimStart().length;
  const prefix = joined.slice(0, offset).slice(leading);
  const newText = `${prefix}${alternative.token}`;
  const extra = cloneObject(message.extra);
  delete extra.reasoning;
  delete extra.reasoning_content;
  if (typeof extra.rawResponse === 'string') extra.rawResponse = newText;
  if (Array.isArray(extra.parts) && !extra.parts.some(part => part.type === 'tool')) delete extra.parts;

  const swipes = Array.isArray(message.swipes) && message.swipes.length
    ? [...message.swipes]
    : [String(message.mes ?? '')];
  const current = Number.isInteger(message.swipe_id) && message.swipe_id >= 0 && message.swipe_id < swipes.length
    ? message.swipe_id
    : 0;
  swipes[current] = newText;
  const swipeInfo = Array.isArray(message.swipe_info) ? JSON.parse(JSON.stringify(message.swipe_info)) : [];
  while (swipeInfo.length < swipes.length) swipeInfo.push({ extra: {} });
  if (swipeInfo[current] && typeof swipeInfo[current] === 'object') {
    const infoExtra = cloneObject(swipeInfo[current].extra);
    delete infoExtra.reasoning;
    delete infoExtra.reasoning_content;
    if (typeof infoExtra.rawResponse === 'string') infoExtra.rawResponse = newText;
    if (Array.isArray(infoExtra.parts) && !infoExtra.parts.some(part => part.type === 'tool')) delete infoExtra.parts;
    swipeInfo[current].extra = infoExtra;
  }

  return {
    ...message,
    mes: newText,
    extra,
    swipes,
    swipe_id: current,
    swipe_info: swipeInfo
  };
}

export async function setup(api, extension) {
  const settings = reactive({ count: DEFAULT_COUNT, showReasoning: false });
  const state = reactive({
    tokens: [],
    selected: -1,
    working: false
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
          <pre class="logprobs-text"><template v-for="(token, index) in tokens" :key="index"><button v-if="hasPrefix && index === firstTokenIndex" type="button" class="logprobs-redo" title="Redo generation from here" aria-label="Redo generation from here" :disabled="!canRedo" @click="redo"><span class="icon icon-regenerate" aria-hidden="true"></span></button><span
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
      canApply() {
        const token = this.selectedToken;
        return Boolean(token) && !token.prefix && !token.reasoning && !state.working && !api.activity.isBusy();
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
      async choose(cell) {
        if (!this.canApply || !cell || cell.others || state.working) return;
        if (!api.continuation.available()) {
          api.ui.notify('Enable the Message continue extension to continue from an alternative');
          return;
        }
        const messages = api.messages.get();
        const index = messages.length - 1;
        const message = messages[index];
        const tokens = Array.isArray(message?.extra?.logprobs) ? message.extra.logprobs : [];
        const selectedIndex = this.tokens.indexOf(this.selectedToken);
        if (selectedIndex === -1) return;
        const position = this.tokens.slice(0, selectedIndex).filter(item => item.prefix || !item.reasoning).length;
        const updated = withAlternative(message, tokens, position, cell);
        if (!updated) return;
        state.working = true;
        try {
          await api.messages.replace(messages.map((item, itemIndex) => (itemIndex === index ? updated : item)), {
            source: 'logprobs'
          });
          state.selected = -1;
          await api.continuation.run({ source: 'logprobs' });
        } catch (error) {
          api.ui.notify(error.message);
        } finally {
          state.working = false;
        }
      },
      async redo() {
        if (!this.canRedo) return;
        if (!api.continuation.available()) {
          api.ui.notify('Enable the Message continue extension to redo the generation');
          return;
        }
        const messages = api.messages.get();
        const index = messages.length - 1;
        const message = messages[index];
        const tokens = Array.isArray(message?.extra?.logprobs) ? message.extra.logprobs : [];
        const prefix = tokens.filter(token => token.prefix).map(token => token.token).join('');
        const current = Number.isInteger(message?.swipe_id) ? message.swipe_id : 0;
        const swipes = Array.isArray(message?.swipes) ? message.swipes : [];
        if (!prefix || current < 1 || swipes[current - 1] !== prefix) {
          api.ui.notify('Cannot find the generation start point');
          return;
        }
        state.working = true;
        try {
          await api.messages.selectSwipe(index, current - 1);
          state.selected = -1;
          await api.continuation.run({ source: 'logprobs-redo' });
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
