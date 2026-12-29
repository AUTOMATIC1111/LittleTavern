import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReactive, reactive } from 'vue';
import {
  addMessageImage,
  collectMessageImages,
  cloneMessage,
  mergeNumericObjects,
  mergeTimings,
  messageChangeOps,
  messageImageRecords,
  normalizeToolOutput,
  removeMessageImageRecord
} from '../public/chat-messages.js';
import { withGreetingSwipes, withGroupGreetingSwipes } from '../public/chat-messages.js';
import { createCanonicalGreetingMessage } from '../public/greetings.js';
import { messageInvariantErrors } from '../public/message-schema.js';
import {
  activeSwipeOf,
  messageDisplayText
} from '../public/message-view.js';
import {
  imageFixture,
  inlineExecutionFixture,
  messageFixture,
  reasoningSegment,
  roundFixture,
  textSegment,
  toolFixture,
  userMessageFixture
} from './support/message-fixtures.js';

test('clones reactive messages to plain objects and compares snapshot changes', () => {
  const source = messageFixture({
    id: 'm_reactive',
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [{
        segments: [
          reasoningSegment('Think.', { tokens: [{ token: 'Think.', logprob: -0.1 }] }),
          textSegment('Hello.', { tokens: [{ token: 'Hello.', logprob: -0.2, alternatives: [{ token: 'Hi', logprob: -0.5 }] }] })
        ]
      }]
    }]
  });
  const live = reactive(source);
  const cloned = cloneMessage(live);
  assert.equal(isReactive(cloned), false);
  assert.equal(isReactive(cloned.swipes[0]), false);
  assert.deepEqual(cloned, source);
  assert.deepEqual(messageChangeOps([cloned], [live]), []);
  const edited = reactive(messageFixture({
    ...source,
    swipes: [{ ...source.swipes[0], rounds: [{ segments: [textSegment('Changed.')] }] }]
  }));
  const ops = messageChangeOps([cloned], [edited]);
  assert.equal(ops.length, 1);
  assert.equal(ops[0].index, 0);
  assert.equal(ops[0].insert[0].id, 'm_reactive');
});

test('collects and adds message images', () => {
  const user = messageFixture({
    role: 'user',
    name: 'Reader',
    attachments: { images: [imageFixture({ id: 'a', path: '/images/a.png' })] },
    swipes: [{ rounds: [{ segments: [textSegment('Hello.')] }] }]
  });
  const assistant = messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [{ segments: [textSegment('Hello.')] }],
      images: [imageFixture({ id: 'b', path: '/images/b.png' })]
    }]
  });
  assert.deepEqual([...collectMessageImages([user, assistant]).keys()], ['a', 'b']);

  const nextUser = addMessageImage(user, imageFixture({ id: 'c', path: '/images/c.png' }));
  assert.deepEqual(nextUser.attachments.images.map(image => image.id), ['a', 'c']);
  assert.deepEqual([...collectMessageImages([nextUser]).keys()], ['a', 'c']);

  const nextAssistant = addMessageImage(assistant, imageFixture({ id: 'c', path: '/images/c.png' }));
  assert.deepEqual(activeSwipeOf(nextAssistant).images.map(image => image.id), ['b', 'c']);

  const removedAssistant = removeMessageImageRecord(nextAssistant, 'b');
  assert.deepEqual(activeSwipeOf(removedAssistant).images.map(image => image.id), ['c']);
  const removedAll = removeMessageImageRecord(removedAssistant, 'c');
  assert.equal(activeSwipeOf(removedAll).images, undefined);
  assert.deepEqual(messageImageRecords(removedAll), []);
});

test('removing a tool image clears tool and inline execution image links', () => {
  const message = messageFixture({
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [
        roundFixture({
          segments: [
            reasoningSegment('Think.'),
            textSegment('Look.', { id: 'seg_look' })
          ],
          tools: [
            toolFixture({ callId: 'call_paint', name: 'paint', arguments: '{}', result: 'ok', imageIds: ['img_tool'] }),
            toolFixture({ callId: 'call_other', name: 'paint', arguments: '{}', result: 'ok', imageIds: ['img_other'] })
          ],
          inlineExecutions: [
            inlineExecutionFixture({
              id: 'ie_note',
              name: 'note',
              arguments: {},
              anchor: {
                start: { segmentId: 'seg_look', offset: 0 },
                end: { segmentId: 'seg_look', offset: 4 }
              },
              imageIds: ['img_inline']
            })
          ]
        })
      ],
      images: [
        imageFixture({ id: 'img_tool' }),
        imageFixture({ id: 'img_other' }),
        imageFixture({ id: 'img_inline' })
      ]
    }]
  });

  const withoutTool = removeMessageImageRecord(message, 'img_tool');
  const swipeAfterTool = activeSwipeOf(withoutTool);
  assert.equal(swipeAfterTool.rounds[0].tools[0].imageIds, undefined);
  assert.deepEqual(swipeAfterTool.rounds[0].tools[1].imageIds, ['img_other']);
  assert.deepEqual(swipeAfterTool.rounds[0].inlineExecutions[0].imageIds, ['img_inline']);
  assert.deepEqual(swipeAfterTool.images.map(image => image.id), ['img_other', 'img_inline']);
  assert.deepEqual(messageInvariantErrors(withoutTool), []);

  const withoutInline = removeMessageImageRecord(withoutTool, 'img_inline');
  const swipeAfterInline = activeSwipeOf(withoutInline);
  assert.equal(swipeAfterInline.rounds[0].inlineExecutions[0].imageIds, undefined);
  assert.deepEqual(swipeAfterInline.images.map(image => image.id), ['img_other']);
  assert.deepEqual(messageInvariantErrors(withoutInline), []);
});

test('merges numeric usage and timing objects', () => {
  assert.deepEqual(
    mergeNumericObjects({ prompt: 2, nested: { a: 1 } }, { prompt: 3, nested: { a: 2, b: 1 }, model: 'x' }),
    { prompt: 5, nested: { a: 3, b: 1 }, model: 'x' }
  );

  assert.deepEqual(
    mergeTimings(
      { prompt_n: 10, prompt_ms: 500, predicted_n: 5, predicted_ms: 250, cache_n: 2 },
      { prompt_n: 10, prompt_ms: 500, predicted_n: 5, predicted_ms: 250, cache_n: 3, total_n: 30 }
    ),
    {
      prompt_n: 20,
      prompt_ms: 1000,
      predicted_n: 10,
      predicted_ms: 500,
      cache_n: 5,
      total_n: 30,
      prompt_per_second: 20,
      predicted_per_second: 20
    }
  );
});

test('normalizes tool output shapes', () => {
  assert.deepEqual(normalizeToolOutput('ok'), {
    content: 'ok',
    display: 'ok',
    error: '',
    data: null,
    images: []
  });

  assert.deepEqual(normalizeToolOutput({
    content: { value: 1 },
    data: { rows: 2 },
    error: '',
    images: [
      { base64: 'abc', mime: 'image/jpeg', width: 4, height: 5 },
      { base64: '' },
      { mime: 'image/png' }
    ]
  }), {
    content: '{"value":1}',
    display: '{"value":1}',
    error: '',
    data: { rows: 2 },
    images: [{ base64: 'abc', mime: 'image/jpeg', width: 4, height: 5 }]
  });

  assert.deepEqual(normalizeToolOutput({ error: 'Nope' }), {
    content: 'Error: Nope',
    display: 'Nope',
    error: 'Nope',
    data: null,
    images: []
  });
});

test('moves greeting variants into swipes', () => {
  const message = messageFixture({
    name: 'Iris',
    swipes: [{
      speaker: { name: 'Iris' },
      rounds: [{ segments: [textSegment('First.')] }]
    }]
  });
  const migrated = withGreetingSwipes([message], { first_mes: 'First.', alternate_greetings: ['Second.', 'First.'] });

  assert.equal(migrated.length, 1);
  assert.deepEqual(migrated[0].swipes.map(swipe => messageDisplayText({ ...migrated[0], activeSwipeId: swipe.id })), ['First.', 'Second.']);
  assert.equal(migrated[0].activeSwipeId, message.activeSwipeId);
  assert.equal(withGreetingSwipes([message, message], { first_mes: 'First.' }), null);
  assert.equal(withGreetingSwipes([userMessageFixture('First.')], { first_mes: 'First.' }), null);
  assert.equal(withGreetingSwipes([message], { first_mes: 'First.' }), null);
});

test('materializes greeting images from the card onto greeting swipes', () => {
  const image = imageFixture({ id: 'img_greeting', path: '/images/img_greeting.png', modelVisible: true, fullsize: true });
  const message = createCanonicalGreetingMessage('Iris', ['First.']);
  const migrated = withGreetingSwipes([message], { first_mes: 'First.', greeting_images: [[image]] });
  const swipe = activeSwipeOf(migrated[0]);
  assert.equal(swipe.images.length, 1);
  assert.equal(swipe.images[0].id, image.id);
  assert.equal(swipe.images[0].modelVisible, true);
  assert.equal(swipe.images[0].fullsize, true);

  const created = createCanonicalGreetingMessage('Iris', [{ text: 'First.', images: [image] }]);
  assert.deepEqual(activeSwipeOf(created).images.map(item => item.id), [image.id]);
  assert.deepEqual(messageInvariantErrors(created), []);
});

test('maps duplicate greeting texts to their own images', () => {
  const first = imageFixture({ id: 'img_greeting_a', path: '/images/img_greeting_a.png', modelVisible: true });
  const second = imageFixture({ id: 'img_greeting_b', path: '/images/img_greeting_b.png', modelVisible: true });
  const message = createCanonicalGreetingMessage('Iris', ['Hello.', 'Hello.']);
  const migrated = withGreetingSwipes([message], {
    first_mes: 'Hello.',
    alternate_greetings: ['Hello.'],
    greeting_images: [[first], [second]]
  });
  const swipes = migrated[0].swipes;
  assert.deepEqual(swipes[0].images.map(item => item.id), [first.id]);
  assert.deepEqual(swipes[1].images.map(item => item.id), [second.id]);
});

test('adds duplicate greeting texts with distinct images as separate swipes', () => {
  const first = imageFixture({ id: 'img_greeting_a', path: '/images/img_greeting_a.png', modelVisible: true });
  const second = imageFixture({ id: 'img_greeting_b', path: '/images/img_greeting_b.png', modelVisible: true });
  const message = createCanonicalGreetingMessage('Iris', ['']);
  const migrated = withGreetingSwipes([message], {
    first_mes: '',
    alternate_greetings: [''],
    greeting_images: [[first], [second]]
  });
  assert.equal(migrated[0].swipes.length, 2);
  assert.deepEqual(migrated[0].swipes.map(swipe => swipe.images?.map(item => item.id) || []), [[first.id], [second.id]]);
});

test('merges group greeting swipes only when they add or change swipes', () => {
  const groups = [
    { speaker: { id: 'alice', name: 'Alice' }, greetings: ['One.'] },
    { speaker: { id: 'bob', name: 'Bob' }, greetings: ['Two.'] }
  ];
  const message = messageFixture({
    swipes: [{
      speaker: { id: 'alice', name: 'Alice' },
      rounds: [{ segments: [textSegment('One.')] }]
    }]
  });
  const merged = withGroupGreetingSwipes([message], groups);
  assert.equal(merged[0].swipes.length, 2);
  assert.deepEqual(merged[0].swipes[1].speaker, { id: 'bob', name: 'Bob' });
  assert.ok(merged[0].swipes.some(swipe => swipe.id === merged[0].activeSwipeId));
  assert.equal(messageDisplayText({ ...merged[0], activeSwipeId: merged[0].swipes[1].id }), 'Two.');
  assert.equal(withGroupGreetingSwipes(merged, groups), null);
});

test('skips group greeting merging when the message has stored inline executions', () => {
  const groups = [{ speaker: { id: 'bob', name: 'Bob' }, greetings: ['Two.'] }];
  const segment = textSegment('One.', { id: 'seg' });
  const message = messageFixture({
    swipes: [{
      rounds: [{
        segments: [segment],
        inlineExecutions: [{
          name: 'note',
          arguments: {},
          anchor: { start: { segmentId: 'seg', offset: 0 }, end: { segmentId: 'seg', offset: 1 } }
        }]
      }]
    }]
  });
  assert.equal(withGroupGreetingSwipes([message], groups), null);
});

test('creates a draft greeting message with swipes', () => {
  const message = createCanonicalGreetingMessage('Iris', ['Hello.', 'Again.']);
  assert.equal(message.role, 'assistant');
  assert.equal(message.swipes.length, 2);
  assert.equal(message.activeSwipeId, message.swipes[0].id);
  assert.equal(messageDisplayText(message), 'Hello.');
  assert.deepEqual(message.swipes.map(swipe => swipe.speaker), [{ name: 'Iris' }, { name: 'Iris' }]);
  assert.equal((message.swipes[0].rounds[0].segments[0]).raw, 'Hello.');
});

test('materializes inline macros in kicked-off and added card greetings', () => {
  let previews = 0;
  const tool = {
    name: 'artifact',
    inline: true,
    stripFromDisplay: true,
    parameters: {
      type: 'object',
      properties: { content: { type: 'string' } },
      required: ['content'],
      additionalProperties: false
    },
    preview(args) {
      previews += 1;
      return { content: '', display: '', data: { content: args.content } };
    },
    execute() {
      throw new Error('Greeting materialization must not execute inline tools');
    }
  };
  const firstRaw = '<artifact>one</artifact>';
  const message = createCanonicalGreetingMessage('Iris', [firstRaw], null, { inlineTools: [tool] });
  assert.equal(previews, 1);
  assert.equal(message.swipes[0].rounds[0].inlineExecutions.length, 1);
  assert.deepEqual(message.swipes[0].rounds[0].inlineExecutions[0].arguments, { content: 'one' });
  assert.deepEqual(messageInvariantErrors(message), []);

  const merged = withGreetingSwipes([message], {
    first_mes: firstRaw,
    alternate_greetings: ['<artifact>two</artifact>']
  }, { inlineTools: [tool] });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].swipes.length, 2);
  assert.equal(previews, 2);
  const added = merged[0].swipes[1].rounds[0];
  assert.equal(added.inlineExecutions.length, 1);
  assert.deepEqual(added.inlineExecutions[0].arguments, { content: 'two' });
  assert.deepEqual(messageInvariantErrors(merged[0]), []);
});

test('builds index operations for a changed message in place', () => {
  const baseline = Array.from({ length: 5 }, (_, index) => messageFixture({
    id: `msg_${index}`,
    swipes: [{
      speaker: { name: index % 2 === 0 ? 'Iris' : 'Master' },
      rounds: [{ segments: [textSegment(`Message ${index}`)] }]
    }]
  }));
  const current = baseline.slice();
  current[2] = cloneMessage(baseline[2]);
  current[2].swipes[0].rounds[0].segments[0].raw = 'Changed message';

  const ops = messageChangeOps(baseline, current);
  assert.equal(ops.length, 1);
  assert.equal(ops[0].index, 2);
  assert.equal(ops[0].delete, 1);
  assert.deepEqual(ops[0].insert, [current[2]]);
  assert.deepEqual(messageChangeOps(baseline, baseline), []);
});

test('builds separate operations for scattered changes of equal length', () => {
  const baseline = Array.from({ length: 6 }, (_, index) => messageFixture({
    id: `msg_${index}`,
    swipes: [{ rounds: [{ segments: [textSegment(`Message ${index}`)] }] }]
  }));
  const current = baseline.slice();
  current[1] = cloneMessage(baseline[1]);
  current[1].swipes[0].rounds[0].segments[0].raw = 'Changed one';
  current[4] = cloneMessage(baseline[4]);
  current[4].swipes[0].rounds[0].segments[0].raw = 'Changed four';

  const ops = messageChangeOps(baseline, current);
  assert.deepEqual(ops.map(op => op.index), [1, 4]);
  assert.deepEqual(ops.map(op => op.insert[0].swipes[0].rounds[0].segments[0].raw), ['Changed one', 'Changed four']);
  assert.ok(ops.every(op => op.delete === 1));
});

test('builds delete and insert operations when the message count changes', () => {
  const baseline = [0, 1, 2].map(index => messageFixture({
    id: `msg_${index}`,
    swipes: [{ rounds: [{ segments: [textSegment(`Message ${index + 1}`)] }] }]
  }));

  const deleted = messageChangeOps(baseline, [baseline[0], baseline[2]]);
  assert.deepEqual(deleted, [{ index: 1, delete: 1, insert: [] }]);

  const insertedMessage = messageFixture({
    id: 'msg_new',
    swipes: [{ rounds: [{ segments: [textSegment('New')] }] }]
  });
  const inserted = messageChangeOps(baseline, [baseline[0], insertedMessage, baseline[1], baseline[2]]);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].index, 1);
  assert.equal(inserted[0].delete, 0);
  assert.equal(inserted[0].insert[0], insertedMessage);
  assert.deepEqual(messageChangeOps(baseline, baseline.map(message => cloneMessage(message))), []);
});
