import { reactive } from 'vue';

const TOOL_ID = 'ask';
const TOOL_NAME = 'ask';
const MAX_QUESTION = 2000;
const MAX_OPTION = 200;
const MAX_OPTIONS = 8;
const MAX_TIMEOUT_SECONDS = 3600;
const PENDING_RETENTION_MS = 10000;

const STYLE_NAMES = [
  'testpaper', 'romance', 'message', 'lab', 'telegram', '8bit', 'topsecret', 'sailing',
  'flightdeck', 'startrek', 'neon', 'nasa', 'wasteland', 'form', 'brutalist', 'medieval', 'arcane',
  'flesh', 'tarot', 'moon', 'noir', 'corpo', 'solarpunk', 'gameshow', 'sports', 'banknote',
  'nightlife', 'editorial', 'cleanroom', 'dossier', 'crt', 'tapedeck', 'tactical', 'scifi',
  'legal', 'dystopian', 'stocktrading', 'winemenu', 'blackboard', 'loveletter', 'groupchat',
  'console', 'win95', 'hifi', 'cyberpunk', 'solstice', 'scroll', 'magic', 'clean', 'casino',
  'artdeco', 'fieldnotes', 'vellum', 'navigation', 'basecamp', 'default', 'neon80s', 'military',
  'digitalform', 'bounty', 'eldritch', 'medical', 'wuxia', 'steampunk', 'pulp', 'synthwave',
  'boudoir', 'leather', 'corruption', 'pact', 'deepsea', 'atomic50s', 'masseffect', 'gothic',
  'glitch', 'wildwest', 'forum', 'diary', 'advguild', 'xianxia', 'hypno', 'folkhorror',
  'apothecary', 'menhera', 'stainedglass', 'isekai', 'jrpg', 'classical', 'emergency', 'vn'
];

const KRISA_STYLES = new Set([
  'editorial', 'cleanroom', 'dossier', 'crt', 'tapedeck', 'tactical', 'scifi', 'legal',
  'dystopian', 'stocktrading', 'winemenu'
]);
const KIRSA2_STYLES = new Set(['fieldnotes', 'vellum', 'navigation', 'basecamp']);
const HAIKU_STYLES = new Set([
  'bounty', 'eldritch', 'medical', 'wuxia', 'steampunk', 'pulp', 'synthwave', 'boudoir',
  'leather', 'corruption', 'pact', 'deepsea', 'atomic50s'
]);
const FABLE_STYLES = new Set(['masseffect', 'gothic', 'glitch', 'wildwest', 'forum', 'diary']);
const OPUS_STYLES = new Set([
  'advguild', 'xianxia', 'hypno', 'folkhorror', 'apothecary', 'menhera', 'stainedglass'
]);
const MUSE_STYLES = new Set(['isekai', 'jrpg', 'classical']);
const STYLE_GROUP = new Map();
for (const name of KRISA_STYLES) STYLE_GROUP.set(name, 'ask-group-krisa');
for (const name of KIRSA2_STYLES) STYLE_GROUP.set(name, 'ask-group-kirsa2');
for (const name of HAIKU_STYLES) STYLE_GROUP.set(name, 'ask-group-haiku');
for (const name of FABLE_STYLES) STYLE_GROUP.set(name, 'ask-group-fable');
for (const name of OPUS_STYLES) STYLE_GROUP.set(name, 'ask-group-opus');
for (const name of MUSE_STYLES) STYLE_GROUP.set(name, 'ask-group-muse');

function normalizeStyleKey(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

const STYLE_LOOKUP = new Map(STYLE_NAMES.map(name => [normalizeStyleKey(name), name]));

function editDistance(left, right) {
  const rows = left.length + 1;
  const columns = right.length + 1;
  const matrix = Array.from({ length: rows }, () => Array.from({ length: columns }, () => 0));
  for (let row = 0; row < rows; row += 1) matrix[row][0] = row;
  for (let column = 0; column < columns; column += 1) matrix[0][column] = column;
  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      matrix[row][column] = Math.min(
        matrix[row - 1][column] + 1,
        matrix[row][column - 1] + 1,
        matrix[row - 1][column - 1] + cost
      );
      if (
        row > 1
        && column > 1
        && left[row - 1] === right[column - 2]
        && left[row - 2] === right[column - 1]
      ) {
        matrix[row][column] = Math.min(matrix[row][column], matrix[row - 2][column - 2] + 1);
      }
    }
  }
  return matrix[left.length][right.length];
}

export function resolveStyle(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  const key = normalizeStyleKey(raw);
  if (!key) return null;
  if (STYLE_LOOKUP.has(key)) return STYLE_LOOKUP.get(key);

  let best = null;
  let bestDistance = Infinity;
  for (const [candidateKey, name] of STYLE_LOOKUP) {
    const distance = editDistance(key, candidateKey);
    const limit = candidateKey.length <= 4 ? 1 : candidateKey.length <= 8 ? 2 : 3;
    if (distance > limit) continue;
    if (distance < bestDistance) {
      best = name;
      bestDistance = distance;
    }
  }
  return best;
}

let stylesheetPromise = null;

function ensureStyleStylesheet() {
  if (typeof document === 'undefined') return Promise.resolve();
  if (stylesheetPromise) return stylesheetPromise;
  stylesheetPromise = new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./styles.css', import.meta.url).href;
    link.dataset.toolAskStyles = '';
    link.onload = () => resolve();
    link.onerror = () => {
      stylesheetPromise = null;
      link.remove();
      reject(new Error('Failed to load ask card styles'));
    };
    document.head.append(link);
  });
  return stylesheetPromise;
}

const pending = reactive({});

function cleanText(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

export function normalizeAsk(args) {
  const question = cleanText(args?.question, MAX_QUESTION);
  if (!question) throw new Error('A question is required');

  const source = Array.isArray(args?.options) ? args.options : [];
  const options = [];
  const seen = new Set();
  for (const item of source) {
    const option = cleanText(item, MAX_OPTION);
    if (!option || seen.has(option)) continue;
    seen.add(option);
    options.push(option);
    if (options.length >= MAX_OPTIONS) break;
  }
  if (options.length === 0) throw new Error('At least one answer option is required');

  const rawTimeout = Number(args?.timeout);
  const timeoutSeconds = Number.isFinite(rawTimeout) && rawTimeout > 0
    ? Math.min(rawTimeout, MAX_TIMEOUT_SECONDS)
    : 0;

  return { question, options, timeoutSeconds };
}

export function answerQuestion(callId, option) {
  const state = pending[callId];
  if (!state || state.status !== 'pending') return false;
  if (typeof option !== 'string' || !state.options.includes(option)) return false;
  state.select(option);
  return true;
}

function resultFor(state) {
  const data = {
    question: state.question,
    options: state.options,
    answer: state.answer,
    timedOut: state.status === 'timeout',
    canceled: state.status === 'canceled',
    timeout: state.timeoutSeconds,
    style: state.style,
    remainingSeconds: state.frozenSeconds,
    progress: state.frozenProgress
  };

  if (state.status === 'answered') {
    return {
      content: `User answered: ${state.answer}`,
      display: `You chose: ${state.answer}`,
      data
    };
  }
  if (state.status === 'timeout') {
    return {
      content: `User did not answer within ${state.timeoutSeconds} seconds. Continue without an answer.`,
      display: `No answer within ${state.timeoutSeconds}s.`,
      data
    };
  }
  return {
    content: 'Question canceled by the user.',
    display: 'Question canceled.',
    data
  };
}

function ask(args, context) {
  const { question, options, timeoutSeconds } = normalizeAsk(args);
  const style = resolveStyle(args?.style) || 'default';
  const callId = typeof context?.callId === 'string' ? context.callId : '';
  const startedAt = Date.now();
  const state = reactive({
    question,
    options,
    style,
    timeoutSeconds,
    totalMs: timeoutSeconds * 1000,
    deadline: timeoutSeconds > 0 ? startedAt + timeoutSeconds * 1000 : 0,
    status: 'pending',
    answer: '',
    frozenSeconds: timeoutSeconds > 0 ? timeoutSeconds : 0,
    frozenProgress: timeoutSeconds > 0 ? 1 : 0
  });

  return new Promise(resolve => {
    let finished = false;
    let timer = null;
    let abortHandler = null;

    const finish = (status, answer = '') => {
      if (finished) return;
      finished = true;
      if (timer !== null) clearTimeout(timer);
      if (abortHandler) context.signal.removeEventListener('abort', abortHandler);
      const remainingMs = state.deadline ? Math.max(0, state.deadline - Date.now()) : 0;
      state.frozenSeconds = state.timeoutSeconds > 0 ? Math.ceil(remainingMs / 1000) : 0;
      state.frozenProgress = state.timeoutSeconds > 0 && state.totalMs > 0
        ? Math.max(0, Math.min(1, remainingMs / state.totalMs))
        : 0;
      state.status = status;
      state.answer = answer;
      resolve(resultFor(state));
      if (callId) {
        setTimeout(() => {
          if (pending[callId] === state) delete pending[callId];
        }, PENDING_RETENTION_MS).unref?.();
      }
    };

    state.select = option => {
      if (state.status === 'pending' && options.includes(option)) finish('answered', option);
    };
    if (callId) pending[callId] = state;

    if (timeoutSeconds > 0) {
      timer = setTimeout(() => finish('timeout'), timeoutSeconds * 1000);
    }

    const signal = context?.signal;
    if (signal) {
      if (signal.aborted) {
        finish('canceled');
      } else {
        abortHandler = () => finish('canceled');
        signal.addEventListener('abort', abortHandler, { once: true });
      }
    }
  });
}

function parseArguments(part) {
  const raw = typeof part?.arguments === 'string' ? part.arguments.trim() : '';
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function argumentOptions(args) {
  if (!Array.isArray(args?.options)) return [];
  const options = [];
  for (const item of args.options) {
    const option = cleanText(item, MAX_OPTION);
    if (option && !options.includes(option)) options.push(option);
  }
  return options;
}

function numericValue(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export const AskCard = {
  props: ['part'],
  data() {
    return {
      now: Date.now(),
      timer: null
    };
  },
  computed: {
    args() {
      return parseArguments(this.part);
    },
    live() {
      return pending[this.part?.callId] || null;
    },
    question() {
      return this.live?.question || cleanText(this.args.question, MAX_QUESTION);
    },
    options() {
      const dataOptions = argumentOptions(this.part?.data);
      if (dataOptions.length > 0) return dataOptions;
      const liveOptions = Array.isArray(this.live?.options) ? this.live.options : [];
      if (liveOptions.length > 0) return liveOptions;
      return argumentOptions(this.args);
    },
    status() {
      const data = this.part?.data;
      if (data && typeof data === 'object') {
        if (data.canceled === true) return 'canceled';
        if (data.timedOut === true) return 'timeout';
        if (typeof data.answer === 'string' && data.answer) return 'answered';
      }
      if (this.live) return this.live.status;
      return this.part?.pending === true ? 'pending' : 'done';
    },
    answer() {
      const dataAnswer = this.part?.data?.answer;
      if (typeof dataAnswer === 'string' && dataAnswer) return dataAnswer;
      return this.live?.answer || '';
    },
    styleName() {
      const dataStyle = this.part?.data?.style;
      const requested = dataStyle === undefined || dataStyle === null ? this.args.style : dataStyle;
      return resolveStyle(requested) || 'default';
    },
    styleClass() {
      const group = STYLE_GROUP.get(this.styleName);
      return group ? [`ask-style-${this.styleName}`, group] : [`ask-style-${this.styleName}`];
    },
    timeoutSeconds() {
      if (this.live) return Number(this.live.timeoutSeconds) || 0;
      const dataTimeout = Number(this.part?.data?.timeout);
      if (Number.isFinite(dataTimeout) && dataTimeout > 0) return dataTimeout;
      const argumentTimeout = Number(this.args.timeout);
      return Number.isFinite(argumentTimeout) && argumentTimeout > 0 ? argumentTimeout : 0;
    },
    timerVisible() {
      return this.timeoutSeconds > 0 && this.status !== 'done';
    },
    isTerminal() {
      return this.status === 'timeout' || this.status === 'canceled';
    },
    inlineStatus() {
      return this.isTerminal && this.timerVisible;
    },
    standaloneStatus() {
      return this.isTerminal && !this.inlineStatus;
    },
    timerMuted() {
      return this.status !== 'pending' && !this.inlineStatus;
    },
    frozenSeconds() {
      if (this.live && this.live.status !== 'pending' && Number.isFinite(this.live.frozenSeconds)) {
        return this.live.frozenSeconds;
      }
      const value = numericValue(this.part?.data?.remainingSeconds);
      return value === null ? 0 : Math.max(0, value);
    },
    frozenProgress() {
      if (this.live && this.live.status !== 'pending' && Number.isFinite(this.live.frozenProgress)) {
        return this.live.frozenProgress;
      }
      const value = numericValue(this.part?.data?.progress);
      return value === null ? 0 : Math.max(0, Math.min(1, value));
    },
    remainingMs() {
      if (this.status === 'pending') {
        if (!this.live || !this.live.deadline) return this.timeoutSeconds * 1000;
        return Math.max(0, this.live.deadline - this.now);
      }
      return this.frozenSeconds * 1000;
    },
    progress() {
      if (this.status === 'pending') {
        if (!this.live || !this.live.totalMs) return this.timeoutSeconds > 0 ? 1 : 0;
        return Math.max(0, Math.min(1, this.remainingMs / this.live.totalMs));
      }
      return this.frozenProgress;
    },
    secondsLeft() {
      if (this.status === 'pending') return Math.ceil(this.remainingMs / 1000);
      return this.frozenSeconds;
    }
  },
  watch: {
    live() {
      this.restartTicking();
    },
    status() {
      this.restartTicking();
    },
    styleName() {
      this.ensureTheme();
    }
  },
  mounted() {
    this.ensureTheme();
    this.restartTicking();
  },
  beforeUnmount() {
    this.stopTicking();
  },
  methods: {
    ensureTheme() {
      if (!this.styleName) return;
      ensureStyleStylesheet().catch(() => {});
    },
    restartTicking() {
      this.stopTicking();
      if (this.status !== 'pending' || this.timeoutSeconds <= 0) return;
      this.now = Date.now();
      this.timer = setInterval(() => {
        this.now = Date.now();
        if (this.status !== 'pending') this.stopTicking();
      }, 100);
    },
    stopTicking() {
      if (this.timer === null) return;
      clearInterval(this.timer);
      this.timer = null;
    },
    choose(option) {
      if (this.status !== 'pending') return;
      answerQuestion(this.part?.callId, option);
    },
    optionClass(option, optionIndex) {
      return [
        `ask-option-${optionIndex}`,
        {
          selected: this.status === 'answered' && this.answer === option,
          dimmed: this.status !== 'pending' && this.answer !== option
        }
      ];
    },
    optionState(option) {
      if (this.status === 'answered' && this.answer === option) return 'selected';
      if (this.status !== 'pending' && this.answer !== option) return 'dimmed';
      return 'idle';
    }
  },
  template: `
    <div class="ask-style-wrap" :class="styleClass">
      <div
        class="ask-card"
        :class="'ask-card-' + status"
        :data-status="status"
        :data-option-count="options.length"
        :data-timeout="timeoutSeconds || 0"
        :aria-busy="status === 'pending'"
        :style="{ '--ask-progress': progress, '--ask-seconds-left': secondsLeft }"
      >
        <span class="ask-label">Question</span>
        <p v-if="question" class="ask-question">{{ question }}</p>
        <div v-if="options.length" class="ask-options" role="group" :aria-label="question">
          <button
            v-for="(option, optionIndex) in options"
            :key="option"
            type="button"
            class="ask-option"
            :class="optionClass(option, optionIndex)"
            :data-option-index="optionIndex"
            :data-option-state="optionState(option)"
            :disabled="status !== 'pending'"
            @click="choose(option)"
          >{{ option }}</button>
        </div>
        <div
          v-if="timerVisible"
          class="ask-timer-row"
          :class="{ 'is-muted': timerMuted, 'is-terminal': inlineStatus }"
          :data-seconds-left="secondsLeft"
        >
          <div class="ask-timer" role="timer" :aria-valuemin="0" :aria-valuemax="100" :aria-valuenow="Math.round(progress * 100)">
            <div class="ask-timer-fill"></div>
          </div>
          <span class="ask-timer-text">{{ secondsLeft }}s</span>
          <div v-if="inlineStatus && status === 'timeout'" class="ask-status ask-status-timeout">No answer within the time limit.</div>
          <div v-if="inlineStatus && status === 'canceled'" class="ask-status ask-status-canceled">Question canceled.</div>
        </div>
        <div v-if="standaloneStatus && status === 'timeout'" class="ask-status ask-status-timeout">No answer within the time limit.</div>
        <div v-if="standaloneStatus && status === 'canceled'" class="ask-status ask-status-canceled">Question canceled.</div>
      </div>
    </div>
  `
};

export function setup(api) {
  return api.tools.register({
    id: TOOL_ID,
    name: TOOL_NAME,
    pendingLabel: 'Waiting for an answer',
    description: 'Asks the user a question and waits for them to click one of the answer options. Use it when the reply depends on the user choosing what happens next. The user cannot type a free-form answer. The result tells you which option was chosen, or that the question timed out or was canceled. Do not answer for the user. Timeout can be used for roleplaying: missing an answer is also an outcome.',
    summary: 'Ask the user to pick one of several answers and wait for the choice.',
    parameters: {
      type: 'object',
      properties: {
        style: {
          type: 'string',
          description: STYLE_NAMES.join(', ')
        },
        question: {
          type: 'string',
          description: 'The question shown to the user.'
        },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: 'Answer options shown as clickable buttons. Provide between 1 and 8 short options.'
        },
        timeout: {
          type: 'integer',
          description: 'Optional number of seconds to wait. When omitted or 0, wait until the user answers or cancels.'
        }
      },
      required: ['question', 'options'],
      additionalProperties: false
    },
    component: AskCard,
    execute(args, context) {
      return ask(args, context);
    }
  });
}
