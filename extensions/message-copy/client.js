import { messageDisplayText } from '@tavern/message-view';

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
  const settings = await api.settings.define({
    id: extension.id,
    defaults: { format: 'markdown' },
    normalize: value => ({
      format: value.format === 'plaintext' ? 'plaintext' : 'markdown'
    }),
    fields: [
      {
        path: 'format',
        label: 'Copy format',
        type: 'enum',
        description: 'Choose how message text is copied to the clipboard.',
        options: [
          { id: 'markdown', label: 'Markdown' },
          { id: 'plaintext', label: 'Plain text' }
        ]
      }
    ]
  });

  async function copyMessage(message) {
    const raw = messageDisplayText(message);
    const text = settings.applied.format === 'plaintext'
      ? plainTextOf(api, raw)
      : raw;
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

  const disposers = [
    api.shortcuts.register('message-copy.copy-last', {
      run: () => {
        const messages = api.messages.get();
        return copyMessage(messages[messages.length - 1]);
      },
      when: () => api.messages.get().length > 0
    }),
    api.ui.registerActionButton({
      id: 'message-copy.button',
      component: CopyButton,
      scope: 'message',
      menu: false,
      label: 'Copy',
      description: 'Copies the message text to the clipboard.',
      icon: 'icon-copy',
      order: 20
    }),
    api.ui.registerSettingsPanel({
      extension,
      settings,
      category: 'chat',
      order: 20
    }),
    settings.dispose
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
