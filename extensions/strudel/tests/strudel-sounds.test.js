import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeSoundLists } from '../sounds.js';
import { formatTitle, parseTitle } from '../title.js';
import { formatSoundCatalog, groupSounds } from '../categories.js';
import { readCardSounds, writeCardSounds } from '../card.js';
import { normalizeCardSoundConfig } from '../card-config.js';

function userSound(title, id) {
  return { title, code: 'user', id, source: 'user' };
}

function builtInSound(title, id) {
  return { title, code: 'builtin', id, source: 'builtin' };
}

test('a user sound keeps its name and suppresses a shipped sound with the same title', () => {
  const merged = mergeSoundLists(
    [userSound('Bell', 'user:bell')],
    [builtInSound('Bell; music=1', 'builtin:bell#0'), builtInSound('Rain', 'builtin:rain#0')]
  );
  const user = merged.find(sound => sound.source === 'user');
  const [bell, rain] = merged.filter(sound => sound.source === 'builtin');

  assert.equal(user.name, 'Bell');
  assert.equal(user.loop, false);
  assert.equal(bell.name, 'Bell');
  assert.equal(bell.loop, true);
  assert.equal(bell.suppressed, true);
  assert.equal(rain.name, 'Rain');
  assert.equal(rain.suppressed, undefined);
});

test('non-replaced shipped sounds still receive unique names', () => {
  const merged = mergeSoundLists(
    [userSound('Bell', 'user:bell')],
    [builtInSound('Rain', 'builtin:rain#0'), builtInSound('Rain', 'builtin:rain#1')]
  );
  const shipped = merged.filter(sound => sound.source === 'builtin');
  assert.deepEqual(shipped.map(sound => sound.name), ['Rain', 'Rain (2)']);
  assert.equal(shipped.some(sound => sound.suppressed), false);
});

test('category and loop markers are parsed out of a title', () => {
  assert.deepEqual(parseTitle('Ba-dum-tsss; category=comedy'), {
    title: 'Ba-dum-tsss',
    loop: false,
    category: 'comedy'
  });
  assert.deepEqual(parseTitle('Clockwork Manor; C minor Baroque dance; category=baroque; music=1'), {
    title: 'Clockwork Manor; C minor Baroque dance',
    loop: true,
    category: 'baroque'
  });
  assert.deepEqual(parseTitle('Rain'), { title: 'Rain', loop: false, category: '' });
});

test('formatTitle rebuilds markers in a parseable order', () => {
  const title = formatTitle('Clockwork Manor; C minor Baroque dance', true, 'baroque');
  assert.equal(title, 'Clockwork Manor; C minor Baroque dance; category=baroque; music=1');
  assert.deepEqual(parseTitle(title), {
    title: 'Clockwork Manor; C minor Baroque dance',
    loop: true,
    category: 'baroque'
  });
});

test('merged sounds carry their category', () => {
  const merged = mergeSoundLists(
    [userSound('My motif; category=comedy', 'user:my-motif')],
    [builtInSound('Bell; category=calm; music=1', 'builtin:bell#0')]
  );
  const user = merged.find(sound => sound.source === 'user');
  const bell = merged.find(sound => sound.source === 'builtin');
  assert.equal(user.name, 'My motif');
  assert.equal(user.category, 'comedy');
  assert.equal(bell.name, 'Bell');
  assert.equal(bell.category, 'calm');
  assert.equal(bell.loop, true);
});

test('sounds group by category with uncategorized last', () => {
  const groups = groupSounds([
    { id: 'a', category: 'comedy' },
    { id: 'b', category: '' },
    { id: 'c', category: 'Drama' },
    { id: 'd', category: 'comedy' }
  ], 'shipped');
  assert.deepEqual(groups.map(group => group.label), ['comedy', 'Drama', 'Uncategorized']);
  assert.deepEqual(groups.map(group => group.id), ['shipped:comedy', 'shipped:drama', 'shipped:']);
  assert.deepEqual(groups[0].sounds.map(sound => sound.id), ['a', 'd']);
  assert.deepEqual(groups[2].sounds.map(sound => sound.id), ['b']);
});

test('the model catalog lists sounds by category', () => {
  const catalog = formatSoundCatalog([
    { name: 'Ba-dum-tsss', category: 'comedy', loop: false },
    { name: 'Sad trombone', category: 'comedy', loop: false },
    { name: 'Bouncy folk tune', category: 'music', loop: true },
    { name: 'Loose sting', category: '', loop: false }
  ]);
  assert.equal(catalog, [
    'Comedy:',
    '- Ba-dum-tsss',
    '- Sad trombone',
    '',
    'Music:',
    '- Bouncy folk tune',
    '',
    'Uncategorized:',
    '- Loose sting'
  ].join('\n'));
});

test('the model catalog leaves playback behavior out of category headers', () => {
  const catalog = formatSoundCatalog([
    { name: 'Odd one', category: 'mixed', loop: true },
    { name: 'Short one', category: 'mixed', loop: false }
  ]);
  assert.equal(catalog, [
    'Mixed:',
    '- Odd one',
    '- Short one'
  ].join('\n'));
});

test('reads and writes attached card sounds in extension fields', () => {
  const extensions = {
    little_tavern: { persona: true },
    little_tavern_strudel: {
      extra: 1,
      sounds: [
        { title: 'Bell; music=1', code: 's("bell")' },
        { bad: true }
      ]
    }
  };

  assert.deepEqual(readCardSounds(extensions), [{ title: 'Bell; music=1', code: 's("bell")' }]);
  assert.deepEqual(readCardSounds({}), []);
  assert.deepEqual(readCardSounds(null), []);
  assert.deepEqual(
    readCardSounds({
      little_tavern_strudel: { sounds: [{ title: 'New', code: 'new' }] },
      strudel: { sounds: [{ title: 'Old', code: 'old' }] }
    }),
    [{ title: 'New', code: 'new' }]
  );

  const attached = writeCardSounds(extensions, [{ title: 'Rain', code: 's("rain")' }]);
  assert.deepEqual(attached, {
    little_tavern: { persona: true },
    little_tavern_strudel: { extra: 1, sounds: [{ title: 'Rain', code: 's("rain")' }] }
  });

  const cleared = writeCardSounds(attached, []);
  assert.deepEqual(cleared, {
    little_tavern: { persona: true },
    little_tavern_strudel: { extra: 1 }
  });

  assert.deepEqual(writeCardSounds({ strudel: { sounds: [{ title: 'Rain', code: 's("rain")' }] } }, []), {
    strudel: { sounds: [{ title: 'Rain', code: 's("rain")' }] }
  });
});

test('normalizes card sound defaults and per-card overrides', () => {
  assert.deepEqual(normalizeCardSoundConfig(null), { defaultEnabled: true, overrides: {} });
  assert.deepEqual(normalizeCardSoundConfig({ defaultEnabled: false }), { defaultEnabled: false, overrides: {} });
  assert.deepEqual(
    normalizeCardSoundConfig({
      defaultEnabled: false,
      overrides: {
        'card:Bell:Bell; music=1': false,
        'card:Rain:Rain': true,
        'user:rain': false,
        'card:Bad:Bad': 'no'
      }
    }),
    {
      defaultEnabled: false,
      overrides: {
        'card:Bell:Bell; music=1': false,
        'card:Rain:Rain': true
      }
    }
  );
});
