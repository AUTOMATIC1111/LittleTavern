import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activateLorebook as activateLorebookCore, countLorebookTokens, lorebookPositionLabel } from '../public/lorebook.js';
import { buildPromptWithSegments as buildPromptWithSegmentsCore } from '../public/prompt.js';
import { createDefaultContext, normalizeContextDocument } from '../public/context.js';
import {
  canonicalMessages,
  messageFixture,
  roundFixture,
  textSegment,
  textMessageFixture,
  toolFixture
} from './support/message-fixtures.js';

const KEEP_MERGE = { adjacent: 'keep' };

function activateLorebook(book, messages, ...rest) {
  return activateLorebookCore(book, canonicalMessages(messages), ...rest);
}

function buildPromptWithSegments(character, userName, messages, persona, options) {
  return buildPromptWithSegmentsCore(character, userName, canonicalMessages(messages), persona, options);
}

function book(entries, overrides = {}) {
  return {
    name: 'Tome',
    description: '',
    scanDepth: null,
    tokenBudget: null,
    recursiveScanning: false,
    enabled: true,
    entries,
    ...overrides
  };
}

function entry(overrides = {}) {
  return {
    id: 1,
    name: 'Entry',
    comment: '',
    keys: [],
    secondaryKeys: [],
    content: 'Content.',
    enabled: true,
    constant: false,
    position: 'before_char',
    depth: 4,
    logic: 'and-any',
    caseSensitive: null,
    insertionOrder: 0,
    ...overrides
  };
}

function names(result) {
  return result.entries.map(item => item.name);
}

test('activates entries by primary keys and constants', () => {
  const result = activateLorebook(book([
    entry({ id: 1, name: 'Keyed', keys: ['radio'], insertionOrder: 0 }),
    entry({ id: 2, name: 'Constant', constant: true, insertionOrder: 10 }),
    entry({ id: 3, name: 'Miss', keys: ['missing'], insertionOrder: 20 })
  ]), [textMessageFixture('The radio is warm.', {})]);

  assert.deepEqual(names(result), ['Keyed', 'Constant']);
  assert.equal(result.entries[0].reason, 'keys');
  assert.deepEqual(result.entries[0].matchedKeys, ['radio']);
  assert.equal(result.entries[1].reason, 'constant');
  assert.deepEqual(result.entries[1].matchedKeys, []);
});

test('respects entry enable, book enable, and scan depth', () => {
  const entries = [
    entry({ id: 1, name: 'Disabled', keys: ['radio'], enabled: false }),
    entry({ id: 2, name: 'Recent', keys: ['radio'], insertionOrder: 10 }),
    entry({ id: 3, name: 'Old', keys: ['gate'], insertionOrder: 20 })
  ];
  const messages = [
    textMessageFixture('The gate is shut.', {}),
    textMessageFixture('The radio is warm.', {})
  ];

  assert.deepEqual(names(activateLorebook(book(entries, { scanDepth: 1 }), messages)), ['Recent']);
  assert.deepEqual(names(activateLorebook(book(entries, { scanDepth: 2 }), messages)), ['Recent', 'Old']);
  assert.deepEqual(names(activateLorebook(book(entries, { enabled: false }), messages)), []);
});

test('supports case sensitivity and secondary key logic', () => {
  const messages = [textMessageFixture('A Gate with a KEY.', {})];
  const insensitive = entry({ name: 'Insensitive', keys: ['gate'], secondaryKeys: ['key'] });
  const sensitiveMiss = entry({ id: 2, name: 'Sensitive miss', keys: ['gate'], secondaryKeys: ['key'], caseSensitive: true, insertionOrder: 10 });
  const sensitiveHit = entry({ id: 3, name: 'Sensitive hit', keys: ['Gate'], secondaryKeys: ['KEY'], caseSensitive: true, insertionOrder: 20 });
  assert.deepEqual(names(activateLorebook(book([insensitive, sensitiveMiss, sensitiveHit]), messages)), ['Insensitive', 'Sensitive hit']);

  const secondary = [
    entry({ id: 10, name: 'And any', keys: ['gate'], secondaryKeys: ['key', 'lock'], logic: 'and-any', insertionOrder: 0 }),
    entry({ id: 11, name: 'And all', keys: ['gate'], secondaryKeys: ['key', 'lock'], logic: 'and-all', insertionOrder: 10 }),
    entry({ id: 12, name: 'Not any', keys: ['gate'], secondaryKeys: ['missing'], logic: 'not-any', insertionOrder: 20 }),
    entry({ id: 13, name: 'Not all', keys: ['gate'], secondaryKeys: ['key', 'missing'], logic: 'not-all', insertionOrder: 30 })
  ];
  assert.deepEqual(names(activateLorebook(book(secondary), messages)), ['And any', 'Not any', 'Not all']);
});

test('recursively activates entries through content only when enabled', () => {
  const entries = [
    entry({ id: 1, name: 'First', keys: ['gate'], content: 'It mentions a lantern.', insertionOrder: 0 }),
    entry({ id: 2, name: 'Second', keys: ['lantern'], content: 'The lantern is lit.', insertionOrder: 10 })
  ];
  const messages = [textMessageFixture('A gate.', {})];

  assert.deepEqual(names(activateLorebook(book(entries, { recursiveScanning: false }), messages)), ['First']);
  assert.deepEqual(names(activateLorebook(book(entries, { recursiveScanning: true }), messages)), ['First', 'Second']);
});

test('applies the token budget only to keyword-activated entries', () => {
  const entries = [
    entry({ id: 1, name: 'Constant large', content: 'one two three four five', constant: true, insertionOrder: 0 }),
    entry({ id: 2, name: 'Keyed two', content: 'one two', keys: ['gate'], insertionOrder: 10 }),
    entry({ id: 3, name: 'Keyed one', content: 'one', keys: ['gate'], insertionOrder: 20 }),
    entry({ id: 4, name: 'Keyed later', content: 'one', keys: ['gate'], insertionOrder: 30 })
  ];
  const result = activateLorebook(book(entries, { tokenBudget: 3 }), [textMessageFixture('gate', {})]);
  assert.deepEqual(names(result), ['Constant large', 'Keyed two', 'Keyed one']);
  assert.equal(result.totalTokens, 8);
  assert.equal(result.tokenBudget, 3);
});

test('passes a known model name into lorebook token counting', () => {
  const content = 'The quick brown fox jumps over the lazy dog. '.repeat(20).trim();
  const plain = countLorebookTokens(content);
  const gptOss = countLorebookTokens(content, 'gpt-oss-120b');
  assert.equal(plain, 200);
  assert.equal(gptOss, 190);
  const result = activateLorebook(book([entry({ constant: true, content })]), [], { model: 'gpt-oss-120b' });
  assert.equal(result.entries[0].tokens, 190);
  assert.equal(result.totalTokens, 190);
});

test('labels positions and depths', () => {
  assert.equal(lorebookPositionLabel('before_char'), 'Before character');
  assert.equal(lorebookPositionLabel('7'), 'Outlet');
  assert.equal(lorebookPositionLabel('depth:assistant', 2, 'assistant'), 'At depth 2 (assistant)');
});

function characterWithLorebook(entries, overrides = {}) {
  return {
    name: 'Iris',
    description: 'A radio operator.',
    personality: 'Dry.',
    scenario: 'A tower.',
    mes_example: 'Iris: Hello.',
    post_history_instructions: 'Stay in character.',
    lorebook: book(entries, overrides)
  };
}

function layoutWithLorebook(before = '<LORE>', after = '</LORE>') {
  return normalizeContextDocument({
    ...createDefaultContext(),
    lorebookMessage: { before, after }
  });
}

test('inserts lorebook groups at their layout positions', () => {
  const character = characterWithLorebook([
    entry({ id: 1, name: 'Before', content: 'Before text.', position: 'before_char', constant: true, insertionOrder: 0 }),
    entry({ id: 2, name: 'After', content: 'After text.', position: 'after_char', constant: true, insertionOrder: 10 }),
    entry({ id: 3, name: 'Author note', content: 'Note text.', position: '2', constant: true, insertionOrder: 20 }),
    entry({ id: 4, name: 'Examples', content: 'Example text.', position: '5', constant: true, insertionOrder: 30 })
  ]);
  const built = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('The radio is warm.', {}),
    textMessageFixture('Anything on the wire?', { role: 'user' })
  ], null, { layout: layoutWithLorebook(), merge: KEEP_MERGE, inputIndex: 1 });

  assert.deepEqual(built.messages.map(message => message.content), [
    'You are Iris. Stay in character.',
    '<LORE>Before text.</LORE>',
    'A radio operator.',
    'Personality: Dry.',
    'Scenario: A tower.',
    '<LORE>After text.</LORE>',
    '<LORE>Example text.</LORE>',
    'Iris: Hello.',
    'The radio is warm.',
    'Anything on the wire?',
    '<LORE>Note text.</LORE>',
    'Stay in character.'
  ]);
  assert.deepEqual(built.segments.filter(segment => segment.category === 'lorebook').map(segment => segment.text), [
    '<LORE>Before text.</LORE>',
    '<LORE>After text.</LORE>',
    '<LORE>Example text.</LORE>',
    '<LORE>Note text.</LORE>'
  ]);
});

test('inserts lorebook groups through explicit lorebook fields', () => {
  const character = characterWithLorebook([
    entry({ id: 1, name: 'Before', content: 'Before text.', position: 'before_char', constant: true, insertionOrder: 0 }),
    entry({ id: 2, name: 'After', content: 'After text.', position: 'after_char', constant: true, insertionOrder: 10 })
  ]);
  const layout = normalizeContextDocument({
    ...createDefaultContext(),
    lorebookMessage: { before: '', after: '' },
    blocks: [
      { kind: 'field', enabled: true, role: 'system', field: 'lorebook.before_char', before: '<B>', after: '</B>' },
      { kind: 'field', enabled: true, role: 'system', field: 'character.description' },
      { kind: 'chat', enabled: true },
      { kind: 'field', enabled: true, role: 'system', field: 'lorebook.after_char', before: '<A>', after: '</A>' },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const built = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('The radio is warm.', {})
  ], null, { layout, merge: KEEP_MERGE, inputIndex: -1 });

  assert.deepEqual(built.messages.map(message => message.content), [
    '<B>Before text.</B>',
    'A radio operator.',
    'The radio is warm.',
    '<A>After text.</A>'
  ]);
  assert.deepEqual(built.segments.filter(segment => segment.category === 'lorebook').map(segment => segment.text), [
    '<B>Before text.</B>',
    '<A>After text.</A>'
  ]);
});

test('omits lorebook entries when an explicit lorebook field is disabled', () => {
  const character = characterWithLorebook([
    entry({ id: 1, name: 'Before', content: 'Before text.', position: 'before_char', constant: true })
  ]);
  const layout = normalizeContextDocument({
    ...createDefaultContext(),
    blocks: [
      { kind: 'field', enabled: false, role: 'system', field: 'lorebook.before_char' },
      { kind: 'field', enabled: true, role: 'system', field: 'character.description' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });
  const built = buildPromptWithSegments(character, 'Master', [], null, { layout, merge: KEEP_MERGE, inputIndex: -1 });

  assert.equal(built.messages.some(message => message.content === 'Before text.'), false);
});

test('combines entries at the same position into one wrapped block', () => {
  const character = characterWithLorebook([
    entry({ id: 1, name: 'One', content: 'First.', position: 'before_char', constant: true, insertionOrder: 0 }),
    entry({ id: 2, name: 'Two', content: 'Second.', position: 'before_char', constant: true, insertionOrder: 10 })
  ]);
  const built = buildPromptWithSegments(character, 'Master', [], null, { layout: layoutWithLorebook('[', ']'), merge: KEEP_MERGE, inputIndex: -1 });
  const lorebookMessages = built.messages.filter(message => message.content.startsWith('['));
  assert.deepEqual(lorebookMessages, [{ role: 'system', content: '[First.\nSecond.]' }]);
});

test('uses empty lorebook wrappers by default', () => {
  const context = createDefaultContext();
  assert.deepEqual(context.lorebookMessage, { before: '', after: '', role: 'system' });
  const character = characterWithLorebook([
    entry({ id: 1, name: 'One', content: 'First.', position: 'before_char', constant: true })
  ]);
  const built = buildPromptWithSegments(character, 'Master', [], null, { layout: context, inputIndex: -1 });
  assert.ok(built.messages.some(message => message.content === 'First.'));
});

test('global option disables lorebook activation', () => {
  const character = characterWithLorebook([
    entry({ id: 1, name: 'Always', content: 'Always text.', position: 'before_char', constant: true })
  ]);
  const built = buildPromptWithSegments(character, 'Master', [], null, {
    layout: layoutWithLorebook(),
    merge: KEEP_MERGE,
    inputIndex: -1,
    lorebookEnabled: false
  });
  assert.equal(built.lorebook.entries.length, 0);
  assert.equal(built.messages.some(message => message.content.includes('Always text.')), false);
});

test('uses the context lorebook role for non-depth entries', () => {
  const character = characterWithLorebook([
    entry({ id: 1, name: 'Before', content: 'Before text.', position: 'before_char', constant: true, insertionOrder: 0 }),
    entry({ id: 2, name: 'Depth', content: 'Depth text.', position: 'depth:assistant', depth: 0, constant: true, insertionOrder: 10 })
  ]);
  const layout = normalizeContextDocument({
    ...createDefaultContext(),
    lorebookMessage: { before: '', after: '', role: 'user' }
  });
  const built = buildPromptWithSegments(character, 'Master', [], null, { layout, merge: KEEP_MERGE, inputIndex: -1 });
  const before = built.messages.find(message => message.content === 'Before text.');
  const depth = built.messages.find(message => message.content === 'Depth text.');
  assert.equal(before.role, 'user');
  assert.equal(depth.role, 'assistant');
});

test('inserts depth entries into chat history', () => {
  const character = characterWithLorebook([
    entry({ id: 1, name: 'Depth user', content: 'User lore.', position: 'depth:user', depth: 1, constant: true, insertionOrder: 0 }),
    entry({ id: 2, name: 'Depth system', content: 'System lore.', position: 'depth:system', depth: 0, constant: true, insertionOrder: 10 })
  ]);
  const built = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('First.', {}),
    textMessageFixture('Second.', {})
  ], null, { layout: layoutWithLorebook(), merge: KEEP_MERGE, inputIndex: -1 });

  assert.deepEqual(built.messages.slice(-5), [
    { role: 'assistant', content: 'First.' },
    { role: 'user', content: '<LORE>User lore.</LORE>' },
    { role: 'assistant', content: 'Second.' },
    { role: 'system', content: '<LORE>System lore.</LORE>' },
    { role: 'user', content: 'Stay in character.' }
  ]);
});

test('places depth entries at the same conversation depth as author notes', () => {
  const character = characterWithLorebook([
    entry({ id: 1, name: 'Depth one', content: 'Lore one.', position: 'depth:user', depth: 1, constant: true, insertionOrder: 0 }),
    entry({ id: 2, name: 'Depth zero', content: 'Lore zero.', position: 'depth:system', depth: 0, constant: true, insertionOrder: 10 })
  ]);
  character.authorNote = { enabled: true, text: 'Note one.', depth: 1, role: 'system' };

  const built = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('First.', {}),
    messageFixture({
      swipes: [{
        speaker: { name: 'Iris' },
        rounds: [
          roundFixture({
            segments: [textSegment('Before tool.')],
            tools: [toolFixture({ callId: 'call_1', name: 'lookup', arguments: '{}', result: 'ok', display: '', error: '' })]
          }),
          roundFixture({ segments: [textSegment('After tool.')] })
        ]
      }]
    }),
    textMessageFixture('Latest.', { role: 'user' })
  ], null, { layout: layoutWithLorebook(), merge: KEEP_MERGE, inputIndex: 2 });

  const content = built.messages.map(message => message.content);
  const afterTool = content.indexOf('After tool.');
  const loreOne = content.indexOf('<LORE>Lore one.</LORE>');
  const noteOne = content.indexOf('Note one.');
  const latest = content.indexOf('Latest.');
  const loreZero = content.indexOf('<LORE>Lore zero.</LORE>');

  assert.ok(afterTool >= 0);
  assert.ok(afterTool < loreOne);
  assert.ok(loreOne < noteOne);
  assert.ok(noteOne < latest);
  assert.ok(latest < loreZero);
});

test('defers dynamic entries from explicit lorebook fields when cache protection is on', () => {
  const character = characterWithLorebook([
    entry({ id: 1, name: 'Stable', content: 'Stable.', position: 'before_char', constant: true, insertionOrder: 0 }),
    entry({ id: 2, name: 'Dynamic', content: 'Dynamic.', position: 'before_char', keys: ['gate'], insertionOrder: 10 })
  ]);
  const layout = normalizeContextDocument({
    ...createDefaultContext(),
    lorebookMessage: { before: '', after: '' },
    blocks: [
      { kind: 'field', enabled: true, role: 'system', field: 'lorebook.before_char', before: '<B>', after: '</B>' },
      { kind: 'field', enabled: true, role: 'system', field: 'character.description' },
      { kind: 'chat', enabled: true },
      { kind: 'input', enabled: true, role: 'user' }
    ]
  });

  const contents = buildPromptWithSegments(character, 'Master', [textMessageFixture('The gate.', {})], null, {
    layout,
    merge: KEEP_MERGE,
    inputIndex: -1
  }).messages.map(message => message.content);
  assert.equal(contents.filter(text => text === '<B>Stable.</B>').length, 1);
  assert.equal(contents.filter(text => text === 'Dynamic.').length, 1);
  assert.ok(contents.indexOf('<B>Stable.</B>') < contents.indexOf('A radio operator.'));
  assert.ok(contents.indexOf('Dynamic.') > contents.indexOf('The gate.'));

  const disruptive = buildPromptWithSegments(character, 'Master', [textMessageFixture('The gate.', {})], null, {
    layout,
    merge: KEEP_MERGE,
    inputIndex: -1,
    allowDisruptiveContext: true
  }).messages.map(message => message.content);
  assert.ok(disruptive.indexOf('<B>Dynamic.</B>') < disruptive.indexOf('A radio operator.'));
});

test('moves dynamic pre-history entries after history when cache protection is on', () => {
  const character = characterWithLorebook([
    entry({ id: 1, name: 'Stable', content: 'Stable lore.', position: 'before_char', constant: true, insertionOrder: 0 }),
    entry({ id: 2, name: 'Dynamic', content: 'Dynamic lore.', position: 'before_char', keys: ['gate'], insertionOrder: 10 })
  ]);
  const messages = [textMessageFixture('The gate.', {})];
  const layout = layoutWithLorebook('', '');

  const protectedContents = buildPromptWithSegments(character, 'Master', messages, null, {
    layout,
    merge: KEEP_MERGE,
    inputIndex: -1
  }).messages.map(message => message.content);
  assert.ok(protectedContents.indexOf('Stable lore.') < protectedContents.indexOf('A radio operator.'));
  assert.ok(protectedContents.indexOf('Dynamic lore.') > protectedContents.indexOf('The gate.'));

  const disruptiveContents = buildPromptWithSegments(character, 'Master', messages, null, {
    layout,
    merge: KEEP_MERGE,
    inputIndex: -1,
    allowDisruptiveContext: true
  }).messages.map(message => message.content);
  assert.ok(disruptiveContents.indexOf('Stable lore.') < disruptiveContents.indexOf('A radio operator.'));
  assert.ok(disruptiveContents.indexOf('Dynamic lore.') < disruptiveContents.indexOf('A radio operator.'));
});

test('clamps author notes and depth entries to the max context depth', () => {
  const character = characterWithLorebook([
    entry({ id: 1, name: 'Deep', content: 'Deep lore.', position: 'depth:system', depth: 8, constant: true })
  ]);
  character.authorNote = { enabled: true, text: 'Deep note.', depth: 8, role: 'system' };

  const contents = buildPromptWithSegments(character, 'Master', [
    textMessageFixture('One.', {}),
    textMessageFixture('Two.', { role: 'user' }),
    textMessageFixture('Three.', {}),
    textMessageFixture('Four.', { role: 'user' })
  ], null, {
    layout: layoutWithLorebook('', ''),
    merge: KEEP_MERGE,
    inputIndex: -1,
    maxContextDepth: 2
  }).messages.map(message => message.content);

  const lore = contents.indexOf('Deep lore.');
  const note = contents.indexOf('Deep note.');
  assert.ok(lore > contents.indexOf('Two.'));
  assert.ok(lore < contents.indexOf('Three.'));
  assert.ok(note > contents.indexOf('Two.'));
  assert.ok(note < contents.indexOf('Three.'));
});
