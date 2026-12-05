import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computed, reactive } from 'vue';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { characterFieldChanged, characterFormFromCard, characterGreetingsChanged } from '../../../public/forms.js';
import { anchorItems } from '../../../public/extension-core/registry.js';
import { FORMATS, convertText, detectFormat, fixNameMentions } from '../format.js';
import { convertExampleText, splitExampleBlocks } from '../examples.js';

function createInstance(component, props) {
  const state = reactive({ ...component.data.call(null), ...props });
  for (const [name, definition] of Object.entries(component.computed || {})) {
    const getter = typeof definition === 'function' ? definition : definition.get;
    const value = computed(() => getter.call(state));
    Object.defineProperty(state, name, {
      enumerable: true,
      configurable: true,
      get: () => value.value
    });
  }
  for (const [name, method] of Object.entries(component.methods || {})) {
    state[name] = method.bind(state);
  }
  return state;
}

function convert(text, sourceFormat, targetFormat, extra = {}) {
  return convertText(text, {
    sourceFormat,
    targetFormat,
    sourceThoughts: 'none',
    targetThoughts: 'keep',
    ...extra
  }).text;
}

test('converts strict narration and dialogue between the three formats', () => {
  assert.equal(
    convert('She smiled, "Hi."', FORMATS.plain, FORMATS.italicAction),
    '*She smiled,* "Hi."'
  );
  assert.equal(
    convert('"Hi," she said, "bye."', FORMATS.plain, FORMATS.italicAction),
    '"Hi," *she said,* "bye."'
  );
  assert.equal(
    convert('*She smiled,* "Hi."', FORMATS.italicAction, FORMATS.plain),
    'She smiled, "Hi."'
  );
  assert.equal(
    convert('She smiled, *Hi.*', FORMATS.italicSpeech, FORMATS.plain),
    'She smiled, "Hi."'
  );
  assert.equal(
    convert('She smiled, "Hi."', FORMATS.plain, FORMATS.italicSpeech),
    'She smiled, *Hi.*'
  );
  assert.equal(
    convert('*She smiled,* "Hi."', FORMATS.italicAction, FORMATS.italicSpeech),
    'She smiled, *Hi.*'
  );
});

test('keeps conversion idempotent', () => {
  const once = convert('She smiled, "Hi."', FORMATS.plain, FORMATS.italicAction);
  assert.equal(convert(once, FORMATS.italicAction, FORMATS.italicAction), once);
});

test('converts thoughts independently from action and speech', () => {
  assert.equal(
    convert('She hoped so. `Maybe he knows.` "Hi."', FORMATS.plain, FORMATS.italicAction, { sourceThoughts: 'auto' }),
    '*She hoped so.* `Maybe he knows.` "Hi."'
  );
  assert.equal(
    convert('*She hoped so.* "Hi."', FORMATS.plain, FORMATS.italicAction, { sourceThoughts: 'asterisk' }),
    '`She hoped so.` "Hi."'
  );
  assert.equal(
    convert('`She hoped so.`', FORMATS.plain, FORMATS.plain, { sourceThoughts: 'auto', targetThoughts: 'asterisk' }),
    '*She hoped so.*'
  );
  assert.equal(
    convert('`She hoped so.`', FORMATS.plain, FORMATS.plain, { sourceThoughts: 'auto', targetThoughts: 'plain' }),
    'She hoped so.'
  );
});

test('removes inner emphasis whenever a span becomes italic', () => {
  assert.equal(
    convert('She was *very* angry, "Hi."', FORMATS.plain, FORMATS.italicAction),
    '*She was very angry,* "Hi."'
  );
  assert.equal(
    convert('She said, "I am *very* angry."', FORMATS.plain, FORMATS.italicSpeech),
    'She said, *I am very angry.*'
  );
  assert.equal(
    convert('She was *very* angry.', FORMATS.plain, FORMATS.plain),
    'She was *very* angry.'
  );
});

test('preserves macros, raw regions, and curly quotes', () => {
  assert.equal(
    convert('*She waved at {{user}}.* "Hi."', FORMATS.italicAction, FORMATS.plain),
    'She waved at {{user}}. "Hi."'
  );
  assert.equal(
    convert('“Hi,” she said.', FORMATS.plain, FORMATS.italicAction),
    '“Hi,” *she said.*'
  );
  assert.equal(
    convert('<span>She smiled.</span> "Hi."', FORMATS.plain, FORMATS.italicAction),
    '*<span>She smiled.</span>* "Hi."'
  );
});

test('replaces literal character and user names with macros', () => {
  const options = { charName: 'Iris', userName: 'John' };
  assert.equal(
    fixNameMentions('Iris told John that Irises bloom.', options),
    '{{char}} told {{user}} that Irises bloom.'
  );
  assert.equal(
    fixNameMentions('Iris\'s hand reached for John\'s.', options),
    '{{char}}\'s hand reached for {{user}}\'s.'
  );
  assert.equal(
    fixNameMentions('{{char}} and {{user}} watched {{random::Iris::John}}.', options),
    '{{char}} and {{user}} watched {{random::Iris::John}}.'
  );
  assert.equal(
    fixNameMentions('Visit https://example.com/Iris or <span title="Iris">x</span>.', options),
    'Visit https://example.com/Iris or <span title="Iris">x</span>.'
  );
  assert.equal(fixNameMentions('iris greeted john.', options), 'iris greeted john.');
  assert.equal(
    fixNameMentions('A. J. met A. J. Jr.', { charName: 'A. J.', userName: '' }),
    '{{char}} met {{char}} Jr.'
  );
});

test('detects the prevailing format', () => {
  assert.equal(detectFormat('She smiled, "Hi."'), FORMATS.plain);
  assert.equal(detectFormat('*She smiled,* "Hi."'), FORMATS.italicAction);
  assert.equal(detectFormat('She smiled, *Hi there, friend.*'), FORMATS.italicSpeech);
  assert.equal(detectFormat('She was *very* angry.'), FORMATS.plain);
  assert.equal(detectFormat('“Hi,” she said.'), FORMATS.plain);
});

test('splits and converts example message speaker blocks', () => {
  const example = '<START>\n{{user}}: Hi.\n{{char}}: *She smiled.* "Hello."';
  assert.deepEqual(splitExampleBlocks(example, []), [
    { kind: 'start', text: '<START>\n' },
    { kind: 'speaker', prefix: '{{user}}: ', content: 'Hi.\n' },
    { kind: 'speaker', prefix: '{{char}}: ', content: '*She smiled.* "Hello."' }
  ]);
  assert.equal(
    convertExampleText(example, {
      names: [],
      sourceFormat: FORMATS.italicAction,
      targetFormat: FORMATS.plain,
      sourceThoughts: 'none',
      targetThoughts: 'keep'
    }),
    '<START>\n{{user}}: Hi.\n{{char}}: She smiled. "Hello."'
  );
  assert.equal(
    convertExampleText('{{char}}: "Hi," she said.\nShe waved.', {
      names: [],
      sourceFormat: FORMATS.plain,
      targetFormat: FORMATS.italicAction,
      sourceThoughts: 'none',
      targetThoughts: 'keep'
    }),
    '{{char}}: "Hi," *she said.*\n*She waved.*'
  );
  assert.equal(
    convertExampleText('Narration "quote".\n{{char}}: "Hi."', {
      names: [],
      sourceFormat: FORMATS.plain,
      targetFormat: FORMATS.italicAction,
      sourceThoughts: 'none',
      targetThoughts: 'keep'
    }),
    'Narration "quote".\n{{char}}: "Hi."'
  );
});

test('registers the greetings anchor and applies conversion to the card form', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'dialogue-format');
  try {
    const panel = anchorItems.find(item => item.id === 'dialogue-format.panel');
    assert.equal(panel.anchor, 'character.greetings');
    assert.equal(panel.component.name, 'DialogueFormatPanel');
    assert.equal(panel.component.props.form.required, true);

    const card = {
      name: 'Iris',
      first_mes: 'She smiled, "Hi."',
      alternate_greetings: ['"Hi," she said.'],
      mes_example: '<START>\n{{char}}: She smiled, "Hi."',
      description: 'She smiled, "Hi."'
    };
    const form = characterFormFromCard(card);
    const original = characterFormFromCard(card);
    const app = createInstance(panel.component, { form, original, greetingIndex: 0 });
    assert.equal(app.scope, 'everything');
    assert.deepEqual(app.scopes.map(item => item.label), ['Greeting', 'All greetings', 'Example messages', 'Everything']);
    assert.equal(app.scopeLabel, 'Everything');
    app.convert(FORMATS.italicAction);

    assert.equal(form.first_mes, '*She smiled,* "Hi."');
    assert.deepEqual([...form.alternate_greetings], ['"Hi," *she said.*']);
    assert.equal(form.mes_example, '<START>\n{{char}}: *She smiled,* "Hi."');
    assert.equal(form.description, 'She smiled, "Hi."');
    assert.equal(characterGreetingsChanged(form, original), true);
    assert.equal(characterFieldChanged(form, original, 'mes_example'), true);
    assert.equal(characterFieldChanged(form, original, 'description'), false);
    assert.equal(app.error, '');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});


test('converts only the selected scope', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'dialogue-format');
  const card = {
    name: 'Iris',
    first_mes: 'She smiled, "Hi."',
    alternate_greetings: ['She waved, "Hello."', 'She nodded.'],
    mes_example: '<START>\n{{char}}: She smiled, "Hi."'
  };
  const makeForm = () => characterFormFromCard(card);
  try {
    const panel = anchorItems.find(item => item.id === 'dialogue-format.panel');
    const app = createInstance(panel.component, { form: makeForm(), original: null, greetingIndex: 1 });

    app.scope = 'greeting';
    app.convert(FORMATS.italicAction);
    assert.equal(app.form.first_mes, 'She smiled, "Hi."');
    assert.deepEqual([...app.form.alternate_greetings], ['*She waved,* "Hello."', 'She nodded.']);
    assert.equal(app.form.mes_example, '<START>\n{{char}}: She smiled, "Hi."');

    app.form = makeForm();
    app.scope = 'allGreetings';
    app.convert(FORMATS.italicAction);
    assert.equal(app.form.first_mes, '*She smiled,* "Hi."');
    assert.deepEqual([...app.form.alternate_greetings], ['*She waved,* "Hello."', '*She nodded.*']);
    assert.equal(app.form.mes_example, '<START>\n{{char}}: She smiled, "Hi."');

    app.form = makeForm();
    app.scope = 'examples';
    app.convert(FORMATS.italicAction);
    assert.equal(app.form.first_mes, 'She smiled, "Hi."');
    assert.deepEqual([...app.form.alternate_greetings], ['She waved, "Hello."', 'She nodded.']);
    assert.equal(app.form.mes_example, '<START>\n{{char}}: *She smiled,* "Hi."');

    app.form = makeForm();
    app.scope = 'everything';
    app.convert(FORMATS.italicAction);
    assert.equal(app.form.first_mes, '*She smiled,* "Hi."');
    assert.deepEqual([...app.form.alternate_greetings], ['*She waved,* "Hello."', '*She nodded.*']);
    assert.equal(app.form.mes_example, '<START>\n{{char}}: *She smiled,* "Hi."');
    assert.equal(app.error, '');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('fixes names only in the selected scope', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'dialogue-format');
  const card = {
    name: 'Iris',
    description: 'Iris is a guide.',
    personality: 'Iris is calm.',
    scenario: 'Iris and John meet.',
    first_mes: 'Iris smiled at John.',
    alternate_greetings: ['John waved at Iris.', 'Iris nodded.'],
    mes_example: '<START>\nIris: Hello, John.\nJohn: Hi, Iris.',
    system_prompt: 'Iris speaks softly.',
    post_history_instructions: 'Remember John.',
    authorNote: { text: 'Iris watches John.' }
  };
  const makeForm = () => characterFormFromCard(card);
  const assertMainUntouched = form => {
    assert.equal(form.description, 'Iris is a guide.');
    assert.equal(form.personality, 'Iris is calm.');
    assert.equal(form.scenario, 'Iris and John meet.');
    assert.equal(form.system_prompt, 'Iris speaks softly.');
    assert.equal(form.post_history_instructions, 'Remember John.');
    assert.equal(form.author_note, 'Iris watches John.');
  };
  const assertMainFixed = form => {
    assert.equal(form.description, '{{char}} is a guide.');
    assert.equal(form.personality, '{{char}} is calm.');
    assert.equal(form.scenario, '{{char}} and {{user}} meet.');
    assert.equal(form.system_prompt, '{{char}} speaks softly.');
    assert.equal(form.post_history_instructions, 'Remember {{user}}.');
    assert.equal(form.author_note, '{{char}} watches {{user}}.');
  };
  try {
    const panel = anchorItems.find(item => item.id === 'dialogue-format.panel');
    const app = createInstance(panel.component, { form: makeForm(), original: null, greetingIndex: 1, userName: 'John' });

    app.scope = 'greeting';
    app.fixNames();
    assert.equal(app.form.first_mes, 'Iris smiled at John.');
    assert.deepEqual([...app.form.alternate_greetings], ['{{user}} waved at {{char}}.', 'Iris nodded.']);
    assert.equal(app.form.mes_example, '<START>\nIris: Hello, John.\nJohn: Hi, Iris.');
    assertMainUntouched(app.form);

    app.form = makeForm();
    app.scope = 'allGreetings';
    app.fixNames();
    assert.equal(app.form.first_mes, '{{char}} smiled at {{user}}.');
    assert.deepEqual([...app.form.alternate_greetings], ['{{user}} waved at {{char}}.', '{{char}} nodded.']);
    assert.equal(app.form.mes_example, '<START>\nIris: Hello, John.\nJohn: Hi, Iris.');
    assertMainUntouched(app.form);

    app.form = makeForm();
    app.scope = 'examples';
    app.fixNames();
    assert.equal(app.form.first_mes, 'Iris smiled at John.');
    assert.deepEqual([...app.form.alternate_greetings], ['John waved at Iris.', 'Iris nodded.']);
    assert.equal(app.form.mes_example, '<START>\n{{char}}: Hello, {{user}}.\n{{user}}: Hi, {{char}}.');
    assertMainUntouched(app.form);

    app.form = makeForm();
    app.scope = 'everything';
    app.fixNames();
    assert.equal(app.form.first_mes, '{{char}} smiled at {{user}}.');
    assert.deepEqual([...app.form.alternate_greetings], ['{{user}} waved at {{char}}.', '{{char}} nodded.']);
    assert.equal(app.form.mes_example, '<START>\n{{char}}: Hello, {{user}}.\n{{user}}: Hi, {{char}}.');
    assertMainFixed(app.form);
    assert.equal(app.error, '');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});
