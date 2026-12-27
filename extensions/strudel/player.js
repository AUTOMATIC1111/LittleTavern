import './roulade.js';
import { createSandbox } from '@tavern/sandbox';
import { sanitizeScore } from './score.js';

const Roulade = globalThis.Roulade;
const MAX_EFFECT_SECONDS = 30;

let rouladeSourcePromise = null;

function fetchRouladeSource() {
  if (!rouladeSourcePromise) {
    rouladeSourcePromise = fetch(new URL('./roulade.js', import.meta.url))
      .then(response => {
        if (!response.ok) throw new Error(`Could not load the Strudel sandbox bundle (${response.status})`);
        return response.text();
      })
      .catch(error => {
        rouladeSourcePromise = null;
        throw error;
      });
  }
  return rouladeSourcePromise;
}

export function buildScoreHandler(code) {
  const MAX_EVENTS = 50000;
  const MAX_EVENT_VALUE_KEYS = 64;
  const MAX_EVENT_VALUE_ARRAY = 256;
  const MAX_EVENT_KEY_LENGTH = 256;
  const MAX_EVENT_STRING_LENGTH = 4096;
  const MAX_SCORE_STRING_LENGTH = 2000000;
  const MAX_SCORE_VALUE_ENTRIES = 200000;
  const MAX_EVENT_LOC_RANGES = 1024;
  const MAX_SCORE_LOC_RANGES = 200000;
  const RouladeApi = globalThis.Roulade;
  if (!RouladeApi || typeof RouladeApi.buildScore !== 'function') throw new Error('Strudel sandbox is unavailable');
  const score = RouladeApi.buildScore(typeof code === 'string' ? code : String(code ?? ''));
  if (!score || !Array.isArray(score.events)) throw new Error('The code did not produce a pattern');
  if (score.events.length > MAX_EVENTS) throw new Error('Strudel pattern produced too many events');
  if (Array.isArray(score.sounds) && score.sounds.length > MAX_EVENTS) throw new Error('Strudel returned too many sounds');
  const budget = { valueEntries: 0, locRanges: 0, stringChars: 0 };
  const finiteNumber = value => typeof value === 'number' && Number.isFinite(value);
  const chargeString = length => {
    budget.stringChars += length;
    if (budget.stringChars > MAX_SCORE_STRING_LENGTH) throw new Error('Strudel returned an oversized score');
  };
  for (const event of score.events) {
    if (!event || typeof event !== 'object') continue;
    if (Array.isArray(event.loc)) {
      if (event.loc.length > MAX_EVENT_LOC_RANGES) throw new Error('Strudel returned an oversized event location list');
      budget.locRanges += event.loc.length;
      if (budget.locRanges > MAX_SCORE_LOC_RANGES) throw new Error('Strudel returned an oversized score');
    }
    const value = event.value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    let keyCount = 0;
    for (const key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      keyCount += 1;
      if (keyCount > MAX_EVENT_VALUE_KEYS) throw new Error('Strudel returned an oversized event value');
      if (key.length > MAX_EVENT_KEY_LENGTH) throw new Error('Strudel returned an oversized event value');
      chargeString(key.length);
      const entry = value[key];
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (typeof entry === 'string') {
        if (entry.length > MAX_EVENT_STRING_LENGTH) throw new Error('Strudel returned an oversized event value');
        chargeString(entry.length);
        budget.valueEntries += 1;
      } else if (typeof entry === 'boolean' || finiteNumber(entry)) {
        budget.valueEntries += 1;
      } else if (Array.isArray(entry)) {
        if (entry.length > MAX_EVENT_VALUE_ARRAY) throw new Error('Strudel returned an oversized event value');
        let stringChars = 0;
        for (const item of entry) {
          if (typeof item !== 'string') continue;
          if (item.length > MAX_EVENT_STRING_LENGTH) throw new Error('Strudel returned an oversized event value');
          stringChars += item.length;
        }
        chargeString(stringChars);
        budget.valueEntries += entry.length + 1;
      } else {
        budget.valueEntries += 1;
      }
      if (budget.valueEntries > MAX_SCORE_VALUE_ENTRIES) throw new Error('Strudel returned an oversized score');
    }
  }
  if (Array.isArray(score.sounds)) {
    for (const sound of score.sounds) {
      if (typeof sound !== 'string') continue;
      if (sound.length > MAX_EVENT_STRING_LENGTH) throw new Error('Strudel returned an oversized sound name');
      chargeString(sound.length);
    }
  }
  return score;
}

function compileFailure(error, message) {
  if (error?.stage === 'missing') {
    return error instanceof Error ? error : new Error(String(error));
  }
  const detail = error?.message || String(error);
  return new Error(`${message}: ${detail}`);
}

function validatedScore(score, engine) {
  if (!score || typeof score !== 'object' || !Array.isArray(score.events)) {
    throw new Error('Strudel could not evaluate this sound');
  }
  const sounds = new Set();
  const missing = new Set();
  if (typeof engine?.hasSoundName === 'function') {
    for (const event of score.events) {
      const value = event?.value;
      if (!value || typeof value !== 'object') continue;
      const raw = typeof value.s === 'string' && value.s ? value.s : '';
      if (!raw) continue;
      const banked = typeof value.bank === 'string' && value.bank ? `${value.bank}_${raw}` : '';
      const name = banked && engine.hasSoundName(banked) ? banked : raw;
      sounds.add(name);
      if (!engine.hasSoundName(name)) missing.add(name);
    }
  } else if (Array.isArray(score.sounds)) {
    for (const sound of score.sounds) if (typeof sound === 'string') sounds.add(sound);
  }
  if (missing.size) {
    const list = [...missing];
    const error = new Error(`Unknown sound${list.length === 1 ? '' : 's'}: ${list.join(', ')}. Use a registered sample or GM instrument name.`);
    error.stage = 'missing';
    throw error;
  }
  return { ...score, sounds: [...sounds], eventCount: score.events.length };
}

export function createStrudelPlayer(soundfontBase = '', options = {}) {
  let enginePromise = null;
  let engine = null;
  let volume = 1;
  let pointerSeen = false;
  const slots = {
    music: { token: 0, handle: null },
    effects: { token: 0, handle: null }
  };
  const injectedBuilder = typeof options.buildScore === 'function' ? options.buildScore : null;
  const browserSandbox = !injectedBuilder && typeof window !== 'undefined' && typeof document !== 'undefined';
  let disposed = false;
  const activeSandboxes = new Set();

  function runSandboxScore(code) {
    if (disposed) return Promise.reject(new Error('Strudel player was disposed'));
    const sandbox = createSandbox({
      handler: buildScoreHandler,
      prelude: fetchRouladeSource,
      timeoutMs: 5000,
      label: 'Strudel pattern'
    });
    activeSandboxes.add(sandbox);
    return sandbox.run(code).finally(() => {
      activeSandboxes.delete(sandbox);
      sandbox.dispose();
    });
  }

  const scoreBuilder = injectedBuilder || (browserSandbox ? runSandboxScore : code => Roulade.buildScore(code));

  function resumeContext(target) {
    try {
      const context = target.getAudioContext();
      if (context.state === 'suspended') context.resume().catch(() => {});
    } catch {}
  }

  function createEngine() {
    if (!enginePromise) {
      enginePromise = Roulade.createSoundEngine({ soundfontBase })
        .then(created => {
          engine = created;
          created.setVolume(volume);
          if (pointerSeen) resumeContext(created);
          return created;
        })
        .catch(error => {
          enginePromise = null;
          throw error;
        });
    }
    return enginePromise;
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const unlock = () => {
      pointerSeen = true;
      if (engine) resumeContext(engine);
    };
    window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
    window.addEventListener('keydown', unlock, { capture: true, passive: true });
  }

  function setVolume(value) {
    const next = Number(value);
    if (!Number.isFinite(next)) return;
    volume = Math.min(1, Math.max(0, next));
    if (engine) engine.setVolume(volume);
  }

  function stopSlot(name) {
    const state = slots[name];
    if (!state) return;
    state.token += 1;
    state.handle = null;
    if (engine) engine.stopSlot(name);
  }

  function stop(name) {
    if (name === 'music' || name === 'effects') {
      stopSlot(name);
      return;
    }
    stopSlot('music');
    stopSlot('effects');
  }

  async function loadScore(code, failureMessage) {
    const scorePromise = Promise.resolve()
      .then(() => scoreBuilder(code))
      .catch(error => {
        throw compileFailure(error, failureMessage);
      });
    const [activeEngine, rawScore] = await Promise.all([createEngine(), scorePromise]);
    let score;
    try {
      score = validatedScore(sanitizeScore(rawScore), activeEngine);
    } catch (error) {
      throw compileFailure(error, failureMessage);
    }
    return { activeEngine, score };
  }

  async function check(code, requestedSlot) {
    const name = requestedSlot === 'music' ? 'music' : 'effects';
    const { score } = await loadScore(code, 'Strudel could not compile this code');
    const seconds = name === 'music'
      ? score.loopDuration
      : Math.min(score.musicalLength, MAX_EFFECT_SECONDS);
    return {
      slot: name,
      seconds: Math.round(seconds * 10) / 10,
      sounds: score.sounds,
      events: score.eventCount
    };
  }

  async function play(sound, requestedSlot) {
    const code = String(sound?.code ?? '');
    if (!code.trim()) throw new Error('This sound has no code to play');
    const name = requestedSlot === 'music' || requestedSlot === 'effects'
      ? requestedSlot
      : (sound.loop === true ? 'music' : 'effects');
    const state = slots[name];
    stopSlot(name);
    const token = state.token;

    let loaded;
    try {
      loaded = await loadScore(code, 'Strudel could not evaluate this sound');
    } catch (error) {
      if (token !== state.token) return;
      throw error;
    }
    if (token !== state.token) return;
    const { activeEngine, score } = loaded;

    await activeEngine.ensureRunning();
    if (token !== state.token) return;
    await activeEngine.preloadScore(score);
    if (token !== state.token) return;

    const options = name === 'music'
      ? { loop: true }
      : { loop: false, maxSeconds: MAX_EFFECT_SECONDS };
    const handle = activeEngine.startSlot(name, score, 0, options);
    state.handle = handle;
    if (name === 'music') return;
    try {
      await handle.done;
    } finally {
      if (state.handle === handle) state.handle = null;
    }
  }

  function getPlayback(name) {
    if (name !== 'music' && name !== 'effects') return null;
    const handle = slots[name].handle;
    if (!handle) return null;
    const duration = Math.max(0, Number(handle.duration) || 0);
    const paused = handle.isPaused();
    const playhead = handle.getPlayhead();
    if (!playhead) return { position: 0, duration, paused };
    const playheadDuration = Math.max(0, Number(playhead.duration) || duration);
    const rawPosition = Math.max(0, Number(playhead.position) || 0);
    const position = playheadDuration > 0 ? Math.min(playheadDuration, rawPosition) : rawPosition;
    return { position, duration: playheadDuration, paused };
  }

  function togglePlayback(name) {
    if (name !== 'music' && name !== 'effects') return null;
    const handle = slots[name].handle;
    if (!handle) return null;
    handle.toggle();
    return handle.isPaused();
  }

  function seekPlayback(name, position) {
    if (name !== 'music' && name !== 'effects') return null;
    const handle = slots[name].handle;
    if (!handle) return null;
    const target = handle.seek(Number(position));
    return typeof target === 'number' ? target : null;
  }

  function activeLocations(name) {
    if (name !== 'music' && name !== 'effects') return [];
    if (!engine) return [];
    try {
      return engine.activeLocations(name);
    } catch {
      return [];
    }
  }

  function dispose() {
    disposed = true;
    for (const sandbox of [...activeSandboxes]) sandbox.dispose();
    activeSandboxes.clear();
  }

  return { play, check, stop, setVolume, getPlayback, togglePlayback, seekPlayback, activeLocations, dispose };
}
