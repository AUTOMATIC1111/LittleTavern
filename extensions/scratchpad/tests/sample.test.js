import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeInstructTemplate } from '../../../public/instruct-template.js';
import { SAMPLE_CHAT_MESSAGES, renderSampleChatPrompt } from '../sample.js';

const REASONING_START = '<' + 'think' + '>';
const REASONING_END = '<' + '/think' + '>';

const CHATML = normalizeInstructTemplate({
  name: 'ChatML',
  input_sequence: '<|im_start|>user\n',
  input_suffix: '<|im_end|>\n',
  output_sequence: '<|im_start|>assistant\n',
  output_suffix: '<|im_end|>\n',
  system_sequence: '<|im_start|>system\n',
  system_suffix: '<|im_end|>\n',
  story_string_prefix: '<|im_start|>system\n',
  story_string_suffix: '<|im_end|>\n',
  reasoning_start: REASONING_START,
  reasoning_end: REASONING_END,
  stop_sequence: '<|im_end|>',
  wrap: false,
  macro: true,
  names_behavior: 'force',
  sequences_as_stop_strings: true
});

test('sample chat is one system line and two request and reasoning reply pairs', () => {
  assert.deepEqual(SAMPLE_CHAT_MESSAGES.map(message => message.role), [
    'system',
    'user',
    'assistant',
    'user',
    'assistant'
  ]);
  assert.equal(SAMPLE_CHAT_MESSAGES[0].content.includes('\n'), false);
  for (const message of SAMPLE_CHAT_MESSAGES.filter(item => item.role === 'assistant')) {
    assert.ok(message.reasoning.trim().length > 0);
    assert.ok(message.content.trim().length > 0);
  }
});

test('renders the sample chat with the active template and past reasoning', () => {
  const prompt = renderSampleChatPrompt(CHATML);
  const firstReasoning = 'The user wants a short explanation of Rayleigh scattering.';
  const firstReply = 'Tiny bits of air scatter blue sunlight much more than red, so the sky looks blue.';
  const secondReasoning = 'Keep it simple and picture sunlight as a mix of colors.';
  const secondReply = 'Sunlight has many colors, and the air bounces the blue ones around the most, so the whole sky glows blue.';
  assert.equal(prompt, [
    '<|im_start|>system\nYou are a helpful assistant.<|im_end|>\n',
    '<|im_start|>user\nWhy is the sky blue? Answer in one sentence.<|im_end|>\n',
    `<|im_start|>assistant\n${REASONING_START}${firstReasoning}${REASONING_END}${firstReply}<|im_end|>\n`,
    '<|im_start|>user\nExplain it to a child.<|im_end|>\n',
    `<|im_start|>assistant\n${REASONING_START}${secondReasoning}${REASONING_END}${secondReply}<|im_end|>\n`
  ].join(''));
  assert.equal(prompt.split(REASONING_START).length - 1, 2);
  assert.equal(prompt.split(REASONING_END).length - 1, 2);
  assert.equal(prompt.endsWith('<|im_end|>\n'), true);
});

test('renders reasoning as text when the template has no reasoning markers', () => {
  const template = normalizeInstructTemplate({
    name: 'Plain',
    system_sequence: 'SYS: ',
    system_suffix: '\n',
    input_sequence: 'USER: ',
    input_suffix: '\n',
    output_sequence: 'ASSISTANT: ',
    output_suffix: '\n',
    wrap: false,
    macro: false,
    names_behavior: 'none'
  });
  const prompt = renderSampleChatPrompt(template);
  assert.equal(prompt, [
    'SYS: You are a helpful assistant.\n',
    'USER: Why is the sky blue? Answer in one sentence.\n',
    'ASSISTANT: The user wants a short explanation of Rayleigh scattering.\nTiny bits of air scatter blue sunlight much more than red, so the sky looks blue.\n',
    'USER: Explain it to a child.\n',
    'ASSISTANT: Keep it simple and picture sunlight as a mix of colors.\nSunlight has many colors, and the air bounces the blue ones around the most, so the whole sky glows blue.\n'
  ].join(''));
  assert.equal(prompt.includes('ASSISTANT: \n'), false);
  assert.equal(renderSampleChatPrompt(null), '');
});
