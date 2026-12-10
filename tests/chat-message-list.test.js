import { test } from 'node:test';
import assert from 'node:assert/strict';

const ChatMessageList = (await import('../public/components/chat-message-list.js')).default;
const { estimateMessageHeight } = await import('../public/virtual-window.js');

function messagesOf(count) {
  return Array.from({ length: count }, (_, index) => ({ mes: `message ${index}` }));
}

function modelOf(messages, height) {
  const offsets = [0];
  for (let index = 0; index < messages.length; index += 1) offsets.push(offsets[index] + height);
  return {
    items: messages,
    heights: messages.map(() => height),
    baseHeights: messages.map(() => height),
    measured: messages.map(() => true),
    offsets,
    total: offsets[messages.length] || 0,
    factor: 1
  };
}

function createList({ messages = [], scroller = { clientWidth: 700, clientHeight: 400, scrollTop: 0 }, height = 100 } = {}) {
  const list = {
    messages,
    virtual: messages.length >= 120,
    range: { start: 0, end: 0 },
    topSpacer: 0,
    bottomSpacer: 0,
    scroller,
    elementByIndex: new Map(),
    indexByElement: new Map(),
    measureQueue: new Map(),
    disposed: false,
    editAnchorIndex: null,
    layoutChangePending: false,
    revealing: false,
    pendingTicks: []
  };
  for (const [name, method] of Object.entries(ChatMessageList.methods)) {
    list[name] = method.bind(list);
  }
  list.model = modelOf(messages, height);
  list.$nextTick = callback => list.pendingTicks.push(callback);
  list.flushTicks = () => {
    while (list.pendingTicks.length > 0) {
      const ticks = list.pendingTicks;
      list.pendingTicks = [];
      for (const tick of ticks) tick();
    }
  };
  return list;
}

test('a hidden scroller does not reset measured heights or the window', () => {
  const list = createList({ messages: messagesOf(200), scroller: { clientWidth: 0, clientHeight: 0, scrollTop: 0 } });
  list.lastScrollerWidth = 700;
  list.lastScrollerHeight = 400;
  let layouts = 0;
  let windows = 0;
  list.onLayoutChanged = () => { layouts += 1; };
  list.updateWindow = () => { windows += 1; };

  list.onScrollerResize();
  assert.equal(layouts, 0);
  assert.equal(windows, 0);

  list.scroller.clientWidth = 700;
  list.scroller.clientHeight = 400;
  list.onScrollerResize();
  assert.equal(layouts, 0);
  assert.equal(windows, 0);

  list.scroller.clientWidth = 640;
  list.onScrollerResize();
  assert.equal(layouts, 1);
});

test('a layout change while hidden waits for the scroller to be visible', () => {
  const messages = messagesOf(200);
  const list = createList({ messages, scroller: { clientWidth: 0, clientHeight: 0, scrollTop: 0 } });
  list.lastScrollerWidth = 700;
  list.lastScrollerHeight = 400;
  let windows = 0;
  list.updateWindow = () => { windows += 1; };
  list.measureMountedItems = () => {};

  list.onLayoutChanged();
  assert.equal(list.layoutChangePending, true);
  assert.equal(windows, 0);
  assert.equal(list.model.heights[0], 100);

  list.scroller.clientWidth = 700;
  list.scroller.clientHeight = 400;
  list.captureAnchor = () => null;
  list.setWindowForOffset = () => { windows += 1; };
  list.onScrollerResize();
  list.flushTicks();

  assert.equal(list.layoutChangePending, false);
  assert.equal(windows, 1);
  assert.equal(list.model.heights[0], estimateMessageHeight(messages[0]));
});

test('a width change keeps the visible message anchored', () => {
  const messages = messagesOf(200);
  const list = createList({ messages, scroller: { clientWidth: 700, clientHeight: 400, scrollTop: 1234 } });
  list.shouldPinBottom = () => false;
  list.captureAnchor = () => ({ index: 30, top: -40 });
  list.measureMountedItems = () => {};
  let windowCall = null;
  list.setWindowForOffset = (scrollTop, keepIndex) => { windowCall = { scrollTop, keepIndex }; };
  let restored = null;
  list.restoreAnchor = anchor => { restored = anchor; };

  list.onLayoutChanged();
  list.flushTicks();

  assert.equal(windowCall.keepIndex, 30);
  assert.equal(windowCall.scrollTop, Math.max(0, list.model.offsets[30] + 40));
  assert.notEqual(windowCall.scrollTop, 1234);
  assert.deepEqual(restored, { index: 30, top: -40 });
});

test('a layout change while following pins the bottom instead of anchoring', () => {
  const list = createList({ messages: messagesOf(200) });
  list.shouldPinBottom = () => true;
  list.captureAnchor = () => { throw new Error('must not capture an anchor while following'); };
  let windowStartAtEnd = null;
  list.updateWindow = startAtEnd => { windowStartAtEnd = startAtEnd; };
  let pinned = 0;
  list.pinBottom = () => { pinned += 1; };
  list.measureMountedItems = () => {};

  list.onLayoutChanged();
  list.flushTicks();

  assert.equal(windowStartAtEnd, true);
  assert.equal(pinned, 1);
});

test('a changed mounted message is measured again even when its size did not change', () => {
  const messages = messagesOf(120);
  const list = createList({ messages });
  list.elementByIndex.set(4, {});
  let measures = 0;
  list.measureMountedItems = () => { measures += 1; };

  list.messages = messages.map((message, index) => (index === 4 ? { mes: 'edited' } : message));
  list.syncModel(false);
  assert.equal(measures, 0);
  list.flushTicks();
  assert.equal(measures, 1);

  list.messages = list.messages.map((message, index) => (index === 50 ? { mes: 'off window' } : message));
  list.syncModel(false);
  list.flushTicks();
  assert.equal(measures, 1);
});

test('syncModel measures changed items after crossing the virtualization threshold', () => {
  const messages = messagesOf(120);
  const list = createList({ messages });
  list.virtual = false;
  list.elementByIndex.set(3, {});
  let measures = 0;
  list.measureMountedItems = () => { measures += 1; };
  list.observeMountedItems = () => {};

  list.messages = messages.map((message, index) => (index === 3 ? { mes: 'edited' } : message));
  list.syncModel(false);
  list.flushTicks();

  assert.equal(list.virtual, true);
  assert.equal(measures, 1);
});

test('updateWindow mounts through the shared offset helper', () => {
  const messages = messagesOf(120);
  const list = createList({ messages, scroller: { clientWidth: 700, clientHeight: 500, scrollTop: 900 } });
  const calls = [];
  list.setWindowForOffset = scrollTop => calls.push(scrollTop);

  list.updateWindow(false);
  list.updateWindow(true);

  assert.deepEqual(calls, [900, list.model.total - 500]);
});

test('setWindowForOffset only schedules a fallback measure when the range changes', () => {
  const messages = messagesOf(200);
  const list = createList({ messages });
  list.messages = messages;
  let fallbacks = 0;
  list.scheduleFallbackMeasure = () => { fallbacks += 1; };

  list.setWindowForOffset(100);
  assert.equal(fallbacks, 1);
  assert.ok(list.range.end > list.range.start);

  list.setWindowForOffset(100);
  assert.equal(fallbacks, 1);
});
