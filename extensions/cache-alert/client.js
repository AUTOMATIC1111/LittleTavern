import {
  DEFAULT_SETTINGS,
  diffHunks,
  evaluateRequest,
  normalizeSettings,
  requestToLines
} from './logic.js';

function roundedPercent(value) {
  return Math.round(Math.max(0, Math.min(1, value)) * 100);
}

function openBreakTab(api, comparison) {
  api.ui.openTemporaryTab({
    label: 'Cache break',
    icon: 'icon-cache-break',
    component: BreakTab,
    props: { comparison }
  });
}

const HEADER_LINE = /^\[(?:tools|system|user|assistant|tool|reasoning|tool call|tool call id|message|image [^\]]+)\]$/;

function isHeaderLine(text) {
  return HEADER_LINE.test(text);
}

const BreakTab = {
  props: ['comparison'],
  template: `
    <div class="tab-scroll cache-alert-tab">
      <header class="cache-alert-head">
        <div class="cache-alert-title-row">
          <h2>Prompt cache break</h2>
          <span class="badge badge-filled cache-alert-badge" :title="'The previous request was seen at ' + formatTime(comparison.previousSeen)">
            Previous: {{ formatTime(comparison.previousSeen) }}
          </span>
        </div>
      </header>

      <section class="cache-alert-meter-block" :title="meterTitle">
        <div class="cache-alert-meter-labels">
          <span>Cached prefix {{ sharedPercent }}%</span>
          <span>Lost {{ 100 - sharedPercent }}%</span>
        </div>
        <div class="cache-alert-meter" :title="meterTitle">
          <span class="cache-alert-meter-shared" :style="{ width: sharedPercent + '%' }"></span>
          <span class="cache-alert-meter-broken" :style="{ width: (100 - sharedPercent) + '%' }"></span>
        </div>
      </section>

      <div class="cache-alert-stats">
        <div class="cache-alert-stat" :title="'Share of the smaller request after the first difference. Alerts trigger at ' + comparison.reportThreshold + '% or more.'">
          <span>Lost</span>
          <strong>{{ comparison.breakPercent }}%</strong>
        </div>
        <div class="cache-alert-stat" title="Share of matching lines between the two requests, weighted by line length.">
          <span>Similarity</span>
          <strong>{{ comparison.similarityPercent }}%</strong>
        </div>
        <div class="cache-alert-stat" :title="'Cached prefix of ' + formatChars(comparison.sharedChars) + ' characters out of the smaller request size of ' + formatChars(comparison.overlapChars) + '.'">
          <span>Cached prefix</span>
          <strong>{{ formatChars(comparison.sharedChars) }} / {{ formatChars(comparison.overlapChars) }}</strong>
        </div>
        <div class="cache-alert-stat" :title="'Previous request ' + formatChars(comparison.previousChars) + ' characters, current request ' + formatChars(comparison.currentChars) + ' characters.'">
          <span>Prev / Current</span>
          <strong>{{ formatChars(comparison.previousChars) }} → {{ formatChars(comparison.currentChars) }}</strong>
        </div>
      </div>

      <section class="cache-alert-diff">
        <div class="cache-alert-diff-head">
          <h3>Line diff</h3>
          <div class="cache-alert-legend">
            <span class="cache-alert-legend-item" title="Lines present only in the previous request.">
              <span class="cache-alert-swatch cache-alert-swatch-del"></span>
              removed
            </span>
            <span class="cache-alert-legend-item" title="Lines present only in the current request.">
              <span class="cache-alert-swatch cache-alert-swatch-add"></span>
              added
            </span>
            <span class="cache-alert-legend-item" title="Lines shared by both requests.">
              <span class="cache-alert-swatch cache-alert-swatch-same"></span>
              context
            </span>
          </div>
          <span class="cache-alert-hunk-count" :title="'All changed regions in the two requests. The first one is where the cache break starts.'">
            {{ hunks.length }} changed region{{ hunks.length === 1 ? '' : 's' }}
          </span>
        </div>

        <div class="cache-alert-diff-body">
          <div
            v-for="(hunk, hunkIndex) in hunks"
            :key="hunkIndex"
            class="cache-alert-hunk"
            :class="{ 'cache-alert-hunk-break': hunk.break }"
          >
            <div
              class="cache-alert-hunk-head"
              :title="hunk.break ? 'The cached prefix ends at the first changed line in this region.' : 'A later changed region. The cache break is in the first region above.'"
            >
              <span class="cache-alert-hunk-range">{{ hunk.header }}</span>
              <span v-if="hunk.break" class="cache-alert-hunk-label">cache break starts here</span>
              <span v-else class="cache-alert-hunk-label cache-alert-hunk-label-muted">later change</span>
            </div>
            <div
              v-for="(row, index) in hunk.rows"
              :key="hunkIndex + ':' + index"
              class="cache-alert-line"
              :class="['cache-alert-' + row.type, lineKind(row), { 'cache-alert-line-break': row.break }]"
              :title="rowTitle(row)"
            >
              <span class="cache-alert-number" :title="row.oldNumber ? 'Previous request line ' + row.oldNumber : 'Not present in the previous request'">{{ row.oldNumber ?? '' }}</span>
              <span class="cache-alert-number" :title="row.newNumber ? 'Current request line ' + row.newNumber : 'Not present in the current request'">{{ row.newNumber ?? '' }}</span>
              <span class="cache-alert-sign" :title="rowTitle(row)">{{ sign(row) }}</span>
              <pre class="cache-alert-text">{{ row.text }}</pre>
            </div>
          </div>
          <p v-if="!hunks.length" class="cache-alert-empty">No line differences found.</p>
        </div>
      </section>
    </div>
  `,
  computed: {
    hunks() {
      return this.comparison.hunks;
    },
    sharedPercent() {
      const overlap = Number(this.comparison.overlapChars) || 0;
      if (overlap <= 0) return 0;
      const shared = Math.min(overlap, Number(this.comparison.sharedChars) || 0);
      return Math.max(0, Math.min(100, Math.round(shared / overlap * 100)));
    },
    meterTitle() {
      return `Cached prefix ${this.formatChars(this.comparison.sharedChars)} of ${this.formatChars(this.comparison.overlapChars)} characters (${this.sharedPercent}%). The rest is lost.`;
    }
  },
  methods: {
    formatChars(value) {
      return Number(value || 0).toLocaleString();
    },
    formatTime(value) {
      return new Date(value).toLocaleString();
    },
    sign(row) {
      if (row.type === 'add') return '+';
      if (row.type === 'del') return '-';
      return ' ';
    },
    lineKind(row) {
      return isHeaderLine(row.text) ? 'cache-alert-marker' : '';
    },
    rowTitle(row) {
      if (row.type === 'add') return `Added line from the current request${row.newNumber ? ' (line ' + row.newNumber + ')' : ''}`;
      if (row.type === 'del') return `Removed line from the previous request${row.oldNumber ? ' (line ' + row.oldNumber + ')' : ''}`;
      return 'Unchanged context line';
    }
  }
};

export async function setup(api, extension) {
  const settings = await api.settings.createDraft({
    id: extension.id,
    defaults: DEFAULT_SETTINGS,
    normalize: normalizeSettings
  });
  const entries = [];

  function alert(result, now) {
    const previous = result.previous;
    const comparison = {
      breakPercent: roundedPercent(result.breakValue),
      similarityPercent: roundedPercent(result.similarity),
      sharedChars: result.prefix.chars,
      overlapChars: result.overlap,
      previousChars: previous.chars,
      currentChars: result.chars,
      breakIndex: result.prefix.index,
      sharedLines: result.prefix.lines,
      hunks: diffHunks(previous.lines, result.entry.lines),
      previousSeen: previous.lastSeen,
      detectedAt: now,
      reportThreshold: settings.applied.breakPercent
    };
    api.ui.toast.error(
      `${comparison.breakPercent}% cache lost (${comparison.similarityPercent}% similar), starting at line ${comparison.breakIndex + 1}.`,
      'Cache break',
      {
        label: 'View diff',
        run: () => openBreakTab(api, comparison)
      }
    );
  }

  function watchRequest(payload) {
    if (!settings.applied.enabled) return;
    const messages = Array.isArray(payload?.messages) ? payload.messages : [];
    const lines = requestToLines(messages, payload?.tools);
    const now = Date.now();
    const result = evaluateRequest(entries, lines, settings.applied, now);
    if (result.decision === 'alert') alert(result, now);
  }

  const SettingsPanel = {
    template: `
      <div class="cache-alert-settings">
        <label class="option-card settings-option" :class="{ 'changed-field': changed('enabled') }">
          <input type="checkbox" :checked="draft.enabled" aria-label="Enable cache alerts" @change="setEnabled">
          <span class="settings-option-text">
            <span class="settings-option-title">Enable cache alerts</span>
            <span class="settings-option-description">Watch the prompt sent for every generation request and report when it no longer shares a cached prefix with a similar recent request.</span>
          </span>
        </label>

        <label class="ui-card settings-field" :class="{ 'changed-field': changed('maxRequests') }">
          <span class="settings-field-head">
            <span>Requests kept</span>
            <span class="muted">{{ draft.maxRequests }}</span>
          </span>
          <slider-input :model-value="draft.maxRequests" :min="1" :max="100" :step="1" input-label="Requests kept" @update:model-value="setInteger('maxRequests', $event, 1, 100)"></slider-input>
          <small>How many recent requests to keep in memory for comparison.</small>
        </label>

        <label class="ui-card settings-field" :class="{ 'changed-field': changed('minChars') }">
          <span class="settings-field-head">
            <span>Minimum context characters</span>
            <span class="muted">{{ draft.minChars.toLocaleString() }}</span>
          </span>
          <slider-input :model-value="draft.minChars" :min="0" :max="500000" :step="1000" input-label="Minimum context characters" @update:model-value="setInteger('minChars', $event, 0, 500000)"></slider-input>
          <small>Ignore requests shorter than this. Applies to both the new request and stored baselines.</small>
        </label>

        <label class="ui-card settings-field" :class="{ 'changed-field': changed('breakPercent') }">
          <span class="settings-field-head">
            <span>Minimum cache loss</span>
            <span class="muted">{{ draft.breakPercent }}%</span>
          </span>
          <slider-input :model-value="draft.breakPercent" :min="1" :max="100" :step="1" input-label="Minimum cache loss percentage" @update:model-value="setInteger('breakPercent', $event, 1, 100)"></slider-input>
          <small>Alert when at least this percentage of the cached prefix is lost, measured against the smaller request.</small>
        </label>

        <label class="ui-card settings-field" :class="{ 'changed-field': changed('similarityPercent') }">
          <span class="settings-field-head">
            <span>Minimum similarity</span>
            <span class="muted">{{ draft.similarityPercent }}%</span>
          </span>
          <slider-input :model-value="draft.similarityPercent" :min="1" :max="100" :step="1" input-label="Minimum similarity percentage" @update:model-value="setInteger('similarityPercent', $event, 1, 100)"></slider-input>
          <small>Only compare two requests if they are at least this similar. Prevents alerts when switching to an unrelated chat.</small>
        </label>

        <label class="ui-card settings-field" :class="{ 'changed-field': changed('ttlMinutes') }">
          <span class="settings-field-head">
            <span>Request lifetime</span>
            <span class="muted">{{ draft.ttlMinutes }} min</span>
          </span>
          <slider-input :model-value="draft.ttlMinutes" :min="1" :max="120" :step="1" input-label="Request lifetime in minutes" @update:model-value="setInteger('ttlMinutes', $event, 1, 120)"></slider-input>
          <small>Minutes before a stored request is treated as too old to compare.</small>
        </label>
      </div>
    `,
    computed: {
      draft() {
        return settings.draft;
      }
    },
    methods: {
      changed(path) {
        return settings.changed(path);
      },
      setEnabled(event) {
        settings.draft.enabled = event.target.checked;
      },
      setInteger(key, value, min, max) {
        const number = Number(value);
        if (!Number.isFinite(number)) return;
        settings.draft[key] = Math.min(max, Math.max(min, Math.round(number)));
      }
    }
  };

  const disposers = [
    api.events.on('requestPrepared', watchRequest),
    api.ui.registerSettingsPanel({
      extension,
      component: SettingsPanel,
      order: 50
    }),
    settings.dispose
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
