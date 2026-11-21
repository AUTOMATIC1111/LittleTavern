import { reactive } from 'vue';

export const reasoningState = reactive({
  active: false,
  title: 'Reasoning',
  text: '',
  open: false,
  overridden: false,
  dismissed: false
});

let serial = 0;
let current = null;

function clearState() {
  reasoningState.active = false;
  reasoningState.title = 'Reasoning';
  reasoningState.text = '';
  reasoningState.open = false;
  reasoningState.overridden = false;
  reasoningState.dismissed = false;
}

function dismissCurrent() {
  if (!current || !reasoningState.active) return;
  const handler = current.onDismiss;
  reasoningState.dismissed = true;
  reasoningState.open = false;
  reasoningState.text = '';
  reasoningState.overridden = true;
  if (typeof handler === 'function') {
    try {
      handler();
    } catch (error) {
      console.error('Reasoning dismiss handler failed', error);
    }
  }
}

export function startReasoning(options = {}) {
  const title = typeof options.title === 'string' && options.title.trim() ? options.title.trim() : 'Reasoning';
  const mode = ['hidden', 'streaming', 'always'].includes(options.mode) ? options.mode : 'streaming';
  const onDismiss = typeof options.onDismiss === 'function' ? options.onDismiss : null;
  serial += 1;
  const id = serial;
  current = { id, mode, onDismiss };
  clearState();
  reasoningState.active = true;
  reasoningState.title = title;

  const isCurrent = () => current?.id === id;

  return {
    id,
    append(text) {
      if (!isCurrent() || reasoningState.dismissed) return;
      const value = String(text ?? '');
      if (!value) return;
      if (!reasoningState.text && !reasoningState.overridden) reasoningState.open = mode !== 'hidden';
      reasoningState.text += value;
    },
    textStarted() {
      if (!isCurrent() || reasoningState.overridden) return;
      if (reasoningState.text && mode !== 'always') reasoningState.open = false;
    },
    finish() {
      if (!isCurrent()) return;
      if (reasoningState.text && mode === 'hidden') reasoningState.open = false;
    },
    dismiss() {
      if (!isCurrent()) return;
      dismissCurrent();
    },
    cancel() {
      if (!isCurrent()) return;
      cancelReasoning();
    },
    dismissed() {
      return isCurrent() && reasoningState.dismissed;
    },
    active() {
      return isCurrent() && reasoningState.active;
    }
  };
}

export function dismissCurrentReasoning() {
  dismissCurrent();
}

export function toggleReasoning() {
  if (!reasoningState.text || reasoningState.dismissed) return;
  reasoningState.overridden = true;
  reasoningState.open = !reasoningState.open;
}

export function cancelReasoning() {
  current = null;
  clearState();
}

export function isReasoningActive() {
  return reasoningState.active;
}
