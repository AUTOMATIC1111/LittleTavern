import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../../../public/api.js';
import { bindApp } from '../../../public/extension-core/services.js';
import { actionButtons, anchorItems, declareExtensionShortcuts, enabledExtensionIds, settingsPanels } from '../../../public/extension-core/registry.js';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { resetExtensionState } from '../../../tests/support/reset.js';
import { createVoiceExtension } from '../client.js';
import { messageFixture, textSegment, userMessageFixture,
  textMessageFixture
} from '../../../tests/support/message-fixtures.js';

const EXTENSION = {
  id: 'phonon-voice',
  name: 'Phonon Voice',
  description: 'On-device speech.',
  version: '0.1.1',
  shortcuts: [{ id: 'read-last', label: 'Read last message aloud', description: '', defaultBinding: '' }]
};

function setupVoice(deps) {
  declareExtensionShortcuts([EXTENSION]);
  return createVoiceExtension(api, EXTENSION, deps);
}

function fakeRuntime() {
  const streams = [];
  const added = [];
  const parts = [];
  const tts = {
    sampleRate: 24000,
    voices: ['default'],
    async addVoice(name, url) {
      added.push({ name, url });
      this.voices.push(name);
    },
    stream(text, options) {
      streams.push({ text, voice: options?.voice });
      return (async function* streamAudio() {
        yield new Float32Array([0.1, 0.2]);
        yield new Float32Array([0.3]);
      })();
    },
    dispose() {}
  };

  const engine = {
    async status() {
      return { installed: true, version: '0.8.0' };
    },
    async install() {
      return this.status();
    },
    async load() {
      return tts;
    },
    info() {
      return { device: 'cpu', threads: 1, threadsReason: 'the page is not cross-origin isolated', sampleRate: 24000 };
    },
    async clearCache() {},
    dispose() {}
  };

  const player = {
    ensureContext() {},
    async resolveContext() {},
    isRunning() {
      return true;
    },
    async play(source) {
      for await (const part of source) parts.push(part);
    },
    stop() {},
    close() {}
  };

  const catalog = [{
    name: 'Zoey',
    filename: 'voices/NbpkqMVS3CJeq2j8.safetensors',
    language: 'en',
    locale: 'en-us',
    gender: 'female',
    description: 'Playful.'
  }, {
    name: 'Micah',
    filename: 'voices/Micah.safetensors',
    language: 'en',
    locale: 'en-us',
    gender: 'male',
    description: 'Calm.'
  }];

  return {
    engine,
    player,
    catalog,
    streams,
    added,
    parts,
    deps: {
      engine,
      createPlayer: () => player,
      loadCatalog: async () => catalog
    }
  };
}

test('registers message, settings, and character controls', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'phonon-voice', { name: 'Phonon Voice' });

  try {
    assert.deepEqual(actionButtons.map(item => item.id), ['phonon-voice.play']);
    assert.equal(actionButtons[0].scope, 'message');
    assert.equal(actionButtons[0].menu, false);
    const assistant = messageFixture({
      swipes: [{ rounds: [{ segments: [textSegment('Hello there.')] }] }]
    });
    const user = userMessageFixture('Hello.', { name: 'Reader' });
    const note = userMessageFixture('Hello.', {
      name: 'Reader',
      extensions: { notes: { note: true, noteId: 'n1' } }
    });
    assert.equal(actionButtons[0].when({ message: user }), false);
    assert.equal(actionButtons[0].when({ message: assistant }), true);
    assert.equal(actionButtons[0].when({ message: note }), false);

    assert.equal(settingsPanels.length, 1);
    assert.equal(settingsPanels[0].id, 'extension:phonon-voice');
    assert.equal(settingsPanels[0].label, 'Phonon Voice');

    assert.deepEqual(anchorItems.map(item => item.id), ['phonon-voice.overrides']);
    assert.equal(anchorItems[0].anchor, 'character.overrides');
  } finally {
    await handle.close();
  }

  assert.equal(actionButtons.length, 0);
  assert.equal(settingsPanels.length, 0);
  assert.equal(anchorItems.length, 0);
  await harness.dispose();
});

test('plays a message with the character voice', async () => {
  resetExtensionState();
  enabledExtensionIds.add('phonon-voice');
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  bindApp(app);
  app.messages = [textMessageFixture('*She waves.* "Hello there."', { speaker: { name: 'Iris' } })];

  env.route('GET', '/api/extensions/phonon-voice/data', () => ({ data: {} }));
  env.route('PUT', '/api/extensions/phonon-voice/data', request => ({ data: request.json || {} }));
  env.route('GET', '/api/characters/iris/settings', () => ({ settings: { phononVoice: { voice: 'Zoey' } } }));

  const runtime = fakeRuntime();
  const created = await setupVoice(runtime.deps);

  try {
    await created.playMessage(app.messages[0], 0, true);
    assert.equal(runtime.streams.length, 1);
    assert.equal(runtime.streams[0].text, 'She waves. "Hello there."');
    assert.equal(runtime.streams[0].voice, 'Zoey');
    assert.deepEqual(runtime.added.map(item => item.name), ['Zoey']);
    assert.match(runtime.added[0].url, /NbpkqMVS3CJeq2j8\.safetensors$/);
    assert.equal(runtime.parts.length, 2);
    assert.equal(runtime.parts[0].sampleRate, 24000);
  } finally {
    created.dispose();
    resetExtensionState();
    await harness.dispose();
  }
});

test('reads narration in the author voice and quotes in the character voice', async () => {
  resetExtensionState();
  enabledExtensionIds.add('phonon-voice');
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  bindApp(app);
  app.messages = [textMessageFixture('Iris smiles. "Hello there," she says.', { speaker: { name: 'Iris' } })];

  env.route('GET', '/api/extensions/phonon-voice/data', () => ({ data: { voice: 'Zoey', authorVoice: 'Micah' } }));
  env.route('PUT', '/api/extensions/phonon-voice/data', request => ({ data: request.json || {} }));
  env.route('GET', '/api/characters/iris/settings', () => ({ settings: { phononVoice: { voice: 'Zoey' } } }));

  const runtime = fakeRuntime();
  const created = await setupVoice(runtime.deps);

  try {
    await created.playMessage(app.messages[0], 0, true);
    assert.deepEqual(runtime.streams.map(item => [item.text, item.voice]), [
      ['Iris smiles.', 'Micah'],
      ['"Hello there,"', 'Zoey'],
      ['she says.', 'Micah']
    ]);
  } finally {
    created.dispose();
    resetExtensionState();
    await harness.dispose();
  }
});

test('keeps one stream when the author voice matches the speaker', async () => {
  resetExtensionState();
  enabledExtensionIds.add('phonon-voice');
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  bindApp(app);
  app.messages = [textMessageFixture('Iris smiles. "Hello there," she says.', { speaker: { name: 'Iris' } })];

  env.route('GET', '/api/extensions/phonon-voice/data', () => ({ data: { voice: 'Zoey', authorVoice: 'Zoey' } }));
  env.route('PUT', '/api/extensions/phonon-voice/data', request => ({ data: request.json || {} }));
  env.route('GET', '/api/characters/iris/settings', () => ({ settings: { phononVoice: { voice: 'Zoey' } } }));

  const runtime = fakeRuntime();
  const created = await setupVoice(runtime.deps);

  try {
    await created.playMessage(app.messages[0], 0, true);
    assert.deepEqual(runtime.streams.map(item => [item.text, item.voice]), [
      ['Iris smiles. "Hello there," she says.', 'Zoey']
    ]);
  } finally {
    created.dispose();
    resetExtensionState();
    await harness.dispose();
  }
});

test('keeps the loaded engine usable across plays', async () => {
  resetExtensionState();
  enabledExtensionIds.add('phonon-voice');
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  bindApp(app);
  app.messages = [textMessageFixture('Hello there.', { speaker: { name: 'Iris' } })];

  env.route('GET', '/api/extensions/phonon-voice/data', () => ({ data: {} }));
  env.route('PUT', '/api/extensions/phonon-voice/data', request => ({ data: request.json || {} }));
  env.route('GET', '/api/characters/iris/settings', () => ({ settings: {} }));

  const spoken = [];
  class Runtime {
    #rate = 24000;
    sampleRate = 24000;
    voices = ['default'];
    async addVoice() {}
    stream(text) {
      const rate = this.#rate;
      spoken.push(text);
      return (async function* streamAudio() {
        yield new Float32Array([rate]);
      })();
    }
    dispose() {}
  }
  const tts = new Runtime();
  const engine = {
    async status() {
      return { installed: true, version: '0.8.0' };
    },
    async install() {
      return this.status();
    },
    async load() {
      return tts;
    },
    info() {
      return { device: 'cpu', threads: 1, sampleRate: 24000 };
    },
    async clearCache() {},
    dispose() {}
  };
  const player = {
    ensureContext() {},
    async resolveContext() {},
    isRunning() {
      return true;
    },
    async play(source) {
      for await (const part of source) void part;
    },
    stop() {},
    close() {}
  };

  const created = await setupVoice({
    engine,
    createPlayer: () => player,
    loadCatalog: async () => []
  });

  try {
    await created.playMessage(app.messages[0], 0, true);
    await created.playMessage(app.messages[0], 0, true);
    assert.deepEqual(spoken, ['Hello there.', 'Hello there.']);
  } finally {
    created.dispose();
    resetExtensionState();
    await harness.dispose();
  }
});

test('auto-reads the last assistant message once', async () => {
  resetExtensionState();
  enabledExtensionIds.add('phonon-voice');
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  bindApp(app);
  app.messages = [
    textMessageFixture('Hi', { name: 'Reader', role: 'user' }),
    textMessageFixture('Hello again.', { speaker: { name: 'Iris' } })
  ];

  env.route('GET', '/api/extensions/phonon-voice/data', () => ({ data: { autoRead: true } }));
  env.route('PUT', '/api/extensions/phonon-voice/data', request => ({ data: request.json || {} }));
  env.route('GET', '/api/characters/iris/settings', () => ({ settings: {} }));

  const runtime = fakeRuntime();
  const created = await setupVoice(runtime.deps);

  try {
    await created.maybeRead();
    assert.equal(runtime.streams.length, 1);
    assert.equal(runtime.streams[0].text, 'Hello again.');
    assert.equal(runtime.streams[0].voice, undefined);

    await created.maybeRead();
    assert.equal(runtime.streams.length, 1);
  } finally {
    created.dispose();
    resetExtensionState();
    await harness.dispose();
  }
});

test('loads the voice catalog lazily and saves a per-character voice', async () => {
  resetExtensionState();
  enabledExtensionIds.add('phonon-voice');
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  bindApp(app);
  let settings = {};

  env.route('GET', '/api/extensions/phonon-voice/data', () => ({ data: {} }));
  env.route('PUT', '/api/extensions/phonon-voice/data', request => ({ data: request.json || {} }));
  env.route('GET', '/api/characters/iris/settings', () => ({ settings }));
  env.route('PUT', '/api/characters/iris/settings', request => {
    settings = request.json?.settings || {};
    return { settings };
  });

  const runtime = fakeRuntime();
  let catalogCalls = 0;
  runtime.deps.loadCatalog = async () => {
    catalogCalls += 1;
    return runtime.catalog;
  };
  const created = await setupVoice(runtime.deps);
  const tab = anchorItems.find(item => item.id === 'phonon-voice.overrides');

  try {
    assert.ok(tab);
    const component = tab.component;
    const context = {
      characterId: 'iris',
      voices: [],
      voice: '',
      loading: true,
      catalogLoading: false,
      error: '',
      ...component.methods
    };
    context.loadStored = component.methods.loadStored.bind(context);
    context.load = component.methods.load.bind(context);
    context.save = component.methods.save.bind(context);
    await context.loadStored();
    assert.equal(catalogCalls, 0);
    assert.equal(context.voices.length, 0);
    await context.load();
    assert.equal(catalogCalls, 1);
    assert.equal(context.voices.length, 2);
    await context.load();
    assert.equal(catalogCalls, 1);
    await context.save({ target: { value: 'Zoey' } });
    assert.deepEqual(settings.phononVoice, { voice: 'Zoey' });
    await context.save({ target: { value: '' } });
    assert.equal('phononVoice' in settings, false);
  } finally {
    created.dispose();
    resetExtensionState();
    await harness.dispose();
  }
});
