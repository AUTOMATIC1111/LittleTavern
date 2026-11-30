function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

export function createPlayer() {
  let context = null;
  let nextStart = 0;
  let runId = 0;
  const sources = new Set();

  function ensureContext(sampleRate) {
    if (context) return context;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error('This browser does not support Web Audio');
    context = sampleRate ? new AudioContextClass({ sampleRate }) : new AudioContextClass();
    return context;
  }

  function resolveContext() {
    const audio = ensureContext();
    if (audio.state === 'suspended') return audio.resume().then(() => audio);
    return Promise.resolve(audio);
  }

  function isRunning() {
    return Boolean(context) && context.state === 'running';
  }

  function stop() {
    runId += 1;
    nextStart = 0;
    for (const source of sources) {
      try {
        source.stop();
      } catch {}
      try {
        source.disconnect();
      } catch {}
    }
    sources.clear();
  }

  function queueAhead() {
    if (!context) return 0;
    return Math.max(0, nextStart - context.currentTime);
  }

  async function play(source, options = {}) {
    const audio = await resolveContext();
    const volume = Math.max(0, Math.min(1, Number(options.volume ?? 1)));
    const maxAhead = Math.max(0.2, Number(options.maxAhead ?? 2));
    const signal = options.signal;
    const id = ++runId;
    const gain = audio.createGain();
    gain.gain.value = volume;
    gain.connect(audio.destination);
    nextStart = audio.currentTime;

    const current = () => id === runId && !signal?.aborted;

    try {
      for await (const part of source) {
        if (!current()) break;
        if (!part?.samples?.length || !part.sampleRate) continue;

        const buffer = audio.createBuffer(1, part.samples.length, part.sampleRate);
        buffer.copyToChannel(part.samples, 0);
        const node = audio.createBufferSource();
        node.buffer = buffer;
        node.connect(gain);

        const startAt = Math.max(audio.currentTime + 0.05, nextStart);
        node.start(startAt);
        nextStart = startAt + buffer.duration;
        sources.add(node);
        node.onended = () => sources.delete(node);

        while (current() && queueAhead() > maxAhead) {
          await delay(100);
        }
      }

      if (current()) {
        const remaining = Math.max(0, nextStart - audio.currentTime);
        if (remaining > 0) await delay(remaining * 1000);
      }
    } finally {
      if (id === runId) nextStart = Math.max(nextStart, audio.currentTime);
      try {
        gain.disconnect();
      } catch {}
    }
  }

  function close() {
    stop();
    if (context) {
      const audio = context;
      context = null;
      audio.close().catch(() => {});
    }
  }

  return {
    ensureContext,
    resolveContext,
    isRunning,
    play,
    stop,
    close,
    queueAhead
  };
}
