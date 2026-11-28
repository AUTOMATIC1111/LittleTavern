const CODE_EXTENSIONS = {
  javascript: 'js',
  jsx: 'jsx',
  typescript: 'ts',
  tsx: 'tsx',
  python: 'py',
  ruby: 'rb',
  rust: 'rs',
  shell: 'sh',
  bash: 'sh',
  zsh: 'sh',
  powershell: 'ps1',
  csharp: 'cs',
  'c++': 'cpp',
  cpp: 'cpp',
  golang: 'go',
  yaml: 'yml',
  markdown: 'md',
  html: 'html',
  css: 'css',
  json: 'json',
  xml: 'xml',
  sql: 'sql',
  php: 'php',
  java: 'java',
  kotlin: 'kt',
  swift: 'swift',
  lua: 'lua'
};

const copiedTimers = new WeakMap();

function codeElementOf(frame) {
  return frame.querySelector('pre code');
}

function codeTextOf(frame) {
  return codeElementOf(frame)?.textContent ?? '';
}

function codeFileNameOf(frame) {
  const className = codeElementOf(frame)?.className ?? '';
  const match = /(?:^|\s)language-([^\s]+)/.exec(className);
  const language = match ? match[1].toLowerCase() : '';
  const extension = CODE_EXTENSIONS[language] || (/^[a-z0-9]{1,8}$/.test(language) ? language : 'txt');
  return `code.${extension}`;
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
  if (!copied) throw new Error('Failed to copy code');
}

function downloadText(text, filename) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function markCopied(button) {
  const timer = copiedTimers.get(button);
  if (timer) clearTimeout(timer);
  button.classList.add('is-done');
  button.title = 'Copied';
  button.setAttribute('aria-label', 'Copied');
  copiedTimers.set(button, setTimeout(() => {
    copiedTimers.delete(button);
    if (!button.isConnected) return;
    button.classList.remove('is-done');
    button.title = 'Copy code';
    button.setAttribute('aria-label', 'Copy code');
  }, 1200));
}

function toggleCollapsed(frame, button) {
  const collapsed = frame.classList.toggle('is-collapsed');
  const block = frame.querySelector('.markdown-code-block');
  frame.classList.toggle('is-truncated', Boolean(collapsed && block && block.scrollHeight > block.clientHeight + 1));
  button.title = collapsed ? 'Expand code' : 'Collapse code';
  button.setAttribute('aria-label', collapsed ? 'Expand code' : 'Collapse code');
  button.setAttribute('aria-expanded', String(!collapsed));
}

export function handleCodeBlockAction(event) {
  const button = event.target?.closest?.('.code-block-actions [data-code-action]');
  if (!button) return false;
  const frame = button.closest('.markdown-code-frame');
  if (!frame) return false;

  event.preventDefault();
  event.stopPropagation();

  const action = button.dataset.codeAction;
  const text = codeTextOf(frame);

  if (action === 'copy') {
    writeClipboard(text).then(() => markCopied(button)).catch(() => {});
  } else if (action === 'download') {
    downloadText(text, codeFileNameOf(frame));
  } else if (action === 'collapse') {
    toggleCollapsed(frame, button);
  }

  return true;
}

export function installCodeBlockActions(target = document) {
  const listener = event => {
    handleCodeBlockAction(event);
  };
  target.addEventListener('click', listener, true);
  return () => target.removeEventListener('click', listener, true);
}
