import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-context-'));
process.env.TAVERN_STORAGE = root;
const contextStore = await import('../lib/context.js');
const shared = await import('../public/context.js');

const user = { handle: 'reader' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function blockKinds(context) {
  return context.blocks.map(block => block.kind);
}

test('loads the default context when nothing is stored', async () => {
  const context = await contextStore.loadContext(user);
  assert.equal(context.format, shared.CONTEXT_FORMAT);
  assert.equal(blockKinds(context).filter(kind => kind === 'chat').length, 1);
  assert.equal(blockKinds(context).filter(kind => kind === 'input').length, 1);
  assert.equal(context.prompts.impersonate.enabled, false);
  assert.equal(context.prompts.impersonate.text, shared.DEFAULT_LIFECYCLE_PROMPTS.impersonate.text);
  assert.equal(context.prompts.image_prompt_from_image.text, shared.DEFAULT_LIFECYCLE_PROMPTS.image_prompt_from_image.text);
  assert.equal(context.prompts.image_prompt_from_character.role, 'system');
});

test('saves and reloads a normalized context', async () => {
  const saved = await contextStore.saveContext(user, {
    blocks: [
      { id: 'description', kind: 'field', enabled: true, role: 'system', label: 'Description', field: 'character.description', before: '<description>', after: '</description>' },
      { id: 'chat', kind: 'chat', enabled: false },
      { id: 'chat-copy', kind: 'chat', enabled: true },
      { id: 'input', kind: 'input', enabled: false },
      { id: 'input-copy', kind: 'input', enabled: true, role: 'system', before: 'drop', after: 'drop' },
      { id: 'note', kind: 'comment', enabled: false, text: 'local note' }
    ],
    prompts: {
      impersonate: { enabled: true, role: 'system', text: 'Act as the user.' },
      unknown: { role: 'user', text: 'drop me' }
    }
  });

  assert.equal(blockKinds(saved).filter(kind => kind === 'chat').length, 1);
  assert.equal(blockKinds(saved).filter(kind => kind === 'input').length, 1);
  assert.equal(saved.blocks.find(block => block.kind === 'chat').enabled, true);
  assert.equal(saved.blocks.find(block => block.id === 'description').label, 'Description');
  const inputBlock = saved.blocks.find(block => block.kind === 'input');
  assert.equal(inputBlock.enabled, true);
  assert.equal(inputBlock.role, 'user');
  assert.equal(inputBlock.before, '');
  assert.equal(inputBlock.after, '');
  assert.equal(saved.blocks.find(block => block.id === 'note').enabled, true);
  assert.equal(saved.prompts.impersonate.enabled, true);
  assert.equal(saved.prompts.impersonate.role, 'system');
  assert.equal(saved.prompts.unknown, undefined);

  const loaded = await contextStore.loadContext(user);
  assert.deepEqual(loaded, saved);
});

test('normalizes at-depth fields and resolves the depth chain', () => {
  const normalized = shared.normalizeContextDocument({
    blocks: [
      { kind: 'chat' },
      { kind: 'text', text: 'A', depthEnabled: true, depth: '3' },
      { kind: 'comment', text: 'Note.', depthEnabled: true, depth: 9 },
      { kind: 'text', text: 'B', depthEnabled: true, depth: -2 },
      { kind: 'text', text: 'C', depthEnabled: true, depth: 2 },
      { kind: 'input' }
    ]
  });
  const blocks = normalized.blocks;
  const a = blocks.find(block => block.text === 'A');
  const b = blocks.find(block => block.text === 'B');
  const c = blocks.find(block => block.text === 'C');
  assert.equal(a.depthEnabled, true);
  assert.equal(a.depth, 3);
  assert.equal(b.depth, 0);
  const states = shared.contextDepthStates(blocks);
  assert.deepEqual(states.get(a), { available: true, enabled: true, depth: 3 });
  assert.deepEqual(states.get(c), { available: true, enabled: true, depth: 2 });
  assert.equal(states.has(blocks.find(block => block.kind === 'chat')), false);
  assert.equal(states.has(blocks.find(block => block.kind === 'input')), false);

  const broken = shared.normalizeContextDocument({
    blocks: [
      { kind: 'chat' },
      { kind: 'text', text: 'First.', depthEnabled: false },
      { kind: 'text', text: 'Hidden.', depthEnabled: true, depth: 4 },
      { kind: 'input' }
    ]
  });
  const brokenStates = shared.contextDepthStates(broken.blocks);
  assert.deepEqual(brokenStates.get(broken.blocks.find(block => block.text === 'First.')), { available: true, enabled: false, depth: 0 });
  assert.deepEqual(brokenStates.get(broken.blocks.find(block => block.text === 'Hidden.')), { available: false, enabled: false, depth: 0 });
});

test('keeps reasoning on text blocks and drops it from other kinds', () => {
  const normalized = shared.normalizeContextDocument({
    blocks: [
      { kind: 'text', role: 'assistant', text: 'Visible.', reasoning: 'Hidden thought.' },
      { kind: 'text', role: 'user', text: 'User text.', reasoning: 'Kept while the role changes.' },
      { kind: 'comment', text: 'Comment.', reasoning: 'Dropped.' },
      { kind: 'field', field: 'character.description', reasoning: 'Dropped.' }
    ]
  });

  const assistant = normalized.blocks.find(block => block.text === 'Visible.');
  assert.equal(assistant.reasoning, 'Hidden thought.');
  const user = normalized.blocks.find(block => block.text === 'User text.');
  assert.equal(user.reasoning, 'Kept while the role changes.');
  const comment = normalized.blocks.find(block => block.text === 'Comment.');
  assert.equal(comment.reasoning, '');
  const field = normalized.blocks.find(block => block.kind === 'field' && block.field === 'character.description');
  assert.equal(field.reasoning, '');
});

test('preserves extension prompt overrides through export and import', () => {
  const normalized = shared.normalizeContextDocument({
    prompts: {
      'imagegen-chat.prompt': { role: 'assistant', text: 'Scene prompt.' },
      'backgrounds.prompt': { role: 'user', text: 'Background prompt.' },
      'message-guidance.wrapper': { enabled: true, role: 'user', before: '<guide>', after: '</guide>' },
      unknown: { role: 'user', text: 'drop me' }
    }
  });
  assert.equal(normalized.prompts['imagegen-chat.prompt'].role, 'assistant');
  assert.equal(normalized.prompts['imagegen-chat.prompt'].text, 'Scene prompt.');
  assert.equal(normalized.prompts['backgrounds.prompt'].role, 'user');
  assert.equal(normalized.prompts['message-guidance.wrapper'].before, '<guide>');
  assert.equal(normalized.prompts['message-guidance.wrapper'].after, '</guide>');
  assert.equal(normalized.prompts.unknown, undefined);

  const template = shared.serializeContextTemplate(normalized);
  const imported = shared.parseContextTemplate(JSON.stringify(template));
  assert.equal(imported.prompts['backgrounds.prompt'].text, 'Background prompt.');
  assert.equal(imported.prompts['message-guidance.wrapper'].before, '<guide>');
  assert.equal(imported.prompts['message-guidance.wrapper'].after, '</guide>');
});

test('strips managed block defaults and keeps missing fields missing', () => {
  const context = shared.createDefaultContext();
  const macros = context.blocks.find(block => block.kind === shared.MACRO_BLOCK_ID);
  macros.before = 'CUSTOM INTRO';
  const stripped = shared.stripManagedBlockDefaults(context, kind => shared.coreBlockDefinition(kind));
  const saved = stripped.blocks.find(block => block.kind === shared.MACRO_BLOCK_ID);
  assert.equal(saved.before, 'CUSTOM INTRO');
  assert.equal('after' in saved, false);
  assert.equal('text' in saved, false);
  assert.equal('itemBefore' in saved, false);
  assert.equal('itemAfter' in saved, false);

  const normalized = shared.normalizeContextDocument({
    blocks: [{ id: shared.MACRO_BLOCK_ID, kind: shared.MACRO_BLOCK_ID, role: 'system' }]
  });
  const missing = normalized.blocks.find(block => block.kind === shared.MACRO_BLOCK_ID);
  assert.equal('before' in missing, false);
  assert.equal('after' in missing, false);
  assert.equal('text' in missing, false);
  assert.equal('itemBefore' in missing, false);
});

test('defaults the system message wrappers and preserves overrides', () => {
  const context = shared.createDefaultContext();
  assert.deepEqual(context.systemMessage, { before: '<System>', after: '</System>' });

  const normalized = shared.normalizeContextDocument({
    systemMessage: { before: '[SYSTEM]', after: '[/SYSTEM]' }
  });
  assert.deepEqual(normalized.systemMessage, { before: '[SYSTEM]', after: '[/SYSTEM]' });

  const blank = shared.normalizeContextDocument({ systemMessage: { before: '', after: '' } });
  assert.deepEqual(blank.systemMessage, { before: '', after: '' });

  const template = shared.serializeContextTemplate(normalized);
  assert.deepEqual(template.systemMessage, { before: '[SYSTEM]', after: '[/SYSTEM]' });
  const imported = shared.parseContextTemplate(JSON.stringify(template));
  assert.deepEqual(imported.systemMessage, { before: '[SYSTEM]', after: '[/SYSTEM]' });
});

test('defaults the lorebook message wrappers and preserves overrides', () => {
  const context = shared.createDefaultContext();
  assert.deepEqual(context.lorebookMessage, { before: '', after: '', role: 'system' });

  const normalized = shared.normalizeContextDocument({
    lorebookMessage: { before: '[LORE]', after: '[/LORE]', role: 'assistant' }
  });
  assert.deepEqual(normalized.lorebookMessage, { before: '[LORE]', after: '[/LORE]', role: 'assistant' });

  const template = shared.serializeContextTemplate(normalized);
  assert.deepEqual(template.lorebookMessage, { before: '[LORE]', after: '[/LORE]', role: 'assistant' });
  const imported = shared.parseContextTemplate(JSON.stringify(template));
  assert.deepEqual(imported.lorebookMessage, { before: '[LORE]', after: '[/LORE]', role: 'assistant' });
});

test('converts the group character wrapper into the group chat characters block', () => {
  const context = shared.createDefaultContext();
  const block = context.blocks.find(item => item.kind === shared.GROUP_CHARACTERS_BLOCK_ID);
  assert.ok(block);
  assert.equal(block.before, shared.DEFAULT_GROUP_CHARACTERS_BEFORE);
  assert.equal(block.after, shared.DEFAULT_GROUP_CHARACTERS_AFTER);
  assert.equal(block.itemBefore, shared.DEFAULT_GROUP_CHARACTER_ITEM.before);
  assert.equal(block.itemAfter, shared.DEFAULT_GROUP_CHARACTER_ITEM.after);
  assert.equal('groupCharacterMessage' in context, false);

  const normalized = shared.normalizeContextDocument({
    groupCharacterMessage: { before: '<Group>', after: '</Group>', role: 'assistant' },
    blocks: [
      { kind: 'field', field: 'group', role: 'user', before: '<All>', after: '</All>' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const converted = normalized.blocks.find(item => item.kind === shared.GROUP_CHARACTERS_BLOCK_ID);
  assert.ok(converted);
  assert.equal(converted.before, '<All>');
  assert.equal(converted.after, '</All>');
  assert.equal(converted.itemBefore, '<Group>');
  assert.equal(converted.itemAfter, '</Group>');
  assert.equal(converted.role, 'assistant');
  assert.equal('groupCharacterMessage' in normalized, false);

  const template = shared.serializeContextTemplate(normalized);
  assert.equal('groupCharacterMessage' in template, false);
  const imported = shared.parseContextTemplate(JSON.stringify(template));
  assert.equal('groupCharacterMessage' in imported, false);
  assert.equal(imported.blocks.find(item => item.kind === shared.GROUP_CHARACTERS_BLOCK_ID).itemBefore, '<Group>');
});

test('inserts a group characters block for a legacy wrapper without a group field', () => {
  const normalized = shared.normalizeContextDocument({
    groupCharacterMessage: { before: '<Group>', after: '</Group>', role: 'assistant' },
    blocks: [
      { kind: 'text', text: 'Identity.' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const block = normalized.blocks.find(item => item.kind === shared.GROUP_CHARACTERS_BLOCK_ID);
  assert.ok(block);
  assert.equal(block.itemBefore, '<Group>');
  assert.equal(block.itemAfter, '</Group>');
  assert.equal(normalized.blocks.indexOf(block) + 1, normalized.blocks.findIndex(item => item.kind === 'chat'));
});

test('drops the legacy macro wrapper fields', () => {
  const context = shared.createDefaultContext();
  assert.equal('macroDefinitionsMessage' in context, false);
  assert.equal('macroMessage' in context, false);

  const normalized = shared.normalizeContextDocument({
    macroDefinitionsMessage: { enabled: true, before: '<Macros>', after: '</Macros>', role: 'assistant' },
    macroMessage: { enabled: true, before: '<Macro>', after: '</Macro>' }
  });
  assert.equal('macroDefinitionsMessage' in normalized, false);
  assert.equal('macroMessage' in normalized, false);

  const template = shared.serializeContextTemplate(normalized);
  assert.equal('macroDefinitionsMessage' in template, false);
  assert.equal('macroMessage' in template, false);
  const imported = shared.parseContextTemplate(JSON.stringify(template));
  assert.equal('macroDefinitionsMessage' in imported, false);
  assert.equal('macroMessage' in imported, false);
});

test('merges a legacy group preamble block into the characters before text', () => {
  const normalize = enabled => shared.normalizeContextDocument({
    blocks: [
      { kind: 'group-preamble', enabled, role: 'system', text: 'Preamble.' },
      { kind: shared.GROUP_CHARACTERS_BLOCK_ID, enabled: true, role: 'system', before: '<Outer>', itemBefore: '<Item>' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const enabledBlock = normalize(true).blocks.find(block => block.kind === shared.GROUP_CHARACTERS_BLOCK_ID);
  assert.equal(enabledBlock.before, '<Group>\nPreamble.\n\n<Outer>');
  assert.equal(enabledBlock.itemBefore, '<Item>');
  assert.equal(normalize(true).blocks.some(block => block.kind === 'group-preamble'), false);

  const disabledBlock = normalize(false).blocks.find(block => block.kind === shared.GROUP_CHARACTERS_BLOCK_ID);
  assert.equal(disabledBlock.before, '<Outer>');
});

test('places the group chat characters before the persona field in a new builder', () => {
  const context = shared.createDefaultContext();
  const groupIndex = context.blocks.findIndex(block => block.kind === shared.GROUP_CHARACTERS_BLOCK_ID);
  const personaIndex = context.blocks.findIndex(block => block.field === 'persona');
  const group = context.blocks[groupIndex];
  assert.ok(groupIndex >= 0);
  assert.equal(group.before, shared.DEFAULT_GROUP_CHARACTERS_BEFORE);
  assert.ok(personaIndex > groupIndex);
});

test('writes the LittleTavern format near the top of the stored template', async () => {
  const raw = await fs.readFile(contextStore.contextPath(user), 'utf8');
  const parsed = JSON.parse(raw);
  assert.deepEqual(Object.keys(parsed).slice(0, 3), ['format', 'application', 'version']);
  assert.equal(parsed.format, contextStore.CONTEXTS_FORMAT);
  assert.equal(parsed.application, 'LittleTavern');
  assert.equal(parsed.contexts.default.format, shared.CONTEXT_FORMAT);
});

test('creates a default context builder when none exist', async () => {
  const stored = await contextStore.loadContexts({ handle: 'fresh' });
  assert.equal(stored.active, 'default');
  assert.deepEqual(stored.contexts.map(entry => entry.name), ['default']);
  assert.equal(stored.contexts[0].context.format, shared.CONTEXT_FORMAT);
});

test('saves multiple named contexts and the active selection', async () => {
  const saved = await contextStore.saveContexts(user, {
    active: 'compact',
    contexts: [
      { name: 'default', context: { systemMessage: { before: '<System>', after: '</System>' } } },
      { name: 'compact', context: { systemMessage: { before: '<Compact>', after: '</Compact>' } } }
    ]
  });
  assert.equal(saved.active, 'compact');
  assert.deepEqual(saved.contexts.map(entry => entry.name), ['default', 'compact']);

  const loaded = await contextStore.loadContexts(user);
  assert.equal(loaded.active, 'compact');
  assert.deepEqual(loaded.contexts.map(entry => entry.name), ['default', 'compact']);
  assert.equal(loaded.contexts[1].context.systemMessage.before, '<Compact>');
  assert.equal((await contextStore.loadContext(user)).systemMessage.before, '<Compact>');
});

test('rejects duplicate context names', async () => {
  await assert.rejects(
    () => contextStore.saveContexts(user, {
      contexts: [
        { name: 'Main', context: {} },
        { name: 'main', context: {} }
      ]
    }),
    /Duplicate context name/
  );
});

test('imports only LittleTavern context templates', () => {
  const template = shared.serializeContextTemplate(shared.createDefaultContext());
  const parsed = shared.parseContextTemplate(JSON.stringify(template));
  assert.equal(parsed.format, shared.CONTEXT_FORMAT);
  assert.throws(
    () => shared.parseContextTemplate(JSON.stringify({ temperature: 1, prompts: [] })),
    /Not a LittleTavern context template/
  );
  assert.throws(
    () => shared.parseContextTemplate('{'),
    /valid JSON/
  );
});

test('keeps fixed blocks when a template has no blocks', () => {
  const normalized = shared.normalizeContextDocument({ blocks: [] });
  assert.deepEqual(blockKinds(normalized), ['chat', 'input']);
});

test('collapses persona fields into one persona block', () => {
  const normalized = shared.normalizeContextDocument({
    blocks: [
      { kind: 'field', field: 'persona.description', before: '<persona>', after: '</persona>' },
      { kind: 'field', field: 'persona.post_history_instructions' },
      { kind: 'chat' },
      { kind: 'input' }
    ]
  });
  const personaBlocks = normalized.blocks.filter(block => block.field === 'persona');
  assert.equal(personaBlocks.length, 1);
  assert.equal(personaBlocks[0].before, '<persona>');
  assert.equal(personaBlocks[0].after, '</persona>');
  assert.equal(shared.FIELD_DEFINITIONS.filter(field => field.id.startsWith('persona')).length, 1);
});

test('keeps extension dependencies on blocks', () => {
  const normalized = shared.normalizeContextDocument({
    blocks: [
      { kind: 'autosuggest.nudge', text: 'Nudge.' },
      { kind: 'text', text: 'Dependent text.', requires: 'autosuggest' },
      { kind: 'chat' },
      { kind: 'input' }
    ]
  });
  assert.equal(normalized.blocks.find(block => block.kind === 'autosuggest.nudge').requires, 'autosuggest');
  assert.equal(normalized.blocks.find(block => block.text === 'Dependent text.').requires, 'autosuggest');
});

test('migrates character identity and name field blocks', () => {
  const normalized = shared.normalizeContextDocument({
    blocks: [
      { kind: 'field', enabled: false, field: 'character.identity' },
      { kind: 'field', field: 'character.name' },
      { kind: 'chat' },
      { kind: 'input' }
    ]
  });
  const identity = normalized.blocks.find(block => block.id === 'block');
  assert.ok(identity);
  assert.equal(identity.kind, 'text');
  assert.equal(identity.text, 'You are {{char}}. Stay in character.');
  assert.equal(identity.enabled, false);
  assert.equal(normalized.blocks.some(block => block.field === 'character.name'), false);
  assert.equal(normalized.blocks.some(block => block.field === 'character.identity'), false);
});

test('defaults to one system identity, inline definitions, and user fields', () => {
  const context = shared.createDefaultContext();
  assert.equal(context.blocks[0].kind, 'text');
  assert.equal(context.blocks[0].role, 'system');
  assert.equal(context.blocks[1].kind, shared.MACRO_BLOCK_ID);
  const inlineDefinitions = context.blocks.find(block => block.field === shared.INLINE_DEFINITIONS_FIELD_ID);
  assert.ok(inlineDefinitions);
  assert.equal(inlineDefinitions.role, 'system');
  assert.equal(context.blocks.indexOf(inlineDefinitions), 2);
  const fields = context.blocks.filter(block => block.kind === 'field' && block.field !== shared.INLINE_DEFINITIONS_FIELD_ID);
  assert.ok(fields.length > 0);
  assert.ok(fields.every(block => block.role === 'user'));
  assert.ok(context.blocks.some(block => block.field === 'character.mes_example'));
  assert.equal(context.blocks.find(block => block.kind === 'input').role, 'user');
});
