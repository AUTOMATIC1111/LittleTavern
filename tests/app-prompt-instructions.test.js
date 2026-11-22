import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppHarness } from './support/app-harness.js';
import { prepareChat } from './support/chat-fixture.js';
import { DEFAULT_LIFECYCLE_PROMPTS, createDefaultContext } from '../public/context.js';
import { registerContextPrompt } from '../public/extension-core/registry.js';
import { resetExtensionState } from './support/reset.js';

test('appends included extension prompts only for generation and swipes', async () => {
  resetExtensionState();
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} }];
  const doc = createDefaultContext();
  doc.prompts['test.instructions'] = { enabled: true, role: 'system', text: 'APPENDED INSTRUCTION' };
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

test('prompt context view includes generation-only appended prompts', async () => {
  resetExtensionState();
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} }];
  const doc = createDefaultContext();
  doc.prompts['test.view'] = { enabled: true, role: 'system', text: 'VIEW INSTRUCTION' };
  app.contextDoc = doc;
  registerContextPrompt({
    id: 'test.view',
    label: 'View instructions',
    role: 'system',
    text: 'DEFAULT',
    append: true,
    include: context => context.mode === 'generation' || context.mode === 'swipe'
  });

  try {
    const context = await app.extensionBuildMessageContext(0);
    assert.equal(context.messages.at(-1).content, '<System>VIEW INSTRUCTION</System>');
    assert.deepEqual(context.segments.at(-1), { category: 'extension', text: 'VIEW INSTRUCTION' });

    const inspect = await app.assemblePrompt({ mode: 'inspect' });
    assert.notEqual(inspect.messages.at(-1).content, '<System>VIEW INSTRUCTION</System>');
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('uses the default lifecycle prompt while the override is off', async () => {
  resetExtensionState();
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  const doc = createDefaultContext();
  doc.prompts.impersonate = { enabled: false, role: 'system', text: 'CUSTOM IMPERSONATE' };
  app.contextDoc = doc;
  app.contextBaseline = JSON.parse(JSON.stringify(doc));
  app.contextOriginalName = 'default';
  app.contextActive = 'default';
  app.contexts = [{ name: 'default', doc }];

  try {
    assert.deepEqual(app.resolveLifecyclePrompt('impersonate'), {
      role: DEFAULT_LIFECYCLE_PROMPTS.impersonate.role,
      text: DEFAULT_LIFECYCLE_PROMPTS.impersonate.text
    });

    doc.prompts.impersonate.enabled = true;
    assert.deepEqual(app.resolveLifecyclePrompt('impersonate'), {
      role: 'system',
      text: 'CUSTOM IMPERSONATE'
    });

    assert.equal(app.contextPromptRevertable('impersonate'), true);
    app.revertLifecyclePrompt('impersonate');
    assert.equal(doc.prompts.impersonate.text, DEFAULT_LIFECYCLE_PROMPTS.impersonate.text);
    assert.equal(app.contextPromptRevertable('impersonate'), false);
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('uses the character context builder override for prompts', async () => {
  resetExtensionState();
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  app.selectedCharacter = { ...app.selectedCharacter, contextOverride: 'compact' };
  app.messages = [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} }];
  const active = createDefaultContext();
  active.blocks[0].text = 'ACTIVE IDENTITY';
  const compact = createDefaultContext();
  compact.blocks[0].text = 'COMPACT IDENTITY';
  app.contextDoc = active;
  app.contextBaseline = JSON.parse(JSON.stringify(active));
  app.contextOriginalName = 'default';
  app.contextActive = 'default';
  app.contexts = [
    { name: 'default', doc: active },
    { name: 'compact', doc: compact }
  ];

  try {
    const built = await app.assemblePrompt({ mode: 'inspect' });
    assert.ok(built.messages.some(message => typeof message.content === 'string' && message.content.includes('COMPACT IDENTITY')));
    assert.ok(!built.messages.some(message => typeof message.content === 'string' && message.content.includes('ACTIVE IDENTITY')));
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

test('includes the character author note in assembled prompts', async () => {
  resetExtensionState();
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  app.messages = [
    { name: 'Iris', is_user: false, is_system: false, mes: 'One.', extra: {} },
    { name: 'Reader', is_user: true, is_system: false, mes: 'Two.', extra: {} }
  ];
  app.characterCard.authorNote = { enabled: true, text: 'Stay tense.', depth: 1, role: 'system' };

  try {
    const built = await app.assemblePrompt({ mode: 'inspect' });
    assert.deepEqual(built.messages, [
      { role: 'system', content: 'You are Iris. Stay in character.\n\nA radio operator.' },
      { role: 'assistant', content: 'One.' },
      { role: 'system', content: 'Stay tense.' },
      { role: 'user', content: 'Two.' }
    ]);
    assert.deepEqual(built.segments.filter(segment => segment.category === 'author-note'), [
      { category: 'author-note', text: 'Stay tense.' }
    ]);
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});
