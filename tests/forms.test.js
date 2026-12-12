import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHARACTER_EDIT_FIELDS,
  characterFieldChanged,
  characterFormFromCard,
  characterGreetingsChanged,
  emptyCharacterForm,
  emptyProviderForm,
  greetingChanged,
  providerParamsChanged
} from '../public/forms.js';

test('creates and maps character forms', () => {
  assert.deepEqual(emptyCharacterForm(), {
    name: '',
    creator: '',
    character_version: '',
    description: '',
    personality: '',
    scenario: '',
    first_mes: '',
    mes_example: '',
    alternate_greetings: [],
    system_prompt: '',
    post_history_instructions: '',
    author_note: '',
    author_note_depth: 4,
    author_note_role: 'system',
    creator_notes: '',
    tags: '',
    persona: false,
    persona_fields: ['description'],
    persona_override: '',
    context_override: '',
    extensions: {}
  });

  const form = characterFormFromCard({
    name: 'Iris',
    tags: ['radio', 'operator'],
    alternate_greetings: ['Hi.', 'Again.'],
    persona: true,
    personaFields: ['description', 'personality'],
    personaOverride: 'mara',
    contextOverride: 'compact',
    authorNote: { text: 'Stay tense.', depth: 6, role: 'assistant' },
    extensions: { strudel: { sounds: [{ title: 'Bell; music=1', code: 's("bell")' }] } }
  });
  assert.equal(form.name, 'Iris');
  assert.equal(form.tags, 'radio, operator');
  assert.deepEqual(form.alternate_greetings, ['Hi.', 'Again.']);
  assert.equal(form.author_note, 'Stay tense.');
  assert.equal(form.author_note_depth, 6);
  assert.equal(form.author_note_role, 'assistant');
  assert.equal(form.persona, true);
  assert.deepEqual(form.persona_fields, ['description', 'personality']);
  assert.equal(form.persona_override, 'mara');
  assert.equal(form.context_override, 'compact');
  assert.deepEqual(form.extensions, { strudel: { sounds: [{ title: 'Bell; music=1', code: 's("bell")' }] } });
  assert.equal(CHARACTER_EDIT_FIELDS.includes('post_history_instructions'), true);
});

test('normalizes line endings in character form text', () => {
  const form = characterFormFromCard({
    description: 'One.\r\nTwo.',
    first_mes: 'Three.\rFour.',
    alternate_greetings: ['Five.\r\nSix.']
  });
  assert.equal(form.description, 'One.\nTwo.');
  assert.equal(form.first_mes, 'Three.\nFour.');
  assert.deepEqual(form.alternate_greetings, ['Five.\nSix.']);
});

test('creates a blank provider form', () => {
  assert.deepEqual(emptyProviderForm(), {
    id: 'local',
    type: 'generic',
    baseUrl: '',
    apiKey: '',
    defaultModel: '',
    defaultParams: {},
    extraParams: {},
    options: {},
    merge: { adjacent: 'merge', system: 'user' },
    template: 'alpaca',
    timeoutSeconds: 30,
    clearApiKey: false
  });
});

test('compares provider parameter JSON', () => {
  assert.equal(providerParamsChanged('{"temperature": 1}', { temperature: 1 }), false);
  assert.equal(providerParamsChanged('{"temperature": 2}', { temperature: 1 }), true);
  assert.equal(providerParamsChanged('', {}), false);
  assert.equal(providerParamsChanged('[]', {}), true);
  assert.equal(providerParamsChanged('{', {}), true);
  assert.equal(providerParamsChanged({ temperature: 1 }, { temperature: 1 }), false);
  assert.equal(providerParamsChanged({ temperature: 2 }, { temperature: 1 }), true);
});

test('compares character fields including arrays and persona fields', () => {
  const original = { name: 'Iris', tags: ['a', 'b'], persona_fields: ['description', 'personality'] };
  assert.equal(characterFieldChanged({ ...original }, original, 'name'), false);
  assert.equal(characterFieldChanged({ ...original, name: 'Mara' }, original, 'name'), true);
  assert.equal(characterFieldChanged({ ...original, tags: ['a', 'b'] }, original, 'tags'), false);
  assert.equal(characterFieldChanged({ ...original, tags: ['a'] }, original, 'tags'), true);
  assert.equal(
    characterFieldChanged({ ...original, persona_fields: ['personality', 'description'] }, original, 'persona_fields'),
    false
  );
  assert.equal(characterFieldChanged({}, null, 'name'), false);
  const crlf = { ...original, description: 'One\r\nTwo' };
  assert.equal(characterFieldChanged({ ...original, description: 'One\nTwo' }, crlf, 'description'), false);
  const extensions = { strudel: { sounds: [{ title: 'Bell', code: 's("bell")' }] } };
  assert.equal(characterFieldChanged({ ...original, extensions }, { ...original, extensions: { ...extensions } }, 'extensions'), false);
  assert.equal(characterFieldChanged({ ...original, extensions: { strudel: { sounds: [] } } }, { ...original, extensions }, 'extensions'), true);
  assert.equal(greetingChanged(['One\r\nTwo'], { first_mes: 'One\nTwo' }, 0), false);
  assert.equal(characterGreetingsChanged(
    { first_mes: 'One\r\nTwo', alternate_greetings: [] },
    { first_mes: 'One\nTwo', alternate_greetings: [] }
  ), false);
});

test('compares greetings by index', () => {
  const original = { first_mes: 'One.', alternate_greetings: ['Two.'] };
  assert.equal(greetingChanged(['One.', 'Two.'], original, 0), false);
  assert.equal(greetingChanged(['Changed.', 'Two.'], original, 0), true);
  assert.equal(greetingChanged(['One.', 'Two.'], original, 2), false);
  assert.equal(greetingChanged(['One.', 'Two.', 'Three.'], original, 2), true);
  assert.equal(greetingChanged(['One.'], null, 0), false);
});

test('detects greeting list changes across first and alternate greetings', () => {
  const original = { first_mes: 'One.', alternate_greetings: ['Two.', 'Three.'] };
  assert.equal(characterGreetingsChanged({ first_mes: 'One.', alternate_greetings: ['Two.', 'Three.'] }, original), false);
  assert.equal(characterGreetingsChanged({ first_mes: 'Changed.', alternate_greetings: ['Two.', 'Three.'] }, original), true);
  assert.equal(characterGreetingsChanged({ first_mes: 'One.', alternate_greetings: ['Two new.', 'Three.'] }, original), true);
  assert.equal(characterGreetingsChanged({ first_mes: 'One.', alternate_greetings: ['Three.', 'Two.'] }, original), true);
  assert.equal(characterGreetingsChanged({ first_mes: 'One.', alternate_greetings: ['Two.', 'Three.', 'Four.'] }, original), true);
  assert.equal(characterGreetingsChanged({ first_mes: 'One.', alternate_greetings: ['Two.', 'Three.', ''] }, original), false);
  assert.equal(characterGreetingsChanged({ first_mes: 'One.' }, { first_mes: 'One.', alternate_greetings: [] }), false);
});
