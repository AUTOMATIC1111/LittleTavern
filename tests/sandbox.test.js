import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Worker } from 'node:worker_threads';
import { createSandbox, createSandboxWorkerSource, runInSandbox } from '../public/sandbox.js';
import { createRouter } from '../lib/router.js';
import { registerAssetRoutes } from '../lib/routes/assets.js';
import { SANDBOX_DOCUMENT_CSP, serveStatic } from '../lib/static.js';

function waitForMessage(worker, predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.off('message', onMessage);
      reject(new Error('worker test timed out'));
    }, timeoutMs);
    const onMessage = data => {
      if (!predicate(data)) return;
      clearTimeout(timer);
      worker.off('message', onMessage);
      resolve(data);
    };
    worker.on('message', onMessage);
  });
}

function startAssetServer() {
  const router = createRouter();
  registerAssetRoutes(router);
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (await router.handle(request, response, url)) return;
      await serveStatic(request, response, url.pathname);
    } catch (error) {
      response.writeHead(500);
      response.end(String(error));
    }
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('the sandbox document route serves its own strict CSP headers and stays out of static files', async () => {
  assert.ok(SANDBOX_DOCUMENT_CSP.includes("sandbox allow-scripts"));
  assert.ok(SANDBOX_DOCUMENT_CSP.includes("frame-ancestors 'self'"));
  assert.ok(SANDBOX_DOCUMENT_CSP.includes("default-src 'none'"));
  assert.ok(SANDBOX_DOCUMENT_CSP.includes("script-src 'unsafe-inline' 'unsafe-eval'"));
  assert.ok(SANDBOX_DOCUMENT_CSP.includes('worker-src blob:'));
  assert.ok(SANDBOX_DOCUMENT_CSP.includes("connect-src 'none'"));
  const server = await startAssetServer();
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    const response = await fetch(`${base}/sandbox.html`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(response.headers.get('content-security-policy'), SANDBOX_DOCUMENT_CSP);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
    const text = await response.text();
    assert.ok(text.includes('sandbox-frame-ready'));
    assert.ok(text.includes('sandbox-init'));
    assert.ok(text.includes('new URLSearchParams(location.search)'));
    assert.ok(text.includes('if (!channel) return;'));
    assert.ok(text.includes("addEventListener('pagehide', stopWorker)"));
    assert.equal(text.includes('Content-Security-Policy'), false);
    for (const path of ['/%73andbox.html', '/Sandbox.html', '/SANDBOX.HTML']) {
      const blocked = await fetch(`${base}${path}`);
      assert.equal(blocked.status, 404);
      const body = await blocked.text();
      assert.equal(body.includes('sandbox-frame-ready'), false);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('sandbox clients validate handlers and report unavailable outside a browser', async () => {
  assert.throws(() => createSandbox({}), /handler function/);
  assert.throws(() => createSandboxWorkerSource({ channel: 'test' }), /must be a function/);
  const sandbox = createSandbox({ handler: () => 1 });
  await assert.rejects(() => sandbox.run(1), /Sandbox is unavailable/);
  sandbox.dispose();
  await assert.rejects(
    () => runInSandbox({ handler: () => 1 }, 1),
    /Sandbox is unavailable/
  );
});

test('sandbox worker source serializes method shorthand and rejects native handlers', () => {
  const shorthand = { handler(input) { return input + 1; } }.handler;
  const shorthandSource = createSandboxWorkerSource({ channel: 'method', handler: shorthand });
  assert.match(shorthandSource, /\(\{ handler\(input\)/);
  assert.doesNotThrow(() => new Function(shorthandSource));
  const asyncMethod = { async handler(input) { return input; } }.handler;
  const asyncMethodSource = createSandboxWorkerSource({ channel: 'async', handler: asyncMethod });
  assert.match(asyncMethodSource, /\(\{ async handler\(input\)/);
  assert.doesNotThrow(() => new Function(asyncMethodSource));
  const asyncArrowSource = createSandboxWorkerSource({ channel: 'arrow', handler: async input => input + 1 });
  assert.match(asyncArrowSource, /\(async input => input \+ 1\)/);
  assert.doesNotThrow(() => new Function(asyncArrowSource));
  assert.throws(() => createSandboxWorkerSource({ channel: 'native', handler: Math.max }), /serializable function/);
  assert.throws(() => createSandbox({ handler: Math.max }), /serializable function/);
});

function sampleHandler(input) {
  if (input?.kind === 'throw') {
    const error = new Error('boom');
    error.stage = 'compile';
    throw error;
  }
  if (input?.kind === 'network') {
    try {
      fetch('http://127.0.0.1:1');
    } catch (error) {
      throw new Error(`blocked ${error.message}`);
    }
  }
  if (input?.kind === 'objects') {
    try {
      indexedDB.open('test');
    } catch (error) {
      throw new Error(`blocked ${error.message}`);
    }
  }
  if (input?.kind === 'extra-network') {
    const names = ['WebSocketStream', 'RTCPeerConnection', 'webkitRTCPeerConnection'];
    const blockedNames = names.filter(name => {
      try {
        globalThis[name]();
        return false;
      } catch (error) {
        return /Network access is disabled in the sandbox/.test(error.message);
      }
    });
    let serviceWorkerBlocked = true;
    if (globalThis.navigator) {
      try {
        void globalThis.navigator.serviceWorker;
        serviceWorkerBlocked = false;
      } catch (error) {
        serviceWorkerBlocked = /Network access is disabled in the sandbox/.test(error.message);
      }
    }
    return { blockedNames, serviceWorkerBlocked };
  }
  if (input?.kind === 'hostile-error') {
    throw {
      get message() {
        throw new Error('message getter');
      },
      get name() {
        throw new Error('name getter');
      },
      get stack() {
        throw new Error('stack getter');
      },
      get stage() {
        throw new Error('stage getter');
      }
    };
  }
  if (input?.kind === 'control') {
    const postDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'postMessage');
    const closeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'close');
    let spoofBlocked = false;
    try {
      globalThis.postMessage({ type: 'sandbox-result', id: 'spoof', ok: true, value: 1 });
    } catch (error) {
      spoofBlocked = /control is unavailable/.test(error.message);
    }
    return {
      locked: postDescriptor?.writable === false && postDescriptor?.configurable === false,
      closeLocked: closeDescriptor?.writable === false && closeDescriptor?.configurable === false,
      spoofBlocked
    };
  }
  return { echo: input.value, fromPrelude: globalThis.testPreludeValue };
}

test('sandbox worker runs serialized handlers with prelude and blocks network', async () => {
  const channel = 'test-channel';
  const workerSource = createSandboxWorkerSource({
    channel,
    handler: sampleHandler,
    prelude: 'globalThis.testPreludeValue = 41;'
  });
  const shim = [
    "const { parentPort } = require('node:worker_threads');",
    "globalThis.addEventListener = (type, handler) => { if (type === 'message') parentPort.on('message', data => handler({ data })); };",
    'globalThis.postMessage = data => parentPort.postMessage(data);',
    'globalThis.close = () => process.exit(0);'
  ].join('\n');
  const worker = new Worker(`${shim}\n${workerSource}`, { eval: true });
  try {
    const ready = await waitForMessage(worker, data => data?.type === 'sandbox-worker-ready');
    assert.equal(ready.channel, channel);

    worker.postMessage({ type: 'sandbox-run', channel, id: 'ok', input: { value: 'hi' } });
    const success = await waitForMessage(worker, data => data?.id === 'ok');
    assert.equal(success.ok, true);
    assert.deepEqual(success.value, { echo: 'hi', fromPrelude: 41 });

    worker.postMessage({ type: 'sandbox-run', channel, id: 'error', input: { kind: 'throw' } });
    const failure = await waitForMessage(worker, data => data?.id === 'error');
    assert.equal(failure.ok, false);
    assert.equal(failure.error.message, 'boom');
    assert.equal(failure.error.stage, 'compile');
    assert.equal(failure.error.name, 'Error');
    assert.match(failure.error.stack, /boom/);

    worker.postMessage({ type: 'sandbox-run', channel, id: 'network', input: { kind: 'network' } });
    const network = await waitForMessage(worker, data => data?.id === 'network');
    assert.equal(network.ok, false);
    assert.match(network.error.message, /blocked Network access is disabled in the sandbox/);

    worker.postMessage({ type: 'sandbox-run', channel, id: 'objects', input: { kind: 'objects' } });
    const objects = await waitForMessage(worker, data => data?.id === 'objects');
    assert.equal(objects.ok, false);
    assert.match(objects.error.message, /blocked Network access is disabled in the sandbox/);

    worker.postMessage({ type: 'sandbox-run', channel, id: 'extra-network', input: { kind: 'extra-network' } });
    const extraNetwork = await waitForMessage(worker, data => data?.id === 'extra-network');
    assert.equal(extraNetwork.ok, true);
    assert.deepEqual(extraNetwork.value, {
      blockedNames: ['WebSocketStream', 'RTCPeerConnection', 'webkitRTCPeerConnection'],
      serviceWorkerBlocked: true
    });

    worker.postMessage({ type: 'sandbox-run', channel, id: 'hostile-error', input: { kind: 'hostile-error' } });
    const hostileError = await waitForMessage(worker, data => data?.id === 'hostile-error');
    assert.equal(hostileError.ok, false);
    assert.equal(hostileError.error.message, 'Sandbox execution failed');
    assert.equal(hostileError.error.name, '');
    assert.equal(hostileError.error.stack, '');
    assert.equal(hostileError.error.stage, '');

    worker.postMessage({ type: 'sandbox-run', channel, id: 'control', input: { kind: 'control' } });
    const control = await waitForMessage(worker, data => data?.id === 'control');
    assert.equal(control.ok, true);
    assert.deepEqual(control.value, { locked: true, closeLocked: true, spoofBlocked: true });
  } finally {
    await worker.terminate();
  }
});

function createFakeBrowser() {
  const messageListeners = new Set();
  const frames = [];
  const body = {
    appendChild(frame) {
      frame.parentNode = body;
      frame.attached = true;
      return frame;
    },
    removeChild(frame) {
      frame.parentNode = null;
      frame.attached = false;
      return frame;
    }
  };
  const fakeWindow = {
    addEventListener(type, listener) {
      if (type === 'message') messageListeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'message') messageListeners.delete(listener);
    }
  };
  const document = {
    body,
    documentElement: body,
    createElement(tag) {
      assert.equal(tag, 'iframe');
      const frame = {
        attrs: {},
        style: {},
        src: '',
        parentNode: null,
        attached: false,
        posted: [],
        setAttribute(name, value) {
          frame.attrs[name] = value;
        }
      };
      const frameWindow = {
        postMessage(message) {
          frame.posted.push(message);
          if (typeof frame.onPostMessage === 'function') frame.onPostMessage(message);
        }
      };
      Object.defineProperty(frame, 'contentWindow', {
        get() {
          return frame.attached ? frameWindow : null;
        }
      });
      frame.window = frameWindow;
      frames.push(frame);
      return frame;
    }
  };
  const emit = (frame, data) => {
    for (const listener of [...messageListeners]) listener({ source: frame.window, data });
  };
  const waitFor = async (predicate, timeoutMs = 1000) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    throw new Error('fake browser wait timed out');
  };
  const flush = async (count = 4) => {
    for (let index = 0; index < count; index += 1) await Promise.resolve();
  };
  return { fakeWindow, document, frames, emit, waitFor, flush, messageListeners };
}

function channelFromFrame(frame) {
  return new URL(frame.src, 'http://localhost').searchParams.get('channel');
}

function bootFrame(harness, frame, onInput) {
  frame.onPostMessage = message => {
    if (message.type === 'sandbox-init') {
      frame.init = message;
      harness.emit(frame, { type: 'sandbox-worker-ready', channel: message.channel });
      return;
    }
    if (message.type === 'sandbox-relay') {
      const payload = message.data;
      queueMicrotask(() => harness.emit(frame, {
        type: 'sandbox-result',
        channel: payload.channel,
        id: payload.id,
        ok: true,
        value: onInput ? onInput(payload.input) : payload.input
      }));
    }
  };
  harness.emit(frame, { type: 'sandbox-frame-ready', channel: channelFromFrame(frame) });
}

async function withFakeBrowser(run) {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const harness = createFakeBrowser();
  globalThis.window = harness.fakeWindow;
  globalThis.document = harness.document;
  try {
    await run(harness);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
}

test('sandbox iframe handshake runs concurrent calls and disposes', async () => {
  await withFakeBrowser(async harness => {
    const sandbox = createSandbox({ handler: input => input, timeoutMs: 500 });
    try {
      const first = sandbox.run('a');
      const second = sandbox.run('b');
      await harness.waitFor(() => harness.frames.length === 1 && harness.frames[0].attached);
      const frame = harness.frames[0];
      assert.equal(frame.attrs.sandbox, 'allow-scripts');
      assert.equal(frame.attrs['aria-hidden'], 'true');
      assert.equal(frame.attrs.referrerpolicy, 'no-referrer');
      assert.equal(frame.style.display, 'none');
      assert.equal(frame.attrs.srcdoc, undefined);
      bootFrame(harness, frame, input => `value:${input}`);
      assert.deepEqual(await Promise.all([first, second]), ['value:a', 'value:b']);
      await harness.flush();
      assert.equal(harness.frames.length, 1);
      assert.ok(frame.init.workerSource.includes('sandbox-worker-ready'));
      sandbox.dispose();
      assert.equal(frame.parentNode, null);
      assert.ok(frame.posted.some(message => message.type === 'sandbox-destroy'));
      await assert.rejects(() => sandbox.run('c'), /Sandbox is unavailable/);
    } finally {
      sandbox.dispose();
    }
  });
});

test('sandbox prelude failure tears down and the next run restarts', async () => {
  await withFakeBrowser(async harness => {
    let attempts = 0;
    const sandbox = createSandbox({
      handler: input => input,
      timeoutMs: 500,
      prelude: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('prelude failed');
        return 'globalThis.preludeValue = 7;';
      }
    });
    try {
      const first = sandbox.run('x');
      await harness.waitFor(() => harness.frames.length === 1 && harness.frames[0].attached);
      const failedFrame = harness.frames[0];
      harness.emit(failedFrame, { type: 'sandbox-frame-ready', channel: channelFromFrame(failedFrame) });
      await assert.rejects(() => first, /prelude failed/);
      assert.equal(failedFrame.parentNode, null);
      assert.equal(harness.messageListeners.size, 0);
      const second = sandbox.run('y');
      await harness.waitFor(() => harness.frames.length === 2 && harness.frames[1].attached);
      const frame = harness.frames[1];
      bootFrame(harness, frame, input => input);
      assert.equal(await second, 'y');
      assert.equal(attempts, 2);
      assert.ok(frame.init.workerSource.includes('preludeValue'));
    } finally {
      sandbox.dispose();
    }
  });
});

test('sandbox initialization timeout tears down and the next run restarts', async () => {
  await withFakeBrowser(async harness => {
    const sandbox = createSandbox({ handler: input => input, timeoutMs: 40 });
    try {
      const timed = sandbox.run('x');
      await harness.waitFor(() => harness.frames.length === 1 && harness.frames[0].attached);
      await assert.rejects(() => timed, /timed out after 40 ms/);
      assert.equal(harness.frames[0].parentNode, null);
      assert.equal(harness.messageListeners.size, 0);
      const next = sandbox.run('y');
      await harness.waitFor(() => harness.frames.length === 2 && harness.frames[1].attached);
      const frame = harness.frames[1];
      bootFrame(harness, frame, input => `value:${input}`);
      assert.equal(await next, 'value:y');
    } finally {
      sandbox.dispose();
    }
  });
});

test('a detached sandbox frame is torn down and replaced on the next run', async () => {
  await withFakeBrowser(async harness => {
    const sandbox = createSandbox({ handler: input => `value:${input}`, timeoutMs: 500 });
    try {
      const first = sandbox.run('a');
      await harness.waitFor(() => harness.frames.length === 1 && harness.frames[0].attached);
      const oldFrame = harness.frames[0];
      bootFrame(harness, oldFrame, input => `value:${input}`);
      assert.equal(await first, 'value:a');
      harness.document.body.removeChild(oldFrame);
      assert.equal(oldFrame.contentWindow, null);
      await assert.rejects(() => sandbox.run('b'), /sandbox frame is unavailable/);
      assert.equal(harness.messageListeners.size, 0);
      const next = sandbox.run('c');
      await harness.waitFor(() => harness.frames.length === 2 && harness.frames[1].attached);
      const newFrame = harness.frames[1];
      bootFrame(harness, newFrame, input => `value:${input}`);
      assert.equal(await next, 'value:c');
    } finally {
      sandbox.dispose();
    }
  });
});

test('disposing a sandbox rejects pending runs', async () => {
  await withFakeBrowser(async harness => {
    const sandbox = createSandbox({ handler: input => input, timeoutMs: 500 });
    try {
      const pending = sandbox.run('a');
      await harness.waitFor(() => harness.frames.length === 1 && harness.frames[0].attached);
      const frame = harness.frames[0];
      frame.onPostMessage = message => {
        if (message.type === 'sandbox-init') {
          harness.emit(frame, { type: 'sandbox-worker-ready', channel: message.channel });
        }
      };
      harness.emit(frame, { type: 'sandbox-frame-ready', channel: channelFromFrame(frame) });
      await harness.flush();
      sandbox.dispose();
      await assert.rejects(() => pending, /Sandbox was disposed/);
      assert.equal(frame.parentNode, null);
      assert.equal(harness.messageListeners.size, 0);
    } finally {
      sandbox.dispose();
    }
  });
});
