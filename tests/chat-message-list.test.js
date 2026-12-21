import { textMessageFixture } from './support/message-fixtures.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const ChatMessageList = (await import('../public/components/chat-message-list.js')).default;
const { estimateMessageHeight } = await import('../public/virtual-window.js');

const MIN_MOUNTED_MESSAGES = 120;
const visibleMessages = ChatMessageList.computed.visibleMessages;

function messagesOf(count) {
  return Array.from({ length: count }, (_, index) => (textMessageFixture(`message ${index}`, {})));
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

function createList({ messages = [], scroller = { clientWidth: 700, clientHeight: 400, scrollTop: 0 }, height = 100, minMountedMessages = MIN_MOUNTED_MESSAGES } = {}) {
  const list = {
    messages,
    range: { start: 0, end: 0 },
    topSpacer: 0,
    bottomSpacer: 0,
    follow: false,
    minMountedMessages,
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

  list.messages = messages.map((message, index) => (index === 4 ? textMessageFixture('edited', {}) : message));
  list.syncModel(false);
  assert.equal(measures, 0);
  list.flushTicks();
  assert.equal(measures, 1);

  list.messages = list.messages.map((message, index) => (index === 50 ? textMessageFixture('off window', {}) : message));
  list.syncModel(false);
  list.flushTicks();
  assert.equal(measures, 1);
});

test('a changed mounted message is measured again in a short chat', () => {
  const messages = messagesOf(40);
  const list = createList({ messages });
  list.elementByIndex.set(3, {});
  let measures = 0;
  list.measureMountedItems = () => { measures += 1; };

  list.messages = messages.map((message, index) => (index === 3 ? textMessageFixture('edited', {}) : message));
  list.syncModel(false);
  list.flushTicks();

  assert.equal(measures, 1);
});

test('a measurement below the viewport does not capture or correct the anchor', () => {
  const messages = messagesOf(200);
  const list = createList({ messages, scroller: { clientWidth: 700, clientHeight: 400, scrollTop: 500 } });
  let captures = 0;
  let restores = 0;
  let windows = 0;
  list.captureAnchor = () => { captures += 1; return null; };
  list.restoreAnchor = () => { restores += 1; };
  list.setWindowForOffset = () => { windows += 1; };
  list.measureQueue.set(6, 140);

  list.applyMeasurements();
  list.flushTicks();

  assert.equal(captures, 0);
  assert.equal(restores, 0);
  assert.equal(windows, 1);
  assert.equal(list.scroller.scrollTop, 500);
  assert.equal(list.model.heights[6], 140);
  assert.equal(list.model.measured[6], true);
});

test('a measurement above the viewport corrects from offsets without a layout read', () => {
  const messages = messagesOf(200);
  const list = createList({ messages, scroller: { clientWidth: 700, clientHeight: 400, scrollTop: 500 } });
  let captures = 0;
  let restored = 0;
  let windowCall = null;
  list.captureAnchor = () => { captures += 1; return null; };
  list.restoreAnchor = () => { restored += 1; };
  list.setWindowForOffset = (scrollTop, keepIndex) => { windowCall = { scrollTop, keepIndex }; };
  list.measureQueue.set(2, 140);

  list.applyMeasurements();
  list.flushTicks();

  assert.equal(captures, 0);
  assert.equal(restored, 0);
  assert.equal(windowCall.keepIndex, 5);
  assert.equal(windowCall.scrollTop, 540);
  assert.equal(list.scroller.scrollTop, 540);
});

test('an unmeasured message above the viewport falls back to the DOM anchor', () => {
  const messages = messagesOf(200);
  const list = createList({ messages, scroller: { clientWidth: 700, clientHeight: 400, scrollTop: 500 } });
  const element = { getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
  list.elementByIndex.set(3, element);
  list.model.measured[3] = false;
  let captures = 0;
  let restored = null;
  let windowCall = null;
  list.captureAnchor = () => { captures += 1; return { index: 5, top: -20 }; };
  list.restoreAnchor = anchor => { restored = anchor; };
  list.setWindowForOffset = (scrollTop, keepIndex) => { windowCall = { scrollTop, keepIndex }; };
  list.measureQueue.set(2, 140);

  list.applyMeasurements();
  list.flushTicks();

  assert.equal(captures, 1);
  assert.deepEqual(restored, { index: 5, top: -20 });
  assert.equal(windowCall.keepIndex, 5);
  assert.equal(windowCall.scrollTop, Math.max(0, list.model.offsets[5] + 20));
});

test('pinning skips the anchor capture and pins the bottom', () => {
  const messages = messagesOf(200);
  const list = createList({ messages });
  list.shouldPinBottom = () => true;
  let captures = 0;
  let pinned = 0;
  list.captureAnchor = () => { captures += 1; return null; };
  list.pinBottom = () => { pinned += 1; };
  list.setWindowForOffset = () => {};
  list.measureQueue.set(3, 140);

  list.applyMeasurements();
  list.flushTicks();

  assert.equal(captures, 0);
  assert.equal(pinned, 1);
});

test('unchanged measurements do no work', () => {
  const list = createList({ messages: messagesOf(200) });
  let captures = 0;
  let windows = 0;
  list.captureAnchor = () => { captures += 1; return null; };
  list.setWindowForOffset = () => { windows += 1; };
  list.measureQueue.set(4, 100);

  list.applyMeasurements();

  assert.equal(captures, 0);
  assert.equal(windows, 0);
});

test('the viewport height uses the cached scroller size', () => {
  const list = createList({ messages: messagesOf(10), scroller: { clientWidth: 700, clientHeight: 400, scrollTop: 0 } });
  assert.equal(list.viewportHeight(), 400);

  list.lastScrollerHeight = 600;
  assert.equal(list.viewportHeight(), 600);
});

test('a short chat mounts every message with zero spacers', () => {
  const messages = messagesOf(60);
  const list = createList({ messages });

  list.updateWindow(true);

  assert.deepEqual(list.range, { start: 0, end: 60 });
  assert.equal(visibleMessages.call(list).length, 60);
  assert.equal(list.topSpacer, 0);
  assert.equal(list.bottomSpacer, 0);
});

test('a short chat still measures its mounted messages', () => {
  const list = createList({ messages: messagesOf(40) });
  const element = { getBoundingClientRect: () => ({ height: 180 }) };
  list.elementByIndex.set(3, element);
  list.indexByElement.set(element, 3);
  let scheduled = 0;
  list.scheduleMeasure = () => { scheduled += 1; };

  list.measureMountedItems();

  assert.equal(list.measureQueue.get(3), 180);
  assert.equal(scheduled, 1);
  list.measureQueue.clear();
});

test('a long chat mounts at least the message floor', () => {
  const messages = messagesOf(400);
  const list = createList({ messages });

  list.updateWindow(true);

  const mounted = list.range.end - list.range.start;
  assert.ok(mounted >= MIN_MOUNTED_MESSAGES, `mounted ${mounted}`);
  assert.ok(mounted < messages.length);
  assert.ok(list.topSpacer > 0);
  assert.equal(list.bottomSpacer, 0);
  assert.equal(list.range.end, messages.length);
});

test('crossing the message floor keeps one rendering path', () => {
  const list = createList({ messages: messagesOf(119) });
  assert.equal('virtual' in ChatMessageList.data.call({}), false);

  list.updateWindow(true);
  assert.deepEqual(list.range, { start: 0, end: 119 });
  assert.equal(visibleMessages.call(list).length, 119);

  list.messages = messagesOf(120);
  list.onMessagesChanged();
  assert.deepEqual(list.range, { start: 0, end: 120 });
  assert.equal(visibleMessages.call(list).length, 120);
  assert.equal(list.topSpacer, 0);
  assert.equal(list.bottomSpacer, 0);

  list.messages = messagesOf(121);
  list.onMessagesChanged();
  assert.equal(list.range.start, 0);
  assert.equal(list.range.end - list.range.start, MIN_MOUNTED_MESSAGES);
  assert.equal(visibleMessages.call(list).length, MIN_MOUNTED_MESSAGES);
});

test('the mounted message floor follows the configured value', () => {
  const messages = messagesOf(400);
  const list = createList({ messages, minMountedMessages: 40 });

  list.updateWindow(true);
  assert.equal(list.range.end - list.range.start, 40);
  assert.equal(list.range.end, messages.length);

  list.minMountedMessages = 300;
  list.updateWindow(true);
  assert.equal(list.range.end - list.range.start, 300);
  assert.equal(list.range.end, messages.length);

  list.minMountedMessages = 5;
  list.scroller.scrollTop = 0;
  list.updateWindow(false);
  const mounted = list.range.end - list.range.start;
  assert.ok(mounted >= 5);
  assert.ok(mounted < MIN_MOUNTED_MESSAGES);
});

test('a floor on very tall messages is capped to keep the window bounded', () => {
  const messages = messagesOf(400);
  const list = createList({ messages, height: 1000 });

  list.updateWindow(true);

  const mounted = list.range.end - list.range.start;
  assert.ok(mounted < MIN_MOUNTED_MESSAGES, `mounted ${mounted}`);
  assert.ok(mounted >= 20, `mounted ${mounted}`);
  assert.equal(list.range.end, messages.length);
  assert.ok(list.topSpacer > 0);
  assert.equal(list.bottomSpacer, 0);
});

test('a short chat of tall messages still mounts every message', () => {
  const messages = messagesOf(60);
  const list = createList({ messages, height: 1000 });

  list.updateWindow(true);

  assert.deepEqual(list.range, { start: 0, end: 60 });
  assert.equal(list.topSpacer, 0);
  assert.equal(list.bottomSpacer, 0);
});

test('a floor change while the scroller is hidden waits for it to become visible', () => {
  const list = createList({ messages: messagesOf(400), scroller: { clientWidth: 0, clientHeight: 0, scrollTop: 0 } });
  list.lastScrollerWidth = 700;
  list.lastScrollerHeight = 400;
  list.windowChangePending = false;
  let windows = 0;
  list.updateWindow = () => { windows += 1; };

  ChatMessageList.watch.minMountedMessages.call(list);
  assert.equal(list.windowChangePending, true);
  assert.equal(windows, 0);

  list.scroller.clientWidth = 700;
  list.scroller.clientHeight = 400;
  list.onScrollerResize();
  assert.equal(list.windowChangePending, false);
  assert.equal(windows, 1);
});

test('a floor change while visible recomputes the window immediately', () => {
  const list = createList({ messages: messagesOf(400) });
  list.windowChangePending = false;
  let windows = 0;
  list.updateWindow = () => { windows += 1; };

  ChatMessageList.watch.minMountedMessages.call(list);

  assert.equal(list.windowChangePending, false);
  assert.equal(windows, 1);
});

test('scrolling slides the window by single messages and keeps the floor', () => {
  const messages = messagesOf(400);
  const list = createList({ messages });
  let previous = null;

  for (let scrollTop = 0; scrollTop <= list.model.total; scrollTop += 100) {
    list.setWindowForOffset(scrollTop);
    const mounted = list.range.end - list.range.start;
    assert.ok(mounted >= MIN_MOUNTED_MESSAGES, `mounted ${mounted} at ${scrollTop}`);
    if (previous) {
      assert.ok(list.range.start - previous.start <= 1, `start jumped at ${scrollTop}`);
      assert.ok(list.range.end - previous.end <= 1, `end jumped at ${scrollTop}`);
      assert.ok(list.range.start >= previous.start);
      assert.ok(list.range.end >= previous.end);
    }
    previous = { ...list.range };
  }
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

function overlapGutter(avatarTop, metaBottom = null) {
  const dataset = {};
  return {
    dataset,
    hasAttribute(name) {
      return name === 'data-avatar-glass' && 'avatarGlass' in dataset;
    },
    removeAttribute(name) {
      if (name === 'data-avatar-glass') delete dataset.avatarGlass;
    },
    querySelector(selector) {
      if (selector === '.avatar') {
        return { getBoundingClientRect: () => ({ top: avatarTop, height: 46 }) };
      }
      if (selector === '.message-gutter-meta' && metaBottom !== null) {
        return { getBoundingClientRect: () => ({ bottom: metaBottom, height: 24 }) };
      }
      return null;
    }
  };
}

test('avatar glass is marked only when the previous meta overlaps the avatar', () => {
  const first = overlapGutter(0, 120);
  const second = overlapGutter(110, 260);
  const stale = overlapGutter(400, 500);
  stale.dataset.avatarGlass = 'true';
  const third = overlapGutter(470, 600);
  const gutters = [first, second, stale, third];
  const root = {
    querySelectorAll(selector) {
      return selector === '.message-gutter' ? gutters : [];
    }
  };
  const list = createList({ messages: [] });
  list.scroller = root;

  list.updateAvatarOverlaps();

  assert.equal('avatarGlass' in first.dataset, false);
  assert.equal(second.dataset.avatarGlass, 'true');
  assert.equal('avatarGlass' in stale.dataset, false);
  assert.equal(third.dataset.avatarGlass, 'true');
});
