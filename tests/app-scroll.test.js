import { textMessageFixture } from './support/message-fixtures.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { createScrollIntent } from '../public/scroll-intent.js';

function fakeMessagesElement(metrics) {
  const handlers = new Map();
  return {
    ...metrics,
    clientWidth: 500,
    addEventListener(name, handler) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(handler);
    },
    removeEventListener(name, handler) {
      const list = handlers.get(name);
      if (list) list.splice(list.indexOf(handler) >>> 0, 1);
    },
    getBoundingClientRect() {
      return { left: 0, right: 550, top: 0, bottom: 400 };
    },
    fire(name, event = {}) {
      for (const handler of handlers.get(name) || []) handler(event);
    }
  };
}

function fakeResizeObserver() {
  const observers = [];
  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.target = null;
      observers.push(this);
    }
    observe(target) {
      this.target = target;
    }
    disconnect() {
      this.target = null;
    }
  }
  return { FakeResizeObserver, observers };
}

function elementAt(scrollTop) {
  const element = fakeMessagesElement({ scrollTop, scrollHeight: 400, clientHeight: 100 });
  const intent = createScrollIntent();
  intent.attach(element);
  intent.classify(element);
  return { element, intent };
}

test('content growth keeps a following chat pinned to the bottom', async () => {
  const { FakeResizeObserver, observers } = fakeResizeObserver();
  const original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = FakeResizeObserver;
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    const messagesEl = fakeMessagesElement({ scrollTop: 200, scrollHeight: 300, clientHeight: 100 });
    app.$refs.messagesEl = messagesEl;
    app.$refs.messagesContentEl = {};
    app.followChatEnd = true;

    app.ensureMessagesObserver();
    assert.equal(observers.length, 1);
    assert.equal(observers[0].target, app.$refs.messagesContentEl);

    observers[0].callback();
    await harness.settle();
    assert.equal(messagesEl.scrollTop, 200);

    messagesEl.scrollHeight = 420;
    observers[0].callback();
    await harness.settle();
    assert.equal(messagesEl.scrollTop, 420);

    app.followChatEnd = false;
    messagesEl.scrollTop = 50;
    messagesEl.scrollHeight = 500;
    observers[0].callback();
    await harness.settle();
    assert.equal(messagesEl.scrollTop, 50);
  } finally {
    harness.app.resetChatState();
    await harness.dispose();
    globalThis.ResizeObserver = original;
  }
});

test('opening a chat reveals it already scrolled to the bottom', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/iris/chats/tavern', () => ({
    header: { chat_metadata: {} },
    revision: 'r1',
    messages: [textMessageFixture('Hello.', { speaker: { name: 'Iris' } })],
    imageMetadata: {},
    warnings: []
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
    app.characterCard = { id: 'iris', name: 'Iris', first_mes: '', alternate_greetings: [] };
    const messagesEl = fakeMessagesElement({ scrollTop: 0, scrollHeight: 1200, clientHeight: 400 });
    app.$refs.messagesEl = messagesEl;

    await app.openChat({ name: 'tavern' });
    await harness.settle();

    assert.equal(messagesEl.scrollTop, 1200);
    assert.equal(app.chatRevealPending, false);
    assert.equal(app.followChatEnd, true);
  } finally {
    harness.app.resetChatState();
    await harness.dispose();
  }
});

test('an unexplained upward jump with a stable height unpins a following chat', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    const messagesEl = fakeMessagesElement({ scrollTop: 300, scrollHeight: 400, clientHeight: 100 });
    app.$refs.messagesEl = messagesEl;
    app.followChatEnd = true;
    app.ensureScrollIntent();

    app.onMessagesScroll({ target: messagesEl });
    assert.equal(app.followChatEnd, true);

    messagesEl.scrollTop = 100;
    app.onMessagesScroll({ target: messagesEl });

    assert.equal(app.followChatEnd, false);
    assert.equal(messagesEl.scrollTop, 100);
  } finally {
    harness.app.resetChatState();
    await harness.dispose();
  }
});

test('a scroll during a content size change does not unpin a following chat', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    const messagesEl = fakeMessagesElement({ scrollTop: 300, scrollHeight: 400, clientHeight: 100 });
    app.$refs.messagesEl = messagesEl;
    app.followChatEnd = true;
    app.ensureScrollIntent();

    app.onMessagesScroll({ target: messagesEl });
    messagesEl.scrollHeight = 500;
    messagesEl.scrollTop = 100;
    app.onMessagesScroll({ target: messagesEl });

    assert.equal(app.followChatEnd, true);
    assert.equal(messagesEl.scrollTop, 500);
  } finally {
    harness.app.resetChatState();
    await harness.dispose();
  }
});

test('clear scroll-up input unpins the chat immediately', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    const messagesEl = fakeMessagesElement({ scrollTop: 300, scrollHeight: 400, clientHeight: 100 });
    app.$refs.messagesEl = messagesEl;
    app.followChatEnd = true;
    app.ensureScrollIntent();

    messagesEl.fire('wheel', { deltaY: -1 });

    assert.equal(app.followChatEnd, false);
  } finally {
    harness.app.resetChatState();
    await harness.dispose();
  }
});

test('wheel, touch, pointer, and key scroll-up input unpins the chat', () => {
  for (const prepare of [
    ({ element }) => element.fire('wheel', { deltaY: -1 }),
    ({ element }) => {
      element.fire('touchstart', { touches: [{ clientY: 100 }] });
      element.fire('touchmove', { touches: [{ clientY: 160 }] });
    },
    ({ element }) => element.fire('pointerdown', { button: 0, clientX: 530, clientY: 100 }),
    ({ element }) => {
      element.fire('pointerdown', { button: 0, clientX: 100, clientY: 100 });
      element.fire('pointermove', { buttons: 1, pointerType: 'mouse', clientX: 100, clientY: 40 });
    },
    ({ element }) => element.fire('keydown', { key: 'PageUp' })
  ]) {
    const context = elementAt(300);
    prepare(context);
    context.element.scrollTop = 100;
    assert.equal(context.intent.classify(context.element), 'unfollow');
    context.intent.detach();
  }
});

test('horizontal and programmatic scrolls are ignored', () => {
  const { element, intent } = elementAt(300);
  assert.equal(intent.classify(element), 'ignore');

  intent.noteProgrammatic(120);
  element.scrollTop = 120;
  assert.equal(intent.classify(element), 'programmatic');
  intent.detach();
});

test('wheel down does not count as scroll-up intent', () => {
  const { element, intent } = elementAt(300);
  element.fire('wheel', { deltaY: 1 });
  element.scrollHeight = 500;
  element.scrollTop = 100;
  assert.equal(intent.classify(element), 'ignore');
  intent.detach();
});

test('anchoring the last message at the bottom keeps following', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    const messagesEl = fakeMessagesElement({ scrollTop: 400, scrollHeight: 500, clientHeight: 100 });
    const anchors = [];
    app.$refs.messagesEl = messagesEl;
    app.$refs.messageList = { setAnchor: index => anchors.push(index) };
    app.messages = [textMessageFixture('one', {}), textMessageFixture('two', {})];
    app.followChatEnd = true;

    app.anchorMessage(1);
    assert.equal(app.followChatEnd, true);
    assert.deepEqual(anchors, [null]);

    app.anchorMessage(0);
    assert.equal(app.followChatEnd, false);
    assert.deepEqual(anchors, [null, 0]);

    app.anchorMessage(null);
    assert.deepEqual(anchors, [null, 0, null]);
  } finally {
    harness.app.resetChatState();
    await harness.dispose();
  }
});

test('scrolling far from the bottom reveals a button that returns and follows', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    const messagesEl = fakeMessagesElement({ scrollTop: 400, scrollHeight: 500, clientHeight: 100 });
    app.$refs.messagesEl = messagesEl;
    app.selectedChat = { name: 'test' };
    app.ensureScrollIntent();
    app.onMessagesScroll({ target: messagesEl });
    assert.equal(app.showScrollToBottom, false);

    messagesEl.fire('wheel', { deltaY: -1 });
    messagesEl.scrollTop = 100;
    app.onMessagesScroll({ target: messagesEl });

    assert.equal(app.followChatEnd, false);
    assert.equal(app.showScrollToBottom, true);

    app.scrollToBottomFromButton();
    assert.equal(app.followChatEnd, true);
    assert.equal(app.showScrollToBottom, false);
    await harness.nextTick();
    assert.equal(messagesEl.scrollTop, 500);
  } finally {
    harness.app.resetChatState();
    await harness.dispose();
  }
});
