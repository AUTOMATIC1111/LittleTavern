import { textMessageFixture } from '../../../tests/support/message-fixtures.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { applyMessageFinalizers, contextBlocks } from '../../../public/extension-core/registry.js';
import { createDefaultContext } from '../../../public/context.js';
import { DEFAULT_INSTRUCTION, DEFAULT_PASSAGE_NOTE } from '../client.js';

test('inserts the style instruction at the top and the passages before the input', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.providers = [{ id: 'test', merge: { adjacent: 'keep', system: 'keep' } }];
  app.activeProviderId = 'test';
  app.contextDoc = createDefaultContext();
  app.messages = [textMessageFixture('Hi', { name: 'Reader', role: 'user' })];
  env.route('GET', '/api/extensions/bookquotes/authors', () => ({
    root: 'B:/books',
    authors: [{ name: 'Stephen King', books: 2 }]
  }));
  env.route('POST', '/api/extensions/bookquotes/passages', () => ({
    root: 'B:/books',
    passages: [
      { author: 'Stephen King', title: 'It', text: 'The rain fell all night and the town slept badly.' },
      { author: 'Stephen King', title: 'Bag of Bones', text: 'He wrote the last line and listened to the empty house.' }
    ]
  }));
  const handle = await setupExtension(harness, 'bookquotes', {
    storage: { authors: ['Stephen King'], count: 2, wordsTotal: 360, skipPercent: 5 }
  });
  await harness.settle();

  try {
    app.ensureContextBlocks(app.contextDoc);
    const built = await app.assemblePrompt({ mode: 'generation', inputIndexMode: 'last-user' });
    assert.equal(built.messages[0].role, 'system');
    assert.equal(built.messages[0].content, DEFAULT_INSTRUCTION);

    const passageIndex = built.messages.findIndex(message => (
      typeof message.content === 'string' && message.content.includes('<Passage>\nThe rain fell all night')
    ));
    assert.notEqual(passageIndex, -1);
    assert.equal(built.messages[passageIndex].role, 'system');
    assert.ok(built.messages[passageIndex].content.startsWith(`<Style>\n${DEFAULT_PASSAGE_NOTE.trim()}`));
    assert.match(built.messages[passageIndex].content, /<Passage>\nThe rain fell all night/);
    assert.match(built.messages[passageIndex].content, /<Passage>\nHe wrote the last line/);
    assert.match(built.messages[passageIndex].content, /<\/Style>\n$/);
    assert.equal(built.messages.at(-1).role, 'user');
    assert.equal(built.messages.at(-1).content, 'Hi');

    const impersonate = await app.assemblePrompt({ mode: 'impersonate' });
    assert.equal(impersonate.messages[0].content, DEFAULT_INSTRUCTION);
    assert.equal(impersonate.messages.some(message => (
      typeof message.content === 'string' && message.content.includes('The rain fell all night')
    )), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('reuses the recorded passage block when inspecting a finished message', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.providers = [{ id: 'test', merge: { adjacent: 'keep', system: 'keep' } }];
  app.activeProviderId = 'test';
  app.contextDoc = createDefaultContext();
  env.route('GET', '/api/extensions/bookquotes/authors', () => ({
    root: 'B:/books',
    authors: [{ name: 'Stephen King', books: 2 }]
  }));
  env.route('POST', '/api/extensions/bookquotes/passages', () => ({
    root: 'B:/books',
    passages: [
      { author: 'Stephen King', title: 'It', text: 'The rain fell all night and the town slept badly.' },
      { author: 'Stephen King', title: 'Bag of Bones', text: 'He wrote the last line and listened to the empty house.' }
    ]
  }));
  const handle = await setupExtension(harness, 'bookquotes', {
    storage: { authors: ['Stephen King'], count: 2, wordsTotal: 360, skipPercent: 5 }
  });
  await harness.settle();

  try {
    app.ensureContextBlocks(app.contextDoc);
    const chat = app.chatInfo();
    const block = contextBlocks.find(item => item.id === 'bookquotes.instruction');
    const rendered = block.render({ chat, mode: 'generation' }, block);
    const finalized = applyMessageFinalizers({
      text: 'A reply.',
      parts: [],
      chat,
      speaker: null,
      group: false
    });
    assert.equal(finalized.extra.bookquotes.text, rendered);

    app.messages = [textMessageFixture('A reply.', {
      speaker: { name: 'Iris' },
      swipeExtensions: { bookquotes: finalized.extra.bookquotes }
    })];
    const context = await app.extensionBuildMessageContext(0);
    assert.ok(context.messages.some(message => message.content === rendered));
    assert.ok(context.messages.some(message => message.content === DEFAULT_INSTRUCTION));
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
