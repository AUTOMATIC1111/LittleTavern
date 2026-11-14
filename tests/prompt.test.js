import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt } from '../public/prompt.js';

test('builds a system prompt and role history', () => {
  const prompt = buildPrompt({
    name: 'Iris',
    description: 'A radio operator.',
    personality: 'Dry.',
    scenario: 'A tower.',
    system_prompt: '',
    post_history_instructions: ''
  }, 'Master', [
    { is_user: false, mes: 'The radio is warm.' },
    { is_user: true, mes: 'Anything on the wire?' }
  ]);

  assert.equal(prompt[0].role, 'system');
  assert.ok(prompt[0].content.includes('Iris'));
  assert.ok(prompt[0].content.includes('A radio operator.'));
  assert.ok(prompt[0].content.includes('Personality: Dry.'));
  assert.deepEqual(prompt.slice(1), [
    { role: 'assistant', content: 'The radio is warm.' },
    { role: 'user', content: 'Anything on the wire?' }
  ]);
});

test('substitutes character and user macros', () => {
  const prompt = buildPrompt({
    name: 'Iris',
    description: '{{char}} watches {{user}}.',
    personality: '',
    scenario: '',
    system_prompt: 'You are {{char}}. The user is {{user}}.',
    post_history_instructions: ''
  }, 'Master', [
    { is_user: false, mes: '{{char}} looks up.' },
    { is_user: true, mes: '{{user}} waits.' }
  ]);

  assert.equal(prompt[0].content, 'You are Iris. The user is Master.\n\nIris watches Master.');
  assert.deepEqual(prompt.slice(1), [
    { role: 'assistant', content: 'Iris looks up.' },
    { role: 'user', content: 'Master waits.' }
  ]);
});

test('skips system messages and empty history', () => {
  const prompt = buildPrompt({ name: 'Iris' }, 'Master', [
    { is_user: false, is_system: true, mes: 'hidden' },
    { is_user: true, mes: 'Hello.' }
  ]);

  assert.deepEqual(prompt, [
    { role: 'system', content: 'You are Iris. Stay in character.' },
    { role: 'user', content: 'Hello.' }
  ]);
});
