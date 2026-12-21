import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildGoldenPromptSnapshots } from './support/prompt-golden-scenarios.js';

const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/prompt-golden.json', import.meta.url), 'utf8'));
const snapshots = buildGoldenPromptSnapshots();

for (const name of Object.keys(golden)) {
  test(`matches golden prompt and segment snapshot: ${name}`, () => {
    assert.deepEqual(snapshots[name], golden[name]);
  });
}

test('golden fixture covers every required prompt assembly category', () => {
  assert.deepEqual(Object.keys(golden), [
    'layout',
    'lorebookPlacement',
    'explicitLorebook',
    'deferredContextProtected',
    'deferredContextDisruptive',
    'depth',
    'authorNotes',
    'groupBlocks',
    'inlineDefinitions',
    'macros',
    'reasoning',
    'toolRounds',
    'continuation',
    'textCompletion'
  ]);
  assert.ok(golden.layout.segments.some(segment => segment.category === 'card'));
  assert.ok(golden.layout.segments.some(segment => segment.category === 'persona'));
  assert.ok(golden.lorebookPlacement.lorebook.entries.length > 0);
  assert.ok(golden.authorNotes.segments.some(segment => segment.category === 'author-note'));
  assert.ok(golden.groupBlocks.segments.some(segment => segment.category === 'group'));
  assert.ok(golden.inlineDefinitions.messages.some(message => String(message.content).includes('rename: Rename the speaker.')));
  assert.ok(golden.reasoning.messages.some(message => Array.isArray(message.reasoning_blocks)));
  assert.ok(golden.toolRounds.messages.some(message => message.role === 'tool'));
  assert.ok(golden.toolRounds.segments.some(segment => segment.category === 'tool-call'));
  assert.ok(golden.continuation.messages.some(message => message.content === 'Continue the unsent draft.'));
  assert.ok(golden.textCompletion.promptText.includes('<|im_start|>assistant\n'));
  assert.ok(golden.textCompletion.continuationText.startsWith(golden.textCompletion.promptText.slice(0, 20)));
});
