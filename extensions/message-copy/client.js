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
  const settings = await api.settings.createDraft({
    id: extension.id,
    defaults: { format: 'markdown' },
    normalize: value => ({
      format: value.format === 'plaintext' ? 'plaintext' : 'markdown'
    })
  });

  async function copyMessage(message) {
    const text = settings.applied.format === 'plaintext'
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
      <label class="ui-card settings-field" :class="{ 'changed-field': changed }">
        <span class="settings-field-head">
          <span>Copy format</span>
        </span>
        <select :value="format" aria-label="Copy format" @change="setFormat">
          <option value="markdown">Markdown</option>
          <option value="plaintext">Plain text</option>
        </select>
        <small>Choose how message text is copied to the clipboard.</small>
      </label>
    `,
    computed: {
      format() {
        return settings.draft.format;
      },
      changed() {
        return settings.changed('format');
      }
    },
    methods: {
      setFormat(event) {
        settings.draft.format = event.target.value === 'plaintext' ? 'plaintext' : 'markdown';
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
      category: 'chat',
      order: 20
    }),
    settings.dispose
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
