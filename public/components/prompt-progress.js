function compactNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return '';
  if (number >= 1_000_000) return `${(number / 1_000_000).toFixed(number >= 10_000_000 ? 0 : 1)}M`;
  if (number >= 1000) return `${(number / 1000).toFixed(number >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(number));
}

function etaText(remainingMs) {
  const ms = Number(remainingMs);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;
}

export default {
  name: 'PromptProgress',
  props: {
    progress: { type: Object, default: null },
    mode: { type: String, default: 'full' }
  },
  computed: {
    percent() {
      const value = Number(this.progress?.percent);
      return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 0;
    },
    tokens() {
      const processed = compactNumber(this.progress?.processed);
      const total = compactNumber(this.progress?.total);
      return processed && total ? `${processed}/${total}` : '';
    },
    rate() {
      const value = compactNumber(this.progress?.rate);
      return value ? `${value}/s` : '';
    },
    eta() {
      return etaText(this.progress?.remainingMs);
    }
  },
  template: `
    <span
      v-if="progress && progress.shown && mode !== 'off'"
      class="prompt-progress-pill"
      :class="{ 'is-percent': mode === 'percent' }"
      :style="{ '--progress': percent + '%' }"
      role="progressbar"
      aria-label="Reading prompt"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="percent"
    >
      <template v-if="mode === 'percent'">
        <span class="prompt-progress-bar" aria-hidden="true"><span :style="{ width: percent + '%' }"></span></span>
        <span class="prompt-progress-text">{{ percent }}%</span>
      </template>
      <template v-else>
        <span class="prompt-progress-text">{{ percent }}%</span>
        <span class="prompt-progress-sep" aria-hidden="true">&middot;</span>
        <span>{{ tokens }}</span>
        <span class="prompt-progress-sep" aria-hidden="true">&middot;</span>
        <span>{{ rate }}</span>
        <span class="prompt-progress-sep" aria-hidden="true">&middot;</span>
        <span>{{ eta }}</span>
      </template>
    </span>
  `
};
