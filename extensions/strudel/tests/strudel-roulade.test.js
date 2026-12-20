import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../roulade.js';
import { createStrudelPlayer } from '../player.js';
import { parseSoundText } from '../sounds.js';

const { buildScore, createSoundEngine } = globalThis.Roulade;
const soundsRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sounds');

async function withEmptyMaps(run) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test('the single-file bundle exposes the Roulade API', () => {
  assert.deepEqual(Object.keys(globalThis.Roulade).sort(), ['buildScore', 'createSoundEngine']);
});

test('all shipped sounds compile into Roulade scores', async () => {
  const names = ['effects.txt', 'tunes.txt'];
  const texts = await Promise.all(names.map(name => fs.readFile(path.join(soundsRoot, name), 'utf8')));
  const sounds = texts.flatMap(text => parseSoundText(text));
  assert.ok(sounds.length > 50);
  for (const sound of sounds) {
    const score = buildScore(sound.code);
    assert.ok(score.eventCount > 0, `${sound.title} produced no events`);
  }
});

test('a Roulade score keeps tempo, events, sounds, and loop metadata', () => {
  const score = buildScore('setcpm(120)\nstack(s("bd bd").gain(0.5), note("c4").s("gm_piano"))');
  assert.equal(score.cps, 2);
  assert.equal(score.eventCount, 3);
  assert.deepEqual(score.sounds.sort(), ['bd', 'gm_piano']);
  assert.ok(Math.abs(score.loopDuration - 0.5) < 1e-9);
  assert.ok(Math.abs(score.musicalLength - 0.5) < 1e-9);
});

test('new routing controls survive score freezing', () => {
  const score = buildScore('setcpm(120)\nnote("c4").s("triangle").orbit(2).duck(0.5).vowel("a")');
  assert.equal(score.events[0].value.orbit, 2);
  assert.equal(score.events[0].value.duckorbit, 0.5);
  assert.equal(score.events[0].value.vowel, 'a');
});

test('unknown sounds fail at the missing stage with a readable message', () => withEmptyMaps(async () => {
  const engine = await createSoundEngine();
  assert.throws(
    () => engine.score('s("nope")'),
    error => error.stage === 'missing' && /Unknown sound: nope/.test(error.message)
  );
}));

test('compile failures are marked as compile stage errors', () => {
  assert.throws(
    () => buildScore('s("bd".gain('),
    error => error.stage === 'compile'
  );
});

test('the player checks patterns through the engine score API', () => withEmptyMaps(async () => {
  const player = createStrudelPlayer('/api/extensions/strudel/soundfonts');
  const info = await player.check('setcpm(120)\nnote("c4 e4").s("triangle")', 'music');
  assert.equal(info.slot, 'music');
  assert.equal(info.events, 2);
  assert.deepEqual(info.sounds, ['triangle']);
  assert.ok(Math.abs(info.seconds - 0.5) < 1e-9);
  await assert.rejects(
    () => player.check('s("nope")', 'effects'),
    /Unknown sound: nope/
  );
}));

test('player playback controls use the slot handle', async () => {
  const originalCreate = globalThis.Roulade.createSoundEngine;
  const calls = [];
  let paused = false;
  let position = 0.25;
  const handle = {
    done: new Promise(() => {}),
    duration: 1,
    getPlayhead: () => ({ position, duration: 1, loop: true }),
    isPaused: () => paused,
    toggle: () => {
      paused = !paused;
    },
    seek: value => {
      position = value;
      calls.push(['seek', value]);
      return value;
    },
    stop: () => calls.push(['stop'])
  };
  const engine = {
    setVolume: () => {},
    score: () => ({ cps: 1, events: [], loopDuration: 1, musicalLength: 1, eventCount: 1, sounds: ['bd'] }),
    ensureRunning: async () => {},
    preloadScore: async () => {},
    startSlot: (name, score, offset, options) => {
      calls.push(['start', name, offset, options]);
      return handle;
    },
    stopSlot: name => calls.push(['engine-stop', name]),
    activeLocations: () => [{ start: 0, end: 1 }]
  };
  globalThis.Roulade.createSoundEngine = async () => engine;
  try {
    const player = createStrudelPlayer('/api/extensions/strudel/soundfonts');
    await player.play({ code: 's("bd")' }, 'music');
    assert.deepEqual(calls[0], ['start', 'music', 0, { loop: true }]);
    assert.deepEqual(player.getPlayback('music'), { position: 0.25, duration: 1, paused: false });
    assert.equal(player.togglePlayback('music'), true);
    assert.equal(player.getPlayback('music').paused, true);
    assert.equal(player.seekPlayback('music', 0.5), 0.5);
    assert.deepEqual(calls[1], ['seek', 0.5]);
    player.stop('music');
    assert.deepEqual(calls[2], ['engine-stop', 'music']);
  } finally {
    globalThis.Roulade.createSoundEngine = originalCreate;
  }
});
