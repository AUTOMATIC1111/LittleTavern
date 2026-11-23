const POSITION_OPTIONS = [
  { id: 'before_char', label: 'Before character' },
  { id: 'after_char', label: 'After character' },
  { id: '2', label: "Before author's note" },
  { id: '3', label: "After author's note" },
  { id: 'depth:system', label: 'At depth (System)' },
  { id: 'depth:user', label: 'At depth (User)' },
  { id: 'depth:assistant', label: 'At depth (Assistant)' },
  { id: '5', label: 'Before example messages' },
  { id: '6', label: 'After example messages' },
  { id: '7', label: 'Outlet' },
  { id: '', label: 'Default' }
];

const LOGIC_OPTIONS = [
  { id: 'and-any', label: 'AND ANY' },
  { id: 'and-all', label: 'AND ALL' },
  { id: 'not-all', label: 'NOT ALL' },
  { id: 'not-any', label: 'NOT ANY' }
];

function nextEntryId(entries) {
  const used = new Set(entries.map(entry => Number(entry?.id)).filter(Number.isFinite));
  let id = 1;
  while (used.has(id)) id += 1;
  return id;
}

function newEntry(entries) {
  return {
    id: nextEntryId(entries),
    name: '',
    comment: '',
    keysText: '',
    secondaryKeysText: '',
    content: '',
    enabled: true,
    constant: false,
    position: 'before_char',
    depth: 4,
    logic: 'and-any',
    caseSensitive: null
  };
}

const component = {
  name: 'CharacterLorebookEditor',
  props: {
    lorebook: { type: Object, default: null },
    original: { type: Object, default: null },
    setLorebook: { type: Function, required: true },
    maxContextDepth: { type: Number, default: 4 }
  },
  data() {
    return {
      positionOptions: POSITION_OPTIONS,
      logicOptions: LOGIC_OPTIONS
    };
  },
  computed: {
    reorderedEntryIds() {
      const saved = this.original?.entries;
      const current = this.lorebook?.entries;
      if (!Array.isArray(saved) || !Array.isArray(current) || saved.length !== current.length) return new Set();
      const savedIndex = new Map(saved.map((entry, index) => [String(entry.id), index]));
      if (!current.every(entry => savedIndex.has(String(entry.id)))) return new Set();
      const changed = new Set();
      current.forEach((entry, index) => {
        if (savedIndex.get(String(entry.id)) !== index) changed.add(String(entry.id));
      });
      return changed;
    },
    bookChanged() {
      const current = this.lorebook;
      const saved = this.original;
      if (!current || !saved) return Boolean(current) !== Boolean(saved);
      return current.name !== saved.name
        || current.description !== saved.description
        || current.scanDepth !== saved.scanDepth
        || current.wordBudget !== saved.wordBudget
        || current.enabled !== saved.enabled
        || current.recursiveScanning !== saved.recursiveScanning;
    }
  },
  methods: {
    isDepthPosition(entry) {
      return typeof entry?.position === 'string' && entry.position.startsWith('depth:');
    },
    caseTitle(entry) {
      if (entry.caseSensitive === true) return 'Case sensitive: On. Click to turn off.';
      if (entry.caseSensitive === false) return 'Case sensitive: Off. Click to turn on.';
      return 'Case sensitive: Default. Click to turn on.';
    },
    cycleCase(entry) {
      entry.caseSensitive = entry.caseSensitive === true ? false : true;
    },
    entryChanged(entry) {
      if (!this.original || !entry) return false;
      if (this.reorderedEntryIds.has(String(entry.id))) return true;
      const saved = this.original.entries.find(item => String(item.id) === String(entry.id));
      if (!saved) return true;
      return JSON.stringify(entry) !== JSON.stringify(saved);
    },
    addEntry() {
      if (!this.lorebook) {
        this.setLorebook({
          name: '',
          description: '',
          scanDepth: null,
          wordBudget: null,
          recursiveScanning: false,
          enabled: true,
          entries: [newEntry([])]
        });
        return;
      }
      this.lorebook.entries.push(newEntry(this.lorebook.entries));
    },
    deleteEntry(entry) {
      if (!this.lorebook) return;
      const index = this.lorebook.entries.findIndex(item => item === entry);
      if (index === -1) return;
      this.lorebook.entries.splice(index, 1);
    },
    reorderEntries({ from, to }) {
      if (!this.lorebook) return;
      let target = to;
      if (target > from) target -= 1;
      const [entry] = this.lorebook.entries.splice(from, 1);
      this.lorebook.entries.splice(target, 0, entry);
    },
    deleteBook() {
      this.setLorebook(null);
    }
  },
  template: `
    <div class="lorebook-editor">
      <template v-if="lorebook">
        <article class="context-prompt lorebook-book" :class="{ 'changed-field': bookChanged }">
          <div class="context-handle">
            <button type="button" class="context-toggle" :class="{ on: lorebook.enabled !== false }" :aria-pressed="lorebook.enabled !== false" :title="lorebook.enabled === false ? 'Enable lorebook' : 'Disable lorebook'" @click="lorebook.enabled = lorebook.enabled === false">{{ lorebook.enabled === false ? 'OFF' : 'ON' }}</button>
          </div>
          <div class="context-prompt-main">
            <div class="lorebook-book-row">
              <input v-model.trim="lorebook.name" type="text" class="lorebook-book-name" placeholder="Lorebook name" aria-label="Lorebook name" title="Name shown for this lorebook in editors and exports">
              <button type="button" class="icon-button is-bordered is-danger lorebook-remove" title="Delete lorebook" aria-label="Delete lorebook" @click="deleteBook">
                <span class="icon icon-delete" aria-hidden="true"></span>
              </button>
            </div>
            <textarea v-autosize v-model="lorebook.description" rows="1" class="lorebook-book-description" placeholder="Description" aria-label="Lorebook description" title="Optional description of this lorebook"></textarea>
            <div class="lorebook-meta lorebook-book-meta">
              <label class="lorebook-field">
                <span>Scan depth</span>
                <input v-model.number="lorebook.scanDepth" type="number" min="0" step="1" aria-label="Scan depth" title="How many recent messages are scanned for keys. Leave blank to use the default.">
              </label>
              <label class="lorebook-field">
                <span>Word budget</span>
                <input v-model.number="lorebook.wordBudget" type="number" min="0" step="1" aria-label="Word budget" title="Maximum words keyword-activated entries can add to the prompt. Constant entries are always included and do not use the budget. Leave blank for no limit.">
              </label>
              <label class="checkbox lorebook-checkbox" title="Allow activated entries to trigger other entries through their content.">
                <input v-model="lorebook.recursiveScanning" type="checkbox" aria-label="Recursive scanning">
                <span>Recursive scanning</span>
              </label>
            </div>
          </div>
        </article>
        <reorderable-list
          :items="lorebook.entries"
          item-selector=".lorebook-entry"
          class="lorebook-entry-list"
          @reorder="reorderEntries"
        >
          <template #default="{ draggingIndex, wouldMove, start, end }">
            <article v-for="(entry, index) in lorebook.entries" :key="entry.id ?? index" class="context-block lorebook-entry" :class="{ disabled: entry.enabled === false, 'changed-field': entryChanged(entry), 'is-dragging': wouldMove && draggingIndex === index }">
              <div class="context-handle has-toggle">
                <span class="drag-handle context-drag-handle" draggable="true" title="Drag to reorder" aria-label="Drag to reorder" @dragstart="start(index, $event)" @dragend="end">⋮⋮</span>
                <button type="button" class="context-toggle" :class="{ on: entry.enabled !== false }" :aria-pressed="entry.enabled !== false" :title="entry.enabled === false ? 'Enable entry' : 'Disable entry'" @click="entry.enabled = entry.enabled === false">{{ entry.enabled === false ? 'OFF' : 'ON' }}</button>
              </div>
              <div class="context-block-main lorebook-entry-main">
                <div class="lorebook-entry-head">
                  <input v-model.trim="entry.comment" type="text" class="lorebook-title-input" placeholder="Entry title or memo" aria-label="Entry title" title="Entry title or memo. Not sent to the model.">
                  <select v-model="entry.position" class="lorebook-head-select" aria-label="Position" title="Position: where this entry is inserted relative to the prompt">
                    <option v-for="option in positionOptions" :key="option.id" :value="option.id">{{ option.label }}</option>
                  </select>
                  <input v-if="isDepthPosition(entry)" v-model.number="entry.depth" type="number" min="0" step="1" class="lorebook-depth-input" placeholder="Depth" aria-label="Depth" title="Insertion depth in messages from the end of the chat">
                  <span v-if="isDepthPosition(entry) && entry.depth > maxContextDepth" class="muted lorebook-depth-hint">using {{ maxContextDepth }}</span>
                  <button type="button" class="segmented-btn lorebook-option-button" :class="{ active: entry.constant }" :aria-pressed="entry.constant" title="Constant: always insert this entry regardless of keys" @click="entry.constant = !entry.constant">Constant</button>
                  <button type="button" class="icon-button is-bordered is-danger lorebook-remove" title="Delete entry" aria-label="Delete entry" @click="deleteEntry(entry)">
                    <span class="icon icon-delete" aria-hidden="true"></span>
                  </button>
                </div>
                <div v-show="!entry.constant" class="lorebook-keys-row">
                  <input v-model="entry.keysText" type="text" placeholder="Primary keys (comma separated)" aria-label="Primary keys" title="Comma-separated words that activate this entry. Empty means it never triggers unless Constant.">
                  <select v-model="entry.logic" class="lorebook-logic-select" aria-label="Key logic" title="How secondary keys combine with primary keys">
                    <option v-for="option in logicOptions" :key="option.id" :value="option.id">{{ option.label }}</option>
                  </select>
                  <input v-model="entry.secondaryKeysText" type="text" placeholder="Secondary keys (optional filter)" aria-label="Secondary keys" title="Comma-separated filter keys. Empty means no secondary filtering.">
                  <button type="button" class="segmented-btn lorebook-option-button" :class="{ active: entry.caseSensitive === true, unset: entry.caseSensitive === null }" :aria-pressed="entry.caseSensitive === true" :title="caseTitle(entry)" @click="cycleCase(entry)">Cc</button>
                </div>
                <textarea v-autosize v-model="entry.content" rows="3" class="lorebook-content-input" placeholder="Content inserted when this entry activates" aria-label="Entry content" title="Text inserted into the prompt when this entry activates"></textarea>
              </div>
            </article>
            <div class="context-add-row">
              <button type="button" class="btn btn-dashed context-add-block" title="Add a new lorebook entry" @click="addEntry">+ Entry</button>
            </div>
          </template>
        </reorderable-list>
      </template>
      <div v-else class="lorebook-empty">
        <p class="muted">No lorebook.</p>
        <button type="button" class="btn btn-secondary" title="Create a lorebook with one entry" @click="addEntry">Add lorebook</button>
      </div>
    </div>
  `
};

const LorebookTab = {
  props: ['lorebook', 'characterName', 'index'],
  computed: {
    entries() {
      return Array.isArray(this.lorebook?.entries) ? this.lorebook.entries : [];
    },
    bookTitle() {
      if (!this.lorebook) return 'No lorebook';
      const name = this.lorebook.name || 'Lorebook';
      return this.lorebook.enabled === false ? `${name} (disabled)` : name;
    },
    constantEntries() {
      return this.entries.filter(entry => entry.constant === true);
    },
    keyedEntries() {
      return this.entries.filter(entry => entry.constant !== true);
    }
  },
  methods: {
    entryTitle(entry) {
      return entry.comment || entry.name || `Entry ${entry.id ?? ''}`.trim();
    },
    positionLabel(entry) {
      if (typeof entry.position === 'string' && entry.position.startsWith('depth:')) {
        return `At depth ${entry.depth ?? 4} (${entry.role || 'system'})`;
      }
      const labels = {
        before_char: 'Before character',
        after_char: 'After character',
        '2': "Before author's note",
        '3': "After author's note",
        '5': 'Before example messages',
        '6': 'After example messages',
        '7': 'Outlet'
      };
      return labels[entry.position] || 'Default';
    }
  },
  template: `
    <div class="tab-scroll lorebook-tab">
      <header class="lorebook-tab-head">
        <h2>{{ bookTitle }}</h2>
        <p>{{ characterName }} · {{ entries.length === 1 ? '1 entry added' : entries.length + ' entries added' }}<template v-if="lorebook && lorebook.totalWords !== undefined"> · {{ lorebook.totalWords }} words</template></p>
      </header>
      <template v-if="entries.length">
        <details v-if="constantEntries.length" class="lorebook-tab-group">
          <summary class="section-heading">Always on ({{ constantEntries.length }})</summary>
          <div class="lorebook-tab-list">
            <article v-for="(entry, entryIndex) in constantEntries" :key="entry.id ?? entryIndex" class="ui-card lorebook-tab-entry">
              <header class="lorebook-tab-entry-head">
                <span class="lorebook-tab-entry-title">{{ entryTitle(entry) }}</span>
                <span class="lorebook-tab-entry-meta">{{ positionLabel(entry) }}</span>
                <span class="lorebook-tab-entry-meta">{{ entry.words }} words</span>
                <span v-if="entry.matchedKeys && entry.matchedKeys.length" class="lorebook-tab-entry-meta">Words: {{ entry.matchedKeys.join(', ') }}</span>
                <span v-if="entry.matchedSecondaryKeys && entry.matchedSecondaryKeys.length" class="lorebook-tab-entry-meta">Filter: {{ entry.matchedSecondaryKeys.join(', ') }}</span>
              </header>
              <pre class="lorebook-tab-content">{{ entry.content }}</pre>
            </article>
          </div>
        </details>
        <details v-if="keyedEntries.length" class="lorebook-tab-group" open>
          <summary class="section-heading">Triggered by keys ({{ keyedEntries.length }})</summary>
          <div class="lorebook-tab-list">
            <article v-for="(entry, entryIndex) in keyedEntries" :key="entry.id ?? entryIndex" class="ui-card lorebook-tab-entry">
              <header class="lorebook-tab-entry-head">
                <span class="lorebook-tab-entry-title">{{ entryTitle(entry) }}</span>
                <span class="lorebook-tab-entry-meta">{{ positionLabel(entry) }}</span>
                <span class="lorebook-tab-entry-meta">{{ entry.words }} words</span>
                <span v-if="entry.matchedKeys && entry.matchedKeys.length" class="lorebook-tab-entry-meta">Words: {{ entry.matchedKeys.join(', ') }}</span>
                <span v-if="entry.matchedSecondaryKeys && entry.matchedSecondaryKeys.length" class="lorebook-tab-entry-meta">Filter: {{ entry.matchedSecondaryKeys.join(', ') }}</span>
              </header>
              <pre class="lorebook-tab-content">{{ entry.content }}</pre>
            </article>
          </div>
        </details>
      </template>
      <p v-else class="lorebook-tab-empty">No lorebook entries were added for this message.</p>
    </div>
  `
};

export async function setup(api) {
  const LorebookButton = {
    props: ['message', 'index'],
    computed: {
      busy() {
        return api.activity.busy.value;
      }
    },
    methods: {
      async show() {
        if (this.busy) return;
        api.activity.begin('lorebooks');
        try {
          const context = await api.context.forMessage(this.index);
          api.ui.openTemporaryTab({
            label: 'Lorebook',
            icon: 'icon-char-lorebook',
            component: LorebookTab,
            props: {
              lorebook: context.lorebook || null,
              characterName: context.characterName,
              index: this.index
            }
          });
        } catch (error) {
          api.ui.notify(error.message);
        } finally {
          api.activity.end('lorebooks');
        }
      }
    },
    template: `
      <button
        type="button"
        class="message-action"
        title="Show added lorebook entries"
        aria-label="Show added lorebook entries"
        :disabled="busy"
        @click="show"
      >
        <span class="icon icon-char-lorebook" aria-hidden="true"></span>
      </button>
    `
  };

  const disposers = [
    api.ui.registerAnchor({
      anchor: 'character.lorebook',
      id: 'lorebooks.editor',
      component
    }),
    api.ui.registerActionButton({
      id: 'lorebooks.message',
      component: LorebookButton,
      scope: 'message',
      menu: false,
      label: 'Lorebook',
      icon: 'icon-char-lorebook',
      order: 22,
      when: ({ message }) => Array.isArray(message?.extra?.lorebookKeywords) && message.extra.lorebookKeywords.length > 0
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
