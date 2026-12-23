import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveInstructStops,
  findInstructTemplateForModel,
  matchInstructActivationRegex,
  normalizeInstructTemplate,
  renderInstructPrompt,
  renderInstructPromptSections
} from '../public/instruct-template.js';

test('normalizes instruct template fields', () => {
  const normalized = normalizeInstructTemplate({
    name: 'Plain',
    input_sequence: 'IN',
    output_sequence: 'OUT',
    wrap: false,
    macro: false,
    names_behavior: 'always'
  });
  assert.equal(normalized.name, 'Plain');
  assert.equal(normalized.input_sequence, 'IN');
  assert.equal(normalized.output_sequence, 'OUT');
  assert.equal(normalized.wrap, false);
  assert.equal(normalized.macro, false);
  assert.equal(normalized.names_behavior, 'always');
  assert.equal(normalized.sequences_as_stop_strings, true);
});

test('renders ChatML with a local template', () => {
  const template = normalizeInstructTemplate({
    name: 'ChatML',
    input_sequence: '<|im_start|>user\n',
    input_suffix: '<|im_end|>\n',
    output_sequence: '<|im_start|>assistant\n',
    output_suffix: '<|im_end|>\n',
    system_sequence: '<|im_start|>system\n',
    system_suffix: '<|im_end|>\n',
    story_string_prefix: '<|im_start|>system\n',
    story_string_suffix: '<|im_end|>\n',
    stop_sequence: '<|im_end|>',
    wrap: false,
    macro: true,
    names_behavior: 'force',
    sequences_as_stop_strings: true
  });
  const prompt = renderInstructPrompt([
    { role: 'system', name: 'System', content: 'S' },
    { role: 'user', name: 'Master', content: 'U1' },
    { role: 'assistant', name: 'Iris', content: 'A1' },
    { role: 'user', name: 'Master', content: 'U2' }
  ], template, { userName: 'Master', charName: 'Iris' });
  assert.equal(
    prompt,
    '<|im_start|>system\nS<|im_end|>\n<|im_start|>user\nU1<|im_end|>\n<|im_start|>assistant\nA1<|im_end|>\n<|im_start|>user\nU2<|im_end|>\n<|im_start|>assistant\n'
  );
});

test('can omit the generation prompt when rendering a finished conversation', () => {
  const template = normalizeInstructTemplate({
    name: 'ChatML',
    input_sequence: '<|im_start|>user\n',
    input_suffix: '<|im_end|>\n',
    output_sequence: '<|im_start|>assistant\n',
    output_suffix: '<|im_end|>\n',
    wrap: false,
    macro: false,
    names_behavior: 'none'
  });
  const messages = [
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello' }
  ];
  const open = renderInstructPrompt(messages, template);
  assert.equal(open.endsWith('<|im_start|>assistant\n'), true);
  const closed = renderInstructPromptSections(messages, template, { includeGenerationPrompt: false }).text;
  assert.equal(closed, '<|im_start|>user\nHi<|im_end|>\n<|im_start|>assistant\nHello<|im_end|>\n');
});

test('renders plain role labels and derives stops', () => {
  const template = normalizeInstructTemplate({
    name: 'Plain',
    input_sequence: '\nUser: ',
    output_sequence: '\nAssistant: ',
    stop_sequence: '\nUser: ',
    wrap: false,
    macro: true,
    names_behavior: 'none',
    sequences_as_stop_strings: false
  });
  const prompt = renderInstructPrompt([
    { role: 'user', content: 'Hello' }
  ], template);
  assert.equal(prompt, '\nUser: Hello\nAssistant: ');
  assert.deepEqual(deriveInstructStops(template), ['User: ']);
});

test('splits stop sequence into one stop per line', () => {
  const template = normalizeInstructTemplate({
    name: 'Stops',
    stop_sequence: '</s>\nUSER: ',
    wrap: false,
    sequences_as_stop_strings: false
  });
  assert.deepEqual(deriveInstructStops(template), ['</s>', 'USER: ']);
});

test('always names mode prefixes message contents', () => {
  const template = normalizeInstructTemplate({
    name: 'Named',
    input_sequence: 'U: ',
    output_sequence: 'A: ',
    input_suffix: '\n',
    output_suffix: '\n',
    wrap: false,
    macro: true,
    names_behavior: 'always'
  });
  const prompt = renderInstructPrompt([
    { role: 'user', name: 'Master', content: 'Hi' },
    { role: 'assistant', name: 'Iris', content: 'Hello' }
  ], template, { userName: 'Master', charName: 'Iris' });
  assert.equal(prompt, 'U: Master: Hi\nA: Iris: Hello\nA: Iris:');
});


test('force names mode names only character messages in groups', () => {
  const template = normalizeInstructTemplate({
    name: 'Forced',
    input_sequence: 'U: ',
    output_sequence: 'A: ',
    input_suffix: '\n',
    output_suffix: '\n',
    wrap: false,
    macro: true,
    names_behavior: 'force'
  });
  const messages = [
    { role: 'user', name: 'Master', content: 'Hi' },
    { role: 'assistant', name: 'Iris', content: 'Hello' }
  ];
  const groupPrompt = renderInstructPrompt(messages, template, {
    userName: 'Master',
    charName: 'Iris',
    group: true
  });
  assert.equal(groupPrompt, 'U: Hi\nA: Iris: Hello\nA: Iris:');

  const directPrompt = renderInstructPrompt(messages, template, {
    userName: 'Master',
    charName: 'Iris'
  });
  assert.equal(directPrompt, 'U: Hi\nA: Hello\nA: ');
});

test('merges adjacent messages with the same role before wrapping them', () => {
  const template = normalizeInstructTemplate({
    name: 'Merge',
    story_string_prefix: '[sys]',
    story_string_suffix: '[/sys]',
    system_sequence: '[sys]',
    system_suffix: '[/sys]',
    input_sequence: '[u]',
    input_suffix: '[/u]',
    output_sequence: '[a]',
    output_suffix: '[/a]',
    wrap: false,
    macro: false,
    names_behavior: 'always'
  });
  const prompt = renderInstructPrompt([
    { role: 'system', name: 'System', content: 'S1' },
    { role: 'system', name: 'System', content: 'S2' },
    { role: 'user', name: 'Master', content: 'U1' },
    { role: 'user', name: 'Master', content: 'U2' },
    { role: 'assistant', name: 'Iris', content: 'A1' },
    { role: 'assistant', name: 'Bob', content: 'A2' },
    { role: 'user', name: 'Master', content: 'U3' }
  ], template, { userName: 'Master', charName: 'Iris' });

  assert.equal(prompt.includes('[sys]S1\n\nS2[/sys]'), true);
  assert.equal(prompt.match(/\[sys\]/g).length, 1);
  assert.equal(prompt.includes('[u]Master: U1\n\nU2[/u]'), true);
  assert.equal(prompt.includes('[a]Iris: A1[/a]'), true);
  assert.equal(prompt.includes('[a]Bob: A2[/a]'), true);
});

test('keeps adjacent same-role messages separate when adjacent merge is off', () => {
  const template = normalizeInstructTemplate({
    name: 'Keep',
    input_sequence: '[u]',
    input_suffix: '[/u]',
    output_sequence: '[a]',
    output_suffix: '[/a]',
    wrap: false,
    macro: false
  });
  const prompt = renderInstructPrompt([
    { role: 'user', content: 'U1' },
    { role: 'user', content: 'U2' },
    { role: 'assistant', content: 'A1' },
    { role: 'assistant', content: 'A2' }
  ], template, { mergeAdjacent: false });
  assert.equal(prompt, '[u]U1[/u][u]U2[/u][a]A1[/a][a]A2[/a][a]');
});

test('reports prompt text sections with role and template flags', () => {
  const template = normalizeInstructTemplate({
    name: 'Sections',
    story_string_prefix: '[sys]',
    story_string_suffix: '[/sys]',
    system_sequence: '[sys]',
    system_suffix: '[/sys]',
    input_sequence: '[u]',
    input_suffix: '[/u]',
    output_sequence: '[a]',
    output_suffix: '[/a]',
    wrap: false,
    macro: false
  });
  const messages = [
    { role: 'system', content: 'Rules.' },
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'Hi' }
  ];
  const data = renderInstructPromptSections(messages, template);
  assert.equal(data.text, renderInstructPrompt(messages, template));
  assert.equal(data.sections.map(section => section.text).join(''), data.text);
  assert.deepEqual(data.sections, [
    { text: '[sys]', role: 'system', template: true },
    { text: 'Rules.', role: 'system', template: false },
    { text: '[/sys]', role: 'system', template: true },
    { text: '[u]', role: 'user', template: true },
    { text: 'Hello', role: 'user', template: false },
    { text: '[/u]', role: 'user', template: true },
    { text: '[a]', role: 'assistant', template: true },
    { text: 'Hi', role: 'assistant', template: false },
    { text: '[/a]', role: 'assistant', template: true },
    { text: '[a]', role: 'assistant', template: true }
  ]);
});

test('includes past reasoning only when enabled and not a tool call', () => {
  const template = normalizeInstructTemplate({
    name: 'Past reasoning',
    input_sequence: 'U<',
    input_suffix: '>U',
    output_sequence: 'A<',
    output_suffix: '>A',
    reasoning_start: '[r]',
    reasoning_end: '[/r]',
    wrap: false,
    macro: false
  });
  const messages = [
    { role: 'assistant', content: 'Hello', reasoning_content: 'Think' },
    { role: 'user', content: 'Hi' }
  ];
  assert.equal(renderInstructPrompt(messages, template), 'A<Hello>AU<Hi>UA<');

  template.include_past_reasoning = true;
  assert.equal(renderInstructPrompt(messages, template), 'A<[r]Think[/r]Hello>AU<Hi>UA<');

  const toolCall = [{
    role: 'assistant',
    content: 'Hello',
    reasoning_content: 'Think',
    tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'test', arguments: '{}' } }]
  }];
  assert.equal(renderInstructPrompt(toolCall, template), 'A<Hello>AA<');
});

test('replaces empty embedded reasoning markers when past reasoning is included', () => {
  const template = normalizeInstructTemplate({
    name: 'Embedded reasoning',
    output_sequence: '<|im_start|>assistant\n',
    output_suffix: '<|im_end|>\n',
    reasoning_start: '<think>',
    reasoning_end: '</think>',
    include_past_reasoning: true,
    wrap: false,
    macro: false
  });
  const rendered = renderInstructPrompt([
    { role: 'assistant', content: 'Hello', reasoning_content: 'Think' }
  ], template);
  assert.match(rendered, /<think>Think<\/think>Hello<\|im_end\|>/);
  assert.doesNotMatch(rendered, /<think><\/think>/);
});

test('includes reasoning for the open continuation message', () => {
  const template = normalizeInstructTemplate({
    name: 'Open reasoning',
    input_sequence: 'U<',
    input_suffix: '>U',
    output_sequence: 'A<',
    output_suffix: '>A',
    reasoning_start: '[r]',
    reasoning_end: '[/r]',
    wrap: false,
    macro: false
  });
  const messages = [{ role: 'assistant', content: 'Hello', reasoning_content: 'Think' }];
  assert.equal(renderInstructPrompt(messages, template, { continuation: true }), 'A<[r]Think[/r]Hello');
  assert.equal(renderInstructPrompt(messages, template), 'A<Hello>AA<');

  const reasoningOnly = [{ role: 'assistant', content: '', reasoning_content: 'Think' }];
  assert.equal(renderInstructPrompt(reasoningOnly, template, {
    continuation: true,
    openReasoning: true
  }), 'A<[r]Think');
});

test('keeps the last turn open for continuation', () => {
  const template = normalizeInstructTemplate({
    name: 'Continuation',
    input_sequence: 'U<',
    input_suffix: '>U',
    output_sequence: 'A<',
    output_suffix: '>A',
    wrap: false,
    macro: false
  });
  const assistantPrompt = renderInstructPrompt([
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello' }
  ], template, { continuation: true });
  assert.equal(assistantPrompt, 'U<Hi>UA<Hello');

  const userPrompt = renderInstructPrompt([
    { role: 'assistant', content: 'Hello' },
    { role: 'user', content: 'Hi' }
  ], template, { continuation: true });
  assert.equal(userPrompt, 'A<Hello>AU<Hi');
});

test('matches activation regexes case-insensitively and ignores invalid patterns', () => {
  assert.ok(matchInstructActivationRegex('qwen4', 'Qwen4-35B-A3B'));
  assert.equal(matchInstructActivationRegex('[broken', 'Qwen4-35B-A3B'), null);
  assert.equal(matchInstructActivationRegex('', 'Qwen4-35B-A3B'), null);
  assert.equal(matchInstructActivationRegex('Qwen4', ''), null);
});

test('selects the best matching template unless the active template already matches', () => {
  const entries = [
    { id: 'active', template: { activation_regex: 'Qwen4' } },
    { id: 'short', template: { activation_regex: 'Qwen' } },
    { id: 'long', template: { activation_regex: 'Qwen4-35B' } },
    { id: 'gemma', template: { activation_regex: 'Gemma' } },
    { id: 'broken', template: { activation_regex: '[broken' } }
  ];
  assert.equal(findInstructTemplateForModel(entries, 'Qwen4-35B-A3B', 'active'), null);
  assert.equal(findInstructTemplateForModel(entries, 'Qwen4-35B-A3B', 'gemma').id, 'long');
  assert.equal(findInstructTemplateForModel(entries, 'Gemma-2-27B', 'active').id, 'gemma');
  assert.equal(findInstructTemplateForModel(entries, 'Llama-3', 'active'), null);
});

test('renders empty user messages as empty turns instead of dropping them', () => {
  const template = normalizeInstructTemplate({
    name: 'Empty',
    input_sequence: '[u]',
    output_sequence: '[a]',
    wrap: false,
    macro: false
  });
  const messages = [
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello' },
    { role: 'user', content: '' }
  ];
  assert.equal(renderInstructPrompt(messages, template), '[u]Hi[a]Hello[u][a]');
  assert.equal(renderInstructPrompt(messages, template, { continuation: true }), '[u]Hi[a]Hello[u]');
});

test('opens an appended empty user turn for impersonation', () => {
  const template = normalizeInstructTemplate({
    name: 'Impersonate',
    input_sequence: 'U<',
    input_suffix: '>U',
    output_sequence: 'A<',
    output_suffix: '>A',
    last_input_sequence: 'LU<',
    wrap: false,
    macro: false
  });
  const afterAssistant = renderInstructPrompt([
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello' },
    { role: 'user', content: '' }
  ], template, { continuation: true });
  assert.equal(afterAssistant, 'U<Hi>UA<Hello>ALU<');

  const afterUser = renderInstructPrompt([
    { role: 'assistant', content: 'Hello' },
    { role: 'user', content: 'Hi' }
  ], template, { continuation: true });
  assert.equal(afterUser, 'A<Hello>ALU<Hi');
});
