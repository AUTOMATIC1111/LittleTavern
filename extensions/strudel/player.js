const CORE = '@strudel/core@1.2.6/dist/index.mjs';
const MINI = '@strudel/mini@1.2.6/dist/index.mjs';
const TONAL = '@strudel/tonal@1.2.6/dist/index.mjs';
const WEBAUDIO = '@strudel/webaudio@1.3.0/dist/index.mjs';
const TRANSPILER = '@strudel/transpiler@1.2.6/dist/index.mjs';
const SOUNDFONTS = '@strudel/soundfonts@1.3.0/dist/index.mjs';

const SAMPLE_MAPS = [
  'tidal-drum-machines.json',
  'piano.json',
  'Dirt-Samples.json',
  'vcsl.json',
  'mridangam.json',
  'uzu-drumkit.json'
];
const ALIAS_MAP = 'tidal-drum-machines-alias.json';

const MAX_PLAY_SECONDS = 30;
const MIN_PLAY_SECONDS = 0.4;
const RELEASE_TAIL_SECONDS = 0.45;
const PRELOAD_LIMIT = 128;
const PRELOAD_TIMEOUT_MS = 8000;
const AUDIO_LATENCY = 0.5;
const MUSIC_ORBIT = 1;
const EFFECTS_ORBIT = 2;

function eventKey(hap) {
  const value = hap.value ?? {};
  return [value.s, value.note, value.n, value.gain].map(part => (part === undefined ? '' : String(part))).join('|');
}

function resolveSoundName(value, engine) {
  const rawName = typeof value.s === 'string' && value.s ? value.s : '';
  if (!rawName) return '';
  const banked = typeof value.bank === 'string' && value.bank ? `${value.bank}_${rawName}` : '';
  if (banked && engine.getSound(banked)) return banked;
  return rawName;
}

function missingSoundName(value, engine) {
  const name = resolveSoundName(value, engine);
  if (!name) return '';
  return engine.getSound(name) ? '' : name;
}

function analyzePattern(pattern, engine) {
  let haps;
  try {
    haps = pattern.queryArc(0, 64).filter(hap => hap.hasOnset());
  } catch {
    return { cutoff: 4, length: 4, missing: [], sounds: [], events: 0 };
  }

  const missing = new Set();
  const sounds = new Set();
  for (const hap of haps) {
    const value = hap.value ?? {};
    const name = missingSoundName(value, engine);
    if (name) missing.add(name);
    const used = resolveSoundName(value, engine);
    if (used) sounds.add(used);
  }
  const report = { missing: [...missing], sounds: [...sounds], events: haps.length };

  if (!haps.length) return { cutoff: MIN_PLAY_SECONDS, length: MIN_PLAY_SECONDS, ...report };

  const events = haps
    .filter(hap => hap.whole)
    .map(hap => ({ begin: hap.whole.begin, end: hap.whole.end, key: eventKey(hap) }))
    .sort((a, b) => Number(a.begin) - Number(b.begin));
  if (!events.length) return { cutoff: MIN_PLAY_SECONDS, length: MIN_PLAY_SECONDS, ...report };

  const zero = events[0].begin.sub(events[0].begin);
  const candidates = new Map();
  for (const event of events) {
    const delta = event.begin.sub(events[0].begin);
    const value = Number(delta);
    if (!(value >= 0.25 && value <= 16)) continue;
    candidates.set(delta.toFraction(), delta);
  }

  for (const period of [...candidates.values()].sort((a, b) => Number(a) - Number(b))) {
    const window = from => {
      const to = from.add(period);
      return events
        .filter(event => event.begin.gte(from) && event.begin.lt(to))
        .map(event => `${event.begin.sub(from).toFraction()}:${event.end.sub(event.begin).toFraction()}:${event.key}`)
        .join(';');
    };
    const first = window(zero);
    if (!first) continue;
    if (first !== window(zero.add(period))) continue;
    if (first !== window(zero.add(period.mul(2)))) continue;
    const length = Math.max(...events
      .filter(event => event.begin.lt(period))
      .map(event => Number(event.end)));
    return { cutoff: Number(period), length: length > 0 ? length : Number(period), ...report };
  }

  const end = Math.max(...events.filter(event => event.begin.lt(8)).map(event => Number(event.end)));
  const length = end > 0 ? end : 4;
  return { cutoff: length, length, ...report };
}

function settleTask(task) {
  return new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, PRELOAD_TIMEOUT_MS);
    task.then(finish, finish);
  });
}

function patchAudioDecode() {
  const proto = (globalThis.BaseAudioContext || globalThis.AudioContext)?.prototype;
  const original = proto?.decodeAudioData;
  if (!proto || typeof original !== 'function' || proto.strudelDecodePatched) return;
  proto.decodeAudioData = function (data, success, failure) {
    const promise = original.call(this, data, success, failure);
    if (promise && typeof promise.catch === 'function') {
      promise.catch(error => {
        if (typeof failure === 'function') return;
        if (typeof success === 'function') success(null);
        else console.warn('Strudel could not decode an audio sample', error);
      });
    }
    return promise;
  };
  proto.strudelDecodePatched = true;
}

function playbackSeconds(cycles, cps) {
  const rate = Number.isFinite(cps) && cps > 0 ? cps : 0.5;
  return Math.min(MAX_PLAY_SECONDS, Math.max(MIN_PLAY_SECONDS, cycles / rate + RELEASE_TAIL_SECONDS + AUDIO_LATENCY));
}

async function preloadPattern(pattern, engine, cycles) {
  let haps;
  try {
    haps = pattern.queryArc(0, Math.max(1, cycles)).filter(hap => hap.hasOnset());
  } catch {
    return;
  }

  const seen = new Set();
  const tasks = [];
  for (const hap of haps) {
    const value = hap.value ?? {};
    const rawName = typeof value.s === 'string' && value.s ? value.s : '';
    if (!rawName) continue;
    const banked = typeof value.bank === 'string' && value.bank ? `${value.bank}_${rawName}` : '';
    let name = banked || rawName;
    let sound = engine.getSound(name);
    if (!sound && banked) {
      name = rawName;
      sound = engine.getSound(name);
    }
    const samples = sound?.data?.samples;
    const fonts = sound?.data?.fonts;

    if (Array.isArray(samples)) {
      const key = `s:${name}:${value.n ?? 0}:${value.note ?? ''}:${value.speed ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (seen.size > PRELOAD_LIMIT) break;
      tasks.push(settleTask(engine.getSampleBuffer({ ...value, s: name }, samples)));
      continue;
    }

    if (Array.isArray(fonts) && fonts.length) {
      const index = engine.getSoundIndex(value.n ?? 0, fonts.length);
      const font = fonts[index];
      const key = `f:${font}:${value.note ?? ''}:${value.freq ?? ''}:${value.n ?? 0}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (seen.size > PRELOAD_LIMIT) break;
      tasks.push(settleTask(engine.getFontBufferSource(font, value, engine.getAudioContext())
        .then(source => source?.disconnect?.())));
    }
  }

  if (tasks.length) await Promise.all(tasks);
}

export function createStrudelPlayer(base, soundfontBase = '') {
  let prepared = null;
  let warmed = null;
  let engineRef = null;
  let volume = 1;
  const slots = {
    music: { token: 0, active: null, timer: 0 },
    effects: { token: 0, active: null, timer: 0 }
  };

  function applyVolume(engine) {
    try {
      const gain = engine.getSuperdoughAudioController()?.output?.destinationGain?.gain;
      if (!gain) return;
      const now = engine.getAudioContext()?.currentTime ?? 0;
      gain.cancelScheduledValues(now);
      gain.setTargetAtTime(volume, now, 0.02);
    } catch {}
  }

  function setVolume(value) {
    const next = Number(value);
    if (!Number.isFinite(next)) return;
    volume = Math.min(1, Math.max(0, next));
    if (prepared) prepared.then(applyVolume, () => {});
  }

  async function init() {
    const [core, mini, tonal, webaudio, transpilerModule, soundfonts] = await Promise.all([
      import(`${base}/${CORE}`),
      import(`${base}/${MINI}`),
      import(`${base}/${TONAL}`),
      import(`${base}/${WEBAUDIO}`),
      import(`${base}/${TRANSPILER}`),
      import(`${base}/${SOUNDFONTS}`)
    ]);

    const { evalScope, getSoundIndex } = core;
    const {
      initAudioOnFirstClick,
      webaudioRepl,
      registerSynthSounds,
      registerZZFXSounds,
      samples,
      aliasBank,
      getAudioContext,
      getSuperdoughAudioController,
      getSound,
      getSampleBuffer
    } = webaudio;
    const { transpiler } = transpilerModule;
    const { miniAllStrings } = mini;
    const { registerSoundfonts, getFontBufferSource, setSoundfontUrl } = soundfonts;

    patchAudioDecode();
    initAudioOnFirstClick();
    if (typeof miniAllStrings === 'function') miniAllStrings();
    if (soundfontBase && typeof setSoundfontUrl === 'function') setSoundfontUrl(soundfontBase);

    const music = webaudioRepl({ transpiler });
    const effects = webaudioRepl({ transpiler });
    const check = webaudioRepl({ transpiler });
    const hush = () => {
      music.stop();
      effects.stop();
    };
    const evaluate = (code, autoplay) => effects.evaluate(code, autoplay);
    await evalScope(core, mini, tonal, webaudio, { hush, evaluate });

    const engine = {
      repls: { music, effects, check },
      getAudioContext,
      getSuperdoughAudioController,
      getSound,
      getSampleBuffer,
      getSoundIndex,
      getFontBufferSource,
      registerSynthSounds,
      registerZZFXSounds,
      samples,
      aliasBank,
      registerSoundfonts
    };
    applyVolume(engine);
    engineRef = engine;
    return engine;
  }

  function prepare() {
    if (prepared) return prepared;
    prepared = init().catch(error => {
      prepared = null;
      throw error;
    });
    return prepared;
  }

  function warm() {
    if (warmed) return warmed;
    warmed = (async () => {
      const engine = await prepare();
      const tasks = [
        engine.registerSynthSounds(),
        engine.registerZZFXSounds(),
        engine.registerSoundfonts(),
        ...SAMPLE_MAPS.map(name => engine.samples(`${base}/samples/${name}`)),
        engine.aliasBank(`${base}/samples/${ALIAS_MAP}`)
      ];
      const results = await Promise.allSettled(tasks);
      const failures = results.filter(result => result.status === 'rejected');
      if (failures.length) console.warn('Some Strudel sounds failed to load', failures.map(result => result.reason));
      return engine;
    })().catch(error => {
      warmed = null;
      throw error;
    });
    return warmed;
  }

  async function ensureAudio(engine) {
    const context = engine.getAudioContext();
    if (!context || context.state === 'running') return;
    try {
      await Promise.race([context.resume(), new Promise(resolve => setTimeout(resolve, 800))]);
    } catch {}
    if (context.state !== 'running') {
      throw new Error('Audio is blocked by the browser. Click anywhere on the page, then try again.');
    }
  }

  async function check(code, requestedSlot) {
    const name = requestedSlot === 'music' ? 'music' : 'effects';
    const engine = await warm();
    const repl = engine.repls.check;
    repl.stop();
    repl.setCps(0.5);
    const pattern = await repl.evaluate(code, false);
    if (!pattern) {
      const message = repl.state?.evalError?.message;
      throw new Error(message ? `Strudel could not compile this code: ${message}` : 'Strudel could not compile this code');
    }
    const placed = pattern.orbit(name === 'music' ? MUSIC_ORBIT : EFFECTS_ORBIT);
    const info = analyzePattern(placed, engine);
    if (info.missing.length) {
      throw new Error(`Unknown sound${info.missing.length === 1 ? '' : 's'}: ${info.missing.join(', ')}. Use a registered sample or GM instrument name.`);
    }
    const cps = Number(repl.scheduler?.cps);
    const seconds = info.length / (Number.isFinite(cps) && cps > 0 ? cps : 0.5);
    return {
      slot: name,
      seconds: Math.round(seconds * 10) / 10,
      sounds: info.sounds,
      events: info.events
    };
  }

  function silenceOrbit(name) {
    const controller = engineRef?.getSuperdoughAudioController?.();
    if (!controller) return;
    const id = name === 'music' ? MUSIC_ORBIT : EFFECTS_ORBIT;
    const orbit = controller.nodes?.[id];
    try {
      orbit?.disconnect?.();
    } catch {}
    if (controller.nodes) delete controller.nodes[id];
    const bus = controller.buses?.[id];
    try {
      bus?.disconnect?.();
    } catch {}
    if (controller.buses) delete controller.buses[id];
  }

  function stopSlot(name) {
    const state = slots[name];
    if (!state) return;
    state.token += 1;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = 0;
    }
    const active = state.active;
    state.active = null;
    if (active) active.finish(true);
    else engineRef?.repls[name]?.stop();
    silenceOrbit(name);
  }

  function stop(name) {
    if (name === 'music' || name === 'effects') {
      stopSlot(name);
      return;
    }
    stopSlot('music');
    stopSlot('effects');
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

    const engine = await warm();
    if (token !== state.token) return;
    await ensureAudio(engine);
    if (token !== state.token) return;

    const repl = engine.repls[name];
    repl.stop();
    repl.setCps(0.5);
    const pattern = await repl.evaluate(code, false);
    if (token !== state.token) return;
    if (!pattern) {
      const message = repl.state?.evalError?.message;
      throw new Error(message ? `Strudel could not evaluate this sound: ${message}` : 'Strudel could not evaluate this sound');
    }

    const placed = pattern.orbit(name === 'music' ? MUSIC_ORBIT : EFFECTS_ORBIT);
    const info = analyzePattern(placed, engine);
    if (info.missing.length) {
      throw new Error(`Unknown sound${info.missing.length === 1 ? '' : 's'}: ${info.missing.join(', ')}. Use a registered sample or GM instrument name.`);
    }

    await preloadPattern(placed, engine, Math.max(1, info.length));
    if (token !== state.token) return;
    repl.stop();
    const playable = name === 'music'
      ? placed
      : placed.filterHaps(hap => !hap.whole || Number(hap.whole.begin) < info.cutoff - 1e-9);
    await repl.setPattern(playable, true);
    if (token !== state.token) {
      repl.stop();
      return;
    }
    if (name === 'music') return;

    const seconds = playbackSeconds(info.length, repl.scheduler?.cps);
    return new Promise(resolve => {
      const finish = forced => {
        if (!forced && state.token !== token) return;
        state.active = null;
        state.timer = 0;
        clearTimeout(timer);
        repl.stop();
        resolve();
      };
      const timer = setTimeout(() => finish(false), seconds * 1000);
      state.timer = timer;
      state.active = { finish };
    });
  }

  function activeLocations(name) {
    if (name !== 'music' && name !== 'effects') return [];
    const scheduler = engineRef?.repls?.[name]?.scheduler;
    if (!scheduler?.pattern || !scheduler.started) return [];
    try {
      const rate = Number.isFinite(scheduler.cps) && scheduler.cps > 0 ? scheduler.cps : 0.5;
      const latency = Number.isFinite(scheduler.latency) ? scheduler.latency : AUDIO_LATENCY;
      const now = Math.max(0, scheduler.now() - latency * rate);
      const haps = scheduler.pattern.queryArc(now, now + 0.001);
      const ranges = [];
      for (const hap of haps) {
        if (!hap.whole) continue;
        if (Number(hap.whole.begin) > now || Number(hap.endClipped) <= now) continue;
        const locations = hap.context?.locations;
        if (!Array.isArray(locations)) continue;
        for (const location of locations) {
          const start = Number(location?.start);
          const end = Number(location?.end);
          if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
            ranges.push({ start, end });
          }
        }
      }
      ranges.sort((left, right) => left.start - right.start);
      const merged = [];
      for (const range of ranges) {
        const last = merged[merged.length - 1];
        if (last && range.start <= last.end) {
          if (range.end > last.end) last.end = range.end;
        } else {
          merged.push({ ...range });
        }
      }
      return merged;
    } catch {
      return [];
    }
  }

  return { prepare, warm, play, check, stop, setVolume, activeLocations };
}
