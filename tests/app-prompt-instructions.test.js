import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppHarness } from './support/app-harness.js';
import { prepareChat } from './support/chat-fixture.js';
import { DEFAULT_LIFECYCLE_PROMPTS, createDefaultContext } from '../public/context.js';
import { enabledExtensionIds, registerContextBlock, registerContextPrompt } from '../public/extension-core/registry.js';
import { registerTool } from '../public/extension-core/tools.js';
import { deleteOptionSource, setOptionSource } from '../public/prompt-options.js';
import { resetExtensionState } from './support/reset.js';

function keepAdjacent(app) {
  app.providers = [{ id: 'test', merge: { adjacent: 'keep' } }];
  app.activeProviderId = 'test';
}

test('appends included extension prompts only for generation', async () => {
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
    include: context => context.mode === 'generation'
  });

  try {
    const generation = await app.assemblePrompt({ mode: 'generation' });
    assert.match(generation.messages.at(-1).content, /<System>APPENDED INSTRUCTION<\/System>$/);
    assert.deepEqual(generation.segments.at(-1), { category: 'extension', text: 'APPENDED INSTRUCTION' });

    const inspect = await app.assemblePrompt({ mode: 'inspect' });
    assert.doesNotMatch(inspect.messages.at(-1).content, /APPENDED INSTRUCTION/);
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('renders inline definitions at their field and falls back to the start', async () => {
  resetExtensionState();
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} }];
  const doc = createDefaultContext();
  keepAdjacent(app);
  doc.prompts['test.inline'] = { enabled: true, role: 'system', text: 'INLINE DEFINITION' };
  app.contextDoc = doc;
  registerContextPrompt({
    id: 'test.inline',
    label: 'Inline definition',
    role: 'system',
    text: 'DEFAULT',
    inline: true,
    include: context => context.mode === 'generation'
  });

  try {
    const atField = await app.assemblePrompt({ mode: 'generation' });
    assert.deepEqual(atField.messages.slice(0, 2), [
      { role: 'system', content: 'You are Iris. Stay in character.' },
      { role: 'system', content: 'INLINE DEFINITION' }
    ]);

    doc.blocks = doc.blocks.filter(block => block.field !== 'inline.definitions');
    const fallback = await app.assemblePrompt({ mode: 'generation' });
    assert.deepEqual(fallback.messages.slice(0, 2), [
      { role: 'system', content: 'INLINE DEFINITION' },
      { role: 'system', content: 'You are Iris. Stay in character.' }
    ]);

    doc.blocks.push({ id: 'definitions', kind: 'field', enabled: false, role: 'system', label: '', field: 'inline.definitions', before: '', after: '', text: '' });
    const disabled = await app.assemblePrompt({ mode: 'generation' });
    assert.equal(disabled.messages.some(message => message.content === 'INLINE DEFINITION'), false);
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('places required extension blocks only in their modes and resolves getopt', async () => {
  resetExtensionState();
  enabledExtensionIds.add('autosuggest');
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} }];
  const doc = createDefaultContext();
  app.contextDoc = doc;
  setOptionSource('autosuggest', { count: 6 });
  registerContextBlock({
    id: 'autosuggest.nudge',
    label: 'Autosuggest nudge',
    text: 'Write {{getopt::autosuggest.count}} suggestions.',
    role: 'system',
    place: 'beforeInput',
    removable: false,
    modes: ['generation']
  });
  app.ensureContextBlocks(doc);

  try {
    const nudge = doc.blocks.find(block => block.kind === 'autosuggest.nudge');
    assert.ok(nudge);
    assert.equal(doc.blocks.indexOf(nudge), doc.blocks.findIndex(block => block.kind === 'input') - 1);

    const generation = await app.assemblePrompt({ mode: 'generation' });
    assert.ok(generation.messages.some(message => typeof message.content === 'string' && message.content.includes('Write 6 suggestions.')));

    const impersonate = await app.assemblePrompt({ mode: 'impersonate' });
    assert.equal(impersonate.messages.some(message => typeof message.content === 'string' && message.content.includes('Write 6 suggestions.')), false);
  } finally {
    deleteOptionSource('autosuggest');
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
    include: context => context.mode === 'generation'
  });

  try {
    const context = await app.extensionBuildMessageContext(0);
    assert.match(context.messages.at(-1).content, /<System>VIEW INSTRUCTION<\/System>$/);
    assert.deepEqual(context.segments.at(-1), { category: 'extension', text: 'VIEW INSTRUCTION' });

    const inspect = await app.assemblePrompt({ mode: 'inspect' });
    assert.doesNotMatch(inspect.messages.at(-1).content, /VIEW INSTRUCTION/);
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('renders a dynamic extension block during prompt assembly', async () => {
  resetExtensionState();
  enabledExtensionIds.add('test');
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} }];
  const doc = createDefaultContext();
  app.contextDoc = doc;
  const modes = [];
  let rendered = 'DYNAMIC ONE';
  registerContextBlock({
    id: 'test.dynamic',
    label: 'Dynamic block',
    text: 'STATIC',
    role: 'system',
    render(context) {
      modes.push(context.mode);
      return rendered;
    }
  });
  app.ensureContextBlocks(doc);

  try {
    const first = await app.assemblePrompt({ mode: 'generation' });
    assert.ok(first.messages.some(message => String(message.content).includes('DYNAMIC ONE')));
    assert.equal(modes.at(-1), 'generation');

    rendered = 'DYNAMIC TWO';
    const second = await app.assemblePrompt({ mode: 'inspect' });
    assert.ok(second.messages.some(message => String(message.content).includes('DYNAMIC TWO')));
    assert.equal(modes.at(-1), 'generation');
    assert.equal(doc.blocks.find(block => block.kind === 'test.dynamic').text, 'STATIC');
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

test('keeps inline tool definitions in impersonation prompts', async () => {
  resetExtensionState();
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} }];
  app.contextDoc = createDefaultContext();
  app.toolsDraft = { inline_note: true };
  const unregister = registerTool({
    id: 'inline_note',
    name: 'inline_note',
    inline: true,
    description: 'Take an inline note.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    execute() {
      return 'noted';
    }
  });

  try {
    const generation = await app.assemblePrompt({ mode: 'generation' });
    const impersonate = await app.assemblePrompt({ mode: 'impersonate' });
    const definitions = generation.messages.find(message => (
      typeof message.content === 'string' && message.content.includes('inline_note: Take an inline note.')
    ));
    assert.ok(definitions);
    assert.ok(impersonate.messages.some(message => message.content === definitions.content));
  } finally {
    unregister();
    await harness.dispose();
    resetExtensionState();
  }
});

test('uses the macro definitions and single macro wrappers with their role', async () => {
  resetExtensionState();
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} }];
  const doc = createDefaultContext();
  keepAdjacent(app);
  const macroBlock = doc.blocks.find(block => block.kind === 'macros');
  macroBlock.before = '<Macros>\nCUSTOM INTRO\n\nWrite exactly like this:\n{{macro_example}}\n\n';
  macroBlock.after = '\nCUSTOM END\n</Macros>';
  macroBlock.itemBefore = '<Macro>\n';
  macroBlock.itemAfter = '\n</Macro>\n';
  macroBlock.role = 'assistant';
  app.contextDoc = doc;
  app.toolsDraft = { inline_note: true };
  const unregister = registerTool({
    id: 'inline_note',
    name: 'inline_note',
    inline: true,
    description: 'Take an inline note.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    execute() {
      return 'noted';
    }
  });

  try {
    const built = await app.assemblePrompt({ mode: 'generation' });
    const definitions = built.messages.find(message => (
      typeof message.content === 'string' && message.content.includes('inline_note: Take an inline note.')
    ));
    assert.ok(definitions);
    assert.equal(definitions.role, 'assistant');
    assert.match(definitions.content, /^<Macros>\nCUSTOM INTRO/);
    assert.doesNotMatch(definitions.content, /You can include scene macros/);
    assert.match(definitions.content, /Write exactly like this:\n<inline_note>example<\/inline_note>/);
    assert.doesNotMatch(definitions.content, /\{\{macro_example\}\}/);
    assert.match(definitions.content, /<Macro>\ninline_note: Take an inline note\./);
    assert.match(definitions.content, /<\/Macro>\n\nCUSTOM END\n<\/Macros>$/);
  } finally {
    unregister();
    await harness.dispose();
    resetExtensionState();
  }
});

test('uses the default macro wrappers from the macros block', async () => {
  resetExtensionState();
  const harness = createAppHarness({ mount: false });
  const app = prepareChat(harness);
  app.messages = [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi', extra: {} }];
  const doc = createDefaultContext();
  keepAdjacent(app);
  app.contextDoc = doc;
  app.toolsDraft = { inline_note: true };
  const unregister = registerTool({
    id: 'inline_note',
    name: 'inline_note',
    inline: true,
    description: 'Take an inline note.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    execute() {
      return 'noted';
    }
  });

  try {
    const built = await app.assemblePrompt({ mode: 'generation' });
    const definitions = built.messages.find(message => (
      typeof message.content === 'string' && message.content.includes('inline_note: Take an inline note.')
    ));
    assert.ok(definitions);
    assert.equal(definitions.role, 'system');
    assert.match(definitions.content, /^<Macros>\nYou can include scene macros/);
    assert.doesNotMatch(definitions.content, /CUSTOM OFF/);
    assert.match(definitions.content, /<Macro>\ninline_note: Take an inline note\./);
    assert.doesNotMatch(definitions.content, /OFF END/);
  } finally {
    unregister();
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
      { role: 'system', content: 'You are Iris. Stay in character.' },
      { role: 'user', content: 'A radio operator.' },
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
