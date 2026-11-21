const MAX_OUTPUT = 16000;
const RUN_TIMEOUT_MS = 5000;

function sandboxWorker(runId, source) {
  const MAX_OUTPUT = 16000;
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const lines = [];

  const blocked = () => {
    throw new Error('Network access is disabled in the sandbox');
  };
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts']) {
    try {
      Object.defineProperty(globalThis, name, { value: blocked, writable: false, configurable: false });
    } catch {}
  }

  function formatValue(value) {
    if (typeof value === 'string') return value;
    if (typeof value === 'undefined') return 'undefined';
    if (typeof value === 'bigint') return `${value}n`;
    if (typeof value === 'symbol') return value.toString();
    if (typeof value === 'function') return value.toString();
    if (value === null) return 'null';
    if (typeof value !== 'object') return String(value);
    try {
      const seen = new WeakSet();
      return JSON.stringify(value, (key, item) => {
        if (typeof item === 'bigint') return `${item}n`;
        if (typeof item === 'symbol') return item.toString();
        if (typeof item === 'function') return `[Function ${item.name || 'anonymous'}]`;
        if (item && typeof item === 'object') {
          if (seen.has(item)) return '[Circular]';
          seen.add(item);
        }
        return item;
      }, 2);
    } catch {
      return String(value);
    }
  }

  function truncate(text) {
    if (text.length <= MAX_OUTPUT) return text;
    return `${text.slice(0, MAX_OUTPUT)}\n... (truncated)`;
  }

  function createConsole() {
    const capture = level => (...values) => {
      const text = values.map(value => formatValue(value)).join(' ');
      lines.push(level === 'log' ? text : `[${level}] ${text}`);
    };
    return {
      log: capture('log'),
      info: capture('info'),
      warn: capture('warn'),
      error: capture('error'),
      debug: capture('debug')
    };
  }

  const respond = (ok, content) => {
    postMessage({ id: runId, ok, content: truncate(content) });
  };

  (async () => {
    try {
      const fn = new AsyncFunction('console', `"use strict";\n${source}\n//# sourceURL=tool-js-code.js`);
      const result = await fn(createConsole());
      const sections = [];
      if (lines.length > 0) sections.push(`Console:\n${lines.join('\n')}`);
      if (result !== undefined) sections.push(`Result:\n${formatValue(result)}`);
      respond(true, sections.length > 0 ? sections.join('\n\n') : 'Code ran without output.');
    } catch (error) {
      const message = error && (error.stack || error.message) ? String(error.stack || error.message) : String(error);
      const consoleText = lines.length > 0 ? `Console:\n${lines.join('\n')}\n\n` : '';
      respond(false, `${consoleText}Error:\n${message}`);
    }
  })();
}

function sandboxFrame(runId, source, workerSource) {
  let worker = null;
  let workerUrl = '';

  const stop = () => {
    if (worker) {
      worker.terminate();
      worker = null;
    }
    if (workerUrl) {
      URL.revokeObjectURL(workerUrl);
      workerUrl = '';
    }
  };

  addEventListener('message', event => {
    if (event.data && event.data.id === runId && event.data.stop === true) stop();
  });

  try {
    const code = `(${workerSource})(${JSON.stringify(runId)}, ${JSON.stringify(source)});`;
    workerUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    worker = new Worker(workerUrl);
    worker.onmessage = event => {
      parent.postMessage(event.data, '*');
      stop();
    };
    worker.onerror = event => {
      parent.postMessage({
        id: runId,
        ok: false,
        content: `Error:\n${event.message || 'Sandbox worker failed'}`
      }, '*');
      stop();
    };
    addEventListener('unload', stop);
  } catch (error) {
    parent.postMessage({
      id: runId,
      ok: false,
      content: `Error:\n${error && error.message ? error.message : String(error)}`
    }, '*');
  }
}

export function createSandboxHtml(source, runId) {
  const encodedSource = JSON.stringify(String(source ?? '')).replace(/</g, '\\u003c');
  const encodedWorker = JSON.stringify(sandboxWorker.toString()).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; worker-src blob:; child-src blob:; style-src 'none';"><title>JavaScript sandbox</title></head><body><script>(${sandboxFrame.toString()})(${JSON.stringify(runId)}, ${encodedSource}, ${encodedWorker});</script></body></html>`;
}

function createRunId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `run-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function runSandboxed(source) {
  if (typeof document === 'undefined' || typeof window === 'undefined' || typeof document.createElement !== 'function') {
    throw new Error('JavaScript sandbox is unavailable');
  }

  return new Promise((resolve, reject) => {
    const runId = createRunId();
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    if (iframe.style) iframe.style.display = 'none';

    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      try {
        iframe.contentWindow?.postMessage({ id: runId, stop: true }, '*');
      } catch {}
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    };

    const finish = (error, content) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(content);
    };

    const onMessage = event => {
      if (event.source !== iframe.contentWindow) return;
      const data = event.data;
      if (!data || data.id !== runId) return;
      if (data.ok) finish(null, typeof data.content === 'string' ? data.content : '');
      else finish(new Error(typeof data.content === 'string' ? data.content : 'Execution failed'));
    };

    window.addEventListener('message', onMessage);
    timer = setTimeout(() => {
      finish(new Error(`Code timed out after ${RUN_TIMEOUT_MS} ms`));
    }, RUN_TIMEOUT_MS);
    iframe.srcdoc = createSandboxHtml(source, runId);
    const container = document.body || document.documentElement;
    container.appendChild(iframe);
  });
}

function truncate(text) {
  if (text.length <= MAX_OUTPUT) return text;
  return `${text.slice(0, MAX_OUTPUT)}\n... (truncated)`;
}

async function runJavaScript(args) {
  const source = typeof args?.code === 'string' ? args.code : '';
  if (!source.trim()) throw new Error('code is required');
  const content = await runSandboxed(source);
  return { content: truncate(content), data: {} };
}

export function setup(api) {
  return api.tools.register({
    id: 'js',
    name: 'js',
    hidden: true,
    description: 'Execute JavaScript code and get its output. The code runs as the body of an async function inside an isolated worker without network access, and stops after 5 seconds. Top-level await is allowed. Use return to send a value back; console.log output is captured too. The code and its output are not shown to the user, only returned to you.',
    summary: 'Run JavaScript in a sandbox and return its output to the model.',
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'JavaScript source code to execute. Use return to produce a result.'
        }
      },
      required: ['code'],
      additionalProperties: false
    },
    execute(args) {
      return runJavaScript(args);
    }
  });
}
