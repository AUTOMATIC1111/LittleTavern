import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convertSillyTavernPreset, isSillyTavernPreset, parseSillyTavernPreset } from '../public/sillytavern-preset.js';

function preset() {
  return {
    temperature: 1,
    scenario_format: '[Scenario: {{scenario}}]',
    personality_format: '[Personality: {{personality}}]',
    impersonation_prompt: 'Write as {{user}} and <BOT>.',
    prompts: [
      { identifier: 'main', name: 'Main', role: 'system', content: 'Main prompt for {{char}}.' },
      { identifier: 'worldInfoBefore', name: 'World Info (Before)', marker: true, role: 'system' },
      { identifier: 'worldInfoAfter', name: 'World Info (After)', marker: true, role: 'system' },
      { identifier: 'charDescription', name: 'Description', marker: true },
      { identifier: 'charPersonality', name: 'Personality', marker: true, role: 'system' },
      { identifier: 'scenario', name: 'Scenario', marker: true },
      { identifier: 'dialogueExamples', name: 'Examples', marker: true },
      { identifier: 'chatHistory', name: 'History', marker: true },
      { identifier: 'jailbreak', name: 'Jailbreak', role: 'system', content: 'Jail for {{char}}.' },
      { identifier: 'warm', name: 'Warm', role: 'system', content: '{{setvar::tone::warm}}{{trim}}' },
      { identifier: 'cold', name: 'Cold', role: 'system', content: '{{setvar::tone::cold}}{{trim}}' },
      { identifier: 'tone', name: 'Tone', role: 'system', content: 'Tone is {{getvar::tone}}. {{// note }}{{trim}}' },
      { identifier: 'empty', name: 'Empty', role: 'system', content: '{{// nothing }}{{trim}}' }
    ],
    prompt_order: [
      {
        character_id: 100000,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'charDescription', enabled: true },
          { identifier: 'chatHistory', enabled: true },
          { identifier: 'jailbreak', enabled: true }
        ]
      },
      {
        character_id: 100001,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'worldInfoBefore', enabled: true },
          { identifier: 'worldInfoAfter', enabled: true },
          { identifier: 'charDescription', enabled: true },
          { identifier: 'charPersonality', enabled: true },
          { identifier: 'scenario', enabled: true },
          { identifier: 'dialogueExamples', enabled: true },
          { identifier: 'warm', enabled: true },
          { identifier: 'cold', enabled: false },
          { identifier: 'tone', enabled: true },
          { identifier: 'empty', enabled: true },
          { identifier: 'chatHistory', enabled: true },
          { identifier: 'jailbreak', enabled: true }
        ]
      }
    ]
  };
}

test('recognizes SillyTavern presets', () => {
  assert.equal(isSillyTavernPreset(preset()), true);
  assert.equal(isSillyTavernPreset({ prompts: [] }), false);
  assert.equal(isSillyTavernPreset({ spec: 'chara_card_v2', data: {} }), false);
});

test('converts the most complete prompt order into a context layout', () => {
  const context = convertSillyTavernPreset(preset());
  const byField = field => context.blocks.find(block => block.field === field);
  const texts = context.blocks.filter(block => block.kind === 'text').map(block => block.text);

  assert.equal(texts[0], 'Main prompt for {{char}}.');
  assert.equal(byField('character.description').kind, 'field');
  assert.deepEqual(
    { before: byField('character.personality').before, after: byField('character.personality').after },
    { before: '[Personality: ', after: ']' }
  );
  assert.deepEqual(
    { before: byField('character.scenario').before, after: byField('character.scenario').after },
    { before: '[Scenario: ', after: ']' }
  );
  assert.ok(byField('character.mes_example'));

  assert.equal(texts.includes('{{setvar::tone::warm}}'), true);
  assert.equal(texts.includes('Tone is {{getvar::tone}}.'), true);
  assert.equal(context.blocks.find(block => block.text === '{{setvar::tone::warm}}').enabled, true);
  assert.equal(context.blocks.find(block => block.text === '{{setvar::tone::warm}}').label, 'Warm');
  assert.equal(context.blocks.find(block => block.text === 'Tone is {{getvar::tone}}.').label, 'Tone');
  assert.equal(context.blocks.find(block => block.text === '{{setvar::tone::cold}}').enabled, false);
  assert.equal(byField('character.personality').label, 'Personality');
  assert.equal(byField('lorebook.before_char').kind, 'field');
  assert.equal(byField('lorebook.before_char').label, 'Lorebooks: Before character');
  assert.equal(byField('lorebook.before_char').role, 'system');
  assert.equal(byField('lorebook.after_char').kind, 'field');
  assert.equal(byField('lorebook.after_char').label, 'Lorebooks: After character');
  const comment = context.blocks.find(block => block.kind === 'comment');
  assert.equal(comment.text, 'nothing');
  assert.equal(comment.label, 'Empty');
  assert.equal(texts.some(text => /nothing/.test(text)), false);
  assert.equal(texts.includes('Jail for {{char}}.'), true);

  const chat = context.blocks.findIndex(block => block.kind === 'chat');
  const input = context.blocks.findIndex(block => block.kind === 'input');
  assert.equal(chat < input, true);
  assert.equal(context.blocks.at(-1).text, 'Jail for {{char}}.');
  assert.deepEqual(context.prompts.impersonate, {
    enabled: true,
    role: 'user',
    text: 'Write as {{user}} and {{char}}.'
  });
});

test('converts legacy flat SillyTavern presets', () => {
  const legacy = {
    temperature: 0.9,
    frequency_penalty: 0,
    presence_penalty: 0.7,
    top_p: 1,
    top_k: 0,
    top_a: 0,
    min_p: 1,
    repetition_penalty: 1,
    names_in_completion: false,
    main_prompt: 'Main prompt for <BOT>.',
    impersonation_prompt: 'Write as <USER>.',
    assistant_prefill: 'Prefill opening.',
    jailbreak_prompt: 'Post-history rules.'
  };
  assert.equal(isSillyTavernPreset(legacy), true);
  const context = convertSillyTavernPreset(legacy);
  const texts = context.blocks.filter(block => block.kind === 'text').map(block => block.text);
  const fields = context.blocks.filter(block => block.kind === 'field').map(block => block.field);

  assert.equal(context.blocks[0].text, 'Main prompt for {{char}}.');
  assert.deepEqual(fields, [
    'lorebook.before_char',
    'persona',
    'character.description',
    'character.personality',
    'character.scenario',
    'lorebook.after_char',
    'character.mes_example'
  ]);
  const chat = context.blocks.findIndex(block => block.kind === 'chat');
  const input = context.blocks.findIndex(block => block.kind === 'input');
  const jailbreak = context.blocks.findIndex(block => block.text === 'Post-history rules.');
  assert.equal(chat < input, true);
  assert.equal(input < jailbreak, true);
  assert.equal(texts.includes('Main prompt for {{char}}.'), true);

  const prefill = context.blocks.at(-1);
  assert.deepEqual(
    { kind: prefill.kind, role: prefill.role, label: prefill.label, text: prefill.text, enabled: prefill.enabled },
    { kind: 'text', role: 'assistant', label: 'Assistant prefill', text: 'Prefill opening.', enabled: true }
  );
  assert.deepEqual(context.prompts.impersonate, {
    enabled: true,
    role: 'user',
    text: 'Write as {{user}}.'
  });
});

test('maps auxiliary prompts and assistant prefill', () => {
  const value = {
    temperature: 1,
    main_prompt: 'Main.',
    nsfw_prompt: 'Auxiliary rules.',
    assistant_prefill: 'Continue here:'
  };
  const context = convertSillyTavernPreset(value);
  assert.equal(context.blocks.some(block => block.text === 'Auxiliary rules.'), true);
  assert.equal(context.blocks.at(-1).role, 'assistant');
  assert.equal(context.blocks.at(-1).text, 'Continue here:');
});

test('does not treat other JSON shapes as legacy presets', () => {
  assert.equal(isSillyTavernPreset({ main_prompt: 'Only one field.' }), false);
  assert.equal(isSillyTavernPreset({ temperature: 1, top_p: 0.9 }), false);
  assert.equal(isSillyTavernPreset({ format: 'littletavern.context', main_prompt: 'x', temperature: 1 }), false);
  assert.equal(isSillyTavernPreset({ spec: 'chara_card_v2', main_prompt: 'x', temperature: 1 }), false);
});

test('parses SillyTavern preset text and rejects other JSON', () => {
  assert.equal(parseSillyTavernPreset(JSON.stringify(preset())).format, 'littletavern.context');
  assert.throws(() => parseSillyTavernPreset('{"format":"other"}'), /Not a SillyTavern preset/);
  assert.throws(() => parseSillyTavernPreset('{'), /valid JSON/);
});
