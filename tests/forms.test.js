import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHARACTER_EDIT_FIELDS,
  characterFieldChanged,
  characterFormFromCard,
  characterGreetingFields,
  characterGreetingsChanged,
  cloneCharacterGreetings,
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
    mes_example: '',
    greetings: [{ text: '', images: [] }],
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
  assert.deepEqual(form.greetings.map(entry => entry.text), ['', 'Hi.', 'Again.']);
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
  assert.deepEqual(form.greetings.map(entry => entry.text), ['Three.\nFour.', 'Five.\nSix.']);
});

test('maps greeting images beside greeting text and serializes card greeting fields', () => {
  const image = { id: 'img_one', path: '/images/img_one.png', mime: 'image/png', modelVisible: true };
  const form = characterFormFromCard({
    first_mes: 'One.',
    alternate_greetings: ['Two.'],
    greeting_images: [[image], []]
  });
  assert.deepEqual(form.greetings, [
    { text: 'One.', images: [image] },
    { text: 'Two.', images: [] }
  ]);
  const cloned = cloneCharacterGreetings(form.greetings);
  cloned[0].images[0].modelVisible = false;
  assert.equal(form.greetings[0].images[0].modelVisible, true);
  assert.deepEqual(characterGreetingFields(form.greetings), {
    first_mes: 'One.',
    alternate_greetings: ['Two.'],
    greeting_images: [[image], []]
  });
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
});

test('compares greeting draft entries by text and images', () => {
  const image = { id: 'img_one', path: '/images/img_one.png', mime: 'image/png', modelVisible: true };
  const reorderedImage = { modelVisible: true, mime: 'image/png', path: '/images/img_one.png', id: 'img_one' };
  const original = {
    greetings: [
      { text: 'One.', images: [image] },
      { text: 'Two.', images: [] }
    ]
  };
  assert.equal(characterFieldChanged(original, original, 'greetings'), false);
  assert.equal(
    characterFieldChanged(
      { greetings: [{ text: 'One\r\nTwo', images: [] }] },
      { greetings: [{ text: 'One\nTwo', images: [] }] },
      'greetings'
    ),
    false
  );
  assert.equal(
    characterFieldChanged(
      { greetings: [{ text: 'One.', images: [reorderedImage] }, { text: 'Two.', images: [] }] },
      original,
      'greetings'
    ),
    false
  );
  assert.equal(
    characterFieldChanged(
      { greetings: [{ text: 'One.', images: [] }, { text: 'Two.', images: [] }] },
      original,
      'greetings'
    ),
    true
  );
  assert.equal(greetingChanged([{ text: 'One\nTwo', images: [] }], [{ text: 'One\r\nTwo', images: [] }], 0), false);
  assert.equal(greetingChanged([{ text: 'Changed.', images: [] }], original.greetings, 0), true);
  assert.equal(greetingChanged(original.greetings, original.greetings, 2), false);
  assert.equal(
    greetingChanged([{ text: 'Two.', images: [] }], original.greetings, 0),
    true
  );
  assert.equal(
    greetingChanged(
      [
        { text: 'One.', images: [reorderedImage] },
        { text: 'Two.', images: [] }
      ],
      original.greetings,
      0
    ),
    false
  );
  assert.equal(
    greetingChanged(
      [
        { text: 'One.', images: [] },
        { text: 'Two.', images: [] },
        { text: 'Three.', images: [] }
      ],
      original.greetings,
      2
    ),
    true
  );
  assert.equal(greetingChanged([{ text: 'One.', images: [] }], null, 0), false);
});

test('detects greeting list changes across first and alternate greetings', () => {
  const original = {
    greetings: [
      { text: 'One.', images: [] },
      { text: 'Two.', images: [] },
      { text: 'Three.', images: [] }
    ]
  };
  const changed = greetings => ({ greetings });
  assert.equal(characterGreetingsChanged(changed([
    { text: 'One.', images: [] },
    { text: 'Two.', images: [] },
    { text: 'Three.', images: [] }
  ]), original), false);
  assert.equal(characterGreetingsChanged(changed([{ text: 'One.\r\nTwo', images: [] }]), changed([{ text: 'One.\nTwo', images: [] }])), false);
  assert.equal(characterGreetingsChanged(changed([
    { text: 'Changed.', images: [] },
    { text: 'Two.', images: [] },
    { text: 'Three.', images: [] }
  ]), original), true);
  assert.equal(characterGreetingsChanged(changed([
    { text: 'One.', images: [] },
    { text: 'Two new.', images: [] },
    { text: 'Three.', images: [] }
  ]), original), true);
  assert.equal(characterGreetingsChanged(changed([
    { text: 'One.', images: [] },
    { text: 'Three.', images: [] },
    { text: 'Two.', images: [] }
  ]), original), true);
  assert.equal(characterGreetingsChanged(changed([
    { text: 'One.', images: [] },
    { text: 'Two.', images: [] },
    { text: 'Three.', images: [] },
    { text: 'Four.', images: [] }
  ]), original), true);
  assert.equal(characterGreetingsChanged(changed([
    { text: 'One.', images: [] },
    { text: 'Two.', images: [] },
    { text: 'Three.', images: [] },
    { text: '', images: [] }
  ]), original), false);
  assert.equal(characterGreetingsChanged(changed([{ text: 'One.', images: [] }]), changed([{ text: 'One.', images: [] }])), false);
  const image = { id: 'img_one', path: '/images/img_one.png', mime: 'image/png', modelVisible: true };
  assert.equal(
    characterGreetingsChanged(
      changed([{ text: 'One.', images: [{ ...image }] }]),
      changed([{ text: 'One.', images: [{ ...image }] }])
    ),
    false
  );
  assert.equal(
    characterGreetingsChanged(
      changed([{ text: 'One.', images: [{ ...image }] }]),
      changed([{ text: 'One.', images: [] }])
    ),
    true
  );
});
