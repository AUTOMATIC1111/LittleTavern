import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppHarness } from './support/app-harness.js';
import { prepareChat } from './support/chat-fixture.js';
import { createDefaultContext } from '../public/context.js';
import { registerContextPrompt } from '../public/extension-core/registry.js';
import { resetExtensionState } from './support/reset.js';

test('appends included extension prompts only for generation and swipes', async () => {
  resetExtensionState();
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} }];
  const doc = createDefaultContext();
  doc.prompts['test.instructions'] = { role: 'system', text: 'APPENDED INSTRUCTION' };
  app.contextDoc = doc;
  registerContextPrompt({
    id: 'test.instructions',
    label: 'Test instructions',
    role: 'system',
    text: 'DEFAULT',
    append: true,
    include: context => context.mode === 'generation' || context.mode === 'swipe'
  });

  try {
    const generation = await app.assemblePrompt({ mode: 'generation' });
    assert.equal(generation.messages.at(-1).content, '<System>APPENDED INSTRUCTION</System>');
    assert.deepEqual(generation.segments.at(-1), { category: 'extension', text: 'APPENDED INSTRUCTION' });

    const swipe = await app.assemblePrompt({ mode: 'swipe' });
    assert.equal(swipe.messages.at(-1).content, '<System>APPENDED INSTRUCTION</System>');

    const inspect = await app.assemblePrompt({ mode: 'inspect' });
    assert.notEqual(inspect.messages.at(-1).content, '<System>APPENDED INSTRUCTION</System>');
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('skips card post-history instructions when requested', async () => {
  resetExtensionState();
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  app.characterCard = {
    id: 'iris',
    name: 'Iris',
    description: 'A radio operator.',
    post_history_instructions: 'CARD POST HISTORY'
  };
  app.messages = [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} }];
  app.contextDoc = createDefaultContext();

  try {
    const normal = await app.assemblePrompt({ mode: 'inspect' });
    assert.ok(normal.messages.some(message => typeof message.content === 'string' && message.content.includes('CARD POST HISTORY')));

    const skipped = await app.assemblePrompt({ mode: 'inspect', skipPostHistory: true });
    assert.ok(!skipped.messages.some(message => typeof message.content === 'string' && message.content.includes('CARD POST HISTORY')));
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});
