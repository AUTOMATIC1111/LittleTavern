import { SHORTCUT_COMMANDS, bindingFromEvent, formatBindingParts, reservedReason } from '../shortcuts.js';

export default {
  name: 'ShortcutRecorder',
  props: {
    modelValue: {
      type: String,
      default: ''
    },
    label: {
      type: String,
      default: 'Shortcut'
    },
    commandId: {
      type: String,
      default: ''
    },
    bindings: {
      type: Object,
      default: null
    }
  },
  emits: ['update:modelValue'],
  data() {
    return {
      recording: false,
      notice: ''
    };
  },
  computed: {
    parts() {
      return this.modelValue ? formatBindingParts(this.modelValue) : [];
    },
    title() {
      if (this.recording) return 'Press keys, Esc cancels';
      return this.parts.length
        ? `${this.parts.join('+')}. Click to change.`
        : 'Unbound. Click to record keys.';
    },
    hint() {
      return this.notice || 'Esc cancels, Backspace removes';
    }
  },
  methods: {
    toggleRecording() {
      if (this.recording) this.stopRecording();
      else this.startRecording();
    },
    startRecording() {
      if (this.recording) return;
      this.notice = '';
      this.recording = true;
      window.addEventListener('keydown', this.onCapture, true);
      window.addEventListener('pointerdown', this.onPointerDown, true);
      this.$nextTick(() => this.$refs.button?.focus?.());
    },
    stopRecording() {
      if (!this.recording) return;
      this.recording = false;
      this.notice = '';
      window.removeEventListener('keydown', this.onCapture, true);
      window.removeEventListener('pointerdown', this.onPointerDown, true);
    },
    onPointerDown(event) {
      const root = this.$refs.root;
      if (root && typeof root.contains === 'function' && root.contains(event.target)) return;
      this.stopRecording();
    },
    conflictLabel(binding) {
      const map = this.bindings || {};
      const duplicate = SHORTCUT_COMMANDS.find(command => (
        command.id !== this.commandId
        && (map[command.id] ?? command.defaultBinding) === binding
      ));
      return duplicate ? duplicate.label : '';
    },
    onCapture(event) {
      if (!this.recording) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        this.stopRecording();
        return;
      }
      if ((event.key === 'Backspace' || event.key === 'Delete')
        && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
        this.stopRecording();
        this.$emit('update:modelValue', '');
        return;
      }
      const binding = bindingFromEvent(event);
      if (!binding) return;
      const reason = reservedReason(binding);
      if (reason) {
        this.notice = `Reserved by the browser: ${reason}`;
        return;
      }
      const conflict = this.conflictLabel(binding);
      if (conflict) {
        this.notice = `Also used by ${conflict}`;
        return;
      }
      this.stopRecording();
      this.$emit('update:modelValue', binding);
    }
  },
  beforeUnmount() {
    this.stopRecording();
  },
  template: `
    <div ref="root" class="shortcut-recorder" :class="{ 'is-recording': recording, 'is-denied': Boolean(notice) }">
      <button ref="button" type="button" class="shortcut-recorder-button" :aria-label="label" :title="title" @click="toggleRecording">
        <span v-if="recording" class="shortcut-recorder-prompt">Press keys</span>
        <template v-else-if="parts.length">
          <kbd v-for="(part, index) in parts" :key="part + index" class="shortcut-key">{{ part }}</kbd>
        </template>
        <span v-else class="shortcut-unbound">Unbound</span>
      </button>
      <small v-if="recording" class="shortcut-recorder-hint">{{ hint }}</small>
    </div>
  `
};
