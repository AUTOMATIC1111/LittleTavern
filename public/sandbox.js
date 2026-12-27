const DEFAULT_TIMEOUT_MS = 5000;
const SANDBOX_DOCUMENT_PATH = '/sandbox.html';

function workerLockdown() {
  const blocked = function () {
    throw new Error('Network access is disabled in the sandbox');
  };
  const functionNames = [
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'WebSocketStream',
    'EventSource',
    'importScripts',
    'WebTransport',
    'RTCPeerConnection',
    'webkitRTCPeerConnection',
    'Worker',
    'SharedWorker',
    'BroadcastChannel'
  ];
  const objectNames = ['indexedDB', 'caches'];
  const lockChain = (start, name, apply) => {
    let target = start;
    let first = true;
    while (target && target !== Object.prototype) {
      if (first || Object.prototype.hasOwnProperty.call(target, name)) apply(target, name);
      first = false;
      target = Object.getPrototypeOf(target);
    }
  };
  const lockValue = (start, name) => lockChain(start, name, (target, key) => {
    try {
      Object.defineProperty(target, key, { value: blocked, writable: false, configurable: false });
    } catch {}
  });
  const lockAccessor = (start, name) => lockChain(start, name, (target, key) => {
    try {
      Object.defineProperty(target, key, { get: blocked, set: blocked, configurable: false });
    } catch {}
  });
  for (const name of functionNames) lockValue(globalThis, name);
  for (const name of objectNames) lockAccessor(globalThis, name);
  try {
    if (globalThis.navigator) {
      lockValue(globalThis.navigator, 'sendBeacon');
      lockAccessor(globalThis.navigator, 'serviceWorker');
    }
  } catch {}
}

function workerRuntime(channel, handler) {
  const post = globalThis.postMessage.bind(globalThis);
  const closeWorker = typeof globalThis.close === 'function' ? globalThis.close.bind(globalThis) : () => {};
  const listen = typeof globalThis.addEventListener === 'function' ? globalThis.addEventListener.bind(globalThis) : () => {};
  const PromiseConstructor = globalThis.Promise;
  const promiseResolve = PromiseConstructor.resolve.bind(PromiseConstructor);
  const promiseThen = PromiseConstructor.prototype.then;
  const controlBlocked = function () {
    throw new Error('Sandbox worker control is unavailable');
  };
  const lockControl = name => {
    let target = globalThis;
    let first = true;
    while (target && target !== Object.prototype) {
      if (first || Object.prototype.hasOwnProperty.call(target, name)) {
        try {
          Object.defineProperty(target, name, { value: controlBlocked, writable: false, configurable: false });
        } catch {}
      }
      first = false;
      target = Object.getPrototypeOf(target);
    }
  };
  for (const name of ['postMessage', 'close', 'addEventListener', 'removeEventListener']) lockControl(name);

  const errorText = error => {
    try {
      if (error && error.message) return String(error.message);
      return String(error);
    } catch {
      return 'Sandbox execution failed';
    }
  };
  const errorField = (error, name) => {
    try {
      const value = error && error[name];
      return typeof value === 'string' ? value : '';
    } catch {
      return '';
    }
  };
  const errorDetail = error => ({
    message: errorText(error),
    name: errorField(error, 'name'),
    stack: errorField(error, 'stack'),
    stage: errorField(error, 'stage')
  });

  const send = message => {
    try {
      post(message);
    } catch (error) {
      post({
        type: 'sandbox-result',
        channel,
        id: message.id,
        ok: false,
        error: errorDetail(error)
      });
    }
  };

  listen('message', event => {
    const data = event.data;
    if (!data || typeof data !== 'object' || data.channel !== channel) return;
    if (data.type === 'sandbox-stop') {
      closeWorker();
      return;
    }
    if (data.type !== 'sandbox-run') return;
    const id = data.id;
    const pendingRun = promiseThen.call(promiseResolve(), () => handler(data.input));
    promiseThen.call(
      pendingRun,
      value => send({ type: 'sandbox-result', channel, id, ok: true, value }),
      error => send({
        type: 'sandbox-result',
        channel,
        id,
        ok: false,
        error: errorDetail(error)
      })
    );
  });
  post({ type: 'sandbox-worker-ready', channel });
}

function serializeHandler(handler) {
  const source = Function.prototype.toString.call(handler).trim();
  if (source.includes('[native code]')) {
    throw new TypeError('Sandbox handler must be a serializable function');
  }
  if (/^(?:async\s+)?function\b/.test(source)) return source;
  const name = handler.name;
  if (name) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const method = new RegExp(`^(?:async\\s+)?\\*?\\s*${escaped}\\s*\\(`);
    if (method.test(source)) return `({ ${source} })[${JSON.stringify(name)}]`;
  }
  if (source.includes('=>')) return source;
  throw new TypeError('Sandbox handler must be a serializable function');
}

export function createSandboxWorkerSource(options = {}) {
  if (typeof options.handler !== 'function') throw new TypeError('Sandbox handler must be a function');
  const handlerSource = serializeHandler(options.handler);
  const channel = String(options.channel ?? '');
  const prelude = typeof options.prelude === 'string' ? options.prelude : '';
  return [
    `(${workerLockdown.toString()})();`,
    prelude,
    `;(${workerRuntime.toString()})(${JSON.stringify(channel)}, (${handlerSource}));`
  ].join('\n');
}

function remoteError(detail) {
  const message = detail && typeof detail.message === 'string' && detail.message
    ? detail.message
    : 'Sandbox execution failed';
  const error = new Error(message);
  if (detail && typeof detail.name === 'string' && detail.name) error.name = detail.name;
  if (detail && typeof detail.stack === 'string' && detail.stack) error.stack = detail.stack;
  if (detail && typeof detail.stage === 'string' && detail.stage) error.stage = detail.stage;
  return error;
}

function createChannel() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `sandbox-${crypto.randomUUID()}`;
  }
  return `sandbox-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function resolvePrelude(prelude) {
  if (typeof prelude === 'function') {
    return Promise.resolve().then(() => prelude()).then(value => (value == null ? '' : String(value)));
  }
  return Promise.resolve(prelude == null ? '' : String(prelude));
}

export function createSandbox(options = {}) {
  if (typeof options.handler !== 'function') throw new TypeError('Sandbox requires a handler function');
  serializeHandler(options.handler);
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
    ? Number(options.timeoutMs)
    : DEFAULT_TIMEOUT_MS;
  const label = typeof options.label === 'string' && options.label ? options.label : 'Sandbox';
  let active = null;
  let disposed = false;
  let nextId = 0;
  const pending = new Map();

  function rejectPending(error) {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  }

  function teardown(reason) {
    const error = reason instanceof Error ? reason : new Error(String(reason ?? 'Sandbox stopped'));
    const session = active;
    active = null;
    if (session) {
      clearTimeout(session.initTimer);
      window.removeEventListener('message', session.onMessage);
      try {
        session.frame.contentWindow?.postMessage({ type: 'sandbox-destroy', channel: session.channel }, '*');
      } catch {}
      if (session.frame.parentNode) session.frame.parentNode.removeChild(session.frame);
      if (session.rejectInit) {
        const reject = session.rejectInit;
        session.resolveInit = null;
        session.rejectInit = null;
        reject(error);
      }
    }
    rejectPending(error);
  }

  function handleMessage(event) {
    const session = active;
    if (!session) return;
    if (event.source !== session.frame.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.channel !== session.channel) return;

    if (data.type === 'sandbox-frame-ready') {
      if (session.initStarted) return;
      session.initStarted = true;
      session.preludePromise.then(prelude => {
        if (!active || active.channel !== session.channel) return;
        try {
          const workerSource = createSandboxWorkerSource({
            channel: session.channel,
            handler: options.handler,
            prelude
          });
          session.frame.contentWindow.postMessage(
            { type: 'sandbox-init', channel: session.channel, workerSource },
            '*'
          );
        } catch (error) {
          teardown(error);
        }
      }, error => {
        if (active && active.channel === session.channel) teardown(error);
      });
      return;
    }

    if (data.type === 'sandbox-worker-ready') {
      if (session.initTimer !== null) {
        clearTimeout(session.initTimer);
        session.initTimer = null;
      }
      session.initialized = true;
      const resolve = session.resolveInit;
      session.resolveInit = null;
      session.rejectInit = null;
      if (resolve) resolve();
      return;
    }

    if (data.type === 'sandbox-worker-error') {
      teardown(new Error(typeof data.message === 'string' && data.message ? data.message : 'Sandbox worker failed'));
      return;
    }

    if (data.type === 'sandbox-result') {
      const entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      clearTimeout(entry.timer);
      if (data.ok) entry.resolve(data.value);
      else entry.reject(remoteError(data.error));
    }
  }

  function ensureSession() {
    if (disposed) return Promise.reject(new Error('Sandbox is unavailable'));
    if (active?.initialized) return Promise.resolve();
    if (active?.initPromise) return active.initPromise;
    if (
      typeof window === 'undefined'
      || typeof document === 'undefined'
      || typeof document.createElement !== 'function'
      || typeof window.addEventListener !== 'function'
    ) {
      return Promise.reject(new Error('Sandbox is unavailable'));
    }

    const channel = createChannel();
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    if (frame.style) frame.style.display = 'none';

    const preludePromise = resolvePrelude(options.prelude);
    preludePromise.catch(() => {});

    const session = {
      channel,
      frame,
      initialized: false,
      initStarted: false,
      preludePromise,
      initTimer: null,
      resolveInit: null,
      rejectInit: null,
      initPromise: null,
      onMessage: null
    };
    session.initPromise = new Promise((resolve, reject) => {
      session.resolveInit = resolve;
      session.rejectInit = reject;
    });
    session.onMessage = handleMessage;
    session.initTimer = setTimeout(() => {
      if (!session.initialized) teardown(new Error(`${label} timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    window.addEventListener('message', session.onMessage);
    active = session;
    frame.src = `${SANDBOX_DOCUMENT_PATH}?channel=${encodeURIComponent(channel)}`;
    const container = document.body || document.documentElement;
    container.appendChild(frame);
    return session.initPromise;
  }

  async function run(input) {
    const deadline = Date.now() + timeoutMs;
    await ensureSession();
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const error = new Error(`${label} timed out after ${timeoutMs} ms`);
      teardown(error);
      throw error;
    }
    const session = active;
    if (!session?.initialized) throw new Error('Sandbox is unavailable');
    const target = session.frame.contentWindow;
    if (!target) {
      const error = new Error(`${label} sandbox frame is unavailable`);
      teardown(error);
      throw error;
    }
    return new Promise((resolve, reject) => {
      const id = String(++nextId);
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        teardown(new Error(`${label} timed out after ${timeoutMs} ms`));
      }, remaining);
      pending.set(id, { resolve, reject, timer });
      try {
        target.postMessage({
          type: 'sandbox-relay',
          channel: session.channel,
          data: { type: 'sandbox-run', channel: session.channel, id, input }
        }, '*');
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        if (session.frame.contentWindow !== target) teardown(error);
        reject(error);
      }
    });
  }

  function dispose() {
    disposed = true;
    teardown(new Error('Sandbox was disposed'));
  }

  return { run, dispose };
}

export async function runInSandbox(options, input) {
  const sandbox = createSandbox(options);
  try {
    return await sandbox.run(input);
  } finally {
    sandbox.dispose();
  }
}
