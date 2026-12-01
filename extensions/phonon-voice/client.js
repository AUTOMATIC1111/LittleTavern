import { markRaw, reactive } from 'vue';
import {
  clearModelCache,
  currentEngine,
  deviceInfo,
  disposeEngine,
  ensureLibrary,
  libraryStatus,
  loadEngine
} from './engine.js';
import { createPlayer } from './player.js';
import {
  groupParticipants,
  isSpeakable,
  messageKey,
  normalizeDashes,
  quotePieces,
  speakableSegments
} from './speech.js';
import {
  groupVoices,
  loadCatalog,
  voiceUrl
} from './voices.js';

const TEST_TEXT = 'This is how this voice sounds.';
const MAX_CHARS = 4000;

const realEngine = {
  load: loadEngine,
  current: currentEngine,
  status: libraryStatus,
  install: ensureLibrary,
  clearCache: clearModelCache,
  dispose: disposeEngine,
  info: deviceInfo
};

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function lastAssistant(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && !message.is_user && !message.is_system) return { message, index };
  }
  return null;
}

function audioBlocked(error) {
  return error?.name === 'NotAllowedError' || /not allowed|suspended|audio context/i.test(error?.message || '');
}

function characterVoiceName(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object' && typeof value.voice === 'string') return value.voice.trim();
  return '';
}

export async function createVoiceExtension(api, extension, deps = {}) {
  const engine = deps.engine ?? realEngine;
  const player = (deps.createPlayer ?? createPlayer)();
  const catalogLoad = deps.loadCatalog ?? loadCatalog;
  const sourceUrl = deps.voiceUrl ?? voiceUrl;

  const state = reactive({
    library: null,
    installing: false,
    loading: false,
    progress: 0,
    progressLabel: '',
    error: '',
    engine: null,
    info: null,
    voices: [],
    catalogLoading: false,
    catalogError: '',
    testing: false
  });

  const playback = reactive({
    key: '',
    index: -1,
    busy: false
  });

  const characterVoices = new Map();
  let playbackController = null;
  let lastAutoKey = '';
  let loadPromise = null;
  let catalogPromise = null;
  let loadedDevice = '';
  let downloadAnnounced = false;
  let audioPrompted = false;

  const settings = await api.settings.createDraft({
    id: extension.id,
    defaults: {
      voice: '',
      authorVoice: '',
      volume: 0.8,
      autoRead: false,
      device: 'auto'
    },
    normalize: value => ({
      voice: typeof value.voice === 'string' ? value.voice.trim() : '',
      authorVoice: typeof value.authorVoice === 'string' ? value.authorVoice.trim() : '',
      volume: clamp(value.volume, 0, 1, 0.8),
      autoRead: value.autoRead === true,
      device: value.device === 'cpu' || value.device === 'webgpu' ? value.device : 'auto'
    }),
    onApply(value) {
      if (state.engine && loadedDevice !== value.device) {
        stopPlayback();
        engine.dispose?.();
        state.engine = null;
        state.info = null;
        loadedDevice = '';
      }
    }
  });

  function stopPlayback() {
    if (playbackController) playbackController.abort();
    playbackController = null;
    player.stop();
    playback.key = '';
    playback.index = -1;
    playback.busy = false;
    state.testing = false;
  }

  async function refreshLibrary() {
    try {
      state.library = await engine.status();
    } catch (error) {
      state.error = error.message;
    }
  }

  async function installEngine(force = false) {
    if (state.installing) return;
    state.installing = true;
    state.error = '';
    try {
      state.library = await engine.install(status => {
        state.library = status;
        state.progress = status.progress || 0;
        state.progressLabel = 'Downloading the speech engine';
      }, { force });
    } catch (error) {
      state.error = error.message;
    } finally {
      state.installing = false;
      state.progress = 0;
      state.progressLabel = '';
    }
  }

  async function clearCachedModel() {
    stopPlayback();
    state.error = '';
    try {
      await engine.clearCache();
      state.engine = null;
      state.info = null;
      loadedDevice = '';
    } catch (error) {
      state.error = error.message;
    }
  }

  async function loadTts() {
    if (state.engine) return state.engine;
    if (loadPromise) return loadPromise;

    const device = settings.applied.device;
    state.loading = true;
    state.error = '';
    state.progress = 0;
    state.progressLabel = 'Preparing the speech engine';
    if (!downloadAnnounced) {
      downloadAnnounced = true;
      api.ui.toast.info('Preparing the Phonon voice model. The first use downloads about 65 MB, cached after that.', 'Phonon');
    }

    loadPromise = engine.load({
      device,
      onInstallProgress(status) {
        state.library = status;
        state.progress = status.progress || 0;
        state.progressLabel = 'Downloading the speech engine';
      },
      onProgress(progress) {
        if (progress.file === 'weights') {
          state.progress = progress.total ? progress.loaded / progress.total : 0;
          state.progressLabel = progress.cached ? 'Loading the voice model' : 'Downloading the voice model';
        } else {
          state.progressLabel = 'Preparing the voice model';
        }
      }
    }).then(tts => {
      state.engine = markRaw(tts);
      state.info = engine.info?.(tts) || null;
      loadedDevice = device;
      state.progress = 0;
      state.progressLabel = '';
      return tts;
    }).catch(error => {
      state.error = error.message;
      downloadAnnounced = false;
      throw error;
    }).finally(() => {
      state.loading = false;
      loadPromise = null;
    });

    return loadPromise;
  }

  async function ensureCatalog() {
    if (state.voices.length) return state.voices;
    if (catalogPromise) return catalogPromise;

    state.catalogLoading = true;
    state.catalogError = '';
    catalogPromise = catalogLoad()
      .then(voices => {
        state.voices = voices;
        return voices;
      })
      .catch(error => {
        state.catalogError = error.message;
        return [];
      })
      .finally(() => {
        state.catalogLoading = false;
        catalogPromise = null;
      });

    return catalogPromise;
  }

  async function ensureVoice(tts, name) {
    const voice = typeof name === 'string' ? name.trim() : '';
    if (!voice) return '';
    if (Array.isArray(tts.voices) && tts.voices.includes(voice)) return voice;
    const voices = await ensureCatalog();
    const entry = voices.find(item => item.name === voice);
    if (!entry) return '';
    await tts.addVoice(voice, sourceUrl(entry));
    return voice;
  }

  async function voiceFor(speaker) {
    const fallback = settings.applied.voice || '';
    if (!speaker?.id) return fallback;
    if (characterVoices.has(speaker.id)) return characterVoices.get(speaker.id);

    let voice = fallback;
    try {
      const stored = await api.storage.getCharacter(speaker.id);
      const name = characterVoiceName(stored?.phononVoice);
      if (name) voice = name;
    } catch {}
    characterVoices.set(speaker.id, voice);
    return voice;
  }

  function defaultSpeaker() {
    const character = api.chat.character();
    return character ? { id: character.id, name: character.name } : null;
  }

  async function* sourceFor(tts, segments, signal, authorVoice) {
    for (const segment of segments) {
      if (signal.aborted) return;
      const speakerVoice = await voiceFor(segment.speaker);
      if (signal.aborted) return;
      const pieces = authorVoice && authorVoice !== speakerVoice
        ? quotePieces(segment.text).map(piece => ({
            text: piece.text,
            voice: piece.quoted ? speakerVoice : authorVoice
          }))
        : [{ text: segment.text, voice: speakerVoice }];

      for (const piece of pieces) {
        if (signal.aborted) return;
        const selected = await ensureVoice(tts, piece.voice);
        if (signal.aborted) return;

        const stream = tts.stream(normalizeDashes(piece.text), { voice: selected || undefined, signal });
        for await (const chunk of stream) {
          if (signal.aborted) return;
          if (!chunk?.length) continue;
          yield { samples: chunk, sampleRate: tts.sampleRate };
        }
      }
    }
  }

  function announceAudioBlocked(message, index) {
    if (audioPrompted) return;
    audioPrompted = true;
    api.ui.toast.error('Click to enable audio playback.', 'Phonon', {
      label: 'Enable',
      run: () => playMessage(message, index, true)
    });
  }

  async function playMessage(message, index, fromGesture = true) {
    const key = messageKey(message, index);
    if (playback.key === key && playback.busy) {
      stopPlayback();
      return;
    }

    stopPlayback();
    const segments = speakableSegments(
      message,
      groupParticipants(api.chat.header()),
      defaultSpeaker(),
      {
        maxChars: MAX_CHARS,
        stripInline: text => api.tools.stripInline(text)
      }
    );
    if (segments.length === 0) return;

    const controller = new AbortController();
    playbackController = controller;
    playback.key = key;
    playback.index = index;
    playback.busy = true;
    characterVoices.clear();

    try {
      player.ensureContext(24000);
    } catch (error) {
      stopPlayback();
      api.ui.toast.error(error.message, 'Phonon');
      return;
    }

    if (fromGesture) {
      try {
        await player.resolveContext();
        audioPrompted = false;
      } catch {
        stopPlayback();
        announceAudioBlocked(message, index);
        return;
      }
    } else if (!player.isRunning()) {
      stopPlayback();
      announceAudioBlocked(message, index);
      return;
    }

    try {
      const tts = await loadTts();
      if (controller.signal.aborted) return;
      await player.play(sourceFor(tts, segments, controller.signal, settings.applied.authorVoice), {
        sampleRate: tts.sampleRate,
        volume: settings.applied.volume,
        signal: controller.signal
      });
    } catch (error) {
      if (error?.name !== 'AbortError' && playbackController === controller) {
        player.stop();
        if (audioBlocked(error)) announceAudioBlocked(message, index);
        else api.ui.toast.error(error.message || 'Voice playback failed', 'Phonon');
      }
    } finally {
      if (playbackController === controller) {
        playbackController = null;
        playback.key = '';
        playback.index = -1;
        playback.busy = false;
      }
    }
  }

  async function testVoice() {
    if (state.testing) {
      stopPlayback();
      return;
    }

    stopPlayback();
    state.testing = true;
    state.error = '';
    const controller = new AbortController();
    playbackController = controller;

    try {
      player.ensureContext(24000);
      await player.resolveContext();
      const tts = await loadTts();
      if (controller.signal.aborted) return;
      const voice = await ensureVoice(tts, settings.draft.voice);
      if (controller.signal.aborted) return;

      const stream = tts.stream(TEST_TEXT, { voice: voice || undefined, signal: controller.signal });
      await player.play((async function* testSource() {
        for await (const chunk of stream) {
          if (!chunk?.length) continue;
          yield { samples: chunk, sampleRate: tts.sampleRate };
        }
      })(), {
        sampleRate: tts.sampleRate,
        volume: settings.draft.volume,
        signal: controller.signal
      });
    } catch (error) {
      if (error?.name !== 'AbortError') {
        player.stop();
        state.error = audioBlocked(error) ? 'Click the test button again to enable audio.' : (error.message || 'Voice playback failed');
      }
    } finally {
      if (playbackController === controller) playbackController = null;
      state.testing = false;
    }
  }

  function maybeRead() {
    if (!settings.applied.autoRead || playback.busy) return;
    const visible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
    if (!visible) return;
    const found = lastAssistant(api.messages.get() || []);
    if (!found) return;
    const key = messageKey(found.message, found.index);
    if (key === lastAutoKey) return;
    lastAutoKey = key;
    if (!player.isRunning()) {
      announceAudioBlocked(found.message, found.index);
      return;
    }
    return playMessage(found.message, found.index, false);
  }

  const PlayButton = {
    props: ['message', 'index'],
    computed: {
      messageId() {
        return messageKey(this.message, this.index);
      },
      playing() {
        return playback.key === this.messageId && playback.busy;
      },
      title() {
        return this.playing ? 'Stop reading' : 'Read aloud';
      }
    },
    methods: {
      toggle() {
        if (this.playing) stopPlayback();
        else playMessage(this.message, this.index, true);
      }
    },
    template: `
      <button type="button" class="message-action phonon-play" :class="{ 'is-playing': playing }" :title="title" :aria-label="title" @click.stop="toggle">
        <span class="icon" :class="playing ? 'icon-phonon-stop' : 'icon-phonon-voice'" aria-hidden="true"></span>
      </button>
    `
  };

  const SettingsPanel = {
    setup() {
      return {
        state,
        settings,
        install() {
          installEngine(false);
        },
        reinstall() {
          installEngine(true);
        },
        prepare() {
          loadTts().catch(() => {});
        },
        clearModel() {
          clearCachedModel();
        },
        test() {
          testVoice();
        },
        setVoice(event) {
          settings.draft.voice = event.target.value;
        },
        setAuthorVoice(event) {
          settings.draft.authorVoice = event.target.value;
        },
        setVolume(event) {
          settings.draft.volume = clamp(event.target.value, 0, 1, 0.8);
        },
        setDevice(event) {
          settings.draft.device = event.target.value;
        },
        toggleAutoRead(event) {
          settings.draft.autoRead = event.target.checked;
        }
      };
    },
    mounted() {
      refreshLibrary();
      ensureCatalog();
    },
    computed: {
      firefox() {
        return typeof navigator !== 'undefined' && /firefox/i.test(navigator.userAgent || '');
      },
      libraryInstalled() {
        return state.library?.installed === true;
      },
      libraryInstalling() {
        return state.installing || state.library?.installing === true;
      },
      libraryLabel() {
        if (this.libraryInstalling) return `Installing ${this.progressPercent}%`;
        if (!state.library) return 'Checking';
        return this.libraryInstalled ? 'Installed' : (state.library.error ? 'Failed' : 'Not installed');
      },
      libraryNote() {
        if (state.library?.error) return state.library.error;
        if (this.libraryInstalled) return `phonon-tts ${state.library.version}, served from the app cache.`;
        return 'Downloads the speech engine, about 6 MB, into the app cache. The 65 MB voice model downloads separately on first speech.';
      },
      progressPercent() {
        const value = state.progress || state.library?.progress || 0;
        return Math.round(Math.max(0, Math.min(1, value)) * 100);
      },
      modelLabel() {
        if (state.loading) return state.progressLabel || 'Preparing';
        if (!state.engine) return 'Not loaded';
        if (state.info?.device === 'webgpu') return 'WebGPU';
        const threads = state.info?.threads;
        return threads ? `CPU, ${threads} thread${threads === 1 ? '' : 's'}` : 'CPU';
      },
      modelNote() {
        if (state.error) return state.error;
        if (state.engine) {
          if (state.info?.device === 'webgpu') return 'Running on the GPU through WebGPU.';
          if (state.info?.threads === 1 && state.info?.threadsReason) {
            const faster = this.firefox ? '' : ' WebGPU is faster where the browser offers it.';
            return `${state.info.threadsReason}.${faster}`;
          }
          return 'Running on the CPU through WebAssembly.';
        }
        return 'Phonon 31M English, about 65 MB, Apache 2.0. Downloads once and stays in the browser cache.';
      },
      deviceNote() {
        if (this.firefox) {
          return 'Auto uses the CPU in Firefox: this engine takes about 80 seconds to compile its WebGPU shaders in Firefox, so the CPU starts far sooner. Pick WebGPU to wait it out anyway.';
        }
        return 'Auto uses WebGPU when the browser offers it and the CPU otherwise.';
      },
      engineButtonLabel() {
        if (this.libraryInstalling) return 'Installing...';
        return this.libraryInstalled ? 'Installed' : 'Install engine';
      },
      prepareLabel() {
        if (state.loading) return state.progressLabel || 'Preparing...';
        return state.engine ? 'Model ready' : 'Download and prepare';
      },
      voiceGroups() {
        return groupVoices(state.voices);
      },
      volumeLabel() {
        return `${Math.round(settings.draft.volume * 100)}%`;
      },
      deviceOptions() {
        const options = [
          { value: 'auto', label: 'Auto' },
          { value: 'cpu', label: 'CPU' }
        ];
        if (typeof navigator !== 'undefined' && navigator.gpu) {
          options.push({ value: 'webgpu', label: 'WebGPU' });
        }
        return options;
      },
      testLabel() {
        return state.testing ? 'Stop test' : 'Test voice';
      },
      voiceNote() {
        if (state.catalogLoading) return 'Loading the voice catalog.';
        if (state.catalogError) return state.catalogError;
        return 'Catalog voices download when first used. Leave empty to use the model default.';
      }
    },
    template: `
      <div class="settings-options">
        <div class="ui-card phonon-card">
          <div class="phonon-head">
            <span class="phonon-title">Speech engine</span>
            <span class="phonon-state" :class="{ ready: libraryInstalled, error: state.library?.error }">{{ libraryLabel }}</span>
          </div>
          <p class="phonon-note">{{ libraryNote }}</p>
          <div class="phonon-progress"><span :style="{ width: progressPercent + '%' }"></span></div>
          <div class="phonon-actions">
            <button type="button" class="btn btn-secondary btn-sm" :disabled="libraryInstalling || libraryInstalled" @click="install">{{ engineButtonLabel }}</button>
            <button v-if="libraryInstalled" type="button" class="btn btn-secondary btn-sm" :disabled="libraryInstalling" @click="reinstall">Reinstall</button>
          </div>
        </div>

        <div class="ui-card phonon-card">
          <div class="phonon-head">
            <span class="phonon-title">Voice model</span>
            <span class="phonon-state" :class="{ ready: state.engine, error: state.error }">{{ modelLabel }}</span>
          </div>
          <p class="phonon-note">{{ modelNote }}</p>
          <div class="phonon-progress"><span :style="{ width: state.loading ? progressPercent + '%' : '0%' }"></span></div>
          <div class="phonon-actions">
            <button type="button" class="btn btn-secondary btn-sm" :disabled="state.loading || Boolean(state.engine)" @click="prepare">{{ prepareLabel }}</button>
            <button v-if="state.engine" type="button" class="btn btn-secondary btn-sm" @click="clearModel">Clear cached model</button>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="state.loading" @click="test">{{ testLabel }}</button>
          </div>
        </div>

        <label class="ui-card settings-field" :class="{ 'changed-field': settings.changed('voice') }">
          <span class="settings-field-head"><span>Default voice</span></span>
          <select :value="settings.draft.voice" aria-label="Default voice" :disabled="state.catalogLoading" @change="setVoice">
            <option value="">Default</option>
            <optgroup v-for="group in voiceGroups" :key="group.locale" :label="group.label">
              <option v-for="voice in group.voices" :key="voice.name" :value="voice.name">{{ voice.name }}{{ voice.gender ? ' (' + voice.gender + ')' : '' }}</option>
            </optgroup>
          </select>
          <small>{{ voiceNote }}</small>
        </label>

        <label class="ui-card settings-field" :class="{ 'changed-field': settings.changed('authorVoice') }">
          <span class="settings-field-head"><span>Author's voice</span></span>
          <select :value="settings.draft.authorVoice" aria-label="Author's voice" :disabled="state.catalogLoading" @change="setAuthorVoice">
            <option value="">Default</option>
            <optgroup v-for="group in voiceGroups" :key="group.locale" :label="group.label">
              <option v-for="voice in group.voices" :key="voice.name" :value="voice.name">{{ voice.name }}{{ voice.gender ? ' (' + voice.gender + ')' : '' }}</option>
            </optgroup>
          </select>
          <small>Default reads the whole message in one voice. Pick a different voice to read quoted dialogue in the character's voice and everything outside quotes in this one.</small>
        </label>

        <label class="ui-card settings-field" :class="{ 'changed-field': settings.changed('volume') }">
          <span class="settings-field-head"><span>Volume</span><span class="phonon-value">{{ volumeLabel }}</span></span>
          <input type="range" min="0" max="1" step="0.05" :value="settings.draft.volume" aria-label="Speech volume" @input="setVolume">
        </label>

        <label class="ui-card settings-field" :class="{ 'changed-field': settings.changed('device') }">
          <span class="settings-field-head"><span>Device</span></span>
          <select :value="settings.draft.device" aria-label="Speech device" @change="setDevice">
            <option v-for="option in deviceOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
          <small>{{ deviceNote }}</small>
        </label>

        <label class="option-card settings-option" :class="{ 'changed-field': settings.changed('autoRead') }">
          <input type="checkbox" :checked="settings.draft.autoRead" aria-label="Read new messages automatically" @change="toggleAutoRead">
          <span class="settings-option-text">
            <span class="settings-option-title">Read new messages</span>
            <span class="settings-option-description">Speaks each new character reply when the chat is visible.</span>
          </span>
        </label>

        <p v-if="state.error" class="phonon-error">{{ state.error }}</p>
      </div>
    `
  };

  const CharacterVoice = {
    props: ['characterId'],
    data() {
      return {
        voices: [],
        voice: '',
        loading: true,
        error: ''
      };
    },
    computed: {
      groups() {
        return groupVoices(this.voices);
      }
    },
    watch: {
      characterId() {
        this.load();
      }
    },
    mounted() {
      this.load();
    },
    methods: {
      async load() {
        if (!this.characterId) return;
        this.loading = true;
        this.error = '';
        try {
          const [voices, stored] = await Promise.all([
            ensureCatalog(),
            api.storage.getCharacter(this.characterId)
          ]);
          this.voices = voices;
          this.voice = characterVoiceName(stored?.phononVoice);
          if (voices.length === 0 && state.catalogError) this.error = state.catalogError;
        } catch (error) {
          this.error = error.message;
        } finally {
          this.loading = false;
        }
      },
      async save(event) {
        const voice = event.target.value;
        this.voice = voice;
        this.error = '';
        try {
          const stored = await api.storage.getCharacter(this.characterId);
          if (voice) stored.phononVoice = { voice };
          else delete stored.phononVoice;
          await api.storage.setCharacter(this.characterId, stored);
          api.events.emit('phononVoiceChanged', { characterId: this.characterId, voice });
        } catch (error) {
          this.error = error.message;
        }
      }
    },
    template: `
      <div class="phonon-character">
        <label class="ui-card settings-field">
          <span class="settings-field-head"><span>Voice</span></span>
          <select :value="voice" aria-label="Character voice" :disabled="loading" @change="save">
            <option value="">Default voice</option>
            <optgroup v-for="group in groups" :key="group.locale" :label="group.label">
              <option v-for="item in group.voices" :key="item.name" :value="item.name">{{ item.name }}{{ item.gender ? ' (' + item.gender + ')' : '' }}</option>
            </optgroup>
          </select>
          <small>Used when this character speaks in a chat. The voice downloads on first use.</small>
        </label>
        <p v-if="error" class="phonon-error">{{ error }}</p>
      </div>
    `
  };

  const disposers = [
    api.ui.registerActionButton({
      id: 'phonon-voice.play',
      component: PlayButton,
      scope: 'message',
      menu: false,
      label: 'Read aloud',
      icon: 'icon-phonon-voice',
      order: 14,
      when: context => isSpeakable(context?.message, text => api.tools.stripInline(text))
    }),
    api.ui.registerSettingsPanel({
      extension,
      component: SettingsPanel,
      order: 76
    }),
    api.ui.registerCharacterEditTab({
      id: 'phonon-voice',
      label: 'Voice',
      description: 'Choose this character’s Phonon voice.',
      icon: 'icon-phonon-voice',
      component: CharacterVoice,
      order: 91
    }),
    api.events.on('generationFinished', maybeRead),
    api.events.on('generationStarted', stopPlayback),
    api.events.on('chatOpened', () => {
      stopPlayback();
      lastAutoKey = '';
    }),
    api.events.on('chatClosed', () => {
      stopPlayback();
      lastAutoKey = '';
    }),
    api.events.on('messagesChanged', payload => {
      const messages = payload?.messages || api.messages.get() || [];
      if (playback.busy && playback.index >= 0) {
        const message = messages[playback.index];
        if (!message || messageKey(message, playback.index) !== playback.key) stopPlayback();
      }
      if (lastAutoKey) {
        const found = lastAssistant(messages);
        if (!found || messageKey(found.message, found.index) !== lastAutoKey) lastAutoKey = '';
      }
    }),
    api.events.on('phononVoiceChanged', payload => {
      if (typeof payload?.characterId === 'string') characterVoices.delete(payload.characterId);
    }),
    settings.dispose
  ];

  function visibilityChanged() {
    if (document.visibilityState !== 'visible') stopPlayback();
  }

  const hasDocument = typeof document !== 'undefined';
  if (hasDocument) document.addEventListener('visibilitychange', visibilityChanged);

  function dispose() {
    for (const unregister of disposers) unregister();
    if (hasDocument) document.removeEventListener('visibilitychange', visibilityChanged);
    stopPlayback();
    player.close();
    engine.dispose?.();
    state.engine = null;
    state.info = null;
    loadedDevice = '';
  }

  return {
    dispose,
    playMessage,
    stopPlayback,
    maybeRead,
    testVoice,
    settings,
    state,
    playback
  };
}

export async function setup(api, extension) {
  const created = await createVoiceExtension(api, extension);
  return created.dispose;
}
