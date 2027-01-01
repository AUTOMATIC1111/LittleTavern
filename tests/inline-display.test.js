import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { resetExtensionState } from './support/reset.js';
import { registerTool, registeredTools } from '../public/extension-core/tools.js';
import { replaceInlinePlaceholders, inlineSlotMarkup, inlineSlotToken } from '../public/inline-markup.js';
import InlineToolBody from '../public/components/inline-tool-body.js';

const stampComponent = {
  props: ['part'],
  template: '<span>{{ part.display }}</span>'
};

beforeEach(() => {
  resetExtensionState();
});

after(() => {
  resetExtensionState();
});

test('replaces inline placeholders only in safe text contexts', () => {
  const token = inlineSlotToken(4, 0);
  const markup = inlineSlotMarkup('4-0');
  const entries = [{ token, markup, fallback: 'say "hi" & <x>' }];
  assert.equal(
    replaceInlinePlaceholders(`<a href="https://example.test/${token}">link</a>`, entries),
    '<a href="https://example.test/say &quot;hi&quot; &amp; &lt;x&gt;">link</a>'
  );
  assert.equal(
    replaceInlinePlaceholders(`<p><code>${token}</code></p>`, entries),
    '<p><code>say &quot;hi&quot; &amp; &lt;x&gt;</code></p>'
  );
  assert.equal(
    replaceInlinePlaceholders(`<p>before ${token} after</p>`, entries),
    `<p>before ${markup} after</p>`
  );
});

function flowContext(app, items, options = {}) {
  return {
    $root: app,
    items,
    message: options.message ?? null,
    index: options.index ?? 0,
    streaming: options.streaming ?? false,
    preview: false,
    bodyInstanceId: options.bodyInstanceId ?? 1,
    bodySlotNonce: options.bodySlotNonce ?? '',
    slotIds: new Map(),
    slotIdFor: InlineToolBody.methods.slotIdFor
  };
}

test('uses a per-body nonce in inline slot tokens', () => {
  const first = inlineSlotToken(3, 0, 'nonce-one');
  const second = inlineSlotToken(3, 0, 'nonce-two');
  assert.notEqual(first, second);
  assert.notEqual(first, inlineSlotToken(3, 0));
  const markup = inlineSlotMarkup('3-0');
  assert.match(
    replaceInlinePlaceholders(`<p>before ${first} after</p>`, [{ token: first, markup, fallback: 'x' }]),
    /data-inline-tool-slot="3-0"/
  );
});

test('validates optional speechText on registered tools', () => {
  const tool = {
    id: 'speech-check',
    description: 'Checks speech text.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  };
  assert.throws(() => registerTool({ ...tool, speechText: 'label' }), /Tool speechText must be a function/);
  const dispose = registerTool({ ...tool, speechText: part => part.name });
  try {
    assert.equal(registeredTools.find(item => item.id === 'speech-check').speechText({ name: 'spoken' }), 'spoken');
  } finally {
    dispose();
  }
});

test('validates and stores inlineDisplay on registered tools', async () => {
  assert.throws(() => registerTool({
    id: 'bad-inline-display',
    name: 'bad_inline_display',
    inline: true,
    inlineDisplay: 'yes',
    description: 'Bad.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  }), /Tool inlineDisplay must be a boolean/);
  const dispose = registerTool({
    id: 'stamp',
    name: 'stamp',
    inline: true,
    inlineDisplay: true,
    description: 'Stamp.',
    component: stampComponent,
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  });
  try {
    const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
    const tool = harness.app.availableTools.find(item => item.name === 'stamp');
    assert.equal(tool.inlineDisplay, true);
    await harness.dispose();
  } finally {
    dispose();
  }
});

test('groups inline display tools with adjacent text and leaves other tools separate', async () => {
  const disposeInline = registerTool({
    id: 'stamp',
    name: 'stamp',
    inline: true,
    inlineDisplay: true,
    description: 'Stamp.',
    component: stampComponent,
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  });
  const disposeBlock = registerTool({
    id: 'card',
    name: 'card',
    inline: true,
    description: 'Card.',
    component: stampComponent,
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  });
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    const parts = [
      { type: 'text', text: 'Click ' },
      { type: 'tool', inline: true, name: 'stamp', callId: 'ie_1', arguments: '{}', display: 'STAMP' },
      { type: 'text', text: ' now.' },
      { type: 'tool', inline: true, name: 'card', callId: 'ie_2', arguments: '{}' },
      { type: 'text', text: 'After.' }
    ];
    const rows = app.inlineDisplayRows(parts, null, 0);
    assert.equal(rows.length, 3);
    assert.equal(rows[0].type, 'flow');
    assert.deepEqual(rows[0].items.map(item => item.part), [parts[0], parts[1], parts[2]]);
    assert.equal(rows[1].type, 'part');
    assert.equal(rows[1].part.name, 'card');
    assert.equal(rows[2].type, 'part');
    assert.equal(rows[2].part.text, 'After.');

    const flow = InlineToolBody.computed.flow.call(flowContext(app, rows[0].items, { bodyInstanceId: 9, bodySlotNonce: 'nonce7' }));
    assert.equal(flow.slots.length, 1);
    assert.equal(flow.slots[0].token, inlineSlotToken(9, 0, 'nonce7'));
    assert.equal(flow.slots[0].part.name, 'stamp');
    assert.equal(flow.slots[0].component.template, stampComponent.template);
    assert.match(flow.html, /<p[^>]*>Click <span class="inline-tool-slot" data-inline-tool-slot="9-0"><\/span> now\.<\/p>/);
  } finally {
    await harness.dispose();
    disposeInline();
    disposeBlock();
  }
});

test('builds a flow from only inline tool parts and escapes fallbacks in code', async () => {
  const dispose = registerTool({
    id: 'stamp',
    name: 'stamp',
    inline: true,
    inlineDisplay: true,
    description: 'Stamp.',
    component: stampComponent,
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  });
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    const onlyTool = InlineToolBody.computed.flow.call(flowContext(app, [{
      part: { type: 'tool', inline: true, name: 'stamp', callId: 'ie_1', arguments: '{}', display: 'STAMP' },
      partIndex: 0
    }], { bodyInstanceId: 11 }));
    assert.equal(onlyTool.slots.length, 1);
    assert.match(onlyTool.html, /data-inline-tool-slot="11-0"/);

    const codeFlow = InlineToolBody.computed.flow.call(flowContext(app, [
      { part: { type: 'text', text: '`before ' }, partIndex: 0 },
      { part: { type: 'tool', inline: true, name: 'stamp', callId: 'ie_2', arguments: '{}', display: 'say "hi" & <x>' }, partIndex: 1 },
      { part: { type: 'text', text: '`' }, partIndex: 2 }
    ], { bodyInstanceId: 12 }));
    assert.match(codeFlow.html, /<code>before say &quot;hi&quot; &amp; &lt;x&gt;<\/code>/);
    assert.doesNotMatch(codeFlow.html, /inline-tool-slot/);
  } finally {
    await harness.dispose();
    dispose();
  }
});

test('hides hidden inline display tools and skips partial previews', async () => {
  const dispose = registerTool({
    id: 'stamp',
    name: 'stamp',
    inline: true,
    inlineDisplay: true,
    description: 'Stamp.',
    component: stampComponent,
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  });
  const disposeHidden = registerTool({
    id: 'secret',
    name: 'secret',
    inline: true,
    inlineDisplay: true,
    hidden: true,
    description: 'Secret.',
    component: stampComponent,
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  });
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    const visible = { type: 'tool', inline: true, name: 'stamp', callId: 'ie_1', arguments: '{}' };
    const hiddenPart = { ...visible, callId: 'ie_2', hidden: true };
    const hiddenTool = { ...visible, callId: 'ie_3', name: 'secret' };
    const partial = { ...visible, callId: 'partial-stamp-0', partial: true, pending: true };
    assert.ok(app.inlineDisplayComponent(visible, null, 0));
    assert.equal(app.inlineDisplayComponent(hiddenPart, null, 0), null);
    assert.equal(app.inlineDisplayComponent(hiddenTool, null, 0), null);
    assert.equal(app.inlineDisplayComponent(partial, null, 0), null);

    const rows = app.inlineDisplayRows([
      { type: 'text', text: 'Before ' },
      partial,
      { type: 'text', text: ' after' }
    ], null, 0);
    assert.equal(rows.some(row => row.type === 'flow' || row.part?.type === 'tool'), false);
  } finally {
    await harness.dispose();
    dispose();
    disposeHidden();
  }
});

test('keeps text flows together across partial, hidden, and stripped tools', async () => {
  const disposeInline = registerTool({
    id: 'stamp',
    name: 'stamp',
    inline: true,
    inlineDisplay: true,
    description: 'Stamp.',
    component: stampComponent,
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  });
  const disposeHidden = registerTool({
    id: 'secret',
    name: 'secret',
    inline: true,
    inlineDisplay: true,
    hidden: true,
    description: 'Secret.',
    component: stampComponent,
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  });
  const disposeStripped = registerTool({
    id: 'anchor',
    name: 'anchor',
    inline: true,
    stripFromDisplay: true,
    description: 'Anchor.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  });
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    const visible = { type: 'tool', inline: true, name: 'stamp', callId: 'ie_1', arguments: '{}' };
    const partial = { ...visible, callId: 'ie_partial', partial: true, pending: true };
    const hiddenPart = { ...visible, callId: 'ie_hidden', hidden: true };
    const hiddenTool = { ...visible, callId: 'ie_secret', name: 'secret' };
    const stripped = { ...visible, callId: 'ie_anchor', name: 'anchor' };
    assert.equal(app.inlineToolPartShowsContent(stripped), false);
    const parts = [
      { type: 'text', text: 'Before ' },
      visible,
      { type: 'text', text: ' middle ' },
      partial,
      { type: 'text', text: ' after partial ' },
      hiddenPart,
      { type: 'text', text: ' after hidden part ' },
      hiddenTool,
      { type: 'text', text: ' after hidden tool ' },
      stripped,
      { type: 'text', text: ' end.' }
    ];
    const rows = app.inlineDisplayRows(parts, null, 0);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].type, 'flow');
    assert.deepEqual(rows[0].items.map(item => item.part), [
      parts[0],
      parts[1],
      parts[2],
      parts[4],
      parts[6],
      parts[8],
      parts[10]
    ]);
    const strippedOnly = app.inlineDisplayRows([
      { type: 'text', text: 'Keep ' },
      stripped,
      { type: 'text', text: 'visible.' }
    ], null, 0);
    assert.equal(strippedOnly.some(row => row.part?.type === 'tool'), false);
  } finally {
    await harness.dispose();
    disposeInline();
    disposeHidden();
    disposeStripped();
  }
});

test('keeps inline slot ids stable when earlier tools are removed', async () => {
  const dispose = registerTool({
    id: 'stamp',
    name: 'stamp',
    inline: true,
    inlineDisplay: true,
    description: 'Stamp.',
    component: stampComponent,
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  });
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    const context = flowContext(app, [
      { part: { type: 'tool', inline: true, name: 'stamp', callId: 'ie_1', arguments: '{}' }, partIndex: 0 },
      { part: { type: 'tool', inline: true, name: 'stamp', callId: 'ie_2', arguments: '{}' }, partIndex: 1 }
    ], { bodyInstanceId: 5 });
    const initial = InlineToolBody.computed.flow.call(context);
    assert.deepEqual(initial.slots.map(slot => slot.slotId), ['5-0', '5-1']);

    context.items = [
      { part: { type: 'tool', inline: true, name: 'stamp', callId: 'ie_2', arguments: '{}' }, partIndex: 1 }
    ];
    const next = InlineToolBody.computed.flow.call(context);
    assert.equal(next.slots.length, 1);
    assert.equal(next.slots[0].slotId, '5-1');
  } finally {
    await harness.dispose();
    dispose();
  }
});

test('renders inline bodies once on mount and remounts only replaced slot targets', async () => {
  const dispose = registerTool({
    id: 'stamp',
    name: 'stamp',
    inline: true,
    inlineDisplay: true,
    description: 'Stamp.',
    component: stampComponent,
    parameters: { type: 'object', properties: {} },
    execute() {
      return '';
    }
  });
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  try {
    const app = harness.app;
    let targets = new Map();
    const body = {
      innerHTML: '',
      querySelector(selector) {
        return targets.get(selector) || null;
      }
    };
    const instance = flowContext(app, [{
      part: { type: 'tool', inline: true, name: 'stamp', callId: 'ie_1', arguments: '{}' },
      partIndex: 0
    }], { bodyInstanceId: 21 });
    Object.assign(instance, {
      $refs: { body },
      slotTargets: new Map(),
      slotVersions: new Map(),
      slotIdFor: InlineToolBody.methods.slotIdFor,
      renderBody: InlineToolBody.methods.renderBody,
      slotVisible: InlineToolBody.methods.slotVisible,
      slotTarget: InlineToolBody.methods.slotTarget,
      slotRenderKey: InlineToolBody.methods.slotRenderKey
    });
    Object.defineProperty(instance, 'flow', {
      get() {
        return InlineToolBody.computed.flow.call(this);
      }
    });
    let renderCount = 0;
    const originalRenderBody = instance.renderBody;
    instance.renderBody = function renderBody() {
      renderCount += 1;
      return originalRenderBody.call(this);
    };
    const slot = { key: 'ie_1:0', selector: '[data-inline-tool-slot="21-0"]' };
    const firstTarget = { id: 'first' };
    targets.set(slot.selector, firstTarget);
    InlineToolBody.mounted.call(instance);
    assert.equal(renderCount, 1);
    assert.equal(instance.ready, true);
    assert.equal(InlineToolBody.beforeUpdate, undefined);
    assert.equal(instance.slotVisible(slot), true);
    assert.equal(instance.slotTarget(slot), firstTarget);
    assert.equal(instance.slotRenderKey(slot), 'ie_1:0:0');
    assert.match(body.innerHTML, /data-inline-tool-slot="21-0"/);

    const secondTarget = { id: 'second' };
    targets.set(slot.selector, secondTarget);
    instance.renderBody();
    assert.equal(instance.slotTarget(slot), secondTarget);
    assert.equal(instance.slotRenderKey(slot), 'ie_1:0:1');

    targets = new Map();
    instance.renderBody();
    assert.equal(instance.slotVisible(slot), false);
  } finally {
    await harness.dispose();
    dispose();
  }
});
