import { test } from 'node:test';
import { messageFixture, textSegment, userMessageFixture } from './support/message-fixtures.js';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { chatRoutes, prepareChat } from './support/chat-fixture.js';
import { resolveImportHandler } from '../public/extension-core/imports.js';
import { enabledExtensionIds, registerContextBlock, registerContextMode, registerContextPrompt } from '../public/extension-core/registry.js';
import { EMPTY_CONTINUATION_PROMPT, MACRO_BLOCK_ID, createDefaultContext, DEFAULT_GROUP_CHARACTERS_BEFORE, GROUP_CHARACTERS_BLOCK_ID, GROUP_SPEAKER_BLOCK_ID, serializeContextTemplate } from '../public/context.js';
import { resetExtensionState } from './support/reset.js';

function contextEnvironment() {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/context', () => ({
    contexts: [
      { name: 'default', context: null },
      { name: 'compact', context: { systemMessage: { before: '<Compact>', after: '</Compact>' }, blocks: [] } }
    ],
    active: 'default'
  }));
  env.route('PUT', '/api/context', request => ({
    contexts: request.json?.contexts ?? [],
    active: request.json?.active ?? ''
  }));
  return env;
}

test('loads context builders and applies edits to the selected one', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();

    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['default', 'compact']);
    assert.equal(harness.app.contextOriginalName, 'default');
    assert.equal(harness.app.contextHasChanges, false);
    assert.equal(harness.app.contextSystemMessageChanged(), false);

    const moved = harness.app.contextDoc.blocks[1];
    harness.app.contextDoc.blocks.splice(1, 1);
    harness.app.contextDoc.blocks.splice(3, 0, moved);
    assert.equal(harness.app.contextBlockChanged(moved), true);
    assert.equal(harness.app.contextHasChanges, true);
    harness.app.revertContext();
    assert.equal(harness.app.contextHasChanges, false);

    harness.app.contextDoc.systemMessage.before = '<Changed>';
    assert.equal(harness.app.contextHasChanges, true);
    assert.equal(harness.app.contextBlockChanged(harness.app.contextDoc.blocks[0]), false);

    harness.app.revertContext();
    assert.equal(harness.app.contextDoc.systemMessage.before, '<System>');
    assert.equal(harness.app.contextHasChanges, false);

    harness.app.contextDoc.blocks[0].text = 'Changed identity';
    harness.app.contextNameDraft = 'main';
    assert.equal(harness.app.contextBlockChanged(harness.app.contextDoc.blocks[0]), true);
    assert.equal(harness.app.contextNameChanged, true);

    await harness.app.applyContext();
    assert.equal(harness.app.contextHasChanges, false);
    assert.equal(harness.app.contextOriginalName, 'main');
    assert.equal(harness.app.contextBaseline.blocks[0].text, 'Changed identity');
    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['main', 'compact']);

    const request = harness.request('PUT', '/api/context');
    assert.equal(request.json.active, 'main');
    assert.deepEqual(request.json.contexts.map(entry => entry.name), ['main', 'compact']);
  } finally {
    await harness.dispose();
  }
});

test('shows at-depth only after chat history and an enabled at-depth predecessor', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    const app = harness.app;
    const blocks = app.contextDoc.blocks;
    const identity = blocks[0];
    const inputIndex = blocks.findIndex(block => block.kind === 'input');
    const postHistory = blocks.find(block => block.field === 'character.post_history_instructions');

    assert.equal(app.contextBlockDepthAvailable(identity), false);
    assert.equal(app.contextBlockDepthAvailable(postHistory), false);

    blocks.splice(inputIndex, 0, {
      id: 'depth-first',
      kind: 'text',
      enabled: true,
      role: 'system',
      label: '',
      field: '',
      before: '',
      after: '',
      text: 'First.',
      reasoning: '',
      depth: 0,
      depthEnabled: false
    }, {
      id: 'depth-tail',
      kind: 'text',
      enabled: true,
      role: 'system',
      label: '',
      field: '',
      before: '',
      after: '',
      text: 'Tail.',
      reasoning: '',
      depth: 2,
      depthEnabled: true
    });
    await harness.settle();
    const first = app.contextDoc.blocks.find(block => block.id === 'depth-first');
    const tail = app.contextDoc.blocks.find(block => block.id === 'depth-tail');

    assert.equal(app.contextBlockDepthAvailable(first), true);
    assert.equal(app.contextBlockDepthAvailable(tail), false);
    assert.equal(app.contextBlockDepthOn(tail), false);
    assert.equal(tail.depth, 2);
    assert.equal(app.contextBlockDepthAvailable(postHistory), false);

    app.toggleContextBlockDepth(first);
    await harness.settle();
    assert.equal(app.contextBlockDepthOn(first), true);
    assert.equal(app.contextBlockDepthAvailable(tail), true);
    assert.equal(app.contextBlockDepthOn(tail), true);
    assert.equal(tail.depth, 2);

    app.toggleContextBlockDepth(first);
    await harness.settle();
    assert.equal(app.contextBlockDepthAvailable(tail), false);
    assert.equal(tail.depthEnabled, true);
    assert.equal(tail.depth, 2);

    app.toggleContextBlockDepth(first);
    blocks.push({
      id: 'depth-after-input',
      kind: 'text',
      enabled: true,
      role: 'system',
      label: '',
      field: '',
      before: '',
      after: '',
      text: 'After input.',
      reasoning: '',
      depth: 1,
      depthEnabled: true
    });
    await harness.settle();
    const afterInput = app.contextDoc.blocks.find(block => block.id === 'depth-after-input');
    assert.equal(app.contextBlockDepthAvailable(afterInput), false);
  } finally {
    await harness.dispose();
  }
});

test('edits and reverts extension wrapper prompts', async () => {
  resetExtensionState();
  registerContextPrompt({
    id: 'test.wrapper',
    label: 'Test wrapper',
    role: 'user',
    before: '<wrapper>',
    after: '</wrapper>',
    wrapperLabel: 'Wrapped text',
    order: 10
  });
  const harness = createAppHarness({ environment: contextEnvironment() });

  try {
    await harness.app.loadContext();
    const app = harness.app;
    const entry = app.contextDoc.prompts['test.wrapper'];
    assert.deepEqual(entry, {
      enabled: false,
      role: 'user',
      text: '',
      before: '<wrapper>',
      after: '</wrapper>'
    });
    assert.deepEqual(app.contextPromptFields('test.wrapper'), ['before', 'after']);

    app.setContextPromptField('test.wrapper', 'before', '<custom>');
    assert.equal(entry.enabled, true);
    assert.equal(app.contextPromptAutoOn['test.wrapper'], true);

    app.setContextPromptField('test.wrapper', 'after', '</custom>');
    app.setContextPromptField('test.wrapper', 'before', '<wrapper>');
    assert.equal(entry.enabled, true);

    app.setContextPromptField('test.wrapper', 'after', '</wrapper>');
    assert.equal(entry.enabled, false);
    assert.equal(app.contextPromptAutoOn['test.wrapper'], undefined);

    app.setContextPromptField('test.wrapper', 'before', '<custom>');
    assert.equal(app.contextPromptRevertable('test.wrapper'), true);
    app.revertLifecyclePrompt('test.wrapper');
    assert.equal(entry.before, '<wrapper>');
    assert.equal(entry.after, '</wrapper>');
    assert.equal(entry.enabled, false);
    assert.deepEqual(app.resolveLifecyclePrompt('test.wrapper'), {
      role: 'user',
      text: '',
      before: '<wrapper>',
      after: '</wrapper>'
    });
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('renames the selected builder immediately', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    harness.env.state.promptResult = 'renamed';
    await harness.app.renameContext();

    assert.equal(harness.app.contextOriginalName, 'renamed');
    assert.equal(harness.app.contextActive, 'renamed');
    assert.equal(harness.app.contextNameDraft, 'renamed');
    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['renamed', 'compact']);
    assert.equal(harness.request('PUT', '/api/context').json.active, 'renamed');
  } finally {
    await harness.dispose();
  }
});

test('adds, selects, and deletes context builders immediately', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    await harness.app.createContext();

    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['default', 'compact', 'New context']);
    assert.equal(harness.app.contextActive, 'New context');
    assert.equal(harness.app.contextOriginalName, 'New context');

    await harness.app.deleteContext();
    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['default', 'compact']);
    assert.equal(harness.app.contextActive, 'compact');

    const requests = harness.requests('PUT', '/api/context');
    assert.equal(requests.length, 2);
    assert.equal(requests[1].json.active, 'compact');
  } finally {
    await harness.dispose();
  }
});

test('imports a context template as a new named builder', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    const template = serializeContextTemplate(createDefaultContext(), 'Shared');
    const name = await harness.app.importContextTemplate(JSON.stringify(template));

    assert.equal(name, 'Shared');
    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['default', 'compact', 'Shared']);
    assert.equal(harness.app.contextActive, 'Shared');
    assert.equal(harness.app.contextNameDraft, 'Shared');
    assert.equal(harness.request('PUT', '/api/context').json.active, 'Shared');
  } finally {
    await harness.dispose();
  }
});

test('imports a SillyTavern preset as a new context builder', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    const preset = {
      temperature: 1,
      prompts: [
        { identifier: 'main', name: 'Main', role: 'system', content: 'Write as {{char}}.' },
        { identifier: 'charDescription', name: 'Description', marker: true },
        { identifier: 'chatHistory', name: 'History', marker: true },
        { identifier: 'jailbreak', name: 'Jailbreak', role: 'system', content: 'Stay in character.' }
      ],
      prompt_order: [{
        character_id: 100000,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'charDescription', enabled: true },
          { identifier: 'chatHistory', enabled: true },
          { identifier: 'jailbreak', enabled: true }
        ]
      }]
    };
    const name = await harness.app.importContextTemplate(JSON.stringify(preset), 'Marinara');

    assert.equal(name, 'Marinara');
    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['default', 'compact', 'Marinara']);
    assert.equal(harness.app.contextActive, 'Marinara');
    assert.equal(harness.app.contextDoc.blocks.some(block => block.text === 'Write as {{char}}.'), true);
    assert.equal(harness.request('PUT', '/api/context').json.active, 'Marinara');
  } finally {
    await harness.dispose();
  }
});

test('saves managed block defaults as absent fields', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    await harness.app.persistContexts();
    const saved = harness.request('PUT', '/api/context').json;
    const entry = saved.contexts.find(context => context.name === 'default');
    const macros = entry.context.blocks.find(block => block.kind === 'macros');
    assert.ok(macros);
    assert.equal('before' in macros, false);
    assert.equal('after' in macros, false);
    assert.equal('text' in macros, false);
    assert.equal('itemBefore' in macros, false);
    assert.equal('itemAfter' in macros, false);
  } finally {
    await harness.dispose();
  }
});

test('adds registered extension blocks before input and hides them when unregistered', async () => {
  resetExtensionState();
  enabledExtensionIds.add('test');
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    const unregister = registerContextBlock({
      id: 'test.nudge',
      label: 'Test nudge',
      description: 'Placed by the test extension.',
      text: 'NUDGE TEXT',
      role: 'system',
      place: 'beforeInput',
      removable: false,
      modes: ['generation']
    });
    await harness.settle();

    const blocks = harness.app.contextDoc.blocks;
    const nudge = blocks.find(block => block.kind === 'test.nudge');
    assert.ok(nudge);
    assert.equal(nudge.text, 'NUDGE TEXT');
    assert.equal(nudge.role, 'system');
    assert.equal(blocks.indexOf(nudge), blocks.findIndex(block => block.kind === 'input') - 1);
    assert.equal(harness.app.contextBlockLabel(nudge), 'Test nudge');
    assert.equal(harness.app.contextBlockClass({ id: 'persona', kind: 'field' }), 'context-block-persona');
    assert.equal(harness.app.contextPromptClass({ key: 'impersonate' }), 'context-prompt-impersonate');
    assert.equal(harness.app.contextBlockDescription(nudge), 'Placed by the test extension.');
    assert.equal(harness.app.contextBlockRemovable(nudge), false);
    assert.equal(harness.app.contextVisibleBlocks.includes(nudge), true);
    assert.equal(nudge.requires, 'test');

    enabledExtensionIds.delete('test');
    assert.equal(harness.app.contextVisibleBlocks.includes(nudge), false);
    enabledExtensionIds.add('test');
    assert.equal(harness.app.contextVisibleBlocks.includes(nudge), true);

    unregister();
    await harness.settle();
    assert.equal(harness.app.contextVisibleBlocks.some(block => block.kind === 'test.nudge'), false);
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('reverts extension block text to its registered defaults and merges default text', async () => {
  resetExtensionState();
  enabledExtensionIds.add('test');
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    const unregister = registerContextBlock({
      id: 'test.wrapped',
      label: 'Test wrapped',
      text: '',
      role: 'system',
      wrapper: true,
      mergeText: true,
      before: '<Style>\nNOTE\n',
      after: '</Style>\n',
      item: { label: 'Item', before: '<Item>\n', after: '</Item>\n' }
    });
    await harness.settle();

    const block = harness.app.contextDoc.blocks.find(entry => entry.kind === 'test.wrapped');
    assert.ok(block);
    assert.equal(block.before, '<Style>\nNOTE\n');
    assert.equal(block.text, '');
    assert.equal(block.itemBefore, '<Item>\n');
    assert.equal(harness.app.contextBlockMergeText(block), true);
    assert.equal(harness.app.contextBlockRevertable(block), false);

    block.before = '<Style>\n';
    block.text = 'LEGACY NOTE';
    harness.app.ensureContextBlocks(harness.app.contextDoc);
    assert.equal(block.before, '<Style>\nLEGACY NOTE');
    assert.equal(block.text, '');

    block.before = '';
    block.text = 'EMPTY BEFORE';
    harness.app.ensureContextBlocks(harness.app.contextDoc);
    assert.equal(block.before, '<Style>\nNOTE\nEMPTY BEFORE');
    assert.equal(block.text, '');

    block.before = 'CUSTOM';
    block.itemAfter = 'CUSTOM END';
    assert.equal(harness.app.contextBlockRevertable(block), true);
    harness.app.revertContextBlockText(block);
    assert.equal(block.before, '<Style>\nNOTE\n');
    assert.equal(block.itemAfter, '</Item>\n');
    assert.equal(harness.app.contextBlockRevertable(block), false);
    unregister();
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('inserts a missing macros block after the first block', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    const doc = harness.app.contextDoc;
    const index = doc.blocks.findIndex(block => block.kind === MACRO_BLOCK_ID);
    assert.notEqual(index, -1);
    doc.blocks.splice(index, 1);
    harness.app.ensureContextBlocks(doc);
    assert.equal(doc.blocks[0].kind, 'text');
    assert.equal(doc.blocks[1].kind, MACRO_BLOCK_ID);
  } finally {
    await harness.dispose();
  }
});

test('ghosts the macros block when inline macros are disabled or no inline tools are enabled', async () => {
  resetExtensionState();
  const harness = createAppHarness({ environment: contextEnvironment() });
  const { registerTool } = await import('../public/extension-core/tools.js');
  try {
    await harness.app.loadContext();
    const macros = harness.app.contextDoc.blocks.find(block => block.kind === MACRO_BLOCK_ID);
    assert.ok(macros);
    assert.equal(harness.app.contextBlockStatus(macros), 'No inline tools enabled');
    assert.equal(harness.app.contextBlockGhosted(macros), true);
    assert.equal(harness.app.contextBlockCollapsed(macros), true);

    const disposeTool = registerTool({
      id: 'test-macro',
      name: 'testmacro',
      description: 'Test inline macro.',
      parameters: { type: 'object', properties: {} },
      execute: () => '',
      inline: true,
      enabledByDefault: true
    });
    assert.equal(harness.app.contextBlockStatus(macros), '');
    assert.equal(harness.app.contextBlockGhosted(macros), false);
    assert.equal(harness.app.contextBlockCollapsed(macros), false);

    harness.app.uiSettings.inlineMacros = 'disabled';
    assert.equal(harness.app.contextBlockStatus(macros), 'Inline macros are disabled');
    assert.equal(harness.app.contextBlockGhosted(macros), true);
    assert.equal(harness.app.contextBlockCollapsed(macros), true);

    disposeTool();
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('inserts the group chat blocks and mutes them outside group chats', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    const doc = createDefaultContext();
    doc.blocks = doc.blocks.filter(block => (
      block.kind !== GROUP_CHARACTERS_BLOCK_ID && block.kind !== GROUP_SPEAKER_BLOCK_ID
    ));
    harness.app.contextDoc = doc;
    harness.app.ensureContextBlocks(doc);

    const characters = doc.blocks.find(block => block.kind === GROUP_CHARACTERS_BLOCK_ID);
    const speaker = doc.blocks.find(block => block.kind === GROUP_SPEAKER_BLOCK_ID);
    const chatIndex = doc.blocks.findIndex(block => block.kind === 'chat');
    assert.ok(characters);
    assert.ok(speaker);
    assert.equal(characters.before, DEFAULT_GROUP_CHARACTERS_BEFORE);
    assert.ok(doc.blocks.indexOf(characters) < chatIndex);
    assert.equal(doc.blocks[doc.blocks.length - 1], speaker);
    assert.equal(harness.app.contextBlockRemovable(characters), false);
    assert.equal(harness.app.contextBlockCanEditRole(characters), true);
    assert.equal(harness.app.contextBlockStatus(characters), 'Group chats only');
    assert.equal(harness.app.contextBlockStatus(speaker), 'Group chats only');
    assert.equal(harness.app.contextBlockMuted(characters), true);
    assert.equal(harness.app.contextBlockMuted(speaker), true);
    assert.equal(harness.app.contextBlockGhosted(characters), true);
    assert.equal(harness.app.contextBlockCollapsible(characters), true);
    assert.equal(harness.app.contextBlockCollapsed(characters), true);

    harness.app.selectedChat = { characterId: 'alice', characterName: 'Alice', name: 'tavern' };
    harness.app.selectedCharacter = { id: 'alice', name: 'Alice' };
    harness.app.chatHeader = { chat_metadata: { group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] } } };
    assert.equal(harness.app.contextBlockStatus(characters), '');
    assert.equal(harness.app.contextBlockStatus(speaker), '');
    assert.equal(harness.app.contextBlockMuted(characters), false);
    assert.equal(harness.app.contextBlockMuted(speaker), false);
    assert.equal(harness.app.contextBlockGhosted(characters), false);
    assert.equal(harness.app.contextBlockCollapsed(characters), false);

    const { effect } = await import('vue');
    let collapsedRuns = 0;
    const stopCollapsed = effect(() => {
      collapsedRuns += 1;
      harness.app.contextBlockCollapsed(characters);
    });
    const runsBeforeToggle = collapsedRuns;
    harness.app.toggleContextBlockExpanded(characters);
    assert.equal(harness.app.contextBlockCollapsed(characters), true);
    assert.ok(collapsedRuns > runsBeforeToggle);
    harness.app.toggleContextBlockExpanded(characters);
    assert.equal(harness.app.contextBlockCollapsed(characters), false);
    assert.ok(collapsedRuns > runsBeforeToggle + 1);
    stopCollapsed();
  } finally {
    await harness.dispose();
  }
});

test('restores a moved block to its hidden-neighbor slot without marking it changed', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    const doc = harness.app.contextDoc;
    const baseline = harness.app.contextBaseline;
    const hidden = {
      id: 'hidden-block',
      kind: 'ghost.hidden',
      enabled: true,
      role: 'system',
      label: '',
      field: '',
      before: '',
      after: '',
      text: '',
      requires: 'not-enabled',
      depth: 0,
      depthEnabled: false
    };
    const descriptionIndex = doc.blocks.findIndex(block => block.id === 'description');
    doc.blocks.splice(descriptionIndex + 1, 0, hidden);
    baseline.blocks.splice(descriptionIndex + 1, 0, JSON.parse(JSON.stringify(hidden)));
    const original = doc.blocks.map(block => block.id);
    const visibleBefore = harness.app.contextVisibleBlocks.map(block => block.id);
    const target = doc.blocks.find(block => block.id === 'description');
    const originalVisibleIndex = visibleBefore.indexOf(target.id);

    harness.app.reorderContextBlocks({ from: originalVisibleIndex, to: 1 });
    harness.app.reorderContextBlocks({ from: 1, to: originalVisibleIndex + 1 });

    assert.deepEqual(doc.blocks.map(block => block.id), original);
    assert.equal(harness.app.contextBlockChanged(target), false);
    assert.equal(harness.app.contextHasChanges, false);
  } finally {
    await harness.dispose();
  }
});

test('auto-enables prompt overrides when edited and restores OFF when reverted', async () => {
  resetExtensionState();
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    const doc = createDefaultContext();
    doc.prompts.impersonate = { enabled: false, role: 'user', text: 'ORIGINAL' };
    harness.app.contextDoc = doc;
    harness.app.contextBaseline = JSON.parse(JSON.stringify(doc));
    harness.app.resetContextPromptAuto();

    harness.app.setContextPromptText('impersonate', 'CHANGED');
    assert.equal(doc.prompts.impersonate.enabled, true);
    assert.equal(harness.app.contextPromptAutoOn.impersonate, true);

    harness.app.setContextPromptText('impersonate', 'ORIGINAL');
    assert.equal(doc.prompts.impersonate.enabled, false);
    assert.equal(harness.app.contextPromptAutoOn.impersonate, undefined);

    harness.app.setContextPromptText('impersonate', 'CHANGED');
    harness.app.toggleContextPrompt('impersonate');
    harness.app.toggleContextPrompt('impersonate');
    harness.app.setContextPromptText('impersonate', 'ORIGINAL');
    assert.equal(doc.prompts.impersonate.enabled, true);

    doc.prompts.impersonate = { enabled: true, role: 'user', text: 'SAVED' };
    harness.app.contextBaseline.prompts.impersonate = { enabled: true, role: 'user', text: 'SAVED' };
    harness.app.resetContextPromptAuto();
    harness.app.setContextPromptText('impersonate', 'CHANGED');
    harness.app.setContextPromptText('impersonate', 'SAVED');
    assert.equal(doc.prompts.impersonate.enabled, true);
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('adopts a legacy text block with an extension block id', async () => {
  resetExtensionState();
  enabledExtensionIds.add('test');
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    harness.app.contextDoc.blocks.push({
      id: 'test.nudge',
      kind: 'text',
      enabled: true,
      role: 'system',
      label: '',
      field: '',
      before: '',
      after: '',
      text: 'NUDGE TEXT'
    });
    const unregister = registerContextBlock({
      id: 'test.nudge',
      label: 'Test nudge',
      text: 'NUDGE TEXT',
      role: 'system'
    });
    await harness.settle();

    const nudge = harness.app.contextDoc.blocks.find(block => block.id === 'test.nudge');
    assert.equal(nudge.kind, 'test.nudge');
    assert.equal(nudge.requires, 'test');
    assert.equal(harness.app.contextVisibleBlocks.includes(nudge), true);

    enabledExtensionIds.delete('test');
    assert.equal(harness.app.contextVisibleBlocks.includes(nudge), false);
    unregister();
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('keeps extension block text as stored without default text migration', async () => {
  resetExtensionState();
  enabledExtensionIds.add('test');
  const harness = createAppHarness({ environment: contextEnvironment() });
  const register = () => registerContextBlock({
    id: 'test.nudge',
    label: 'Test nudge',
    text: 'NEW TEXT',
    role: 'system'
  });
  try {
    await harness.app.loadContext();
    const unregister = register();
    await harness.settle();
    const nudge = harness.app.contextDoc.blocks.find(block => block.kind === 'test.nudge');
    nudge.text = 'CUSTOM TEXT';
    unregister();
    register();
    await harness.settle();
    assert.equal(nudge.text, 'CUSTOM TEXT');
  } finally {
    await harness.dispose();
    resetExtensionState();
  }
});

test('a dropped context file is claimed and imported as a new builder', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    harness.app.user = { id: 'u1', name: 'Master' };

    const template = serializeContextTemplate(createDefaultContext(), 'Dropped');
    const buffer = Buffer.from(JSON.stringify(template));
    const file = {
      name: 'Dropped.json',
      type: 'application/json',
      text: async () => buffer.toString('utf8')
    };

    const handler = await resolveImportHandler(file);
    assert.equal(handler.id, 'base.context-template');
    const toast = await handler.handle(file);

    assert.equal(toast.title, 'Context imported');
    assert.equal(toast.message, 'Dropped');
    assert.deepEqual(harness.app.contexts.map(entry => entry.name), ['default', 'compact', 'Dropped']);
    assert.equal(harness.app.contextActive, 'Dropped');
    assert.equal(harness.request('PUT', '/api/context').json.active, 'Dropped');
  } finally {
    await harness.dispose();
  }
});

test('shows a reasoning hint when the backend drops the block', async () => {
  const harness = createAppHarness({ environment: contextEnvironment() });
  try {
    await harness.app.loadContext();
    const app = harness.app;
    app.providers = [{ id: 'go', type: 'opencode-go', defaultParams: { reasoning_effort: 'max' } }];
    app.activeProviderId = 'go';
    app.backends = [{ id: 'opencode-go', name: 'OpenCode Go', reasoningPlacement: 'trailing' }];

    const doc = app.contextDoc;
    const inputIndex = doc.blocks.findIndex(block => block.kind === 'input');
    const before = { id: 'reason-before', kind: 'text', enabled: true, role: 'assistant', label: '', field: '', before: '', after: '', text: 'Plan.', reasoning: 'Hidden.' };
    const after = { id: 'reason-after', kind: 'text', enabled: true, role: 'assistant', label: '', field: '', before: '', after: '', text: 'Plan.', reasoning: 'Hidden.' };
    doc.blocks.splice(inputIndex, 0, before);
    doc.blocks.push(after);

    assert.equal(app.contextBlockReasoningHint(before), 'go will ignore this');
    assert.equal(app.contextBlockReasoningHint(after), '');

    before.role = 'user';
    assert.equal(app.contextBlockReasoningHint(before), '');
    before.role = 'assistant';
    before.reasoning = '';
    assert.equal(app.contextBlockReasoningHint(before), '');
  } finally {
    await harness.dispose();
  }
});

test('previews the request for the open chat', async () => {
  const env = contextEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.user = { id: 'u1', name: 'Master' };
    await app.loadContext();
    app.messages = [
      messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Hello there.')] }] }] }),
      userMessageFixture('Hi Iris.', { name: 'Master' })
    ];

    await app.refreshContextPreview();

    assert.ok(app.contextPreview);
    assert.equal(app.contextPreview.promptText, null);
    assert.equal(app.contextPreview.characterName, 'Iris');
    assert.equal(app.contextPreview.userName, 'Master');
    assert.equal(app.contextPreview.messages.at(-1).role, 'user');
    assert.equal(app.contextPreview.messages.at(-1).content, 'Hi Iris.');
    assert.ok(app.contextPreview.messages.some(message => message.role === 'system'));
    assert.ok(app.contextPreview.messages.some(message => message.role === 'assistant' && message.content.includes('Hello there.')));
    assert.equal(app.contextPreviewError, '');
  } finally {
    await harness.dispose();
  }
});

test('previews the empty input continuation when the last message is from the character', async () => {
  const env = contextEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.user = { id: 'u1', name: 'Master' };
    await app.loadContext();
    app.messages = [
      messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Hello there.')] }] }] })
    ];

    await app.refreshContextPreview();

    assert.ok(app.contextPreview);
    assert.equal(app.contextPreview.messages.at(-1).role, 'user');
    assert.equal(app.contextPreview.messages.at(-1).content, EMPTY_CONTINUATION_PROMPT);
    assert.equal(app.contextPreviewError, '');
  } finally {
    await harness.dispose();
  }
});

test('previews a registered context mode through its build function', async () => {
  const env = contextEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const mode = registerContextMode({
    id: 'test.summary',
    owner: 'test',
    ownerName: 'Test',
    mode: 'summary',
    label: 'Summary',
    description: 'Test summary.',
    build: async () => ({
      messages: [{ role: 'system', content: 'Built summary.' }],
      segments: [],
      tools: [],
      promptText: null,
      requestType: 'compaction'
    })
  });
  try {
    const app = prepareChat(harness);
    app.user = { id: 'u1', name: 'Master' };
    await app.loadContext();
    app.messages = [
      messageFixture({ swipes: [{ speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Hello there.')] }] }] })
    ];

    assert.ok(app.contextPreviewModeEntries.some(entry => entry.id === 'core.generation'));
    assert.ok(app.contextPreviewModeEntries.some(entry => entry.id === 'test.summary'));
    app.contextPreviewMode = 'test.summary';
    await app.refreshContextPreview();

    assert.equal(app.contextPreview.modeId, 'test.summary');
    assert.deepEqual(app.contextPreview.messages, [{ role: 'system', content: 'Built summary.' }]);
    assert.equal(app.contextPreview.requestType, 'compaction');
    assert.equal(app.contextPreviewError, '');
  } finally {
    mode.dispose();
    await harness.dispose();
  }
});

test('previews the rendered text completion prompt', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  env.route('GET', '/api/instruct-templates', () => ({
    templates: [{
      id: 'raw',
      name: 'Raw',
      builtin: false,
      template: {
        name: 'Raw',
        input_sequence: 'U<',
        input_suffix: '>U',
        output_sequence: 'A<',
        output_suffix: '>A',
        system_sequence: 'S<',
        system_suffix: '>S',
        story_string_prefix: 'S<',
        story_string_suffix: '>S',
        wrap: false,
        macro: false
      }
    }],
    active: 'raw'
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = prepareChat(harness);
    app.backends = [{ id: 'openai-text', kind: 'text' }];
    app.providers = [{ id: 'txt', type: 'openai-text', merge: { adjacent: 'keep', system: 'keep' } }];
    app.activeProviderId = 'txt';
    app.messages = [userMessageFixture('Hi.', { name: 'Master' })];

    await app.refreshContextPreview();

    assert.ok(app.contextPreview);
    assert.equal(app.contextPreview.promptText, 'S<You are Iris. Stay in character.>SU<A radio operator.>UU<Hi.>UA<');
    assert.match(app.contextPreview.promptText, /A<$/);
  } finally {
    await harness.dispose();
  }
});
