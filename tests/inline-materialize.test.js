import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { registerTool } from '../public/extension-core/tools.js';
import {
  materializeMessageInline,
  materializeSwipeInline,
  withMaterializedInlineMacros
} from '../public/inline-materialize.js';
import { messageInvariantErrors } from '../public/message-schema.js';
import {
  messageFixture,
  roundFixture,
  textSegment,
  userMessageFixture
} from './support/message-fixtures.js';

function stampTool() {
  const calls = { preview: 0, execute: 0 };
  const tool = {
    name: 'stamp',
    inline: true,
    stripFromDisplay: true,
    parameters: {
      type: 'object',
      properties: { label: { type: 'string' } },
      required: ['label'],
      additionalProperties: false
    },
    preview(args, part) {
      calls.preview += 1;
      return { display: `Shown ${args.label}`, data: { label: args.label, callId: part.callId } };
    },
    execute() {
      calls.execute += 1;
      return '';
    }
  };
  return { tool, calls };
}

test('materializes unparsed macros across assistant swipes and rounds with unique ids', () => {
  const { tool, calls } = stampTool();
  const message = messageFixture({
    id: 'm_macros',
    swipes: [
      {
        id: 'sw_one',
        rounds: [
          roundFixture({ segments: [textSegment('One <stamp>{"label":"a"}</stamp>', { id: 'seg_a' })] }),
          roundFixture({ segments: [textSegment('Two <stamp>{"label":"b"}</stamp>', { id: 'seg_b' })] })
        ]
      },
      {
        id: 'sw_two',
        rounds: [roundFixture({ segments: [textSegment('Three.', { id: 'seg_c' })] })]
      }
    ]
  });
  const result = materializeMessageInline(message, [tool]);
  assert.equal(result.changed, true);
  assert.equal(calls.preview, 2);
  assert.equal(calls.execute, 0);
  const rounds = result.message.swipes[0].rounds;
  assert.deepEqual(rounds[0].inlineExecutions.map(execution => execution.arguments), [{ label: 'a' }]);
  assert.deepEqual(rounds[1].inlineExecutions.map(execution => execution.arguments), [{ label: 'b' }]);
  assert.notEqual(rounds[0].inlineExecutions[0].id, rounds[1].inlineExecutions[0].id);
  assert.equal(rounds[0].inlineExecutions[0].display, 'Shown a');
  assert.deepEqual(rounds[0].inlineExecutions[0].data, {
    label: 'a',
    callId: rounds[0].inlineExecutions[0].id
  });
  assert.equal(result.message.swipes[1].rounds[0].inlineExecutions, undefined);
  assert.deepEqual(messageInvariantErrors(result.message), []);

  const again = materializeMessageInline(result.message, [tool]);
  assert.equal(again.changed, false);
  assert.equal(again.message, result.message);
  assert.equal(calls.preview, 2);
});

test('never materializes macros in user messages or unknown tags', () => {
  const { tool, calls } = stampTool();
  const user = userMessageFixture('<stamp>{"label":"literal"}</stamp>');
  const userResult = materializeMessageInline(user, [tool]);
  assert.equal(userResult.changed, false);
  assert.equal(userResult.message, user);
  assert.equal(calls.preview, 0);

  const assistant = messageFixture({
    swipes: [{
      rounds: [roundFixture({
        segments: [textSegment('<unknown>{"a":1}</unknown> <stamp>{"label":"x"}</stamp>', { id: 'seg_u' })]
      })]
    }]
  });
  const result = materializeMessageInline(assistant, [tool]);
  assert.equal(result.changed, true);
  assert.equal(result.message.swipes[0].rounds[0].inlineExecutions.length, 1);
  assert.equal(result.message.swipes[0].rounds[0].inlineExecutions[0].name, 'stamp');
  assert.equal(calls.preview, 1);
});

test('withMaterializedInlineMacros returns null when nothing changes and keeps untouched messages', () => {
  const { tool } = stampTool();
  const user = userMessageFixture('Hi <stamp>{"label":"user"}</stamp>');
  const assistant = messageFixture({
    swipes: [{ rounds: [roundFixture({ segments: [textSegment('Raw <stamp>{"label":"assistant"}</stamp>', { id: 'seg_a' })] })] }]
  });
  const next = withMaterializedInlineMacros([user, assistant], [tool]);
  assert.ok(Array.isArray(next));
  assert.equal(next[0], user);
  assert.notEqual(next[1], assistant);
  assert.equal(next[1].swipes[0].rounds[0].inlineExecutions.length, 1);
  assert.equal(withMaterializedInlineMacros([user], [tool]), null);
});

test('materializeSwipeInline returns the same swipe when there are no new macros', () => {
  const { tool } = stampTool();
  const swipe = messageFixture({
    swipes: [{ id: 'sw_one', rounds: [roundFixture({ segments: [textSegment('Plain text.', { id: 'seg_plain' })] })] }]
  }).swipes[0];
  const result = materializeSwipeInline(swipe, [tool]);
  assert.equal(result.changed, false);
  assert.equal(result.swipe, swipe);
});

test('opening a chat materializes stored raw assistant macros for display without running execute', async () => {
  const env = createBrowserEnvironment();
  const raw = '<artifact>receipt: thermal\nBody</artifact>';
  const rawMessage = messageFixture({
    id: 'm_open',
    swipes: [{
      id: 'sw_open',
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [roundFixture({ segments: [textSegment(raw, { id: 'seg_open' })] })]
    }]
  });
  env.route('GET', '/api/characters/iris/chats/tavern', () => ({
    header: { chat_metadata: {} },
    revision: 'r1',
    messages: [JSON.parse(JSON.stringify(rawMessage))],
    warnings: []
  }));
  env.route('GET', '/api/characters/iris', () => ({
    character: { id: 'iris', name: 'Iris', first_mes: '', alternate_greetings: [] }
  }));
  chatRoutes(env, { messages: [JSON.parse(JSON.stringify(rawMessage))] });
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.user = { id: 'u1', name: 'Master' };
  app.characterCard = { id: 'iris', name: 'Iris', first_mes: '', alternate_greetings: [] };
  let executed = 0;
  let previewed = 0;
  const unregister = registerTool({
    id: 'artifact',
    name: 'artifact',
    inline: true,
    description: 'Place an artifact.',
    parameters: {
      type: 'object',
      properties: { content: { type: 'string' } },
      required: ['content'],
      additionalProperties: false
    },
    preview(args) {
      previewed += 1;
      return { content: '', display: '', data: { previewed: args.content } };
    },
    execute() {
      executed += 1;
      return '';
    }
  });
  try {
    await app.openChat({ name: 'tavern' });
    await harness.settle();
    assert.equal(previewed, 1);
    assert.equal(executed, 0);
    const round = app.messages[0].swipes[0].rounds[0];
    assert.equal(round.inlineExecutions.length, 1);
    assert.deepEqual(round.inlineExecutions[0].arguments, { content: 'receipt: thermal\nBody' });
    assert.deepEqual(round.inlineExecutions[0].data, { previewed: 'receipt: thermal\nBody' });
    const part = app.messageParts(app.messages[0]).find(item => item.type === 'tool' && item.name === 'artifact');
    assert.ok(part);
    assert.equal(app.savedMessages[0].swipes[0].rounds[0].inlineExecutions, undefined);
  } finally {
    unregister();
    await harness.dispose();
  }
});
