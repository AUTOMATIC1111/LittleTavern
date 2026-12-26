import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { actionButtons, messageBodyRenderers, reasoningBodyRenderers, settingsPanels, toolBodyRenderers } from '../../../public/extension-core/registry.js';
import { registerTool } from '../../../public/extension-core/tools.js';
import { registerEmotionLabelSource } from '../../../public/emotion-config.js';
import { messageFixture, reasoningSegment, roundFixture, textSegment, toolFixture, userMessageFixture } from '../../../tests/support/message-fixtures.js';

test('sets up and tears down message editing registrations', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-editing', {
    name: 'Message Editing',
    storage: { toolEditing: true }
  });

  try {
    assert.deepEqual(actionButtons.map(item => item.id), ['message-editing.edit', 'message-editing.delete']);
    assert.deepEqual(messageBodyRenderers.map(item => item.id), ['message-editing.body']);
    assert.deepEqual(toolBodyRenderers.map(item => item.id), ['message-editing.tool']);
    assert.deepEqual(reasoningBodyRenderers.map(item => item.id), ['message-editing.reasoning']);
    assert.equal(settingsPanels.length, 1);
    assert.equal(settingsPanels[0].id, 'extension:message-editing');
    assert.equal(settingsPanels[0].label, 'Message Editing');
    assert.equal(settingsPanels[0].category, 'chat');
    assert.equal(messageBodyRenderers[0].when(null, 0), false);
    assert.equal(toolBodyRenderers[0].when(null, 0, { type: 'tool' }), false);
    assert.ok(harness.request('GET', '/api/extensions/message-editing/data'));
  } finally {
    await handle.close();
  }

  assert.equal(actionButtons.length, 0);
  assert.equal(messageBodyRenderers.length, 0);
  assert.equal(toolBodyRenderers.length, 0);
  assert.equal(reasoningBodyRenderers.length, 0);
  assert.equal(settingsPanels.length, 0);
  await harness.dispose();
});

test('editor sizing measures a clone without collapsing the live editor', async () => {
  const { sizeEditor } = await import('../client.js');
  const hadComputedStyle = Object.prototype.hasOwnProperty.call(globalThis, 'getComputedStyle');
  const previousComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({
    font: '16px serif',
    lineHeight: '24px',
    letterSpacing: 'normal',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
    wordBreak: 'normal',
    padding: '0px'
  });
  try {
    const state = { value: 'one\ntwo\nthree', height: '', writes: [], appends: 0 };
    const style = {};
    Object.defineProperty(style, 'height', {
      get() {
        return state.height;
      },
      set(value) {
        state.writes.push(value);
        state.height = value;
      }
    });
    const element = {
      parentNode: {
        appendChild() {
          state.appends += 1;
        }
      },
      get value() {
        return state.value;
      },
      style,
      getBoundingClientRect() {
        return { width: 320, height: 0 };
      },
      cloneNode() {
        const clone = {
          value: '',
          style: {},
          remove() {},
          setAttribute() {},
          removeAttribute() {}
        };
        Object.defineProperty(clone, 'scrollHeight', {
          get() {
            return clone.value.split('\n').length * 24;
          }
        });
        return clone;
      }
    };

    sizeEditor(element);
    assert.equal(state.height, '72px');
    assert.deepEqual(state.writes, ['72px']);
    assert.equal(state.appends, 1);

    sizeEditor(element);
    assert.equal(state.appends, 1);
    assert.deepEqual(state.writes, ['72px']);

    state.value = 'one';
    sizeEditor(element);
    assert.equal(state.height, '24px');
    assert.deepEqual(state.writes, ['72px', '24px']);
    assert.equal(state.writes.includes('auto'), false);
  } finally {
    if (hadComputedStyle) globalThis.getComputedStyle = previousComputedStyle;
    else delete globalThis.getComputedStyle;
  }
});

test('renders each text block beside its inline tool call and hides irrelevant fields', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    messageFixture({
      id: 'm1',
      swipes: [{
        id: 's1',
        speaker: { id: 'iris', name: 'Iris' },
        rounds: [
          roundFixture({
            segments: [textSegment('Before.', { id: 'seg_before' })],
            tools: [toolFixture({ callId: 'call1', name: 'roll', arguments: '{}', result: '4' })]
          }),
          roundFixture({ segments: [textSegment('After.', { id: 'seg_after' })] })
        ]
      }]
    }),
    userMessageFixture('Question.', { name: 'Reader' })
  ];
  const handle = await setupExtension(harness, 'message-editing', {
    name: 'Message Editing',
    storage: { toolEditing: true }
  });
  const disposeEmotionLabels = registerEmotionLabelSource(async () => ['joy', 'melancholy', 'sad', 'unsure']);
  try {
    assert.deepEqual(app.messageParts(app.messages[0]).map(part => part.type), ['text', 'tool', 'text']);
    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    await edit.methods.edit.call({ index: 0 });
    const body = messageBodyRenderers.find(item => item.id === 'message-editing.body').component;
    const textBlocks = partIndex => body.computed.blocksForPart.call({ partIndex });
    assert.deepEqual(textBlocks(0).map(block => [block.key, block.text]), [['0', 'Before.']]);
    assert.deepEqual(textBlocks(1), []);
    assert.deepEqual(textBlocks(2).map(block => [block.key, block.text]), [['1', 'After.']]);
    assert.equal(body.computed.primary.call({ partIndex: 0 }), true);
    assert.equal(body.computed.primary.call({ partIndex: 2 }), false);
    assert.equal(body.computed.showEmotion.call({}), false);
    assert.equal(body.computed.showSuggestions, undefined);
    edit.methods.cancel.call({});

    await edit.methods.edit.call({ index: 1 });
    assert.equal(body.computed.showEmotion.call({}), false);
    edit.methods.cancel.call({});

    app.messages = [messageFixture({
      id: 'm2',
      swipes: [{
        id: 's2',
        speaker: { id: 'iris', name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment('Happy.', { id: 'seg_happy' })] })],
        extensions: {
          emotions: [{ id: 'iris', name: 'Iris', label: 'joy', source: 'generated' }]
        }
      }]
    })];
    await edit.methods.edit.call({ index: 0 });
    await harness.settle();
    assert.equal(body.computed.showEmotion.call({}), true);
    assert.equal(body.computed.emotionDraft.call({}), 'joy');
    assert.deepEqual([...body.computed.emotionOptions.call({})], ['joy', 'melancholy', 'sad', 'unsure']);
  } finally {
    disposeEmotionLabels();
    await handle.close();
    await harness.dispose();
  }
});

test('reanchors continueFrom when reasoning edits change segment counts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [messageFixture({
    id: 'm_reason',
    swipes: [{
      id: 's_reason',
      speaker: { id: 'iris', name: 'Iris' },
      continueFrom: { round: 0, segment: 2 },
      rounds: [roundFixture({
        segments: [
          reasoningSegment('Think.', { id: 'seg_r' }),
          textSegment('Hello.', { id: 'seg_t' })
        ]
      })]
    }]
  })];
  const handle = await setupExtension(harness, 'message-editing', { name: 'Message Editing' });
  try {
    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    const reasoning = reasoningBodyRenderers.find(item => item.id === 'message-editing.reasoning').component;

    await edit.methods.edit.call({ index: 0 });
    reasoning.methods.onInput.call({}, { target: { value: '' } });
    await edit.methods.save.call({ index: 0 });
    await harness.settle();
    let swipe = app.messages[0].swipes[0];
    assert.deepEqual(swipe.rounds[0].segments.map(segment => segment.type), ['text']);
    assert.deepEqual(swipe.continueFrom, { round: 0, segment: 1 });

    app.messages = [messageFixture({
      id: 'm_reason_add',
      swipes: [{
        id: 's_reason_add',
        speaker: { id: 'iris', name: 'Iris' },
        continueFrom: { round: 0, segment: 1 },
        rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'seg_h' })] })]
      }]
    })];
    await edit.methods.edit.call({ index: 0 });
    reasoning.methods.onInput.call({}, { target: { value: 'New think.' } });
    await edit.methods.save.call({ index: 0 });
    await harness.settle();
    swipe = app.messages[0].swipes[0];
    assert.deepEqual(swipe.rounds[0].segments.map(segment => segment.type), ['reasoning', 'text']);
    assert.deepEqual(swipe.continueFrom, { round: 0, segment: 2 });
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('edits text joined across continuation reasoning while preserving reasoning', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [messageFixture({
    id: 'm_cont',
    swipes: [{
      id: 's_cont',
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [roundFixture({
        segments: [
          textSegment('Prefix', { id: 'seg_prefix' }),
          reasoningSegment('Think again.', { id: 'seg_think' }),
          textSegment(' continued', { id: 'seg_cont' })
        ]
      })]
    }]
  })];
  const handle = await setupExtension(harness, 'message-editing', { name: 'Message Editing' });
  try {
    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    await edit.methods.edit.call({ index: 0 });
    const body = messageBodyRenderers.find(item => item.id === 'message-editing.body').component;
    const firstBlocks = body.computed.blocksForPart.call({ partIndex: 0 });
    assert.deepEqual(firstBlocks.map(block => [block.key, block.text]), [['0', 'Prefix continued']]);
    const secondBlocks = body.computed.blocksForPart.call({ partIndex: 2 });
    assert.deepEqual(secondBlocks, []);
    body.methods.onBlockInput.call({}, { key: '0' }, { target: { value: 'Edited prefix continued' } });
    await edit.methods.save.call({ index: 0 });
    await harness.settle();

    const swipe = app.messages[0].swipes[0];
    assert.deepEqual(swipe.rounds[0].segments.map(segment => segment.type), ['text', 'reasoning', 'text']);
    assert.equal(swipe.rounds[0].segments[0].raw, 'Edited prefix');
    assert.equal(swipe.rounds[0].segments[0].edited, true);
    assert.equal(swipe.rounds[0].segments[1].raw, 'Think again.');
    assert.equal(swipe.rounds[0].segments[2].raw, ' continued');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('editing text materializes inline macros and saving unchanged text repairs unparsed macros', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [messageFixture({
    id: 'm_macro',
    swipes: [{
      id: 's_macro',
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [roundFixture({ segments: [textSegment('Hello.', { id: 'seg_hello' })] })]
    }]
  })];
  let executed = 0;
  const previewed = [];
  const handle = await setupExtension(harness, 'message-editing', { name: 'Message Editing' });
  const unregister = registerTool({
    id: 'stamp',
    name: 'stamp',
    inline: true,
    description: 'Stamp a label.',
    parameters: {
      type: 'object',
      properties: { label: { type: 'string' } },
      required: ['label'],
      additionalProperties: false
    },
    preview(args) {
      previewed.push(args.label);
      return { display: `Shown ${args.label}`, data: { label: args.label } };
    },
    execute() {
      executed += 1;
      return '';
    }
  });
  try {
    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    const body = messageBodyRenderers.find(item => item.id === 'message-editing.body').component;
    await edit.methods.edit.call({ index: 0 });
    body.methods.onBlockInput.call({}, { key: '0' }, {
      target: { value: 'Hello <stamp>{"label":"x"}</stamp> there.' }
    });
    await edit.methods.save.call({ index: 0 });
    await harness.settle();

    let round = app.messages[0].swipes[0].rounds[0];
    assert.equal(executed, 0);
    assert.equal(round.segments[0].raw, 'Hello <stamp>{"label":"x"}</stamp> there.');
    assert.equal(round.inlineExecutions.length, 1);
    assert.equal(round.inlineExecutions[0].name, 'stamp');
    assert.deepEqual(round.inlineExecutions[0].arguments, { label: 'x' });
    assert.equal(round.inlineExecutions[0].display, 'Shown x');
    assert.deepEqual(round.inlineExecutions[0].data, { label: 'x' });
    const rendered = app.messageParts(app.messages[0]).find(part => part.type === 'tool' && part.name === 'stamp');
    assert.ok(rendered);
    assert.equal(rendered.display, 'Shown x');
    assert.deepEqual(rendered.data, { label: 'x' });

    await edit.methods.edit.call({ index: 0 });
    assert.deepEqual(
      body.computed.blocksForPart.call({}).map(block => block.text),
      ['Hello <stamp>{"label":"x"}</stamp> there.']
    );
    body.methods.onBlockInput.call({}, { key: '0' }, {
      target: { value: 'Hello <stamp>{"label":"z"}</stamp> there.' }
    });
    await edit.methods.save.call({ index: 0 });
    await harness.settle();
    round = app.messages[0].swipes[0].rounds[0];
    assert.equal(round.inlineExecutions.length, 1);
    assert.deepEqual(round.inlineExecutions[0].arguments, { label: 'z' });
    assert.equal(round.inlineExecutions[0].display, 'Shown z');
    assert.equal(round.inlineExecutions[0].id.includes('ie_edited'), true);

    const raw = '<stamp>{"label":"y"}</stamp>';
    app.messages = [messageFixture({
      id: 'm_raw_macro',
      swipes: [{
        id: 's_raw_macro',
        speaker: { id: 'iris', name: 'Iris' },
        rounds: [roundFixture({ segments: [textSegment(raw, { id: 'seg_raw' })] })]
      }]
    })];
    await edit.methods.edit.call({ index: 0 });
    await edit.methods.save.call({ index: 0 });
    await harness.settle();

    round = app.messages[0].swipes[0].rounds[0];
    assert.equal(round.segments[0].raw, raw);
    assert.equal(round.inlineExecutions.length, 1);
    assert.deepEqual(round.inlineExecutions[0].arguments, { label: 'y' });
    assert.deepEqual(previewed, ['x', 'z', 'y']);
    assert.equal(executed, 0);
    assert.ok(app.messageParts(app.messages[0]).some(part => part.type === 'tool' && part.name === 'stamp' && part.display === 'Shown y'));
  } finally {
    unregister();
    await handle.close();
    await harness.dispose();
  }
});
