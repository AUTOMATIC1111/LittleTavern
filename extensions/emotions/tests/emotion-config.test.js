import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EMOTIONS_TEXT,
  composeEmotionPrompt,
  emotionEventsFromText,
  emotionFromMessage,
  emotionFromParts,
  emotionFromText,
  emotionLabelList,
  parseEmotionConfig
} from '../config.js';
import { generateMissingEmotions } from '../generation.js';

test('parses the default emotion list and custom lines', () => {
  const defaults = parseEmotionConfig(DEFAULT_EMOTIONS_TEXT);
  assert.equal(defaults.length, 28);
  assert.deepEqual(defaults[0], { label: 'admiration', phrase: 'looking up, star-shaped pupils, open mouth, blush' });
  assert.ok(defaults.some(item => item.label === 'neutral'));

  const custom = parseEmotionConfig([
    'happy',
    'sad: sad, tear, half-closed eyes',
    '  angry  ',
    'bad label!',
    'sad: duplicate',
    '# comment',
    'joy:'
  ].join('\n'));
  assert.deepEqual(custom, [
    { label: 'happy', phrase: 'happy' },
    { label: 'sad', phrase: 'sad, tear, half-closed eyes' },
    { label: 'angry', phrase: 'angry' },
    { label: 'joy', phrase: 'joy' }
  ]);
});

test('builds the prompt label list and emotion prompts', () => {
  assert.equal(emotionLabelList('joy\nsad: sad eyes'), 'joy, sad');
  assert.equal(emotionLabelList(''), '');
  assert.equal(
    composeEmotionPrompt('portrait of a woman,', 'sad eyes'),
    'portrait of a woman, sad eyes'
  );
  assert.equal(composeEmotionPrompt('', 'sad eyes'), 'sad eyes');
  assert.equal(composeEmotionPrompt('portrait', '', 'joy'), 'portrait, joy');
});

test('reads the last emotion tag from text and parts', () => {
  assert.equal(emotionFromText('Hi <emotion>Joy</emotion> there'), 'joy');
  assert.equal(emotionFromText('<emotion>sad</emotion> one <emotion>angry</emotion>'), 'angry');
  assert.equal(emotionFromText('<emotion>bad label</emotion>'), '');

  assert.equal(emotionFromParts([
    { type: 'text', text: 'Hello ' },
    { type: 'text', text: '<emotion>amusement</emotion> world' }
  ]), 'amusement');

  assert.equal(emotionFromParts([
    { type: 'text', text: 'Hello' },
    { type: 'tool', inline: true, name: 'emotion', arguments: JSON.stringify({ emotion: 'curiosity' }) }
  ]), 'curiosity');

  assert.equal(emotionFromMessage({ mes: '<emotion>joy</emotion> Hi' }), 'joy');
  assert.equal(emotionFromMessage({
    mes: '<emotion>joy</emotion> Hi',
    extra: { parts: [{ type: 'text', text: '<emotion>pride</emotion> Hi' }] }
  }), 'joy');
  assert.equal(emotionFromMessage({
    mes: '<emotion>joy</emotion> Hi',
    extra: { parts: [{ type: 'text', text: 'Hi' }] }
  }), 'joy');
  assert.equal(emotionFromMessage({
    mes: 'Hi',
    extra: { parts: [{ type: 'tool', inline: true, name: 'emotion', arguments: JSON.stringify({ emotion: 'pride' }) }] }
  }), 'pride');
});

test('attributes emotions around macro speaker tags', () => {
  const events = emotionEventsFromText(
    '<speaker>{{char}}</speaker><emotion>joy</emotion> One. <speaker>{{user}}</speaker><emotion>sad</emotion> Two. <speaker>{{Char}}</speaker><emotion>anger</emotion> Three.',
    { characterId: 'iris', characterName: 'Iris' }
  );
  assert.deepEqual(events, [
    { id: 'iris', name: 'Iris', label: 'joy' },
    { id: 'iris', name: 'Iris', label: 'anger' }
  ]);
});

test('generates only missing emotions with the accepted base seed and profile', async () => {
  const requests = [];
  const saved = [];
  const result = await generateMissingEmotions({
    emotions: [
      { label: 'joy', phrase: 'joyful smile' },
      { label: 'sad', phrase: 'sad eyes' },
      { label: 'neutral', phrase: 'calm' }
    ],
    existingLabels: new Set(['joy']),
    base: { prompt: 'portrait of a woman', seed: 42, profile: 'Portrait' },
    generate: async request => {
      requests.push(request);
      return { images: [{ base64: 'AAAA', mime: 'image/png' }] };
    },
    save: async (label, image, prompt) => {
      const record = { label, image, prompt };
      saved.push(record);
      return record;
    }
  });

  assert.equal(result.skipped, 1);
  assert.equal(result.generated.length, 2);
  assert.deepEqual(requests.map(request => request.prompt), [
    'portrait of a woman, sad eyes',
    'portrait of a woman, calm'
  ]);
  assert.ok(requests.every(request => request.seed === 42 && request.profile === 'Portrait'));
  assert.deepEqual(saved.map(record => record.label), ['sad', 'neutral']);
});

test('keeps generating after one emotion fails', async () => {
  const saved = [];
  const result = await generateMissingEmotions({
    emotions: [
      { label: 'joy', phrase: 'joyful' },
      { label: 'sad', phrase: 'sad' },
      { label: 'angry', phrase: 'angry' }
    ],
    existingLabels: new Set(),
    base: { prompt: 'portrait', seed: 9, profile: 'p' },
    generate: async ({ prompt }) => {
      if (prompt.includes('sad')) throw new Error('server refused');
      return { images: [{ base64: 'AAAA', mime: 'image/png' }] };
    },
    save: async label => {
      saved.push(label);
      return { label };
    }
  });

  assert.deepEqual(saved, ['joy', 'angry']);
  assert.equal(result.generated.length, 2);
  assert.deepEqual(result.failed.map(item => item.label), ['sad']);
});

test('stops generating when cancelled and rejects a base without a seed', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    generateMissingEmotions({
      emotions: [{ label: 'joy', phrase: 'joy' }, { label: 'sad', phrase: 'sad' }],
      existingLabels: new Set(),
      base: { prompt: 'portrait', seed: 5, profile: 'p' },
      generate: async () => {
        calls += 1;
        controller.abort();
        return { images: [{ base64: 'AAAA', mime: 'image/png' }] };
      },
      save: async label => ({ label }),
      signal: controller.signal
    }),
    error => error.name === 'AbortError'
  );
  assert.equal(calls, 1);

  await assert.rejects(
    generateMissingEmotions({
      emotions: [{ label: 'joy', phrase: 'joy' }],
      existingLabels: new Set(),
      base: { prompt: 'portrait', seed: null, profile: 'p' },
      generate: async () => ({ images: [] }),
      save: async label => ({ label })
    }),
    /no seed/
  );
});
