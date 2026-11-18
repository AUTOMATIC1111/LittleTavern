import { reactive } from 'vue';

function plainTextOf(api, markdown) {
  const container = document.createElement('div');
  container.innerHTML = api.ui.renderMarkdown(String(markdown ?? ''));
  container.style.position = 'fixed';
  container.style.left = '-10000px';
  container.style.top = '0';
  container.style.width = '80ch';
  container.style.opacity = '0';
  container.style.pointerEvents = 'none';
  document.body.appendChild(container);
  const text = container.innerText || container.textContent || '';
  container.remove();
  return text.trim();
}

async function writeClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {}
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.style.position = 'fixed';
  field.style.left = '-10000px';
  field.style.top = '0';
  document.body.appendChild(field);
  field.select();
  const copied = document.execCommand('copy');
  field.remove();
  if (!copied) throw new Error('Failed to copy message');
}

export async function setup(api, extension) {
  const state = reactive({
    format: 'markdown',
    saving: false
  });

  try {
    const stored = await api.storage.get(extension.id);
    state.format = stored.format === 'plaintext' ? 'plaintext' : 'markdown';
  } catch (error) {
    console.error('Failed to load message copy settings', error);
  }

  async function copyMessage(message) {
    const text = state.format === 'plaintext'
      ? plainTextOf(api, message?.mes)
      : String(message?.mes ?? '');
    await writeClipboard(text);
  }

  const CopyButton = {
    props: ['message', 'index'],
    template: `
      <button type="button" class="message-action message-copy-action" title="Copy message" aria-label="Copy message" @click.stop="copy">
        <span class="icon icon-copy" aria-hidden="true"></span>
      </button>
    `,
    methods: {
      async copy() {
        try {
          await copyMessage(this.message);
        } catch (error) {
          api.ui.notify(error.message);
        }
      }
    }
  };

  const CopySettings = {
    template: `
      <label class="settings-field">
        <span class="settings-field-head">
          <span>Copy format</span>
        </span>
        <select :value="format" :disabled="saving" aria-label="Copy format" @change="save">
          <option value="markdown">Markdown</option>
          <option value="plaintext">Plain text</option>
        </select>
        <small>Choose how message text is copied to the clipboard.</small>
      </label>
    `,
    computed: {
      format() {
        return state.format;
      }
    },
    data() {
      return {
        saving: false
      };
    },
    methods: {
      async save(event) {
        const next = event.target.value === 'plaintext' ? 'plaintext' : 'markdown';
        const previous = state.format;
        if (next === previous || this.saving) return;
        state.format = next;
        this.saving = true;
        try {
          const stored = await api.storage.get(extension.id);
          await api.storage.set(extension.id, { ...stored, format: next });
        } catch (error) {
          state.format = previous;
          event.target.value = previous;
          api.ui.notify(error.message);
        } finally {
          this.saving = false;
        }
      }
    }
  };

  const disposers = [
    api.ui.registerActionButton({
      id: 'message-copy.button',
      component: CopyButton,
      scope: 'message',
      menu: false,
      label: 'Copy',
      icon: 'icon-copy',
      order: 12
    }),
    api.ui.registerSettingsPanel({
      extension,
      component: CopySettings,
      order: 20
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
