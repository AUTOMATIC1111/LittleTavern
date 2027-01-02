import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTutorialCalloutGeometry,
  calloutAimAngle,
  calloutMarkup,
  calloutPathData,
  connectorPathData,
  connectorStubGeometry,
  handDrawnRingPath,
  parseTutorialLineArguments,
  parseTutorialLineSpec,
  selectorFallbacks,
  selectorRelaxations,
  tutorialCalloutFromPart,
  tutorialSidebarAnchorSide
} from '../line.js';
import { activeCalloutIndex, findTarget, setup, visibleRect } from '../client.js';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtensions } from '../../../tests/support/extension-harness.js';
import { prepareChat } from '../../../tests/support/chat-fixture.js';
import { createCanonicalGreetingMessage } from '../../../public/greetings.js';
import { createCanonicalUserMessage } from '../../../public/chat-messages.js';
import { messageDisplayText, messageToolParts } from '../../../public/message-view.js';

test('parses target and label around the arrow separator', () => {
  assert.deepEqual(parseTutorialLineSpec('.swipe-nav > .swipe-next -> the right arrow'), {
    target: '.swipe-nav > .swipe-next',
    label: 'the right arrow'
  });
  assert.deepEqual(parseTutorialLineSpec('  .composer  ->  type here  '), {
    target: '.composer',
    label: 'type here'
  });
  assert.deepEqual(parseTutorialLineSpec('.composer => type here'), {
    target: '',
    label: '.composer => type here'
  });
  assert.deepEqual(parseTutorialLineSpec('.composer ->'), {
    target: '.composer',
    label: '.composer'
  });
  assert.deepEqual(parseTutorialLineSpec('just a label'), {
    target: '',
    label: 'just a label'
  });
  assert.deepEqual(parseTutorialLineSpec(''), { target: '', label: '' });
  assert.deepEqual(parseTutorialLineArguments({ spec: '#send -> the send button' }), {
    target: '#send',
    label: 'the send button'
  });
  assert.deepEqual(parseTutorialLineArguments({ target: '.chat', label: 'the chat' }), {
    target: '.chat',
    label: 'the chat'
  });
});

test('splits comma selectors into ordered fallbacks', () => {
  assert.deepEqual(selectorFallbacks('.character-list, .icon-characters'), ['.character-list', '.icon-characters']);
  assert.deepEqual(selectorFallbacks(':is(.a, .b), .c[title="x,y"]'), [':is(.a, .b)', '.c[title="x,y"]']);
  assert.deepEqual(selectorFallbacks(''), []);
});

test('relaxes selector chains by dropping trailing entries', () => {
  assert.deepEqual(
    selectorRelaxations('.tab-cfg .settings-toggle-buttons-hide-message-buttons .settings-option-title'),
    [
      '.tab-cfg .settings-toggle-buttons-hide-message-buttons .settings-option-title',
      '.tab-cfg .settings-toggle-buttons-hide-message-buttons',
      '.tab-cfg'
    ]
  );
  assert.deepEqual(
    selectorRelaxations('.a > .b + .c ~ .d'),
    ['.a > .b + .c ~ .d', '.a > .b + .c', '.a > .b', '.a']
  );
  assert.deepEqual(
    selectorRelaxations('.a .x, .b .y'),
    ['.a .x', '.b .y', '.a', '.b']
  );
  assert.deepEqual(
    selectorRelaxations('[data-title="a b"] :is(.x .y) .leaf'),
    ['[data-title="a b"] :is(.x .y) .leaf', '[data-title="a b"] :is(.x .y)', '[data-title="a b"]']
  );
  assert.deepEqual(selectorRelaxations('.character-list, .tab-chars'), ['.character-list', '.tab-chars']);
  assert.deepEqual(selectorRelaxations(''), []);
});

test('parses sidebar anchor side from the card extension field', () => {
  assert.equal(tutorialSidebarAnchorSide({ extensions: { little_tavern: { sidebar_anchor: 'right' } } }), 'right');
  assert.equal(tutorialSidebarAnchorSide({ extensions: { little_tavern: { sidebar_anchor: 'left' } } }), 'left');
  assert.equal(tutorialSidebarAnchorSide({ extensions: { little_tavern: { sidebar_anchor: ' LEFT ' } } }), 'left');
  assert.equal(tutorialSidebarAnchorSide({ extensions: { little_tavern: { sidebar_anchor: 'top' } } }), '');
  assert.equal(tutorialSidebarAnchorSide({ extensions: { little_tavern: {} } }), '');
  assert.equal(tutorialSidebarAnchorSide({ extensions: {} }), '');
  assert.equal(tutorialSidebarAnchorSide({}), '');
  assert.equal(tutorialSidebarAnchorSide(null), '');
});

test('builds underline geometry without a target', () => {
  const geometry = buildTutorialCalloutGeometry({
    labelRects: [{ left: 20, top: 30, right: 120, bottom: 50 }],
    targetRect: null
  });
  assert.deepEqual(geometry.underlines, [{ x1: 20, y1: 51, x2: 120, y2: 51 }]);
  assert.equal(geometry.connector, null);
  assert.equal(geometry.ring, null);
});

test('builds an underline, connector, and target ring', () => {
  const geometry = buildTutorialCalloutGeometry({
    labelRects: [{ left: 200, top: 100, right: 300, bottom: 120 }],
    targetRect: { left: 50, top: 90, right: 90, bottom: 130 }
  });
  assert.equal(geometry.underlines.length, 1);
  assert.equal(geometry.connector.start.x, 200);
  assert.equal(geometry.connector.start.y, 121);
  assert.equal(geometry.ring.cx, 70);
  assert.equal(geometry.ring.cy, 110);
  assert.equal(geometry.ring.rx, 36);
  assert.equal(geometry.ring.ry, 36);
  assert.ok(geometry.connector.end.x > 114 && geometry.connector.end.x < 116);
  assert.ok(geometry.connector.end.y > 135 && geometry.connector.end.y < 137);
  assert.deepEqual(geometry.arrow.tip, geometry.connector.end);
  assert.ok(geometry.arrow.left.x > geometry.arrow.tip.x);
  assert.ok(geometry.arrow.right.x > geometry.arrow.tip.x);
  assert.notEqual(geometry.arrow.left.y, geometry.arrow.right.y);
  const tangentX = geometry.connector.end.x - geometry.connector.control2.x;
  const tangentY = geometry.connector.end.y - geometry.connector.control2.y;
  const tangentLength = Math.hypot(tangentX, tangentY);
  assert.ok(Math.abs(tangentY / tangentLength) >= 0.5 - 1e-9);
  assert.equal(geometry.connector.control1.y, geometry.connector.start.y);
  assert.ok(geometry.connector.control1.x < geometry.connector.start.x);
});

test('aim angle clamps horizontal directions away from the horizontal band', () => {
  const degrees = radians => radians * 180 / Math.PI;
  assert.ok(Math.abs(degrees(calloutAimAngle(100, 0, 1)) + 30) < 1e-9);
  assert.ok(Math.abs(degrees(calloutAimAngle(100, 0, 2)) - 30) < 1e-9);
  assert.ok(Math.abs(degrees(calloutAimAngle(-100, 0, 1)) + 150) < 1e-9);
  assert.ok(Math.abs(degrees(calloutAimAngle(-100, 0, 2)) - 150) < 1e-9);
  assert.ok(Math.abs(degrees(calloutAimAngle(100, -10, 1)) + 30) < 1e-9);
  assert.ok(Math.abs(degrees(calloutAimAngle(100, 80, 1)) - Math.atan2(80, 100) * 180 / Math.PI) < 1e-9);
});

test('starts at the nearer underline endpoint and departs outward', () => {
  const geometry = buildTutorialCalloutGeometry({
    labelRects: [{ left: 33, top: 200, right: 128, bottom: 220 }],
    targetRect: { left: 80, top: 20, right: 108, bottom: 48 },
    seed: 1
  });
  assert.equal(geometry.connector.start.x, 128);
  assert.ok(geometry.connector.control1.x > geometry.connector.start.x);
  assert.equal(geometry.connector.control1.y, geometry.connector.start.y);
});

test('lands along the aim ray for wide targets', () => {
  const geometry = buildTutorialCalloutGeometry({
    labelRects: [{ left: 40, top: 300, right: 180, bottom: 320 }],
    targetRect: { left: 200, top: 20, right: 600, bottom: 120 },
    seed: 1
  });
  const tangentX = geometry.connector.end.x - geometry.connector.control2.x;
  const tangentY = geometry.connector.end.y - geometry.connector.control2.y;
  const radialX = geometry.connector.end.x - geometry.ring.cx;
  const radialY = geometry.connector.end.y - geometry.ring.cy;
  assert.ok(Math.abs(tangentX * radialY - tangentY * radialX) < 1e-6);
  assert.ok(tangentX * radialX + tangentY * radialY < 0);
});

test('sorts wrapped label lines and starts from the nearest line', () => {
  const geometry = buildTutorialCalloutGeometry({
    labelRects: [
      { left: 20, top: 80, right: 90, bottom: 100 },
      { left: 20, top: 40, right: 120, bottom: 60 }
    ],
    targetRect: { left: 190, top: 85, right: 220, bottom: 115 }
  });
  assert.deepEqual(geometry.underlines.map(line => line.y1), [61, 101]);
  assert.equal(geometry.connector.start.x, 90);
  assert.equal(geometry.connector.start.y, 101);
});

test('ignores zero-size label rects', () => {
  assert.equal(buildTutorialCalloutGeometry({
    labelRects: [{ left: 10, top: 10, right: 10, bottom: 10 }],
    targetRect: null
  }), null);
});

test('keeps short connectors ahead of the label and drops overlap connectors', () => {
  const short = buildTutorialCalloutGeometry({
    labelRects: [{ left: 20, top: 100, right: 120, bottom: 120 }],
    targetRect: { left: 130, top: 130, right: 170, bottom: 170 },
    seed: 1
  });
  assert.ok(short.connector);
  const aimX = short.ring.cx - short.connector.start.x;
  const aimY = short.ring.cy - short.connector.start.y;
  const forward = (short.connector.end.x - short.connector.start.x) * aimX
    + (short.connector.end.y - short.connector.start.y) * aimY;
  assert.ok(forward > 0);
  assert.ok(Math.hypot(short.connector.end.x - short.connector.start.x, short.connector.end.y - short.connector.start.y) <= 1.0001);

  const overlap = buildTutorialCalloutGeometry({
    labelRects: [{ left: 100, top: 100, right: 200, bottom: 120 }],
    targetRect: { left: 110, top: 110, right: 150, bottom: 150 },
    seed: 1
  });
  assert.equal(overlap.connector, null);
  assert.equal(overlap.arrow, null);
  assert.ok(overlap.ring);
});

test('renders faded connector, arrow, and irregular ring markup', () => {
  const geometry = buildTutorialCalloutGeometry({
    labelRects: [{ left: 20, top: 30, right: 120, bottom: 50 }],
    targetRect: { left: 200, top: 20, right: 220, bottom: 40 }
  });
  const path = calloutPathData(geometry);
  assert.match(path, /^M 20 51 L 120 51 M 120 51 C /);
  assert.match(connectorPathData(geometry), /^M 120 51 C /);
  const markup = calloutMarkup(geometry, { id: 'line-one', seed: 7 });
  assert.match(markup, /<linearGradient id="line-one" gradientUnits="userSpaceOnUse"/);
  assert.match(markup, /offset="0%" class="tutorial-wisp-stop" stop-opacity="1"/);
  assert.match(markup, /offset="5%" class="tutorial-wisp-stop" stop-opacity="1"/);
  assert.match(markup, /offset="30%" class="tutorial-wisp-stop" stop-opacity="0.22"/);
  assert.match(markup, /offset="70%" class="tutorial-wisp-stop" stop-opacity="0.22"/);
  assert.match(markup, /offset="95%" class="tutorial-wisp-stop" stop-opacity="1"/);
  assert.match(markup, /offset="100%" class="tutorial-wisp-stop" stop-opacity="1"/);
  assert.match(markup, /class="tutorial-wisp-stroke tutorial-wisp-connector" style="stroke: url\(#line-one\)"/);
  assert.match(markup, /class="tutorial-wisp-stroke tutorial-wisp-ring" d="M [^"]+ C /);
  assert.match(markup, /class="tutorial-wisp-arrow" d="M [^"]+ L [^"]+ L [^"]+"/);
  assert.doesNotMatch(markup, /tutorial-wisp-arrow" d="[^"]+ Z"/);
  const stub = connectorStubGeometry(geometry, 32);
  assert.deepEqual(stub.start, geometry.connector.start);
  assert.notDeepEqual(stub.end, geometry.connector.end);
  assert.ok(Math.hypot(stub.end.x - stub.start.x, stub.end.y - stub.start.y) <= 32.01);
  const shortConnector = {
    connector: {
      start: { x: 0, y: 0 },
      control1: { x: 5, y: 0 },
      control2: { x: 10, y: 0 },
      end: { x: 12, y: 0 }
    }
  };
  assert.deepEqual(connectorStubGeometry(shortConnector, 32), shortConnector.connector);
  const inactive = calloutMarkup(geometry, { id: 'line-two', seed: 7, active: false });
  assert.doesNotMatch(inactive, /tutorial-wisp-ring/);
  assert.doesNotMatch(inactive, /tutorial-wisp-arrow/);
  assert.match(inactive, /class="tutorial-wisp-stroke" d="M 20 51 L 120 51"/);
  assert.match(inactive, /offset="100%" class="tutorial-wisp-stop" stop-opacity="0"/);
  assert.match(inactive, /tutorial-wisp-connector-stub/);
  assert.equal(handDrawnRingPath(geometry.ring, 7), handDrawnRingPath(geometry.ring, 7));
  assert.notEqual(handDrawnRingPath(geometry.ring, 7), handDrawnRingPath(geometry.ring, 8));
  const endpoints = [];
  for (let seed = 1; seed <= 12; seed += 1) {
    const ringPath = handDrawnRingPath(geometry.ring, seed);
    const coordinates = [...ringPath.matchAll(/-?\d+(?:\.\d+)?/g)].map(match => Number(match[0]));
    endpoints.push({ x: coordinates[0], y: coordinates[1], endX: coordinates.at(-2), endY: coordinates.at(-1) });
  }
  assert.ok(endpoints.every(point => Number.isFinite(point.x) && Number.isFinite(point.endX)));
  assert.ok(new Set(endpoints.map(point => `${point.x}:${point.y}:${point.endX}:${point.endY}`)).size > 1);
});

test('builds tutorial callouts from inline tool parts', () => {
  const part = {
    type: 'tool',
    inline: true,
    name: 'tutorial-line',
    callId: 'ie_1',
    arguments: JSON.stringify({ spec: '.next -> the right arrow' })
  };
  assert.deepEqual(tutorialCalloutFromPart(part), { target: '.next', label: 'the right arrow' });
});

test('registers tutorial tools as core inline tools that never reach prompts', () => {
  const tools = [];
  const dispose = setup({
    tools: {
      register(value) {
        tools.push(value);
        return () => {};
      }
    },
    ui: {
      clearSidebarAnchor() {}
    },
    events: {
      on() {
        return () => {};
      }
    }
  });
  assert.equal(typeof dispose, 'function');
  const tool = tools.find(item => item.name === 'tutorial-line');
  assert.ok(tool);
  assert.equal(tools.some(item => item.name === 'tutorial-anchor'), false);
  assert.equal(tool.inline, true);
  assert.equal(tool.inlineDisplay, true);
  assert.equal(tool.core, true);
  assert.equal(tool.stripFromDisplay, true);
  assert.equal(tool.stripFromHistory, undefined);
  assert.equal(tool.speechText({ arguments: JSON.stringify({ spec: '.next -> the right arrow' }) }), 'the right arrow');
  assert.equal(typeof tool.component, 'object');
  assert.equal(tool.component.inheritAttrs, false);
  assert.deepEqual(tool.preview({ spec: '.send -> send' }), { content: '', display: '', data: {} });
  assert.deepEqual(tool.execute({ spec: '.send -> send' }), { content: '', display: '', data: {} });
  dispose();
});

test('retries the Wisp tool reload when saving the override succeeded but reload failed', async () => {
  let settings = { tools: {} };
  let saveCount = 0;
  let reloadCount = 0;
  const listeners = {};
  const card = { id: 'wisp-reload-retry', extensions: { little_tavern: { sidebar_anchor: 'left' } } };
  const dispose = setup({
    tools: {
      register() {
        return () => {};
      },
      async reload() {
        reloadCount += 1;
        if (reloadCount === 1) throw new Error('reload failed');
      }
    },
    ui: {
      clearSidebarAnchor() {},
      getActiveTab: () => 'chat'
    },
    chat: {
      character: () => card
    },
    storage: {
      async getCharacter() {
        return JSON.parse(JSON.stringify(settings));
      },
      async setCharacter(id, value) {
        saveCount += 1;
        settings = value;
        return value;
      }
    },
    events: {
      on(name, handler) {
        listeners[name] = handler;
        return () => {};
      }
    }
  });
  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(saveCount, 1);
    assert.equal(reloadCount, 1);
    assert.deepEqual(settings.tools.overrides, { 'group:ui': true });
    listeners.chatOpened();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(saveCount, 1);
    assert.equal(reloadCount, 2);
  } finally {
    dispose();
  }
});

test('materializes tutorial pages with callouts and end chat blocking', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  const extensions = await setupExtensions(harness, [
    { id: 'tutorial-wisp' },
    { id: 'tool-endchat' }
  ]);
  try {
    const app = harness.app;
    const page = 'Click <tutorial-line>.swipe-next -> the right arrow</tutorial-line>.<end_chat>Tutorial pages are read-only.</end_chat>';
    const message = createCanonicalGreetingMessage('Tutorial Wisp', [page], { id: 'tutorial-wisp', name: 'Tutorial Wisp' }, {
      inlineTools: app.inlineTools
    });
    const parts = messageToolParts(message);
    assert.deepEqual(parts.map(part => part.name), ['tutorial-line', 'end_chat']);
    assert.deepEqual(JSON.parse(parts[0].arguments), { spec: '.swipe-next -> the right arrow' });
    assert.doesNotMatch(messageDisplayText(message), /<tutorial-line>|<end_chat>/);
    app.messages = [message];
    await harness.settle();
    assert.equal(app.chatBlocked, true);
    assert.match(app.chatBlocker.message, /Tutorial pages are read-only/);
    assert.equal(app.enabledInlineTools().some(tool => tool.name === 'tutorial-line'), false);
  } finally {
    await extensions.close();
    await harness.dispose();
  }
});

test('anchors the latest tutorial message beside another tab and flips sides', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  const app = prepareChat(harness);
  app.characterCard = { ...app.characterCard, extensions: { little_tavern: { sidebar_anchor: 'left' } } };
  const extensions = await setupExtensions(harness, [
    { id: 'tutorial-wisp' },
    { id: 'tool-endchat' }
  ]);
  try {
    const page = 'Setup click <tutorial-line>.composer -> send</tutorial-line>.<end_chat>Done.</end_chat>';
    app.messages = [
      createCanonicalGreetingMessage('Tutorial Wisp', [page], { id: 'tutorial-wisp', name: 'Tutorial Wisp' }, {
        inlineTools: app.inlineTools
      })
    ];
    app.activeTab = 'connections';
    extensions.byId('tutorial-wisp').api.events.emit('tabChanged', { tab: 'connections', previousTab: 'chat' });
    assert.equal(app.sidebarAnchor.id, 'tutorial-wisp.anchor');
    assert.equal(app.sidebarAnchor.side, 'left');
    assert.equal(app.chatPanelOpen, false);
    assert.equal(app.portraitOpen, false);
    assert.equal(app.characterPanelOpen, true);

    app.toggleSidebarTab('chats');
    assert.equal(app.sidebarAnchor.side, 'right');
    assert.equal(app.chatPanelOpen, true);
    assert.equal(app.sidebarTab, 'chats');
    assert.equal(app.characterPanelOpen, false);

    app.toggleRightPanel('characters');
    assert.equal(app.sidebarAnchor.side, 'left');
    assert.equal(app.chatPanelOpen, false);
    assert.equal(app.characterPanelOpen, true);

    app.activeTab = 'chat';
    extensions.byId('tutorial-wisp').api.events.emit('tabChanged', { tab: 'chat', previousTab: 'connections' });
    assert.equal(app.sidebarAnchor, null);

    app.activeTab = 'connections';
    extensions.byId('tutorial-wisp').api.events.emit('tabChanged', { tab: 'connections', previousTab: 'chat' });
    assert.ok(app.sidebarAnchor);
    app.sidebarAnchor.component.methods.closePanel();
    assert.equal(app.sidebarAnchor, null);
    extensions.byId('tutorial-wisp').api.events.emit('messagesChanged', { source: 'test', messages: app.messages, chat: app.chatInfo() });
    assert.equal(app.sidebarAnchor, null);

    app.activeTab = 'chat';
    extensions.byId('tutorial-wisp').api.events.emit('tabChanged', { tab: 'chat', previousTab: 'connections' });
    app.activeTab = 'connections';
    extensions.byId('tutorial-wisp').api.events.emit('tabChanged', { tab: 'connections', previousTab: 'chat' });
    assert.equal(app.sidebarAnchor.side, 'left');

    app.chatPanelOpen = true;
    await harness.settle();
    assert.equal(app.sidebarAnchor.side, 'right');

    const originalMatchMedia = harness.env.window.matchMedia;
    harness.env.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
    app.handleResize();
    assert.equal(app.smallScreen, true);
    assert.equal(app.sidebarAnchor.side, 'right');
    extensions.byId('tutorial-wisp').api.ui.setSidebarAnchor({
      id: 'kept-anchor',
      side: 'left',
      component: { template: '<div></div>' }
    });
    assert.equal(app.sidebarAnchor.id, 'kept-anchor');
    harness.env.window.matchMedia = originalMatchMedia;
    app.handleResize();
    assert.equal(app.smallScreen, false);
    assert.equal(app.sidebarAnchor?.id, 'kept-anchor');
    assert.equal(app.sidebarAnchor.side, 'left');
    assert.equal(app.chatPanelOpen, false);
    assert.equal(app.characterPanelOpen, true);

    app.chatPanelOpen = true;
    await harness.settle();
    assert.equal(app.sidebarAnchor.side, 'right');
    assert.equal(app.characterPanelOpen, false);

    extensions.byId('tutorial-wisp').api.events.emit('tabChanged', { tab: 'connections', previousTab: 'chat' });
    app.sidebarAnchor.component.methods.closePanel();
    assert.equal(app.sidebarAnchor, null);
    extensions.byId('tutorial-wisp').api.events.emit('chatOpened', { chat: app.chatInfo(), messages: app.messages });
    assert.ok(app.sidebarAnchor);
  } finally {
    await extensions.close();
    await harness.dispose();
  }
});

test('validates sidebar anchor api arguments', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  const extensions = await setupExtensions(harness, [{ id: 'tutorial-wisp' }]);
  try {
    const ui = extensions.byId('tutorial-wisp').api.ui;
    assert.throws(() => ui.setSidebarAnchor(null), /Sidebar anchor must be an object/);
    assert.throws(() => ui.setSidebarAnchor([]), /Sidebar anchor must be an object/);
    assert.throws(() => ui.setSidebarAnchor({ side: 'left', component: {} }), /Sidebar anchor id is required/);
    assert.throws(() => ui.setSidebarAnchor({ id: 'x', side: 'top', component: {} }), /Sidebar anchor side must be left or right/);
    assert.throws(() => ui.setSidebarAnchor({ id: 'x', side: 'left' }), /Sidebar anchor component is required/);
    assert.throws(() => ui.setSidebarAnchor({ id: 'x', side: 'left', component: {}, props: [] }), /Sidebar anchor props must be an object/);
    assert.throws(() => ui.clearSidebarAnchor(5), /Sidebar anchor id must be a string/);
  } finally {
    await extensions.close();
    await harness.dispose();
  }
});

test('anchors the latest character message regardless of chat state when the card opts in', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  const app = prepareChat(harness);
  app.characterCard = { ...app.characterCard, extensions: { little_tavern: { sidebar_anchor: 'left' } } };
  const extensions = await setupExtensions(harness, [
    { id: 'tutorial-wisp' },
    { id: 'tool-endchat' }
  ]);
  try {
    const first = createCanonicalGreetingMessage('Tutorial Wisp', [
      'Keep the tutorial visible.'
    ], { id: 'tutorial-wisp', name: 'Tutorial Wisp' }, { inlineTools: app.inlineTools });
    const second = createCanonicalGreetingMessage('Tutorial Wisp', [
      'Latest tutorial message.'
    ], { id: 'tutorial-wisp', name: 'Tutorial Wisp' }, { inlineTools: app.inlineTools });
    const userMessage = createCanonicalUserMessage('Hello there.');
    app.messages = [first, second, userMessage];
    app.activeTab = 'connections';
    extensions.byId('tutorial-wisp').api.events.emit('tabChanged', { tab: 'connections', previousTab: 'chat' });
    assert.ok(app.sidebarAnchor);
    assert.equal(app.sidebarAnchor.props.index, 1);
    assert.equal(app.sidebarAnchor.props.message.id, second.id);

    app.selectedChat = { ...app.selectedChat, draft: true };
    app.messages = [first, userMessage];
    extensions.byId('tutorial-wisp').api.events.emit('messagesChanged', { source: 'test', messages: app.messages, chat: app.chatInfo() });
    assert.equal(app.sidebarAnchor.props.index, 0);
    assert.equal(app.sidebarAnchor.props.message.id, first.id);

    app.messages = [userMessage];
    extensions.byId('tutorial-wisp').api.events.emit('messagesChanged', { source: 'test', messages: app.messages, chat: app.chatInfo() });
    assert.equal(app.sidebarAnchor, null);

    app.messages = [first];
    extensions.byId('tutorial-wisp').api.events.emit('messagesChanged', { source: 'test', messages: app.messages, chat: app.chatInfo() });
    assert.ok(app.sidebarAnchor);
    app.characterCard = { ...app.characterCard, extensions: {} };
    extensions.byId('tutorial-wisp').api.events.emit('messagesChanged', { source: 'test', messages: app.messages, chat: app.chatInfo() });
    assert.equal(app.sidebarAnchor, null);
  } finally {
    await extensions.close();
    await harness.dispose();
  }
});

test('uses core inline display rows for tutorial lines without a custom body renderer', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  const app = prepareChat(harness);
  const extensions = await setupExtensions(harness, [
    { id: 'tutorial-wisp' },
    { id: 'tool-endchat' }
  ]);
  try {
    const message = createCanonicalGreetingMessage('Tutorial Wisp', [
      'Click <tutorial-line>.next -> the right arrow</tutorial-line>.<end_chat>Done.</end_chat>'
    ], { id: 'tutorial-wisp', name: 'Tutorial Wisp' }, { inlineTools: app.inlineTools });
    assert.equal(app.extensionMessageBodyRenderers.some(item => item.id === 'tutorial-wisp.body'), false);
    const rows = app.inlineDisplayRows(app.messageDisplayParts(message), message, 0);
    assert.equal(rows[0].type, 'flow');
    assert.deepEqual(rows[0].items.map(item => item.part.type), ['text', 'tool', 'text']);
    assert.equal(rows[0].items[1].part.name, 'tutorial-line');
    assert.equal(rows[1].type, 'part');
    assert.equal(rows[1].part.name, 'end_chat');
    const tool = app.availableTools.find(item => item.name === 'tutorial-line');
    assert.equal(tool.inlineDisplay, true);
  } finally {
    await extensions.close();
    await harness.dispose();
  }
});

test('anchor panel filters other inline tools and keeps tutorial lines', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  const app = prepareChat(harness);
  app.characterCard = { ...app.characterCard, extensions: { little_tavern: { sidebar_anchor: 'left' } } };
  const extensions = await setupExtensions(harness, [
    { id: 'tutorial-wisp' },
    { id: 'tool-endchat' }
  ]);
  try {
    app.messages = [
      createCanonicalGreetingMessage('Tutorial Wisp', [
        'Keep click <tutorial-line>.composer -> send</tutorial-line>.<end_chat>Done.</end_chat>'
      ], { id: 'tutorial-wisp', name: 'Tutorial Wisp' }, { inlineTools: app.inlineTools })
    ];
    app.activeTab = 'connections';
    extensions.byId('tutorial-wisp').api.events.emit('tabChanged', { tab: 'connections', previousTab: 'chat' });
    const anchor = app.sidebarAnchor;
    assert.ok(anchor);
    assert.equal(anchor.props.index, 0);
    assert.equal('userName' in anchor.props, false);
    const panel = { ...anchor.component, $root: app, message: anchor.props.message, index: anchor.props.index };
    const items = anchor.component.computed.items.call(panel);
    assert.ok(items.some(item => item.part?.name === 'tutorial-line'));
    assert.equal(items.some(item => item.part?.name === 'end_chat'), false);
  } finally {
    await extensions.close();
    await harness.dispose();
  }
});

test('steps tutorial swipes from the anchor panel even in a draft chat', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  const app = prepareChat(harness);
  app.characterCard = { ...app.characterCard, extensions: { little_tavern: { sidebar_anchor: 'left' } } };
  app.selectedChat = { ...app.selectedChat, draft: true };
  const extensions = await setupExtensions(harness, [
    { id: 'tutorial-wisp' },
    { id: 'tool-endchat' }
  ]);
  try {
    app.messages = [
      createCanonicalGreetingMessage('Tutorial Wisp', [
        'First <tutorial-line>.composer -> send</tutorial-line>.<end_chat>One.</end_chat>',
        'Second <tutorial-line>.composer -> send</tutorial-line>.<end_chat>Two.</end_chat>',
        'Third <tutorial-line>.composer -> send</tutorial-line>.<end_chat>Three.</end_chat>'
      ], { id: 'tutorial-wisp', name: 'Tutorial Wisp' }, { inlineTools: app.inlineTools })
    ];
    app.activeTab = 'connections';
    extensions.byId('tutorial-wisp').api.events.emit('tabChanged', { tab: 'connections', previousTab: 'chat' });
    const component = app.sidebarAnchor.component;
    assert.match(component.template, /label="Previous swipe"/);
    assert.match(component.template, /label="Next swipe"/);
    assert.match(component.template, /:class="\{ 'swipe-nav': hasSwipes \}"/);
    assert.match(component.template, /tutorial-anchor-swipe-prev swipe-prev/);
    assert.match(component.template, /tutorial-anchor-swipe swipe-next/);
    const makePanel = () => {
      const panel = {
        ...component,
        $root: app,
        message: app.sidebarAnchor.props.message,
        index: app.sidebarAnchor.props.index,
        swipePending: false
      };
      for (const [key, read] of Object.entries(component.computed)) {
        Object.defineProperty(panel, key, { get: () => read.call(panel), configurable: true });
      }
      return panel;
    };
    let panel = makePanel();
    assert.equal(panel.hasSwipes, true);
    assert.equal(panel.activeSwipeIndex, 0);
    assert.equal(panel.canPreviousSwipe, false);
    assert.equal(panel.canNextSwipe, true);
    assert.equal(panel.swipesDisabled, false);
    await component.methods.stepSwipe.call(panel, 1);
    assert.equal(app.messages[0].activeSwipeId, 'sw_greeting_2');
    assert.equal(app.sidebarAnchor.props.message.activeSwipeId, 'sw_greeting_2');
    panel = makePanel();
    assert.equal(panel.activeSwipeIndex, 1);
    assert.equal(panel.canPreviousSwipe, true);
    assert.equal(panel.canNextSwipe, true);
    await component.methods.stepSwipe.call(panel, 1);
    panel = makePanel();
    assert.equal(panel.activeSwipeIndex, 2);
    assert.equal(panel.canNextSwipe, false);
    await component.methods.stepSwipe.call(panel, 1);
    assert.equal(app.messages[0].activeSwipeId, 'sw_greeting_3');
    await component.methods.stepSwipe.call(panel, -1);
    panel = makePanel();
    assert.equal(panel.activeSwipeIndex, 1);
  } finally {
    await extensions.close();
    await harness.dispose();
  }
});

test('selects the callout nearest the pointer and ignores hidden targets', async () => {
  const entries = [
    {
      labelBoxes: [{ left: 0, top: 0, right: 20, bottom: 20 }],
      targetRect: { left: 100, top: 100, right: 120, bottom: 120 }
    },
    {
      labelBoxes: [{ left: 300, top: 0, right: 320, bottom: 20 }],
      targetRect: { left: 400, top: 300, right: 440, bottom: 340 }
    }
  ];
  assert.equal(activeCalloutIndex(entries, { x: 5, y: 5 }), 0);
  assert.equal(activeCalloutIndex(entries, { x: 420, y: 320 }), 1);
  assert.equal(activeCalloutIndex(entries, { x: null, y: null }), 0);
  assert.equal(activeCalloutIndex([], { x: 0, y: 0 }), -1);

  const untargeted = {
    labelBoxes: [{ left: 0, top: 0, right: 20, bottom: 20 }],
    targetRect: null
  };
  assert.equal(activeCalloutIndex([untargeted, entries[1]], { x: 5, y: 5 }), 1);
  assert.equal(activeCalloutIndex([untargeted, entries[1]], { x: null, y: null }), 1);
  assert.equal(activeCalloutIndex([untargeted], { x: 5, y: 5 }), -1);

  const environment = createBrowserEnvironment({ innerWidth: 800, innerHeight: 600 });
  try {
    const hidden = {
      isConnected: true,
      styleData: { display: 'none', visibility: 'visible', opacity: '1', position: 'static' },
      getBoundingClientRect: () => ({ left: 10, top: 10, right: 50, bottom: 50, width: 40, height: 40 }),
      getClientRects: () => [{ left: 10, top: 10, right: 50, bottom: 50 }]
    };
    const visible = {
      isConnected: true,
      styleData: { display: 'block', visibility: 'visible', opacity: '1', position: 'static', overflow: 'visible', overflowX: 'visible', overflowY: 'visible' },
      getBoundingClientRect: () => ({ left: 200, top: 40, right: 260, bottom: 80, width: 60, height: 40 }),
      getClientRects: () => [{ left: 200, top: 40, right: 260, bottom: 80 }]
    };
    environment.window.getComputedStyle = element => element.styleData || {};
    const requested = [];
    environment.document.querySelectorAll = selector => {
      requested.push(selector);
      if (selector === '.dup') return [hidden, visible];
      if (selector === '.tab-cfg') return [visible];
      return [];
    };
    const found = findTarget('.dup, .fallback');
    assert.equal(found.element, visible);
    assert.deepEqual(found.rect, { left: 200, top: 40, right: 260, bottom: 80, width: 60, height: 40 });
    assert.equal(findTarget('.missing'), null);
    requested.length = 0;
    const relaxed = findTarget('.tab-cfg .hidden-child .leaf');
    assert.equal(relaxed.element, visible);
    assert.deepEqual(requested, [
      '.tab-cfg .hidden-child .leaf',
      '.tab-cfg .hidden-child',
      '.tab-cfg'
    ]);
  } finally {
    environment.restore();
  }
});

test('clips visible rects to scroll ancestors without clipping fixed elements', () => {
  const environment = createBrowserEnvironment({ innerWidth: 800, innerHeight: 600 });
  try {
    const styles = new Map();
    const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
    const ancestor = {
      isConnected: true,
      parentElement: null,
      getBoundingClientRect: () => rect(0, 0, 100, 100)
    };
    styles.set(ancestor, { display: 'block', visibility: 'visible', opacity: '1', position: 'relative', overflow: 'hidden', overflowX: 'hidden', overflowY: 'hidden' });
    const clipped = {
      isConnected: true,
      parentElement: ancestor,
      getBoundingClientRect: () => rect(50, 50, 150, 150),
      getClientRects: () => [rect(50, 50, 150, 150)]
    };
    styles.set(clipped, { display: 'block', visibility: 'visible', opacity: '1', position: 'absolute' });
    const fixed = {
      isConnected: true,
      parentElement: ancestor,
      getBoundingClientRect: () => rect(50, 50, 150, 150),
      getClientRects: () => [rect(50, 50, 150, 150)]
    };
    styles.set(fixed, { display: 'block', visibility: 'visible', opacity: '1', position: 'fixed' });
    let styleCalls = 0;
    environment.window.getComputedStyle = element => {
      styleCalls += 1;
      return styles.get(element) || {};
    };
    assert.deepEqual(visibleRect(clipped), { left: 50, top: 50, right: 100, bottom: 100, width: 50, height: 50 });
    assert.equal(styleCalls, 2);
    assert.deepEqual(visibleRect(fixed), { left: 50, top: 50, right: 150, bottom: 150, width: 100, height: 100 });
    styles.get(ancestor).transform = 'translateX(0)';
    assert.deepEqual(visibleRect(fixed), { left: 50, top: 50, right: 100, bottom: 100, width: 50, height: 50 });
    styles.set(ancestor, { ...styles.get(ancestor), opacity: '0' });
    assert.equal(visibleRect(fixed), null);
  } finally {
    environment.restore();
  }
});
