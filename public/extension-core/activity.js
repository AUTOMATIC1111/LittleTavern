import { computed, reactive } from 'vue';

const reasons = reactive({});
const slowReasons = new Set();
const cancelHandlers = reactive(new Set());

function syncDim() {
  if (typeof document === 'undefined') return;
  document.body?.classList.toggle('busy', Object.keys(reasons).length > 0);
  document.body?.classList.toggle('slow-busy', slowReasons.size > 0);
}

export function begin(reason, options = {}) {
  const key = String(reason || '');
  if (!key) throw new Error('Activity reason is required');
  reasons[key] = (reasons[key] || 0) + 1;
  if (options && options.slow) slowReasons.add(key);
  syncDim();
}

export function end(reason) {
  const key = String(reason || '');
  if (!reasons[key]) return;
  reasons[key] -= 1;
  if (reasons[key] <= 0) {
    delete reasons[key];
    slowReasons.delete(key);
    syncDim();
  }
}

export function isBusy() {
  return Object.keys(reasons).length > 0;
}

export function registerCancel(handler) {
  if (typeof handler !== 'function') throw new Error('Cancel handler must be a function');
  cancelHandlers.add(handler);
  return () => cancelHandlers.delete(handler);
}

export function cancel() {
  for (const handler of [...cancelHandlers]) {
    try {
      handler();
    } catch (error) {
      console.error('Activity cancel handler failed', error);
    }
  }
}

export function reset() {
  for (const key of Object.keys(reasons)) delete reasons[key];
  slowReasons.clear();
  cancelHandlers.clear();
  syncDim();
}

export const busy = computed(() => Object.keys(reasons).length > 0);
export const cancellable = computed(() => cancelHandlers.size > 0);
