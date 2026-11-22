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

test('parses SillyTavern preset text and rejects other JSON', () => {
  assert.equal(parseSillyTavernPreset(JSON.stringify(preset())).format, 'littletavern.context');
  assert.throws(() => parseSillyTavernPreset('{"format":"other"}'), /Not a SillyTavern preset/);
  assert.throws(() => parseSillyTavernPreset('{'), /valid JSON/);
});
