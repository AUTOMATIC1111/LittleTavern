import { reactive } from 'vue';
import { tabSlot } from '@tavern/tabs';

const DEFAULT_COUNT = 5;
export const logprobsTab = tabSlot();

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

function hasNonInlineTool(parts) {
  return Array.isArray(parts) && parts.some(part => part?.type === 'tool' && part.inline !== true);
}

function replacePartsPrefix(message, cutLength, alternativeToken) {
  const parts = Array.isArray(message?.extra?.parts) ? message.extra.parts : [];
  if (!hasNonInlineTool(parts)) return null;
  const fullText = parts
    .filter(part => part?.type === 'text')
    .map(part => String(part.text ?? ''))
    .join('');
  const leading = fullText.length - fullText.trimStart().length;
  const trimmedLength = fullText.trimEnd().length - leading;
  const cut = Math.min(Math.max(cutLength, 0), Math.max(trimmedLength, 0));
  const built = [];
  let skipLeading = leading;
  let position = 0;
  let appended = false;
  const appendAlternative = () => {
    if (appended) return;
    appended = true;
    const last = built[built.length - 1];
    if (last?.type === 'text') last.text += alternativeToken;
    else built.push({ type: 'text', text: alternativeToken });
  };
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'reasoning' || (part.type === 'tool' && part.inline === true)) continue;
    if (part.type === 'text') {
      if (position >= cut) break;
      let text = String(part.text ?? '');
      if (skipLeading > 0) {
        const skipped = Math.min(skipLeading, text.length);
        text = text.slice(skipped);
        skipLeading -= skipped;
      }
      if (!text) continue;
      const take = Math.min(cut - position, text.length);
      if (take > 0) {
        built.push({ ...part, text: text.slice(0, take) });
        position += take;
      }
      if (take < text.length) break;
      continue;
    }
    if (part.type === 'tool') {
      if (position > cut) break;
      built.push({ ...part });
    }
  }
  appendAlternative();
  return hasNonInlineTool(built) ? built : null;
}

function withAlternative(message, tokens, position, alternative) {
  if (!message || !Array.isArray(tokens) || !alternative) return null;
  const textTokens = messageTokens(tokens);
  const token = textTokens[position];
  if (!token || token.prefix || token.reasoning) return null;
  const joined = textTokens.map(item => item.token).join('');
  const offset = textTokens.slice(0, position).reduce((sum, item) => sum + item.token.length, 0);
  const leading = joined.length - joined.trimStart().length;
  const cutLength = offset - leading;
  const prefix = joined.slice(0, offset).slice(leading);
  const newText = `${prefix}${alternative.token}`;
  const extra = cloneObject(message.extra);
  delete extra.reasoning;
  delete extra.reasoning_content;
  if (typeof extra.rawResponse === 'string') extra.rawResponse = newText;
  if (Array.isArray(extra.parts)) {
    const rebuilt = replacePartsPrefix(message, cutLength, alternative.token);
    if (rebuilt) extra.parts = rebuilt;
    else delete extra.parts;
  }

  const swipes = Array.isArray(message.swipes) && message.swipes.length
    ? [...message.swipes]
    : [String(message.mes ?? '')];
  const current = Number.isInteger(message.swipe_id) && message.swipe_id >= 0 && message.swipe_id < swipes.length
    ? message.swipe_id
    : 0;
  const swipeInfo = Array.isArray(message.swipe_info) ? JSON.parse(JSON.stringify(message.swipe_info)) : [];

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
  const settings = await api.settings.define({
    id: extension.id,
    defaults: { count: DEFAULT_COUNT, showReasoning: false },
    normalize: value => ({
      count: clampCount(value.count),
      showReasoning: value.showReasoning === true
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
      }
    ]
  });
  const state = reactive({
    tokens: [],
    selected: -1,
    working: false
  });

  function visibleTokens() {
    return settings.applied.showReasoning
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
          <pre class="logprobs-text"><template v-for="(token, index) in tokens" :key="index"><icon-button icon="icon-regenerate" label="Redo generation from here" class="is-sm logprobs-redo" v-if="hasPrefix && index === firstTokenIndex" :disabled="!canRedo" @click="redo"></icon-button><span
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
        if (!token || token.prefix || token.reasoning || state.working || api.activity.isBusy()) return false;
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
        let baseIndex = -1;
        for (let cursor = current - 1; cursor >= 0; cursor -= 1) {
          if (swipes[cursor] === prefix) {
            baseIndex = cursor;
            break;
          }
        }
        const prefixOfCurrent = Boolean(prefix)
          && typeof message?.mes === 'string'
          && message.mes.startsWith(prefix);
        if (!prefix || (baseIndex === -1 && !prefixOfCurrent)) {
          api.ui.notify('Cannot find the generation start point');
          return;
        }
        state.working = true;
        try {
          state.selected = -1;
          if (baseIndex !== -1) {
            await api.messages.selectSwipe(index, baseIndex);
            await api.continuation.run({ source: 'logprobs-redo' });
          } else {
            await api.continuation.run({ source: 'logprobs-redo', baseText: prefix });
          }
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

  logprobsTab.provide({ component: LogprobsPanel, when: () => visibleTokens().some(token => !token.prefix) });

  const disposers = [
    api.messages.registerSwipeExtraKey('logprobs'),
    api.generate.registerOptions(() => ({ logprobs: settings.applied.count })),
    api.ui.registerSettingsPanel({
      extension,
      settings,
      order: 25
    }),
    settings.dispose,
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
