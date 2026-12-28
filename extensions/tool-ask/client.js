import { reactive } from 'vue';
import { closestMatch } from '@tavern/fuzzy';

const TOOL_ID = 'ask';
const TOOL_NAME = 'ask';
const MAX_QUESTION = 2000;
const MAX_OPTION = 200;
const MAX_OPTIONS = 8;
const MAX_TIMEOUT_SECONDS = 3600;
const PENDING_RETENTION_MS = 10000;

const DEFAULT_STYLE = 'default';
const STYLE_INDEX_URL = '/api/extensions/tool-ask/styles';
const STYLE_ID = /^[a-z0-9][a-z0-9-]*$/;
const CLASS_NAME = /^[a-z][a-z0-9-]*$/;

const styleState = reactive({
  entries: new Map(),
  lookup: new Map(),
  candidates: []
});

function normalizeStyleKey(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function buildStyleLookup(ids) {
  const lookup = new Map();
  const candidates = [];
  for (const id of ids) {
    const key = normalizeStyleKey(id);
    if (!key || lookup.has(key)) continue;
    lookup.set(key, id);
    candidates.push({ key, value: id });
  }
  return { lookup, candidates };
}

export function resolveStyle(value, styleIds) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  const key = normalizeStyleKey(raw);
  if (!key) return null;
  const { lookup, candidates } = styleIds === undefined
    ? { lookup: styleState.lookup, candidates: styleState.candidates }
    : buildStyleLookup(styleIds);
  if (lookup.has(key)) return lookup.get(key);

  const best = closestMatch(key, candidates, {
    maxDistance: length => (length <= 4 ? 1 : length <= 8 ? 2 : 3)
  });
  return best ? best.value : null;
}

function resolveStyleSheet(source) {
  const value = typeof source === 'string' ? source.trim() : '';
  if (!value) return '';
  return new URL(value, import.meta.url).href;
}

function normalizeStyleEntries(data) {
  const entries = new Map();
  const list = Array.isArray(data?.styles) ? data.styles : [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!STYLE_ID.test(id) || entries.has(id)) continue;
    const classes = [];
    if (Array.isArray(item.classes)) {
      for (const className of item.classes) {
        if (typeof className === 'string' && CLASS_NAME.test(className) && !classes.includes(className)) {
          classes.push(className);
        }
      }
    }
    const sheets = [];
    const sources = Array.isArray(item.sheets) && item.sheets.length > 0
      ? item.sheets
      : [`styles/${id}.css`];
    for (const source of sources) {
      const href = resolveStyleSheet(source);
      if (href && !sheets.includes(href)) sheets.push(href);
    }
    if (sheets.length === 0) sheets.push(resolveStyleSheet(`styles/${id}.css`));
    entries.set(id, { id, classes, sheets });
  }
  return entries;
}

function applyStyleIndex(data) {
  const entries = normalizeStyleEntries(data);
  if (!entries.has(DEFAULT_STYLE)) entries.set(DEFAULT_STYLE, fallbackStyleEntry(DEFAULT_STYLE));
  const { lookup, candidates } = buildStyleLookup([...entries.keys()]);
  styleState.entries = entries;
  styleState.lookup = lookup;
  styleState.candidates = candidates;
}

function fallbackStyleEntry(styleName) {
  return {
    id: styleName,
    classes: [],
    sheets: [resolveStyleSheet(`styles/${encodeURIComponent(styleName)}.css`)]
  };
}

applyStyleIndex({ styles: [] });

const askStyles = new Map();
const askSheets = new Map();

function ensureAskSheet(href) {
  if (askSheets.has(href)) return askSheets.get(href);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  const loading = new Promise((resolve, reject) => {
    link.onload = () => resolve();
    link.onerror = () => {
      if (link.parentNode) link.parentNode.removeChild(link);
      if (askSheets.get(href) === loading) askSheets.delete(href);
      reject(new Error(`Failed to load ask stylesheet ${href}`));
    };
  });
  askSheets.set(href, loading);
  document.head.appendChild(link);
  return loading;
}

export function ensureAskStyle(name) {
  if (typeof document === 'undefined') return Promise.resolve();
  const styleName = resolveStyle(name) || DEFAULT_STYLE;
  if (askStyles.has(styleName)) return askStyles.get(styleName);
  const entry = styleState.entries.get(styleName) || fallbackStyleEntry(styleName);
  const loading = Promise.all(entry.sheets.map(ensureAskSheet)).then(() => undefined, error => {
    if (askStyles.get(styleName) === loading) askStyles.delete(styleName);
    throw error;
  });
  askStyles.set(styleName, loading);
  return loading;
}

async function loadStyleIndex() {
  if (typeof fetch !== 'function') {
    applyStyleIndex({ styles: [] });
    return;
  }
  try {
    const response = await fetch(STYLE_INDEX_URL, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    applyStyleIndex(await response.json());
  } catch (error) {
    console.error('Failed to load ask style index', error);
    applyStyleIndex({ styles: [] });
  }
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
  const style = resolveStyle(args?.style) || DEFAULT_STYLE;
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
      return resolveStyle(requested) || DEFAULT_STYLE;
    },
    styleClass() {
      const entry = styleState.entries.get(this.styleName);
      return [`ask-style-${this.styleName}`, ...(entry ? entry.classes : [])];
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
      ensureAskStyle(this.styleName).catch(error => console.error(error));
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

function styleNames() {
  return [...styleState.entries.keys()];
}

export function setup(api) {
  const styleProperty = reactive({
    type: 'string',
    description: styleNames().join(', ')
  });
  const dispose = api.tools.register({
    id: TOOL_ID,
    name: TOOL_NAME,
    pendingLabel: 'Waiting for an answer',
    description: 'Asks the user a question and waits for them to click one of the answer options. Use it when the reply depends on the user choosing what happens next. The user cannot type a free-form answer. The result tells you which option was chosen, or that the question timed out or was canceled. Do not answer for the user. Timeout can be used for roleplaying: missing an answer is also an outcome.',
    summary: 'Ask the user to pick one of several answers and wait for the choice.',
    parameters: {
      type: 'object',
      properties: {
        style: styleProperty,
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
  loadStyleIndex().then(() => {
    styleProperty.description = styleNames().join(', ');
  });
  return dispose;
}
