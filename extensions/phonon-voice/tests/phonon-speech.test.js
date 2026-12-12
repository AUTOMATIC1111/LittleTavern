import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanSpeech,
  groupParticipants,
  isSpeakable,
  messageKey,
  messageText,
  normalizeDashes,
  quotePieces,
  speakableSegments,
  speakerSegments
} from '../speech.js';

test('cleans markdown and keeps quotes and contractions', () => {
  const text = [
    '## Greeting',
    '',
    'She said, "Don\'t go." And then:',
    '',
    '- first item',
    '- second item',
    '',
    '![image](https://example.com/a.png) [link](https://example.com)',
    '',
    '```js',
    'const hidden = true;',
    '```',
    '<speaker name="Iris">Hello there.</speaker>'
  ].join('\n');

  const cleaned = cleanSpeech(text);
  assert.match(cleaned, /She said, "Don't go\."/);
  assert.match(cleaned, /first item/);
  assert.doesNotMatch(cleaned, /hidden|example\.com|speaker|##/);
});

test('reads actions as plain text', () => {
  assert.equal(cleanSpeech('*She waves.* Hello.'), 'She waves. Hello.');
  assert.equal(cleanSpeech('**She waves.** Hello.'), 'She waves. Hello.');
});

test('turns fancy dashes into spaced hyphens for speech', () => {
  assert.equal(normalizeDashes('Wait—what?'), 'Wait - what?');
  assert.equal(normalizeDashes('Wait — what?'), 'Wait - what?');
  assert.equal(normalizeDashes('10–20'), '10 - 20');
  assert.equal(normalizeDashes('—Hello'), '- Hello');
  assert.equal(normalizeDashes('one ― two'), 'one - two');
  assert.equal(normalizeDashes('5−3'), '5 - 3');
  assert.equal(normalizeDashes('already - fine'), 'already - fine');
});

test('separates quoted dialogue from narration', () => {
  assert.deepEqual(quotePieces('Iris smiles. "Hello there," she says.'), [
    { text: 'Iris smiles.', quoted: false },
    { text: '"Hello there,"', quoted: true },
    { text: 'she says.', quoted: false }
  ]);
  assert.deepEqual(quotePieces('She said, "Don\'t go."'), [
    { text: 'She said,', quoted: false },
    { text: '"Don\'t go."', quoted: true }
  ]);
});

test('recognizes curly, low, and guillemet quotes', () => {
  assert.deepEqual(quotePieces('“Hi there.” He left.'), [
    { text: '“Hi there.”', quoted: true },
    { text: 'He left.', quoted: false }
  ]);
  assert.deepEqual(quotePieces('„Hallo“ sagte er.'), [
    { text: '„Hallo“', quoted: true },
    { text: 'sagte er.', quoted: false }
  ]);
  assert.deepEqual(quotePieces('« Bonjour » dit-il.'), [
    { text: '« Bonjour »', quoted: true },
    { text: 'dit-il.', quoted: false }
  ]);
});

test('leaves contractions and inch marks outside quotes', () => {
  assert.deepEqual(quotePieces("Don't stop."), [{ text: "Don't stop.", quoted: false }]);
  assert.deepEqual(quotePieces('A 6" pipe.'), [{ text: 'A 6" pipe.', quoted: false }]);
});

test('joins neighboring quotes and reads an unclosed quote to the end', () => {
  assert.deepEqual(quotePieces('"Hi." "Bye."'), [{ text: '"Hi." "Bye."', quoted: true }]);
  assert.deepEqual(quotePieces('"Hi.", "Bye."'), [{ text: '"Hi.", "Bye."', quoted: true }]);
  assert.deepEqual(quotePieces('She said, "Hi".'), [
    { text: 'She said,', quoted: false },
    { text: '"Hi".', quoted: true }
  ]);
  assert.deepEqual(quotePieces('She said, "Wait.'), [
    { text: 'She said,', quoted: false },
    { text: '"Wait.', quoted: true }
  ]);
  assert.deepEqual(quotePieces(''), []);
});

test('reads message text from parts and falls back to mes', () => {
  assert.equal(messageText({ mes: 'Plain', extra: { parts: [{ type: 'text', text: 'Part one' }, { type: 'text', text: 'Part two' }] } }), 'Part one\nPart two');
  assert.equal(messageText({ mes: 'Plain' }), 'Plain');
});

test('skips user, system, and note messages', () => {
  assert.equal(isSpeakable({ is_user: true, mes: 'Hello.' }), false);
  assert.equal(isSpeakable({ is_system: true, mes: 'Hello.' }), false);
  assert.equal(isSpeakable({ mes: 'Hello.', extra: { note: true } }), false);
  assert.equal(isSpeakable({ mes: 'Hello.' }), true);
  assert.equal(isSpeakable({ mes: '*waves*' }), true);
});

test('splits group messages by speaker tool parts', () => {
  const message = {
    name: 'Iris',
    extra: {
      parts: [
        { type: 'text', text: 'First line.' },
        { type: 'tool', name: 'speaker', arguments: { name: 'Mara' } },
        { type: 'text', text: 'Second line.' }
      ]
    }
  };
  const participants = [
    { id: 'iris', name: 'Iris' },
    { id: 'mara', name: 'Mara' }
  ];
  const segments = speakerSegments(message, participants, null);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].speaker.id, 'iris');
  assert.equal(segments[0].text, 'First line.');
  assert.equal(segments[1].speaker.id, 'mara');
  assert.equal(segments[1].text, 'Second line.');
});

test('splits macro speaker tags into character and user turns', () => {
  const message = {
    name: 'Iris',
    mes: '<speaker>{{char}}</speaker> One. <speaker>{{user}}</speaker> Two. <speaker>{{char}}</speaker> Three.'
  };
  const character = { id: 'iris', name: 'Iris' };
  const segments = speakerSegments(message, [character], character, { userName: 'Master' });
  assert.deepEqual(segments.map(segment => segment.speaker.name), ['Iris', 'Master', 'Iris']);
  assert.deepEqual(segments.map(segment => segment.speaker.user === true), [false, true, false]);
  assert.deepEqual(segments.map(segment => segment.text), ['One.', 'Two.', 'Three.']);
});

test('filters empty segments and caps text length', () => {
  assert.deepEqual(speakableSegments({ mes: '' }, [], null), []);
  const long = speakableSegments({ mes: 'a'.repeat(50) }, [], null, { maxChars: 10 });
  assert.equal(long[0].text.length, 10);
});

test('finds group participants from a chat header', () => {
  const header = { chat_metadata: { group: { characters: [{ id: 'iris', name: 'Iris' }, { name: 'No id' }] } } };
  assert.deepEqual(groupParticipants(header), [{ id: 'iris', name: 'Iris' }]);
});

test('keys a message by index, swipe, and text', () => {
  const one = messageKey({ mes: 'Hello.' }, 1);
  const two = messageKey({ mes: 'Hello.', swipe_id: 1 }, 1);
  assert.notEqual(one, two);
  assert.equal(one, messageKey({ mes: 'Hello.' }, 1));
});
