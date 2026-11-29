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

function eventKey(hap) {
  const value = hap.value ?? {};
  return [value.s, value.note, value.n, value.gain].map(part => (part === undefined ? '' : String(part))).join('|');
}

function loopLength(pattern) {
  let haps;
  try {
    haps = pattern.queryArc(0, 64).filter(hap => hap.hasOnset());
  } catch {
    return 4;
  }
  if (!haps.length) return MIN_PLAY_SECONDS;

  const events = haps.map(hap => ({
    time: Number(hap.whole.begin),
    length: Number(hap.whole.duration),
    key: eventKey(hap)
  })).filter(event => Number.isFinite(event.time) && Number.isFinite(event.length));

  const signature = (from, to) => events
    .filter(event => event.time >= from - 1e-6 && event.time < to - 1e-6)
    .map(event => `${(event.time - from).toFixed(3)}:${event.length.toFixed(3)}:${event.key}`)
    .join(';');

  for (let quarter = 1; quarter <= 64; quarter += 1) {
    const period = quarter / 4;
    const first = signature(0, period);
    if (!first) continue;
    if (first !== signature(period, period * 2)) continue;
    if (first !== signature(period * 2, period * 3)) continue;
    const end = Math.max(...events
      .filter(event => event.time >= 0 && event.time < period)
      .map(event => event.time + event.length));
    return end > 0 ? end : period;
  }

  const end = Math.max(...events.filter(event => event.time >= 0 && event.time < 8).map(event => event.time + event.length));
  return end > 0 ? end : 4;
}

function playbackSeconds(cycles, cps) {
  const rate = Number.isFinite(cps) && cps > 0 ? cps : 0.5;
  return Math.min(MAX_PLAY_SECONDS, Math.max(MIN_PLAY_SECONDS, cycles / rate + RELEASE_TAIL_SECONDS));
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
      tasks.push(engine.getSampleBuffer({ ...value, s: name }, samples).catch(() => {}));
      continue;
    }

    if (Array.isArray(fonts) && fonts.length) {
      const index = engine.getSoundIndex(value.n ?? 0, fonts.length);
      const font = fonts[index];
      const key = `f:${font}:${value.note ?? ''}:${value.freq ?? ''}:${value.n ?? 0}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (seen.size > PRELOAD_LIMIT) break;
      tasks.push(engine.getFontBufferSource(font, value, engine.getAudioContext())
        .then(source => source?.disconnect?.())
        .catch(() => {}));
    }
  }

  if (tasks.length) await Promise.all(tasks);
}

export function createStrudelPlayer(base) {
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
    const { registerSoundfonts, getFontBufferSource } = soundfonts;

    initAudioOnFirstClick();
    if (typeof miniAllStrings === 'function') miniAllStrings();

    const music = webaudioRepl({ transpiler });
    const effects = webaudioRepl({ transpiler });
    const hush = () => {
      music.stop();
      effects.stop();
    };
    const evaluate = (code, autoplay) => effects.evaluate(code, autoplay);
    await evalScope(core, mini, tonal, webaudio, { hush, evaluate });

    const engine = {
      repls: { music, effects },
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
    if (active) active.finish();
    else engineRef?.repls[name]?.stop();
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
    const code = String(sound?.code ?? '').trim();
    if (!code) throw new Error('This sound has no code to play');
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

    const cycles = loopLength(pattern);
    await preloadPattern(pattern, engine, cycles);
    if (token !== state.token) return;
    repl.stop();
    await repl.setPattern(pattern, true);
    if (token !== state.token) {
      repl.stop();
      return;
    }
    if (name === 'music') return;

    const seconds = playbackSeconds(cycles, repl.scheduler?.cps);
    return new Promise(resolve => {
      const finish = () => {
        state.active = null;
        state.timer = 0;
        clearTimeout(timer);
        repl.stop();
        resolve();
      };
      const timer = setTimeout(finish, seconds * 1000);
      state.timer = timer;
      state.active = { finish };
    });
  }

  return { prepare, warm, play, stop, setVolume };
}
