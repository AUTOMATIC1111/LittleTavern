// Roulade is a generated single-file bundle; re-copy it when the Roulade project changes.
import './roulade.js';

const Roulade = globalThis.Roulade;
const MAX_EFFECT_SECONDS = 30;

function compileFailure(error, message) {
  if (error?.stage === 'missing') {
    return error instanceof Error ? error : new Error(String(error));
  }
  const detail = error?.message || String(error);
  return new Error(`${message}: ${detail}`);
}

export function createStrudelPlayer(soundfontBase = '') {
  let enginePromise = null;
  let engine = null;
  let volume = 1;
  let pointerSeen = false;
  const slots = {
    music: { token: 0, handle: null },
    effects: { token: 0, handle: null }
  };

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

  function prepare() {
    return createEngine();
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

  async function check(code, requestedSlot) {
    const name = requestedSlot === 'music' ? 'music' : 'effects';
    const activeEngine = await createEngine();
    let score;
    try {
      score = activeEngine.score(code);
    } catch (error) {
      throw compileFailure(error, 'Strudel could not compile this code');
    }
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

    const activeEngine = await createEngine();
    if (token !== state.token) return;

    let score;
    try {
      score = activeEngine.score(code);
    } catch (error) {
      throw compileFailure(error, 'Strudel could not evaluate this sound');
    }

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

  return { prepare, play, check, stop, setVolume, getPlayback, togglePlayback, seekPlayback, activeLocations };
}
