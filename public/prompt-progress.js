import { reactive } from 'vue';

export const promptProgress = reactive({ current: null });

let sample = null;

export function resetPromptProgress() {
  sample = null;
  promptProgress.current = null;
}

export function applyPromptProgress(progress) {
  const total = Number(progress?.total);
  const cache = Number(progress?.cache);
  const processed = Number(progress?.processed);
  const timeMs = Number(progress?.timeMs);
  if (!Number.isFinite(total) || total <= 0
    || !Number.isFinite(cache) || cache < 0
    || !Number.isFinite(processed) || processed <= cache
    || !Number.isFinite(timeMs) || timeMs <= 0) return;
  const known = total - cache;
  const done = Math.min(processed, total) - cache;
  if (known <= 0 || done <= 0) return;
  const rate = sample && processed > sample.processed && timeMs > sample.timeMs
    ? (processed - sample.processed) / ((timeMs - sample.timeMs) / 1000)
    : done / (timeMs / 1000);
  sample = { processed, timeMs };
  const remainingMs = rate > 0 ? Math.max(0, total - processed) / rate * 1000 : Infinity;
  promptProgress.current = {
    percent: Math.min(100, Math.max(1, Math.round(done / known * 100))),
    processed: done,
    total: known,
    rate,
    remainingMs,
    shown: promptProgress.current?.shown === true || remainingMs > 1000
  };
}
