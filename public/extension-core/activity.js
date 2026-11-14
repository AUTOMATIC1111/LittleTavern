import { computed, reactive } from 'vue';

const reasons = reactive({});

export function begin(reason) {
  const key = String(reason || '');
  if (!key) throw new Error('Activity reason is required');
  reasons[key] = (reasons[key] || 0) + 1;
}

export function end(reason) {
  const key = String(reason || '');
  if (!reasons[key]) return;
  reasons[key] -= 1;
  if (reasons[key] <= 0) delete reasons[key];
}

export function isBusy() {
  return Object.keys(reasons).length > 0;
}

export const busy = computed(() => Object.keys(reasons).length > 0);
