import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile } from 'vue';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { characterEditTabs, contextBlocks, contextPrompts, settingsPanels } from '../../../public/extension-core/registry.js';
import { registeredTools } from '../../../public/extension-core/tools.js';
import { parseInlineToolCalls, visibleInlineToolText } from '../../../public/inline-tools.js';
import { getOptionValue } from '../../../public/prompt-options.js';
import { createDefaultContext } from '../../../public/context.js';
import { canonicalMessages, inlineExecutionFixture, messageFixture, roundFixture, textSegment,
  textMessageFixture
} from '../../../tests/support/message-fixtures.js';

function canonicalMessage(message) {
  return canonicalMessages([message])[0];
}

function assistantWithEmotion(raw, label) {
  const tag = `<emotion>${label}</emotion>`;
  const start = raw.indexOf(tag);
  const segment = textSegment(raw, { id: 'seg_display' });
  return messageFixture({
    swipes: [{
      speaker: { id: 'iris', name: 'Iris' },
      rounds: [roundFixture({
        segments: [segment],
        inlineExecutions: start >= 0 ? [inlineExecutionFixture({
          id: 'ie_emotion',
          name: 'emotion',
          arguments: { emotion: label },
          anchor: {
            start: { segmentId: segment.id, offset: start },
            end: { segmentId: segment.id, offset: start + tag.length }
          },
          stripFromDisplay: true,
          stripFromHistory: true
        })] : []
      })]
    }]
  });
}

const avatarUrl = '/api/characters/iris/avatar?v=1';
const emotionUrl = '/api/extensions/emotions/image?character=iris&label=joy&v=1';

function stateRoute(images = []) {
  return {
    state: { base: null },
    images
  };
}

test('registers the emotion macro, reminder, character tab, and settings panel', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/extensions/emotions/state', request => (
    request.search.get('character') === 'missing'
      ? stateRoute()
      : stateRoute([{ label: 'joy', url: emotionUrl, mime: 'image/png' }])
  ));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: app.messages });
    await harness.settle();

    const tab = characterEditTabs.find(item => item.id === 'emotions');
    assert.ok(tab);
    assert.ok(!tab.fill);
    assert.equal(tab.icon, 'icon-emotions');
    assert.deepEqual(tab.component.props, ['characterId', 'avatarUrl', 'form']);
    assert.doesNotThrow(() => compile(tab.component.template));
    const baseContext = {
      recordedBase: { prompt: 'new prompt', profile: 'Portrait', seed: 9 },
      savedState: { base: { prompt: 'old prompt', profile: 'Portrait', seed: 1 } }
    };
    assert.equal(tab.component.methods.baseFieldChanged.call(baseContext, 'prompt'), true);
    assert.equal(tab.component.methods.baseFieldChanged.call(baseContext, 'profile'), false);
    assert.equal(tab.component.methods.baseFieldChanged.call(baseContext, 'seed'), true);

    const panel = settingsPanels.find(item => item.id === 'extension:emotions');
    assert.ok(panel);
    assert.equal(panel.component.computed.count.call({}), 28);
    assert.doesNotThrow(() => compile(panel.component.template));

    const tool = registeredTools.find(item => item.name === 'emotion');
    assert.ok(tool);
    assert.equal(tool.inline, true);
    assert.equal(tool.hidden, true);
    assert.equal(tool.core, false);
    assert.equal(tool.enabledByDefault, true);
    assert.match(tool.description, /\{\{getopt::emotions\.labelList\}\}/);
    assert.equal(tool.preview({ emotion: 'Joy' }).data.label, 'joy');
    const calls = parseInlineToolCalls('Hello <emotion>Joy</emotion>', new Map([['emotion', tool]]));
    assert.equal(calls[0].arguments.emotion, 'Joy');
    assert.equal(tool.preview(calls[0].arguments).data.label, 'joy');
    assert.equal(visibleInlineToolText('Hello <emotion>joy</emotion>', registeredTools).trim(), 'Hello');
    assert.equal(visibleInlineToolText('<emotion>joy</emotion>\n\nHello.', registeredTools), 'Hello.');
    const partsMessage = assistantWithEmotion('<emotion>joy</emotion>\n\nHello.', 'joy');
    const firstDisplayText = app.messageDisplayParts(partsMessage).find(part => part.type === 'text');
    assert.equal(firstDisplayText.text, 'Hello.');

    const toolGroup = app.toolGroups.find(group => group.tools.some(item => item.id === 'emotion'));
    assert.ok(toolGroup);
    assert.equal(toolGroup.enabled, true);
    assert.equal(toolGroup.selection, 1);
    assert.equal(handle.api.tools.enabled('emotion'), true);
    assert.equal(app.contextBlockStatus({ kind: 'emotions.reminder' }), '');

    assert.equal(tool.include({ mode: 'generation', chat: app.chatInfo() }), true);
    assert.equal(getOptionValue('emotions.labelList'), 'joy');
    assert.equal(tool.include({ mode: 'continue', chat: app.chatInfo() }), false);
    assert.equal(tool.include({ mode: 'generation', chat: null }), false);
    assert.equal(tool.include({ mode: 'generation', chat: { characterId: 'missing' } }), true);
    assert.ok(app.enabledInlineTools({ mode: 'generation', chat: app.chatInfo() }).some(item => item.name === 'emotion'));
    assert.ok(app.enabledInlineTools({ mode: 'continue', chat: app.chatInfo() }).some(item => item.name === 'emotion'));

    const reminder = contextBlocks.find(item => item.id === 'emotions.reminder');
    assert.ok(reminder);
    assert.equal(reminder.role, 'system');
    assert.equal(reminder.place, 'beforeInput');
    assert.equal(reminder.removable, false);
    assert.deepEqual(reminder.modes, ['generation']);
    assert.equal(reminder.include({ mode: 'generation', chat: app.chatInfo() }), true);
    assert.equal(reminder.include({ mode: 'continue', chat: app.chatInfo() }), false);
    assert.equal(contextPrompts.some(item => item.id.startsWith('emotions.')), false);

    app.toolsDraft.emotion = false;
    assert.equal(handle.api.tools.enabled('emotion'), false);
    assert.equal(app.enabledInlineTools({ mode: 'generation', chat: app.chatInfo() }).some(item => item.name === 'emotion'), false);
    assert.equal(reminder.include({ mode: 'generation', chat: app.chatInfo() }), false);
    assert.equal(app.contextBlockStatus({ kind: 'emotions.reminder' }), '<emotion> tool is disabled');
    delete app.toolsDraft.emotion;
    assert.equal(handle.api.tools.enabled('emotion'), true);

    handle.api.events.emit('chatOpened', { chat: { characterId: 'missing' } });
    await harness.settle();
    assert.equal(tool.include({ mode: 'generation', chat: { characterId: 'missing' } }), false);
    assert.equal(reminder.include({ mode: 'generation', chat: { characterId: 'missing' } }), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('gates the emotion reminder block on available portraits', async () => {
  const env = createBrowserEnvironment();
  let images = [{ label: 'joy', url: emotionUrl, mime: 'image/png' }];
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute(images));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const doc = createDefaultContext();
    app.contextDoc = doc;
    app.ensureContextBlocks(doc);
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: app.messages });
    await harness.settle();
    assert.ok(app.promptLayout({ mode: 'generation' }).blocks.some(block => block.kind === 'emotions.reminder'));

    app.toolsDraft.emotion = false;
    assert.equal(app.promptLayout({ mode: 'generation' }).blocks.some(block => block.kind === 'emotions.reminder'), false);
    delete app.toolsDraft.emotion;

    images = [];
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: app.messages });
    await harness.settle();
    assert.equal(app.promptLayout({ mode: 'generation' }).blocks.some(block => block.kind === 'emotions.reminder'), false);
    assert.equal(app.contextBlockStatus({ kind: 'emotions.reminder' }), 'No emotion portraits');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps meaningful leading whitespace when the tag is not at the start', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute());
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const message = assistantWithEmotion('    indented line\n<emotion>joy</emotion> after', 'joy');
    const text = app.messageDisplayParts(message).find(part => part.type === 'text');
    assert.equal(text.text, '    indented line\n after');

    const tagged = assistantWithEmotion('\n<emotion>joy</emotion>\n\nHello.', 'joy');
    assert.equal(JSON.parse(JSON.stringify(app.messageDisplayParts(tagged))).find(part => part.type === 'text').text, 'Hello.');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('commits staged base, images, and deletions through the tab hooks', async () => {
  const env = createBrowserEnvironment();
  const requests = [];
  env.route('DELETE', '/api/extensions/emotions/image', request => {
    requests.push(`delete:${request.search.get('label')}`);
    return { deleted: request.search.get('label') };
  });
  env.route('POST', '/api/extensions/emotions/image', request => {
    requests.push(`image:${request.json.label}`);
    return { image: { label: request.json.label, url: '/emotions/joy.png' } };
  });
  env.route('POST', '/api/extensions/emotions/base', request => {
    requests.push(`base:${request.json.seed}`);
    return { state: {}, images: [] };
  });
  env.route('GET', '/api/extensions/emotions/state', () => ({
    state: {
      base: { prompt: 'base', seed: 1, profile: 'Portrait', width: 1, height: 1, createdAt: '', url: '/emotions/base.png' }
    },
    images: [{ label: 'joy', url: '/emotions/joy.png' }]
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const tab = characterEditTabs.find(item => item.id === 'emotions');
    const component = tab.component;
    const context = {
      ...component.data.call({}),
      characterId: 'commit-iris',
      deleted: ['sad'],
      draftImages: [{
        label: 'joy',
        base64: 'AAAA',
        mime: 'image/png',
        width: 1,
        height: 1,
        seed: 1,
        prompt: 'base, joy',
        profile: 'Portrait'
      }],
      recordedBase: {
        prompt: 'base',
        seed: 1,
        profile: 'Portrait',
        image: { base64: 'AAAA', mime: 'image/png', width: 1, height: 1 },
        createdAt: 'now'
      },
      ...component.methods
    };
    Object.defineProperty(context, 'baseDirty', {
      get() {
        if (!this.recordedBase) return false;
        if (this.recordedBase.image) return true;
        const saved = this.savedState.base;
        if (!saved) return true;
        return this.recordedBase.prompt !== (saved.prompt || '')
          || this.recordedBase.profile !== (saved.profile || '')
          || this.recordedBase.seed !== saved.seed;
      }
    });
    context.load = component.methods.load.bind(context);
    context.commit = component.methods.commit.bind(context);
    context.isDirty = component.methods.isDirty.bind(context);
    context.cancel = component.methods.cancel.bind(context);

    assert.equal(context.isDirty(), true);
    await context.commit();
    assert.deepEqual(requests, ['delete:sad', 'image:joy', 'base:1']);
    assert.equal(context.isDirty(), false);
    assert.equal(context.deleted.length, 0);
    assert.equal(context.draftImages.length, 0);
    assert.equal(context.recordedBase, null);
    assert.equal(context.preview.src, '/emotions/base.png');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('reads the current emotion state on every chat and message change', async () => {
  const env = createBrowserEnvironment();
  let images = [{ label: 'joy', url: emotionUrl, mime: 'image/png' }];
  let calls = 0;
  env.route('GET', '/api/extensions/emotions/state', () => {
    calls += 1;
    return stateRoute(images);
  });
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl };
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: app.messages });
    await harness.settle();
    const message = canonicalMessage(textMessageFixture('<emotion>joy</emotion> Hello.', { speaker: { name: 'Iris' } }));
    assert.equal(app.messageAvatar(message), emotionUrl);

    images = [];
    handle.api.events.emit('messagesChanged', { chat: app.chatInfo() });
    await harness.settle();
    assert.ok(calls >= 3);
    assert.equal(app.messageAvatar(message), avatarUrl);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps the last mentioned emotion for the portrait until the next one', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute([
    { label: 'joy', url: emotionUrl, mime: 'image/png' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl };
  app.portraitTarget = 'character';
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const message = canonicalMessage(textMessageFixture('<emotion>joy</emotion> Hello.', { speaker: { name: 'Iris' } }));
    const plain = canonicalMessage(textMessageFixture('Hello.', { speaker: { name: 'Iris' } }));
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: [message] });
    await harness.settle();
    assert.equal(app.portraitAvatarUrl, emotionUrl);
    assert.equal(app.portraitHasAvatar, true);

    handle.api.events.emit('messagesChanged', { chat: app.chatInfo(), messages: [message, plain] });
    await harness.settle();
    assert.equal(app.portraitAvatarUrl, emotionUrl);

    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: [plain] });
    await harness.settle();
    assert.equal(app.portraitAvatarUrl, avatarUrl);
    assert.equal(app.portraitHasAvatar, true);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('updates the portrait from the current messages without a change event', async () => {
  const env = createBrowserEnvironment();
  const nervousnessUrl = '/api/extensions/emotions/image?character=iris&label=nervousness&v=2';
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute([
    { label: 'joy', url: emotionUrl, mime: 'image/png' },
    { label: 'nervousness', url: nervousnessUrl, mime: 'image/png' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl };
  app.portraitTarget = 'character';
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    await harness.settle();
    app.messages = [textMessageFixture('<emotion>joy</emotion> Hello.', { speaker: { name: 'Iris' } })];
    assert.equal(app.portraitAvatarUrl, emotionUrl);

    app.messages = [textMessageFixture('<emotion>nervousness</emotion> Hello.', { speaker: { name: 'Iris' } })];
    assert.equal(app.portraitAvatarUrl, nervousnessUrl);

    app.messages = [textMessageFixture('Hello.', { speaker: { name: 'Iris' } })];
    assert.equal(app.portraitAvatarUrl, avatarUrl);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('ignores ghosted messages in the portrait emotion', async () => {
  const env = createBrowserEnvironment();
  const nervousnessUrl = '/api/extensions/emotions/image?character=iris&label=nervousness&v=2';
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute([
    { label: 'joy', url: emotionUrl, mime: 'image/png' },
    { label: 'nervousness', url: nervousnessUrl, mime: 'image/png' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl };
  app.portraitTarget = 'character';
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  const { registerHiddenMessageCheck } = await import('../../../public/message-state-keys.js');
  const disposeHidden = registerHiddenMessageCheck(message => message?.extensions?.['message-ghost']?.ghosted === true);
  try {
    await harness.settle();
    app.messages = [
      textMessageFixture('<emotion>joy</emotion> Hi', { speaker: { name: 'Iris' } }),
      textMessageFixture('<emotion>nervousness</emotion> Ghost', { speaker: { name: 'Iris' }, extensions: { 'message-ghost': { ghosted: true } } })
    ];
    assert.equal(app.portraitAvatarUrl, emotionUrl);

    app.messages = [
      textMessageFixture('<emotion>nervousness</emotion> First', { speaker: { name: 'Iris' } }),
      textMessageFixture('<emotion>joy</emotion> Ghost', { speaker: { name: 'Iris' }, extensions: { 'message-ghost': { ghosted: true } } })
    ];
    assert.equal(app.portraitAvatarUrl, nervousnessUrl);
  } finally {
    disposeHidden();
    await handle.close();
    await harness.dispose();
  }
});

test('leaves out the message being swiped and uses the new swipe text after saving', async () => {
  const env = createBrowserEnvironment();
  const nervousnessUrl = '/api/extensions/emotions/image?character=iris&label=nervousness&v=2';
  const angerUrl = '/api/extensions/emotions/image?character=iris&label=anger&v=3';
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute([
    { label: 'joy', url: emotionUrl, mime: 'image/png' },
    { label: 'nervousness', url: nervousnessUrl, mime: 'image/png' },
    { label: 'anger', url: angerUrl, mime: 'image/png' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl };
  app.portraitTarget = 'character';
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    await harness.settle();
    app.messages = [
      textMessageFixture('<emotion>joy</emotion> Hi', { speaker: { name: 'Iris' } }),
      textMessageFixture('<emotion>nervousness</emotion> Old swipe', { speaker: { name: 'Iris' } })
    ];
    app.isGenerating = true;
    app.swipeTargetIndex = 1;
    assert.equal(app.portraitAvatarUrl, emotionUrl);

    app.streamingParts = [{ type: 'text', text: '<emotion>anger</emotion> New swipe' }];
    assert.equal(app.portraitAvatarUrl, angerUrl);

    app.isGenerating = false;
    app.swipeTargetIndex = null;
    app.streamingParts = [];
    app.messages = [
      textMessageFixture('<emotion>joy</emotion> Hi', { speaker: { name: 'Iris' } }),
      canonicalMessage(textMessageFixture('<emotion>anger</emotion> New swipe', { speaker: { name: 'Iris' } }))
    ];
    assert.equal(app.portraitAvatarUrl, angerUrl);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('shows the streaming emotion on the portrait as soon as it arrives', async () => {
  const env = createBrowserEnvironment();
  const nervousnessUrl = '/api/extensions/emotions/image?character=iris&label=nervousness&v=2';
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute([
    { label: 'joy', url: emotionUrl, mime: 'image/png' },
    { label: 'nervousness', url: nervousnessUrl, mime: 'image/png' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl };
  app.portraitTarget = 'character';
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const message = canonicalMessage(textMessageFixture('<emotion>nervousness</emotion> Hello.', { speaker: { name: 'Iris' } }));
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: [message] });
    await harness.settle();
    assert.equal(app.portraitAvatarUrl, nervousnessUrl);

    app.isGenerating = true;
    app.streamingParts = [{ type: 'text', text: '<emotion>joy</emotion> Next reply.' }];
    assert.equal(app.portraitAvatarUrl, emotionUrl);

    app.isGenerating = false;
    app.streamingParts = [];
    assert.equal(app.portraitAvatarUrl, nervousnessUrl);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps the last mentioned emotion for untagged messages', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute([
    { label: 'joy', url: emotionUrl, mime: 'image/png' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl };
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const before = canonicalMessage(textMessageFixture('Before any emotion.', { speaker: { name: 'Iris' } }));
    const tagged = canonicalMessage(textMessageFixture('<emotion>joy</emotion> Hello.', { speaker: { name: 'Iris' } }));
    const after = canonicalMessage(textMessageFixture('After the emotion.', { speaker: { name: 'Iris' } }));
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: [before, tagged, after] });
    await harness.settle();
    assert.equal(app.messageAvatar(before, 0), avatarUrl);
    assert.equal(app.messageAvatar(tagged, 1), emotionUrl);
    assert.equal(app.messageAvatar(after, 2), emotionUrl);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('uses the emotion portrait as the message avatar and falls back without one', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute([
    { label: 'joy', url: emotionUrl, mime: 'image/png' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: true, avatarUrl };
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: app.messages });
    await harness.settle();
    const message = canonicalMessage(textMessageFixture('<emotion>joy</emotion> Hello.', { speaker: { name: 'Iris' } }));
    const plain = canonicalMessage(textMessageFixture('Hello.', { speaker: { name: 'Iris' } }));
    const missing = canonicalMessage(textMessageFixture('<emotion>anger</emotion> Hello.', { speaker: { name: 'Iris' } }));

    assert.equal(app.messageAvatar(message), emotionUrl);
    assert.equal(app.messageAvatar(plain), avatarUrl);
    assert.equal(app.messageAvatar(missing), avatarUrl);

    app.messages = [message, plain];
    const segments = app.messageSegments(message, 0);
    assert.equal(app.segmentAvatarUrl(segments[0]), emotionUrl);

    const bob = {
      speaker: { id: 'bob', name: 'Bob', avatarUrl: '/api/characters/bob/avatar?v=1' },
      message: { ...message, name: 'Bob' },
      parts: []
    };
    assert.equal(app.segmentAvatarUrl(bob), '/api/characters/bob/avatar?v=1');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('puts the emotion basics in the macro definition and a system reminder in the prompt', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute([
    { label: 'joy', url: emotionUrl, mime: 'image/png' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.providers = [{ id: 'test', merge: { adjacent: 'keep' } }];
  app.activeProviderId = 'test';
  app.messages = [textMessageFixture('Hi', { name: 'Reader', role: 'user' })];
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const doc = createDefaultContext();
    app.contextDoc = doc;
    app.ensureContextBlocks(doc);
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: app.messages });
    await harness.settle();

    const built = await app.assemblePrompt({ mode: 'generation' });
    const definition = built.messages.find(message => typeof message.content === 'string' && message.content.includes('emotion:'));
    assert.ok(definition);
    assert.match(definition.content, /Choose exactly one label from: joy\./);
    assert.match(definition.content, /Example: <emotion>joy<\/emotion>/);
    assert.ok(built.messages.some(message => (
      typeof message.content === 'string'
      && message.content.includes('Record the speaking character\'s emotion with an <emotion> tag')
    )));
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('records the prompt and profile that produced the accepted base', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute());
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const tab = characterEditTabs.find(item => item.id === 'emotions');
    const component = tab.component;
    const context = {
      ...component.data.call({}),
      canUse: true,
      prompt: 'edited prompt',
      profile: 'Edited profile',
      seed: '',
      preview: {
        src: 'data:image/png;base64,AAAA',
        prompt: 'generated prompt',
        profile: 'Portrait',
        seed: 4,
        base64: 'AAAA',
        mime: 'image/png',
        width: 1,
        height: 1
      },
      seedValue: component.methods.seedValue,
      stagePreviewAvatar: async () => {}
    };
    await component.methods.useBase.call(context, false);
    assert.equal(context.recordedBase.prompt, 'generated prompt');
    assert.equal(context.recordedBase.profile, 'Portrait');
    assert.equal(context.recordedBase.seed, 4);
    assert.equal(context.prompt, 'generated prompt');
    assert.equal(context.profile, 'Portrait');
    assert.equal(context.seed, '4');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('does not commit staged emotions while generation is running', async () => {
  const env = createBrowserEnvironment();
  const requests = [];
  env.route('POST', '/api/extensions/emotions/image', request => {
    requests.push(request.path);
    return { image: { label: request.json.label, url: '/emotions/joy.png' } };
  });
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute());
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const tab = characterEditTabs.find(item => item.id === 'emotions');
    const context = {
      ...tab.component.data.call({}),
      characterId: 'iris',
      running: true,
      draftImages: [{ label: 'joy', base64: 'AAAA', mime: 'image/png', prompt: 'p', profile: 'P' }],
      isDirty: () => true
    };
    await tab.component.methods.commit.call(context);
    assert.deepEqual(requests, []);
    assert.equal(context.draftImages.length, 1);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('attributes a multi-speaker message emotion to each speaking character', async () => {
  const env = createBrowserEnvironment();
  const angerUrl = '/api/extensions/emotions/image?character=iris&label=anger&v=3';
  const joyUrl = '/api/extensions/emotions/image?character=iris&label=joy&v=2';
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute([
    { label: 'anger', url: angerUrl, mime: 'image/png' },
    { label: 'joy', url: joyUrl, mime: 'image/png' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.chatHeader = {
    name: 'Group',
    chat_metadata: {
      group: {
        characters: [
          { id: 'iris', name: 'Iris' },
          { id: 'bob', name: 'Bob' }
        ]
      }
    }
  };
  app.portraitTarget = 'character';
  const message = canonicalMessage(textMessageFixture('<speaker>Bob</speaker>\n<emotion>anger</emotion> Bob speaks.\n<speaker>Iris</speaker>\n<emotion>joy</emotion> Iris speaks.', { speaker: { id: 'bob', name: 'Bob' } }));
  app.messages = [message];
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: [message] });
    await harness.settle();
    assert.equal(app.portraitAvatarUrl, joyUrl);

    const segments = app.messageSegments(message, 0);
    const bob = segments.find(segment => segment.speaker?.id === 'bob');
    const iris = segments.find(segment => segment.speaker?.id === 'iris');
    assert.equal(app.segmentAvatarUrl(bob, 0), angerUrl);
    assert.equal(app.segmentAvatarUrl(iris, 0), joyUrl);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('sends prompt inference without tools', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute());
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'a portrait of a woman' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const tab = characterEditTabs.find(item => item.id === 'emotions');
    const context = {
      ...tab.component.data.call({}),
      form: { description: 'A radio operator.' },
      prompt: '',
      controller: null,
      cancelRemove: null,
      inferring: false,
      generatingBase: false,
      running: false
    };
    await tab.component.methods.inferPrompt.call(context, 'character');
    const request = harness.requests('POST', '/api/generate')[0];
    assert.equal(request.json.tools, undefined);
    assert.equal(request.json.tool_choice, undefined);
    assert.equal(context.prompt, 'a portrait of a woman');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('restores the previous prompt when inference is cancelled before any token', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/extensions/emotions/state', () => stateRoute());
  env.route('POST', '/api/generate', () => new Response(new ReadableStream({
    start(controller) {
      const error = new Error('The operation was aborted');
      error.name = 'AbortError';
      controller.error(error);
    }
  }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } }));
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const tab = characterEditTabs.find(item => item.id === 'emotions');
    const context = {
      ...tab.component.data.call({}),
      form: { description: 'A radio operator.' },
      prompt: 'a previous portrait',
      controller: null,
      cancelRemove: null,
      inferring: false,
      generatingBase: false,
      running: false
    };
    await tab.component.methods.inferPrompt.call(context, 'character');
    assert.equal(context.prompt, 'a previous portrait');
    assert.equal(context.inferring, false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps loading until the current character state arrives', async () => {
  const env = createBrowserEnvironment();
  const pending = new Map();
  env.route('GET', '/api/extensions/emotions/state', request => new Promise((resolve, reject) => {
    pending.set(request.search.get('character'), { resolve, reject });
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const tab = characterEditTabs.find(item => item.id === 'emotions');
    const context = {
      ...tab.component.data.call({}),
      ...tab.component.methods,
      characterId: 'first'
    };
    const first = context.load();
    context.characterId = 'second';
    const second = context.load();
    pending.get('first').resolve(stateRoute());
    await first;
    assert.equal(context.loading, true);
    pending.get('second').resolve(stateRoute());
    await second;
    assert.equal(context.loading, false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('ignores a stale load error after switching characters', async () => {
  const env = createBrowserEnvironment();
  const pending = new Map();
  env.route('GET', '/api/extensions/emotions/state', request => new Promise((resolve, reject) => {
    pending.set(request.search.get('character'), { resolve, reject });
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'emotions', { name: 'Emotions' });
  try {
    const tab = characterEditTabs.find(item => item.id === 'emotions');
    const context = {
      ...tab.component.data.call({}),
      ...tab.component.methods,
      characterId: 'first'
    };
    const first = context.load();
    context.characterId = 'second';
    const second = context.load();
    pending.get('first').reject(new Error('old failure'));
    await first;
    assert.equal(context.loadError, '');
    pending.get('second').resolve(stateRoute());
    await second;
    assert.equal(context.loadError, '');
    assert.equal(context.loading, false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
