import { CARD_FIELDS } from './workspace.js';

export const WRITABLE_FILES = [
  ...CARD_FIELDS.map(item => ({ id: item.field, label: item.label })),
  { id: 'tags', label: 'Tags' },
  { id: 'lorebook', label: 'Lorebook' },
  { id: 'greetings', label: 'Greetings' }
];

const WRITABLE_DEFAULTS = Object.fromEntries(
  WRITABLE_FILES.map(file => [file.id, file.id !== 'lorebook'])
);

function integerAtLeast(value, fallback, min) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.round(number));
}

export function normalizeSettings(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const stored = source.writable && typeof source.writable === 'object' && !Array.isArray(source.writable)
    ? source.writable
    : {};
  const writable = {};
  for (const file of WRITABLE_FILES) {
    writable[file.id] = Object.prototype.hasOwnProperty.call(stored, file.id)
      ? stored[file.id] === true
      : WRITABLE_DEFAULTS[file.id];
  }
  return {
    writable,
    extraInstructions: String(source.extraInstructions ?? ''),
    maxToolRounds: integerAtLeast(source.maxToolRounds, 50, 1),
    sourceChars: integerAtLeast(source.sourceChars, 60000, 10000),
    toolResultChars: integerAtLeast(source.toolResultChars, 8000, 5000),
    avatarDefault: source.avatarDefault === 'off' ? 'off' : 'on'
  };
}

export const DEFAULT_SETTINGS = Object.freeze(normalizeSettings({}));

export const WritableFilesControl = {
  name: 'AiEditWritableFiles',
  props: {
    value: { type: Object, default: null },
    field: { type: Object, default: null },
    settings: { type: Object, default: null }
  },
  emits: ['update:modelValue'],
  computed: {
    files() {
      return WRITABLE_FILES;
    }
  },
  methods: {
    checked(id) {
      return this.value?.[id] === true;
    },
    setChecked(id, event) {
      this.$emit('update:modelValue', { ...(this.value || {}), [id]: event.target.checked });
    }
  },
  template: `
    <div class="ai-edit-writable">
      <label v-for="file in files" :key="file.id" class="checkbox ai-edit-writable-item">
        <input type="checkbox" :checked="checked(file.id)" :aria-label="file.label" @change="setChecked(file.id, $event)">
        <span>{{ file.label }}</span>
      </label>
    </div>
  `
};

export function settingsFields() {
  return [
    {
      path: 'writable',
      label: 'Editable card fields',
      type: 'custom',
      panelControl: WritableFilesControl,
      canPin: false,
      order: 10
    },
    {
      path: 'extraInstructions',
      label: 'Extra instructions',
      type: 'textarea',
      rows: 4,
      placeholder: 'Anything the assistant should keep in mind for this card...',
      order: 20
    },
    {
      path: 'maxToolRounds',
      label: 'Tool call rounds',
      type: 'integer',
      min: 1,
      max: 100,
      // softMax keeps manually typed values above max; the slider max is only the slider range.
      softMax: true,
      step: 1,
      tooltip: 'How many tool call rounds one reply may run before it stops.',
      order: 30
    },
    {
      path: 'sourceChars',
      label: 'Attached source size',
      type: 'integer',
      min: 10000,
      max: 100000,
      softMax: true,
      step: 5000,
      unit: 'ch',
      unitTitle: 'characters',
      tooltip: 'Characters kept per attached chat or text source when it is attached or refreshed. Older chat lines or trailing text beyond this are omitted.',
      order: 40
    },
    {
      path: 'toolResultChars',
      label: 'Tool result size',
      type: 'integer',
      min: 5000,
      max: 20000,
      softMax: true,
      step: 1000,
      unit: 'ch',
      unitTitle: 'characters',
      tooltip: 'Longer tool results are truncated in later requests and in stored history.',
      order: 50
    },
    {
      path: 'avatarDefault',
      label: 'Show avatar to model',
      type: 'enum',
      control: 'segmented',
      options: [
        { id: 'on', label: 'Enabled by default' },
        { id: 'off', label: 'Disabled by default' }
      ],
      order: 60
    }
  ];
}

export async function createSettings(api, extension) {
  const settings = await api.settings.define({
    id: extension.id,
    defaults: DEFAULT_SETTINGS,
    normalize: normalizeSettings,
    fields: settingsFields()
  });
  const disposePanel = api.ui.registerSettingsPanel({ extension, settings, order: 90 });
  return {
    settings,
    dispose() {
      disposePanel();
      settings.dispose();
    }
  };
}
