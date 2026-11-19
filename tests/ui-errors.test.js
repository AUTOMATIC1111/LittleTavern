import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installUiErrorHandlers } from '../public/ui-errors.js';

function fakeTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(name, handler) {
      listeners.set(name, handler);
    },
    removeEventListener(name, handler) {
      if (listeners.get(name) === handler) listeners.delete(name);
    }
  };
}

test('reports Vue errors through the notifier', () => {
  const app = { config: {} };
  const notifications = [];
  const logs = [];
  const target = fakeTarget();
  const dispose = installUiErrorHandlers({
    app,
    notify: message => notifications.push(message),
    target,
    logger: { error: (...args) => logs.push(args) }
  });

  app.config.errorHandler(new Error('render failed'), null, 'render');
  assert.deepEqual(notifications, ['UI error: render failed']);
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], 'UI error');
  assert.equal(logs[0][1], 'render');

  dispose();
  assert.equal(app.config.errorHandler, undefined);
  assert.equal(target.listeners.size, 0);
});

test('reports window errors and unhandled rejections', () => {
  const notifications = [];
  const target = fakeTarget();
  const dispose = installUiErrorHandlers({
    notify: message => notifications.push(message),
    target,
    logger: { error: () => {} }
  });

  target.listeners.get('error')({ error: new Error('window broke') });
  target.listeners.get('unhandledrejection')({ reason: new Error('promise broke') });
  target.listeners.get('error')({ message: 'plain message' });
  assert.deepEqual(notifications, [
    'UI error: window broke',
    'Unhandled error: promise broke',
    'UI error: plain message'
  ]);

  dispose();
  assert.equal(target.listeners.size, 0);
});

test('survives a failing notifier', () => {
  const app = { config: {} };
  const logs = [];
  const dispose = installUiErrorHandlers({
    app,
    notify: () => {
      throw new Error('notify failed');
    },
    target: fakeTarget(),
    logger: { error: (...args) => logs.push(args) }
  });

  app.config.errorHandler(new Error('boom'), null, 'render');
  assert.equal(logs.length, 2);
  assert.equal(logs[0][0], 'UI error');
  assert.equal(logs[1][0], 'Failed to report UI error');
  dispose();
});
