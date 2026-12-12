import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MacroRun } from '../public/macros.js';
import { deleteOptionSource, setOptionSource } from '../public/prompt-options.js';
import { normalizeContextDocument } from '../public/context.js';
import { buildPromptWithSegments } from '../public/prompt.js';

test('resolves basic utility and identity macros', () => {
  const run = new MacroRun({ characterName: 'Iris', userName: 'Master' });
  assert.equal(run.resolve('{{user}}/{{char}}'), 'Master/Iris');
  assert.equal(run.resolve('a{{space::2}}b'), 'a  b');
  assert.equal(run.resolve('a{{newline::2}}b'), 'a\n\nb');
  assert.equal(run.resolve('a{{noop}}b'), 'ab');
  assert.equal(run.resolve('a{{original}}b'), 'ab');
  assert.equal(run.resolve('a{{// hidden}}b'), 'ab');
  assert.equal(run.resolve('a\n\n{{trim}}\n\nb'), 'ab');
});

test('resolves the group macro from character names', () => {
  const group = new MacroRun({ characterName: 'Iris', userName: 'Master', groupNames: ['Iris', ' Mara ', ''] });
  assert.equal(group.resolve('{{group}}'), 'Iris, Mara');
  assert.equal(group.resolve('Members: {{group}}.'), 'Members: Iris, Mara.');

  const solo = new MacroRun({ characterName: 'Iris', userName: 'Master' });
  assert.equal(solo.resolve('{{group}}'), 'Iris');
});

test('resolves options registered by extensions', () => {
  setOptionSource('autosuggest', {
    count: 4,
    enabled: false,
    title: 'Pills',
    empty: null,
    nested: { value: 'deep', secret: 'hidden' },
    list: ['one', 'two']
  }, ['nested.secret']);
  try {
    const run = new MacroRun();
    assert.equal(run.resolve('{{getopt::autosuggest.count}}'), '4');
    assert.equal(run.resolve('{{getopt::autosuggest.enabled}}'), 'false');
    assert.equal(run.resolve('{{getopt::autosuggest.title}}'), 'Pills');
    assert.equal(run.resolve('{{getopt::autosuggest.empty}}'), '');
    assert.equal(run.resolve('{{getopt::autosuggest.nested.value}}'), 'deep');
    assert.equal(run.resolve('{{getopt::autosuggest.list.0}}'), 'one');
    assert.equal(run.resolve('{{getopt::autosuggest.nested.secret}}'), '');
    assert.equal(run.resolve('{{getopt::autosuggest.missing}}'), '');
    assert.equal(run.resolve('{{getopt::missing.count}}'), '');

    assert.equal(run.resolve('{{getopt::autosuggest.__proto__}}'), '');
    assert.equal(run.resolve('{{getopt::autosuggest.constructor}}'), '');
    assert.equal(run.resolve('{{getopt::autosuggest.constructor.name}}'), '');
    assert.equal(run.resolve('{{getopt::autosuggest.toString}}'), '');
    assert.equal(run.resolve('{{getopt::autosuggest.hasOwnProperty}}'), '');
    assert.equal(run.resolve('{{getopt::autosuggest.nested}}'), '');
    assert.equal(run.resolve('{{getopt::autosuggest.list}}'), '');
  } finally {
    deleteOptionSource('autosuggest');
  }
});

test('keeps unknown macros intact', () => {
  const run = new MacroRun();
  assert.equal(run.resolve('a{{unknown::x}}b'), 'a{{unknown::x}}b');
});

test('stores variables for one run only', () => {
  const first = new MacroRun();
  assert.equal(first.resolve('{{setvar::hp::5}}{{addvar::hp::3}}{{incvar::hp}}'), '9');
  assert.equal(first.resolve('{{getvar::hp}}'), '9');
  assert.equal(first.resolve('{{decvar::hp}}'), '8');
  assert.equal(first.resolve('{{setvar::text::a}}{{addvar::text::b}}{{getvar::text}}'), 'ab');
  assert.equal(first.resolve('{{hasvar::hp}}'), 'true');
  assert.equal(first.resolve('{{hasvar::missing}}'), 'false');
  assert.equal(first.resolve('{{deletevar::hp}}{{getvar::hp}}'), '');

  const second = new MacroRun();
  assert.equal(second.resolve('{{getvar::hp}}'), '');
});

test('treats global variable names as aliases of the same run scope', () => {
  const run = new MacroRun();
  assert.equal(run.resolve('{{setglobalvar::gold::2}}{{getglobalvar::gold}}'), '2');
  assert.equal(run.resolve('{{globalvarexists::gold}}'), 'true');
  assert.equal(run.resolve('{{addglobalvar::gold::3}}{{getvar::gold}}'), '5');
  assert.equal(run.resolve('{{flushglobalvar::gold}}{{hasvar::gold}}'), 'false');
});

test('stores object and array variables by key', () => {
  const run = new MacroRun();
  assert.equal(run.resolve('{{setvarkey::inv::0::sword}}{{getvarkey::inv::0}}'), 'sword');
  assert.equal(run.resolve('{{setvarkey::npc::name::Iris}}{{getvarkey::npc::name}}'), 'Iris');
  assert.equal(run.resolve('{{setvarindex::inv::1::shield}}{{getvarindex::inv::1}}'), 'shield');
  assert.equal(run.resolve('{{setglobalvarkey::bag::0::rope}}{{getglobalvarindex::bag::0}}'), 'rope');
});

test('resolves nested macros in arguments', () => {
  const run = new MacroRun({ characterName: 'Iris' });
  assert.equal(run.resolve('{{pick::{{char}}}}'), 'Iris');
  assert.equal(run.resolve('{{setvar::name::{{char}}}}{{getvar::name}}'), 'Iris');
});

test('produces stable rolls and picks for the same chat and content', () => {
  const rollText = '{{roll::3d6+4}}';
  const first = Number(new MacroRun({ chatSeed: 'chat-a' }).resolve(rollText));
  const second = Number(new MacroRun({ chatSeed: 'chat-a' }).resolve(rollText));
  assert.equal(first, second);
  assert.ok(first >= 7 && first <= 22);

  const pickText = 'x{{pick::0::1::2::3::4::5::6::7::8::9}}';
  assert.equal(
    new MacroRun({ chatSeed: 'chat-a' }).resolve(pickText),
    new MacroRun({ chatSeed: 'chat-a' }).resolve(pickText)
  );

  const values = new Set();
  for (let index = 0; index < 8; index += 1) {
    values.add(new MacroRun({ chatSeed: `seed-${index}` }).resolve(pickText));
  }
  assert.ok(values.size > 1);
});

test('resolves random deterministically and validates rolls', () => {
  const text = '{{random::red::green::blue}}';
  assert.equal(
    new MacroRun({ chatSeed: 'chat-a' }).resolve(text),
    new MacroRun({ chatSeed: 'chat-a' }).resolve(text)
  );
  assert.equal(new MacroRun().resolve('{{roll::not-a-roll}}'), '');
  assert.match(new MacroRun().resolve('{{roll::6}}'), /^[1-6]$/);
});

test('shares variables across blocks in one prompt build', () => {
  const layout = normalizeContextDocument({
    blocks: [
      { id: 'set', kind: 'text', role: 'system', text: '{{setvar::mood::calm}}' },
      { id: 'read', kind: 'text', role: 'system', text: 'Mood: {{getvar::mood}}' },
      { id: 'chat', kind: 'chat' },
      { id: 'input', kind: 'input' }
    ]
  });

  const built = buildPromptWithSegments({ name: 'Iris' }, 'Master', [], null, { layout, merge: { adjacent: 'keep' } });
  assert.deepEqual(built.messages, [{ role: 'system', content: 'Mood: calm' }]);

  const withoutSet = {
    ...layout,
    blocks: layout.blocks.filter(block => block.id !== 'set')
  };
  const fresh = buildPromptWithSegments({ name: 'Iris' }, 'Master', [], null, { layout: withoutSet });
  assert.deepEqual(fresh.messages, [{ role: 'system', content: 'Mood: ' }]);
});
