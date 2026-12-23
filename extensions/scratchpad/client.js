import { reactive } from 'vue';
import { tabSlot } from '@tavern/tabs';
import { renderSampleChatPrompt } from './sample.js';
import {
  alignTokens,
  alternativeCells,
  applyAlternative,
  buildSegments,
  findTokenAtRects,
  mergeLogprobTokens,
  parseStops
} from './tokens.js';

const DEFAULT_MAX_TOKENS = 256;
const MIN_MAX_TOKENS = 1;
const MAX_MAX_TOKENS = 32768;
const DEFAULT_LOGPROBS = 5;
const MIN_LOGPROBS = 1;
const MAX_LOGPROBS = 20;
const ACTIVITY_REASON = 'scratchpad';
const REQUEST_TYPE = 'scratchpad';

export const scratchpadTab = tabSlot();

function clampInteger(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function normalizeSettings(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    maxTokens: clampInteger(source.maxTokens, MIN_MAX_TOKENS, MAX_MAX_TOKENS, DEFAULT_MAX_TOKENS),
    stopSequences: typeof source.stopSequences === 'string' ? source.stopSequences : '',
    logprobs: clampInteger(source.logprobs, MIN_LOGPROBS, MAX_LOGPROBS, DEFAULT_LOGPROBS)
  };
}

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
}

function viewportSize() {
  if (typeof window === 'undefined') return { width: 1024, height: 768 };
  return {
    width: Number.isFinite(window.innerWidth) ? window.innerWidth : 1024,
    height: Number.isFinite(window.innerHeight) ? window.innerHeight : 768
  };
}

export async function setup(api, extension) {
  let stored = {};
  try {
    stored = plainObject(await api.storage.get(extension.id));
  } catch (error) {
    console.error('Failed to load Scratchpad data', error);
  }

  let writeChain = Promise.resolve();
  let textSaveTimer = null;

  function persistPatch(patch) {
    stored = { ...stored, ...patch };
    const payload = { ...stored };
    const write = writeChain.then(
      () => api.storage.set(extension.id, payload),
      () => api.storage.set(extension.id, payload)
    );
    writeChain = write.then(() => undefined, () => undefined);
    return write.then(() => undefined);
  }

  const state = reactive({
    text: typeof stored.text === 'string' ? stored.text : '',
    running: false,
    tokens: [],
    popup: null,
    followOutput: true,
    retryBase: ''
  });

  let savedText = state.text;

  function persistTextNow() {
    if (textSaveTimer) {
      clearTimeout(textSaveTimer);
      textSaveTimer = null;
    }
    const text = state.text;
    if (text === savedText) return Promise.resolve();
    return persistPatch({ text })
      .then(() => {
        savedText = text;
      })
      .catch(error => {
        console.error('Failed to save Scratchpad text', error);
      });
  }

  function scheduleTextSave() {
    if (textSaveTimer) clearTimeout(textSaveTimer);
    textSaveTimer = setTimeout(() => {
      textSaveTimer = null;
      persistTextNow();
    }, 400);
  }

  const settings = await api.settings.define({
    id: extension.id,
    defaults: {
      maxTokens: DEFAULT_MAX_TOKENS,
      stopSequences: '',
      logprobs: DEFAULT_LOGPROBS
    },
    normalize: normalizeSettings,
    save: async value => {
      await persistPatch(value);
      return value;
    }
  });

  let runSequence = 0;
  let currentRun = null;
  let currentController = null;

  function currentControls() {
    const appliedMax = clampInteger(settings.applied.maxTokens, MIN_MAX_TOKENS, MAX_MAX_TOKENS, DEFAULT_MAX_TOKENS);
    const maxTokens = clampInteger(settings.draft.maxTokens, MIN_MAX_TOKENS, MAX_MAX_TOKENS, appliedMax);
    const stopSequences = typeof settings.draft.stopSequences === 'string' ? settings.draft.stopSequences : '';
    const appliedLogprobs = clampInteger(settings.applied.logprobs, MIN_LOGPROBS, MAX_LOGPROBS, DEFAULT_LOGPROBS);
    const logprobs = clampInteger(settings.draft.logprobs, MIN_LOGPROBS, MAX_LOGPROBS, appliedLogprobs);
    return {
      maxTokens,
      stopSequences,
      stops: parseStops(stopSequences),
      logprobs
    };
  }

  function persistControls(controls = currentControls()) {
    settings.setValue('maxTokens', controls.maxTokens);
    settings.setValue('stopSequences', controls.stopSequences);
    settings.setValue('logprobs', controls.logprobs);
    for (const path of ['maxTokens', 'stopSequences', 'logprobs']) {
      if (typeof settings.changed === 'function' && !settings.changed(path)) continue;
      Promise.resolve(settings.commitPath(path)).catch(error => {
        api.ui.notify(error.message || 'Could not save scratchpad controls.');
      });
    }
  }

  function startContinuation() {
    if (state.running) return;
    if (!state.text.trim()) {
      api.ui.notify('Write something to continue.');
      return;
    }
    beginRun(state.text);
  }

  function stopGeneration() {
    if (currentController) currentController.abort();
  }

  function beginRun(prompt) {
    if (currentController) currentController.abort();
    runSequence += 1;
    const seq = runSequence;
    const abortController = new AbortController();
    currentController = abortController;
    state.running = true;
    state.popup = null;
    state.followOutput = true;
    state.retryBase = prompt;
    if (state.text !== prompt) state.text = prompt;
    const keptTokens = state.tokens.filter(token => (
      token
      && Number.isInteger(token.start)
      && Number.isInteger(token.end)
      && token.end <= prompt.length
      && prompt.slice(token.start, token.end) === token.token
    ));
    state.tokens = keptTokens;
    const run = {
      seq,
      baseLength: prompt.length,
      baseTokens: keptTokens,
      tokens: [],
      failure: '',
      aborted: false
    };
    currentRun = run;

    const controls = currentControls();
    persistControls(controls);
    const params = { max_tokens: controls.maxTokens };
    if (controls.stops.length > 0) params.stop = controls.stops;
    const logprobs = controls.logprobs;

    api.activity.begin(ACTIVITY_REASON, { slow: true });
    const removeCancel = api.activity.registerCancel(() => abortController.abort());

    const updateTokens = () => {
      if (currentRun !== run) return;
      state.tokens = [...run.baseTokens, ...alignTokens(run.tokens, state.text, run.baseLength)];
    };

    (async () => {
      try {
        await api.generate.text(prompt, {
          llmRequestType: REQUEST_TYPE,
          logprobs,
          params,
          signal: abortController.signal,
          onEvent(event) {
            if (currentRun !== run || seq !== runSequence) return;
            if (!event || typeof event !== 'object') return;
            if (event.type === 'delta' && typeof event.text === 'string' && event.text) {
              state.text += event.text;
              updateTokens();
            } else if (event.type === 'reasoning' && typeof event.text === 'string' && event.text) {
              state.text += event.text;
              updateTokens();
            } else if (event.type === 'logprobs' && Array.isArray(event.tokens)) {
              run.tokens = mergeLogprobTokens(run.tokens, event.tokens);
              updateTokens();
            } else if (event.type === 'error') {
              run.failure = typeof event.error === 'string' && event.error ? event.error : 'Generation failed';
              abortController.abort();
            }
          }
        });
      } catch (error) {
        if (error?.name === 'AbortError') run.aborted = true;
        else if (!run.failure) run.failure = error?.message || 'Generation failed';
      } finally {
        removeCancel();
        api.activity.end(ACTIVITY_REASON);
        if (seq === runSequence) {
          currentController = null;
          currentRun = null;
          state.running = false;
          state.tokens = [...run.baseTokens, ...alignTokens(run.tokens, state.text, run.baseLength)];
          scheduleTextSave();
          if (run.failure) api.ui.notify(run.failure);
        }
      }
    })();
  }

  function replaceFromToken(index, replacement) {
    const token = state.tokens[index];
    if (!token) return;
    const prefix = applyAlternative(state.text, token, replacement);
    state.text = prefix;
    state.tokens = state.tokens.slice(0, index);
    state.popup = null;
    beginRun(prefix);
  }

  function chooseAlternative(cell) {
    const index = state.popup?.index;
    if (!Number.isInteger(index) || !cell || typeof cell.token !== 'string') return;
    replaceFromToken(index, cell.token);
  }

  function closePopup() {
    state.popup = null;
  }

  const ScratchpadTab = {
    name: 'ScratchpadTab',
    data() {
      return {};
    },
    computed: {
      state() {
        return state;
      },
      settings() {
        return settings;
      },
      padText() {
        return state.text;
      },
      tokens() {
        return state.tokens;
      },
      segments() {
        return buildSegments(state.text, state.tokens);
      },
      trailingNewline() {
        return state.text.endsWith('\n');
      },
      hoverToken() {
        const index = state.popup?.index;
        return Number.isInteger(index) ? state.tokens[index] || null : null;
      },
      hoverCells() {
        return alternativeCells(this.hoverToken);
      },
      popupStyle() {
        if (!state.popup) return {};
        return {
          left: `${state.popup.left}px`,
          top: `${state.popup.top}px`
        };
      },
      canContinue() {
        return !state.running && Boolean(state.text.trim());
      },
      canRetry() {
        return !state.running
          && Boolean(state.retryBase)
          && state.text.startsWith(state.retryBase);
      },
      canUseActions() {
        return !state.running;
      }
    },
    watch: {
      padText() {
        this.afterTextChange();
      },
      tokens: {
        flush: 'post',
        handler() {
          this.invalidateTokenRects();
          if (state.popup && !state.tokens[state.popup.index]) closePopup();
        }
      }
    },
    mounted() {
      this.popupHover = false;
      this.closeTimer = null;
      this.rectCache = null;
      this.resizeObserver = null;
      this.handleWindowResize = () => {
        this.resizeEditor();
        this.invalidateTokenRects();
      };
      this.handleDocumentPointerDown = event => {
        if (!state.popup?.pinned) return;
        const popup = this.$refs.popup;
        if (popup && popup.contains(event.target)) return;
        closePopup();
      };
      window.addEventListener('resize', this.handleWindowResize);
      document.addEventListener('pointerdown', this.handleDocumentPointerDown, true);
      if (typeof ResizeObserver === 'function') {
        this.resizeObserver = new ResizeObserver(() => {
          this.resizeEditor();
          this.invalidateTokenRects();
        });
        if (this.$refs.wrap) this.resizeObserver.observe(this.$refs.wrap);
      }
      this.$nextTick(() => {
        this.resizeEditor();
        const wrap = this.$refs.wrap;
        if (wrap && state.text) wrap.scrollTop = wrap.scrollHeight;
      });
    },
    beforeUnmount() {
      stopGeneration();
      persistControls();
      persistTextNow();
      if (this.resizeObserver) {
        this.resizeObserver.disconnect();
        this.resizeObserver = null;
      }
      if (this.handleWindowResize) window.removeEventListener('resize', this.handleWindowResize);
      if (this.handleDocumentPointerDown) document.removeEventListener('pointerdown', this.handleDocumentPointerDown, true);
      this.clearCloseTimer();
    },
    methods: {
      continueText() {
        return startContinuation();
      },
      retryContinuation() {
        if (!this.canRetry) return;
        beginRun(state.retryBase);
      },
      stopGeneration() {
        stopGeneration();
      },
      chooseAlternative(cell) {
        chooseAlternative(cell);
      },
      replaceFromToken(index, replacement) {
        replaceFromToken(index, replacement);
      },
      closePopup() {
        closePopup();
      },
      saveControls() {
        persistControls();
      },
      onInput(event) {
        state.text = String(event?.target?.value ?? '');
        if (state.tokens.length > 0) state.tokens = [];
        if (state.popup) closePopup();
        scheduleTextSave();
      },
      onKeydown(event) {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          this.continueText();
          return;
        }
        if (event.key === 'Escape' && state.popup) {
          event.preventDefault();
          closePopup();
        }
      },
      resizeEditor() {
        const textarea = this.$refs.textarea;
        const wrap = this.$refs.wrap;
        if (!textarea) return;
        const scrollTop = wrap ? wrap.scrollTop : 0;
        textarea.style.height = 'auto';
        const height = Math.max(textarea.scrollHeight || 0, 192);
        textarea.style.height = `${height}px`;
        if (wrap) {
          if (state.running && state.followOutput) wrap.scrollTop = wrap.scrollHeight;
          else wrap.scrollTop = scrollTop;
        }
      },
      afterTextChange() {
        this.$nextTick(() => {
          this.resizeEditor();
          this.invalidateTokenRects();
          const wrap = this.$refs.wrap;
          if (wrap && state.running && state.followOutput) wrap.scrollTop = wrap.scrollHeight;
        });
      },
      invalidateTokenRects() {
        this.rectCache = null;
      },
      onScroll() {
        this.invalidateTokenRects();
        if (state.popup && !state.popup.pinned) closePopup();
        const wrap = this.$refs.wrap;
        if (!wrap) return;
        const distance = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight;
        state.followOutput = distance < 48;
      },
      tokenRectItems() {
        if (Array.isArray(this.rectCache)) return this.rectCache;
        const highlights = this.$refs.highlights;
        if (!highlights || typeof highlights.querySelectorAll !== 'function') return [];
        const items = [];
        for (const span of highlights.querySelectorAll('.scratchpad-highlight')) {
          const index = Number(span.getAttribute?.('data-token-index'));
          if (!Number.isInteger(index)) continue;
          const rects = Array.from(span.getClientRects ? span.getClientRects() : [])
            .map(rect => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }))
            .filter(rect => rect.right > rect.left && rect.bottom > rect.top);
          if (rects.length > 0) items.push({ index, rects });
        }
        this.rectCache = items;
        return items;
      },
      findTokenAt(x, y) {
        return findTokenAtRects(this.tokenRectItems(), x, y);
      },
      openPopup(index, rect, pinned = false) {
        if (!state.tokens[index] || !rect) return;
        const viewport = viewportSize();
        const left = Math.min(Math.max(8, rect.left), Math.max(8, viewport.width - 296));
        const top = rect.bottom + 6;
        state.popup = {
          index,
          left,
          top,
          anchorTop: rect.top,
          anchorBottom: rect.bottom,
          pinned: pinned === true
        };
        this.$nextTick(() => this.adjustPopup());
      },
      adjustPopup() {
        if (!state.popup) return;
        const popup = this.$refs.popup;
        if (!popup) return;
        const box = popup.getBoundingClientRect();
        const viewport = viewportSize();
        let left = state.popup.left;
        let top = state.popup.top;
        const maxLeft = Math.max(8, viewport.width - box.width - 8);
        if (left > maxLeft) left = maxLeft;
        if (box.height > 0 && top + box.height > viewport.height - 8) {
          top = Math.max(8, state.popup.anchorTop - box.height - 6);
        }
        if (left !== state.popup.left || top !== state.popup.top) {
          state.popup = { ...state.popup, left, top };
        }
      },
      clearCloseTimer() {
        if (this.closeTimer) {
          clearTimeout(this.closeTimer);
          this.closeTimer = null;
        }
      },
      scheduleClosePopup() {
        if (state.popup?.pinned) return;
        this.clearCloseTimer();
        this.closeTimer = setTimeout(() => {
          this.closeTimer = null;
          if (!this.popupHover) closePopup();
        }, 120);
      },
      onMouseMove(event) {
        if (!state.tokens.length) return;
        if (state.popup?.pinned) return;
        const hit = this.findTokenAt(event.clientX, event.clientY);
        if (!hit) {
          if (state.popup && !state.popup.pinned) this.scheduleClosePopup();
          return;
        }
        this.clearCloseTimer();
        if (!state.popup || state.popup.index !== hit.index) this.openPopup(hit.index, hit.rect, false);
      },
      onWrapperLeave() {
        this.scheduleClosePopup();
      },
      onPopupEnter() {
        this.popupHover = true;
        this.clearCloseTimer();
      },
      onPopupLeave() {
        this.popupHover = false;
        this.scheduleClosePopup();
      },
      onWrapperClick(event) {
        const textarea = this.$refs.textarea;
        if (event.target === textarea) {
          const hit = state.tokens.length > 0 ? this.findTokenAt(event.clientX, event.clientY) : null;
          if (hit) {
            this.clearCloseTimer();
            this.openPopup(hit.index, hit.rect, true);
          } else if (state.popup?.pinned) {
            closePopup();
          }
          return;
        }
        closePopup();
        if (textarea) {
          textarea.focus();
          const end = state.text.length;
          if (typeof textarea.setSelectionRange === 'function') textarea.setSelectionRange(end, end);
        }
      },
      clearPad() {
        if (state.running) return;
        if (!state.text) return;
        if (typeof window.confirm === 'function' && !window.confirm('Clear the scratchpad text?')) return;
        state.text = '';
        state.tokens = [];
        state.popup = null;
        state.retryBase = '';
        persistTextNow();
        this.$nextTick(() => {
          const textarea = this.$refs.textarea;
          if (textarea) textarea.focus();
        });
      },
      insertChatPrompt() {
        if (state.running) return;
        const template = api.context.activeInstructTemplate();
        if (!template) {
          api.ui.notify('No active text template.');
          return;
        }
        const promptText = renderSampleChatPrompt(template);
        if (!promptText) {
          api.ui.notify('The active text template did not produce a prompt.');
          return;
        }
        const textarea = this.$refs.textarea;
        const start = textarea && Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : state.text.length;
        const end = textarea && Number.isInteger(textarea.selectionEnd) ? textarea.selectionEnd : state.text.length;
        const before = state.text.slice(0, start);
        const after = state.text.slice(end);
        state.text = `${before}${promptText}${after}`;
        state.tokens = [];
        state.popup = null;
        state.retryBase = '';
        scheduleTextSave();
        const caret = start + promptText.length;
        this.$nextTick(() => {
          const element = this.$refs.textarea;
          if (element) {
            element.focus();
            if (typeof element.setSelectionRange === 'function') element.setSelectionRange(caret, caret);
          }
          const wrap = this.$refs.wrap;
          if (wrap) wrap.scrollTop = Math.max(0, wrap.scrollHeight - wrap.clientHeight);
        });
      }
    },
    template: `
      <div class="scratchpad">
        <div class="scratchpad-frame">
          <div class="scratchpad-input-actions">
            <icon-button
              icon="icon-chat-import"
              label="Insert chat prompt"
              class="is-sm"
              :disabled="!canUseActions"
              @click="insertChatPrompt"
            ></icon-button>
            <icon-button
              icon="icon-delete"
              label="Clear scratchpad"
              class="is-sm is-danger"
              :disabled="!canUseActions || !state.text"
              @click="clearPad"
            ></icon-button>
          </div>

          <div
            ref="wrap"
            class="scratchpad-editor-wrap"
            @scroll.passive="onScroll"
            @mousemove="onMouseMove"
            @mouseleave="onWrapperLeave"
            @click="onWrapperClick"
          >
            <div class="scratchpad-editor">
              <div ref="highlights" class="scratchpad-highlights" aria-hidden="true"><span
                v-for="(segment, index) in segments"
                :key="index"
                :class="segment.tokenIndex >= 0 ? ['scratchpad-highlight', { active: state.popup && state.popup.index === segment.tokenIndex }] : ''"
                :data-token-index="segment.tokenIndex >= 0 ? segment.tokenIndex : null"
              >{{ segment.text }}</span><span v-if="trailingNewline">&#8203;</span></div>
              <textarea
                ref="textarea"
                class="scratchpad-text"
                :value="state.text"
                :readonly="state.running"
                spellcheck="false"
                placeholder="Write freely. The model continues from the end of the text."
                aria-label="Scratchpad text"
                @input="onInput"
                @keydown="onKeydown"
              ></textarea>
            </div>
          </div>

          <div class="scratchpad-panel">
            <div class="scratchpad-panel-fields">
              <label class="scratchpad-control">
                <span>Max tokens</span>
                <input
                  type="number"
                  v-model.number="settings.draft.maxTokens"
                  :min="1"
                  :max="32768"
                  step="1"
                  aria-label="Max tokens per continuation"
                  @change="saveControls"
                >
              </label>
              <label class="scratchpad-control">
                <span>Alternatives</span>
                <input
                  type="number"
                  v-model.number="settings.draft.logprobs"
                  :min="1"
                  :max="20"
                  step="1"
                  aria-label="Alternatives per token"
                  title="Alternatives per token"
                  @change="saveControls"
                >
              </label>
            </div>
            <label class="scratchpad-control scratchpad-stops">
              <span>Stops</span>
              <textarea
                v-autosize
                v-model="settings.draft.stopSequences"
                rows="1"
                placeholder="One per line"
                aria-label="Stop sequences, one per line"
                @change="saveControls"
              ></textarea>
            </label>
            <div class="scratchpad-panel-actions">
              <template v-if="!state.running">
                <button
                  type="button"
                  class="btn btn-primary scratchpad-action"
                  :disabled="!canContinue"
                  title="Continue from the end of the text (Ctrl+Enter)"
                  @click="continueText"
                >Continue</button>
                <button
                  v-if="canRetry"
                  type="button"
                  class="btn btn-primary scratchpad-action"
                  title="Retry continuation from the previous position"
                  @click="retryContinuation"
                >Retry</button>
              </template>
              <button
                v-else
                type="button"
                class="btn btn-danger scratchpad-action"
                title="Stop generation"
                @click="stopGeneration"
              >Stop</button>
            </div>
          </div>
        </div>

        <div
          v-if="state.popup && hoverToken"
          ref="popup"
          class="scratchpad-popup"
          :style="popupStyle"
          role="dialog"
          aria-label="Token alternatives"
          @mouseenter="onPopupEnter"
          @mouseleave="onPopupLeave"
        >
          <div class="scratchpad-popup-head">Alternatives</div>
          <button
            v-for="(cell, index) in hoverCells"
            :key="index"
            type="button"
            class="scratchpad-alternative"
            :class="{ chosen: cell.chosen }"
            title="Replace from this token and continue"
            @click="chooseAlternative(cell)"
          >
            <span class="scratchpad-alternative-token">{{ cell.label }}</span>
            <span class="scratchpad-alternative-prob">{{ cell.percent }}</span>
          </button>
        </div>
      </div>
    `
  };

  scratchpadTab.provide({ component: ScratchpadTab });

  const disposers = [
    settings.dispose,
    () => {
      stopGeneration();
      persistControls();
      persistTextNow();
    }
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
