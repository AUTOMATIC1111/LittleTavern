import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createSandboxWorkerSource } from '../../../public/sandbox.js';
import { jsHandler, setup } from '../client.js';

function startWorker(handler) {
  const channel = 'js-test';
  const source = createSandboxWorkerSource({ channel, handler, prelude: '' });
  const messages = [];
  let listener = null;
  const context = {
    addEventListener(type, callback) {
      if (type === 'message') listener = callback;
    },
    postMessage(message) {
      messages.push(message);
    },
    close() {},
    console,
    setTimeout,
    clearTimeout
  };
  vm.runInNewContext(source, context, { filename: 'sandbox-worker.js' });
  return {
    ready: messages.find(message => message?.type === 'sandbox-worker-ready'),
    send(id, input) {
      listener({ data: { type: 'sandbox-run', channel, id, input } });
    },
    async result(id, timeoutMs = 2000) {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        const found = messages.find(message => message?.type === 'sandbox-result' && message.id === id);
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw new Error('worker test timed out');
    }
  };
}

test('js handler is self-contained after worker serialization', async () => {
  const worker = startWorker(jsHandler);
  assert.ok(worker.ready);
  worker.send('success', { code: 'console.log(2); return 1 + 2;' });
  const success = await worker.result('success');
  assert.equal(success.ok, true);
  assert.equal(success.value, 'Console:\n2\n\nResult:\n3');

  worker.send('failure', { code: "console.log('x'); throw new Error('boom');" });
  const failure = await worker.result('failure');
  assert.equal(failure.ok, false);
  assert.match(failure.error.message, /Console:\nx\n\nError:\nError: boom/);
});

test('registers the JavaScript sandbox tool', () => {
  let tool = null;
  setup({
    tools: {
      register(value) {
        tool = value;
        return () => {};
      }
    }
  });
  assert.equal(tool.id, 'js');
  assert.equal(tool.name, 'js');
  assert.equal(tool.hidden, true);
  assert.match(tool.description, /worker/);
  assert.match(tool.description, /5 seconds/);
});
