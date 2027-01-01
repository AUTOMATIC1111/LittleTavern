import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  messageFixture,
  userMessageFixture,
  textSegment
} from '../../../tests/support/message-fixtures.js';
import { inlineExecutionFixture } from '../../../tests/support/message-fixtures.js';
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

test('reads canonical message display text', () => {
  const plain = messageFixture({
    swipes: [{ rounds: [{ segments: [textSegment('Plain')] }] }]
  });
  assert.equal(messageText(plain), 'Plain');
  const segmented = messageFixture({
    swipes: [{
      rounds: [{
        segments: [textSegment('Part one'), textSegment('Part two')]
      }]
    }]
  });
  assert.equal(messageText(segmented), 'Part onePart two');
});

test('skips user, system, and note messages', () => {
  assert.equal(isSpeakable(userMessageFixture('Hello.', { name: 'Reader' })), false);
  assert.equal(isSpeakable(messageFixture({
    role: 'system',
    swipes: [{ rounds: [{ segments: [textSegment('Hello.')] }] }]
  })), false);
  assert.equal(isSpeakable(userMessageFixture('Hello.', {
    name: 'Reader',
    extensions: { notes: { note: true, noteId: 'n1' } }
  })), false);
  assert.equal(isSpeakable(messageFixture({
    swipes: [{ rounds: [{ segments: [textSegment('Hello.')] }] }]
  })), true);
  assert.equal(isSpeakable(messageFixture({
    swipes: [{ rounds: [{ segments: [textSegment('*waves*')] }] }]
  })), true);
});

test('splits group messages by speaker tool parts', () => {
  const raw = 'First line.<speaker>Mara</speaker>Second line.';
  const start = 'First line.'.length;
  const end = start + '<speaker>Mara</speaker>'.length;
  const message = messageFixture({
    swipes: [{
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [{
        segments: [textSegment(raw, { id: 'seg_speech' })],
        inlineExecutions: [inlineExecutionFixture({
          id: 'ie_speaker',
          name: 'speaker',
          arguments: { name: 'Mara' },
          anchor: {
            start: { segmentId: 'seg_speech', offset: start },
            end: { segmentId: 'seg_speech', offset: end }
          },
          stripFromDisplay: true,
          stripFromHistory: true
        })]
      }]
    }]
  });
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

test('reads inline display tool labels between surrounding text', () => {
  const prefix = 'Click ';
  const tag = '<tutorial-line>.next -> the right arrow</tutorial-line>';
  const suffix = ', then continue.';
  const message = messageFixture({
    swipes: [{
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [{
        segments: [textSegment(`${prefix}${tag}${suffix}`, { id: 'seg_callout' })],
        inlineExecutions: [inlineExecutionFixture({
          id: 'ie_callout',
          name: 'tutorial-line',
          arguments: { spec: '.next -> the right arrow' },
          anchor: {
            start: { segmentId: 'seg_callout', offset: prefix.length },
            end: { segmentId: 'seg_callout', offset: prefix.length + tag.length }
          },
          stripFromDisplay: true,
          stripFromHistory: false
        })]
      }]
    }]
  });
  const inlineSpeechText = part => (
    part.name === 'tutorial-line' ? JSON.parse(part.arguments).spec.split('->')[1].trim() : ''
  );
  const segments = speakableSegments(message, [], { id: 'iris', name: 'Iris' }, { inlineSpeechText });
  assert.equal(segments.length, 1);
  assert.equal(segments[0].text, 'Click the right arrow, then continue.');
});

test('splits macro speaker tags into character and user turns', () => {
  const message = messageFixture({
    name: 'Iris',
    swipes: [{
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [{
        segments: [textSegment('<speaker>{{char}}</speaker> One. <speaker>{{user}}</speaker> Two. <speaker>{{char}}</speaker> Three.')]
      }]
    }]
  });
  const character = { id: 'iris', name: 'Iris' };
  const segments = speakerSegments(message, [character], character, { userName: 'Master' });
  assert.deepEqual(segments.map(segment => segment.speaker.name), ['Iris', 'Master', 'Iris']);
  assert.deepEqual(segments.map(segment => segment.speaker.user === true), [false, true, false]);
  assert.deepEqual(segments.map(segment => segment.text), ['One.', 'Two.', 'Three.']);
});

test('filters empty segments and caps text length', () => {
  const empty = messageFixture({
    swipes: [{ rounds: [{ segments: [textSegment('')] }] }]
  });
  assert.deepEqual(speakableSegments(empty, [], null), []);
  const longMessage = messageFixture({
    swipes: [{ rounds: [{ segments: [textSegment('a'.repeat(50))] }] }]
  });
  const long = speakableSegments(longMessage, [], null, { maxChars: 10 });
  assert.equal(long[0].text.length, 10);
});

test('finds group participants from a chat header', () => {
  const header = { chat_metadata: { group: { characters: [{ id: 'iris', name: 'Iris' }, { name: 'No id' }] } } };
  assert.deepEqual(groupParticipants(header), [{ id: 'iris', name: 'Iris' }]);
});

test('keys a message by index, swipe, and text', () => {
  const one = messageFixture({
    swipes: [{ rounds: [{ segments: [textSegment('Hello.')] }] }]
  });
  const two = messageFixture({
    swipes: [{ rounds: [{ segments: [textSegment('Hello.')] }] }]
  });
  assert.notEqual(messageKey(one, 1), messageKey(two, 1));
  assert.equal(messageKey(one, 1), messageKey(one, 1));
});
