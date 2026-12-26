import { test } from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { computed, reactive } from 'vue';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { characterFormFromCard } from '../../../public/forms.js';
import { characterEditTabs, settingsPanels } from '../../../public/extension-core/registry.js';
import { normalizeSettings } from '../settings.js';
import { canonicalMessages,
  textMessageFixture
} from '../../../tests/support/message-fixtures.js';

function settingsStub(values = {}) {
  return { applied: reactive(normalizeSettings(values)) };
}

function createInstance(component, props) {
  const state = reactive({ ...component.data.call(null), ...props });
  for (const [name, definition] of Object.entries(component.computed || {})) {
    const getter = typeof definition === 'function' ? definition : definition.get;
    const value = computed(() => getter.call(state));
    Object.defineProperty(state, name, {
      enumerable: true,
      configurable: true,
      get: () => value.value
    });
  }
  for (const [name, method] of Object.entries(component.methods || {})) {
    state[name] = method.bind(state);
  }
  return state;
}

function characterSettings(env, characterId) {
  let settings = {};
  env.route('GET', `/api/characters/${characterId}/settings`, () => ({ settings }));
  env.route('PUT', `/api/characters/${characterId}/settings`, request => {
    settings = request.json.settings;
    return { settings };
  });
  return {
    get value() {
      return settings;
    }
  };
}

function editRoutes(env, toolCalls) {
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        ...toolCalls,
        { type: 'done', finishReason: 'tool_calls' }
      ]);
    }
    return streamResponse([
      { type: 'delta', text: 'Updated the card.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
}

test('registers the AI edit character tab from the extension', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const tab = characterEditTabs.find(item => item.id === 'aiedit');
    assert.equal(tab.label, 'AI edit');
    assert.equal(tab.description, 'Revise this card with an AI assistant.');
    assert.equal(tab.icon, 'icon-char-ai');
    assert.equal(tab.component.name, 'AiEditTab');
    assert.equal(tab.component.props.form.required, true);
    assert.equal(tab.component.props.characterId.type, String);

    const panel = settingsPanels.find(item => item.id === 'extension:aiedit');
    assert.ok(panel);
    assert.equal(panel.label, 'aiedit');
    assert.equal(panel.category, '');
    assert.deepEqual(panel.fields.map(field => field.path), [
      'writable', 'extraInstructions', 'maxToolRounds', 'sourceChars', 'toolResultChars', 'avatarDefault'
    ]);
    assert.equal(panel.settings.applied.maxToolRounds, 50);
    assert.equal(panel.settings.applied.writable.lorebook, false);
    assert.equal(panel.settings.applied.writable.description, true);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('applies the writable setting to tool writes', async () => {
  const env = createBrowserEnvironment();
  editRoutes(env, [
    { type: 'tool_call', index: 0, id: 'call_0', name: 'write_file', argumentsDelta: '{"path":"character/description.txt","content":"Nope."}' }
  ]);
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris', description: 'Old.' });
    const component = ext.module.createComponent(ext.api, settingsStub({ writable: { description: false } }));
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();
    app.input = 'Change it.';
    await app.send();

    assert.equal(form.description, 'Old.');
    const tool = app.timeline.find(item => item.type === 'tool');
    assert.equal(tool.status, 'Failed');
    assert.match(tool.result, /turned off/);
    const prompt = harness.requests('POST', '/api/generate')[0].json.messages[0].content;
    assert.match(prompt, /character\/description\.txt: Description \(read-only\)/);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('applies extra instructions and rebuilds the prompt when they change', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Done.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const stub = settingsStub({ extraInstructions: 'Keep it short.' });
    const app = createInstance(ext.module.createComponent(ext.api, stub), { form, original: null, characterId: 'iris' });
    await app.loadState();

    app.input = 'Start.';
    await app.send();
    const first = harness.requests('POST', '/api/generate').at(-1).json.messages[0].content;
    assert.match(first, /Extra instructions from the user:\nKeep it short\./);

    stub.applied.extraInstructions = 'Use long prose.';
    app.input = 'Again.';
    await app.send();
    const requests = harness.requests('POST', '/api/generate');
    const second = requests.at(-1).json.messages[0].content;
    assert.match(second, /Extra instructions from the user:\nUse long prose\./);
    assert.doesNotMatch(second, /Keep it short\./);
    assert.notEqual(second, first);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('stops after the configured tool round limit', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'tool_call', index: 0, id: 'call_0', name: 'list_files', argumentsDelta: '{}' },
    { type: 'done', finishReason: 'tool_calls' }
  ]));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const app = createInstance(ext.module.createComponent(ext.api, settingsStub({ maxToolRounds: 1 })), {
      form,
      original: null,
      characterId: 'iris'
    });
    await app.loadState();
    app.conversation = [{ role: 'user', content: 'Loop.' }];
    await app.runTurn();

    assert.equal(harness.requests('POST', '/api/generate').length, 1);
    assert.equal(app.error, 'Tool call limit reached.');
    assert.equal(app.conversation.at(-1).role, 'tool');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('honors the avatar default when a conversation starts', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/vision-support', () => ({ provider: 'generic', model: 'vision-model', vision: true }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Done.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api, settingsStub({ avatarDefault: 'off' }));
    const app = createInstance(component, {
      form,
      original: null,
      characterId: 'iris',
      avatarUrl: 'data:image/png;base64,AAAA'
    });
    await app.loadState();
    assert.equal(app.showAvatar, false);

    app.conversation = [{ role: 'user', content: 'Old.' }];
    app.showAvatar = true;
    await app.clearConversation();
    assert.equal(app.showAvatar, false);

    app.input = 'Describe the card.';
    await app.send();
    const request = harness.requests('POST', '/api/generate')[0];
    assert.equal(request.json.messages[1].content, 'Describe the card.');
    assert.doesNotMatch(request.json.messages[0].content, /Avatar image:/);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('drops a stored prompt built with different settings', async () => {
  const env = createBrowserEnvironment();
  const storage = characterSettings(env, 'iris');
  storage.value.aiedit = {
    conversation: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello.' }],
    prompt: 'Old prompt',
    promptSettings: 'stale'
  };
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const app = createInstance(ext.module.createComponent(ext.api), { form, original: null, characterId: 'iris' });
    await app.loadState();
    assert.equal(app.conversation.length, 2);
    assert.equal(app.prompt, '');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('shows reasoning according to the reasoning mode', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const instance = createInstance(ext.module.createComponent(ext.api), { form, original: null, characterId: 'iris' });
    assert.equal(instance.reasoningExpanded({}), false);
    assert.equal(instance.reasoningExpanded({ open: true }), true);
    instance.reasoningMode = 'always';
    assert.equal(instance.reasoningExpanded({}), true);
    instance.reasoningMode = 'hidden';
    assert.equal(instance.reasoningExpanded({ open: true }), true);

    instance.appendLive('reasoning', 'Thinking.');
    assert.equal(instance.timeline.at(-1).type, 'reasoning');
    assert.equal(instance.timeline.at(-1).open, true);
    instance.appendLive('text', 'Answer.');
    assert.equal(instance.timeline.at(-1).open, undefined);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('writes card files during a run and persists the conversation', async () => {
  const env = createBrowserEnvironment();
  editRoutes(env, [
    { type: 'tool_call', index: 0, id: 'call_0', name: 'write_file', argumentsDelta: '{"path":"character/description.txt","content":"A warm cook."}' },
    { type: 'tool_call', index: 1, id: 'call_1', name: 'write_file', argumentsDelta: '{"path":"character/tags.txt","content":"cook\\nkind"}' }
  ]);
  const storage = characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris', description: 'Old.' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, {
      form,
      original: null,
      characterId: 'iris',
      lorebook: null,
      setLorebook: null
    });
    await app.loadState();

    app.input = 'Make her a cook.';
    await app.send();

    assert.equal(app.error, '');
    assert.equal(form.description, 'A warm cook.');
    assert.equal(form.tags, 'cook, kind');
    assert.equal(app.running, false);
    assert.equal(app.timeline.some(item => item.type === 'tool' && item.name === 'write_file' && item.status === 'Done'), true);
    assert.deepEqual(app.timeline.map(item => item.type), ['user', 'tool', 'tool', 'text']);
    assert.equal(app.timeline[app.timeline.length - 1].text, 'Updated the card.');

    const requests = harness.requests('POST', '/api/generate');
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0].json.tools.map(tool => tool.function.name), [
      'list_files', 'read_file', 'search_files', 'write_file', 'replace_in_file', 'replace_lines', 'delete_file', 'finish'
    ]);
    assert.match(requests[0].json.messages[0].content, /character\/description\.txt/);
    assert.equal(requests[1].json.messages[0].content, requests[0].json.messages[0].content);

    assert.ok(storage.value.aiedit);
    assert.equal(storage.value.aiedit.conversation.filter(message => message.role === 'user').length, 1);
    assert.equal(storage.value.aiedit.sources.length, 0);
    assert.equal(storage.value.aiedit.prompt, requests[0].json.messages[0].content);

    app.conversation = [];
    await app.loadState();
    assert.equal(app.timeline.filter(item => item.type === 'tool').length, 2);
    assert.equal(app.timeline[app.timeline.length - 1].text, 'Updated the card.');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('shows and runs each tool call before the stream ends', async () => {
  const env = createBrowserEnvironment();
  const encoder = new TextEncoder();
  let stream;
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return new Response(new ReadableStream({
        start(controller) {
          stream = controller;
        }
      }), { headers: { 'content-type': 'application/x-ndjson' } });
    }
    return streamResponse([
      { type: 'delta', text: 'Done.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris', description: 'Old.' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    app.input = 'Rewrite it live.';
    const sending = app.send();
    await harness.settle();
    assert.ok(stream);
    assert.equal(app.timeline.some(item => item.type === 'tool'), false);

    stream.enqueue(encoder.encode(`${JSON.stringify({
      type: 'tool_call',
      index: 0,
      id: 'call_0',
      name: 'write_file',
      argumentsDelta: '{"path":"character/description.txt","content":"Live."}'
    })}\n`));
    await harness.settle();

    assert.equal(form.description, 'Live.');
    assert.equal(app.running, true);
    const live = app.timeline.find(item => item.type === 'tool');
    assert.equal(live.name, 'write_file');
    assert.equal(live.status, 'Done');
    assert.equal(live.arguments, '{"path":"character/description.txt","content":"Live."}');

    stream.enqueue(encoder.encode(`${JSON.stringify({ type: 'done', finishReason: 'tool_calls' })}\n`));
    stream.close();
    await sending;

    assert.equal(app.error, '');
    assert.equal(app.timeline.some(item => item.type === 'tool' && item.status === 'Done'), true);
    assert.equal(app.timeline.at(-1).text, 'Done.');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('shows multiple streamed tool calls as each chunk arrives before the stream ends', async () => {
  const env = createBrowserEnvironment();
  const encoder = new TextEncoder();
  let stream;
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return new Response(new ReadableStream({
        start(controller) {
          stream = controller;
        }
      }), { headers: { 'content-type': 'application/x-ndjson' } });
    }
    return streamResponse([
      { type: 'delta', text: 'Done.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris', description: 'Old.' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    const push = async event => {
      stream.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      await harness.settle();
    };
    const tools = () => app.timeline.filter(item => item.type === 'tool');

    app.input = 'Rewrite it live.';
    const sending = app.send();
    await harness.settle();
    assert.equal(tools().length, 0);

    await push({ type: 'tool_call', index: 0, id: 'call_0', name: 'write_file', argumentsDelta: '{"path":"character/description.txt","content":"First ' });
    assert.equal(tools().length, 1);
    assert.equal(tools()[0].status, 'Running');
    assert.equal(tools()[0].arguments, '{"path":"character/description.txt","content":"First ');
    assert.equal(form.description, 'Old.');

    await push({ type: 'tool_call', index: 0, argumentsDelta: 'file."}' });
    assert.equal(tools()[0].status, 'Done');
    assert.equal(form.description, 'First file.');

    await push({ type: 'tool_call', index: 1, id: 'call_1', name: 'write_file', argumentsDelta: '{"path":"character/tags.txt","content":"brave' });
    assert.equal(tools().length, 2);
    assert.equal(tools()[1].name, 'write_file');
    assert.equal(tools()[1].status, 'Running');
    assert.equal(tools()[1].arguments, '{"path":"character/tags.txt","content":"brave');
    assert.equal(form.tags, '');
    assert.equal(tools()[0].status, 'Done');

    await push({ type: 'tool_call', index: 1, argumentsDelta: '\\nkind"}' });
    assert.equal(tools()[1].status, 'Done');
    assert.equal(form.tags, 'brave, kind');
    assert.equal(app.running, true);

    await push({ type: 'done', finishReason: 'tool_calls' });
    stream.close();
    await sending;

    assert.equal(app.error, '');
    assert.deepEqual(app.timeline.map(item => item.type), ['user', 'tool', 'tool', 'text']);
    assert.equal(app.timeline[1].result, 'Wrote character/description.txt.');
    assert.equal(app.timeline[2].result, 'Wrote character/tags.txt.');
    assert.equal(app.timeline.at(-1).text, 'Done.');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('shows a streamed tool call before its name arrives and runs it once complete', async () => {
  const env = createBrowserEnvironment();
  const encoder = new TextEncoder();
  let stream;
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return new Response(new ReadableStream({
        start(controller) {
          stream = controller;
        }
      }), { headers: { 'content-type': 'application/x-ndjson' } });
    }
    return streamResponse([
      { type: 'delta', text: 'Finished.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris', description: 'Old.' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    const push = async event => {
      stream.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      await harness.settle();
    };

    app.input = 'Write it.';
    const sending = app.send();
    await harness.settle();

    await push({ type: 'tool_call', index: 0, id: 'call_0', argumentsDelta: '{"path":"character/description.txt",' });
    assert.equal(app.timeline.length, 2);
    const live = app.timeline[1];
    assert.equal(live.type, 'tool');
    assert.equal(live.name, '');
    assert.equal(live.status, 'Running');
    assert.equal(live.arguments, '{"path":"character/description.txt",');
    assert.equal(form.description, 'Old.');

    await push({ type: 'tool_call', index: 0, name: 'write_file', argumentsDelta: '"content":"Named later."}' });
    assert.equal(live.name, 'write_file');
    assert.equal(live.status, 'Done');
    assert.equal(live.result, 'Wrote character/description.txt.');
    assert.equal(form.description, 'Named later.');
    assert.equal(app.running, true);

    await push({ type: 'done', finishReason: 'tool_calls' });
    stream.close();
    await sending;

    assert.equal(app.error, '');
    assert.deepEqual(app.timeline.map(item => item.type), ['user', 'tool', 'text']);
    assert.equal(app.timeline[1].result, 'Wrote character/description.txt.');
    assert.equal(app.timeline.at(-1).text, 'Finished.');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('keeps the system prompt stable across edits until the chat is cleared', async () => {
  const env = createBrowserEnvironment();
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'tool_call', index: 0, id: 'call_0', name: 'write_file', argumentsDelta: '{"path":"character/description.txt","content":"A warm cook."}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]);
    }
    return streamResponse([
      { type: 'delta', text: 'Updated the card.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const storage = characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris', description: 'Old.' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    app.input = 'Make her a cook.';
    await app.send();
    const first = harness.requests('POST', '/api/generate')[0].json.messages[0].content;
    assert.match(first, /character\/description\.txt \(4 bytes, 1 lines\)/);
    assert.equal(app.prompt, first);
    assert.equal(storage.value.aiedit.prompt, first);

    app.input = 'Make her a baker.';
    await app.send();
    const second = harness.requests('POST', '/api/generate').at(-1).json.messages[0].content;
    assert.equal(second, first);

    await app.clearConversation();
    assert.equal(app.prompt, '');
    app.input = 'Start over.';
    await app.send();
    const third = harness.requests('POST', '/api/generate').at(-1).json.messages[0].content;
    assert.match(third, /character\/description\.txt \(12 bytes, 1 lines\)/);
    assert.notEqual(third, first);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('keeps the initial message identical after later turns', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/vision-support', () => ({ provider: 'generic', model: 'vision-model', vision: true }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Done.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, {
      form,
      original: null,
      characterId: 'iris',
      avatarUrl: 'data:image/png;base64,AAAA'
    });
    await app.loadState();

    app.input = 'Describe the avatar.';
    await app.send();
    app.input = 'Now change her hair.';
    await app.send();

    const requests = harness.requests('POST', '/api/generate');
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].json.messages[1].content, requests[0].json.messages[1].content);
    assert.equal(requests[1].json.messages[0].content, requests[0].json.messages[0].content);
    assert.equal(requests[1].json.messages[1].content[1].type, 'image_url');
    assert.equal((JSON.stringify(requests[1].json.messages).match(/"type":"image_url"/g) || []).length, 1);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('sends the previous turn reasoning with the next request', async () => {
  const env = createBrowserEnvironment();
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'reasoning', text: 'Check the card first.' },
        { type: 'delta', text: 'Done.' },
        { type: 'done', finishReason: 'stop' }
      ]);
    }
    return streamResponse([
      { type: 'delta', text: 'Changed.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const app = createInstance(ext.module.createComponent(ext.api), { form, original: null, characterId: 'iris' });
    await app.loadState();

    app.input = 'Look at the card.';
    await app.send();
    app.input = 'Now change her hair.';
    await app.send();

    const requests = harness.requests('POST', '/api/generate');
    assert.equal(requests.length, 2);
    const assistant = requests[1].json.messages.find(message => message.role === 'assistant');
    assert.equal(assistant.reasoning_content, 'Check the card first.');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('rebuilds the system prompt when sources change', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Done.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    app.input = 'Start.';
    await app.send();
    const first = harness.requests('POST', '/api/generate').at(-1).json.messages[0].content;
    assert.doesNotMatch(first, /source\/hana/);

    app.upsertCharacterSource({ id: 'hana', name: 'Hana', description: 'A cook.' });
    assert.equal(app.prompt, '');
    await app.saveState();

    app.input = 'Use Hana.';
    await app.send();
    const second = harness.requests('POST', '/api/generate').at(-1).json.messages[0].content;
    assert.match(second, /source\/hana: Hana/);
    assert.notEqual(second, first);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('rejects source writes and reports tool errors back to the model', async () => {
  const env = createBrowserEnvironment();
  editRoutes(env, [
    { type: 'tool_call', index: 0, id: 'call_0', name: 'write_file', argumentsDelta: '{"path":"source/chat.txt","content":"Nope"}' }
  ]);
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();
    app.input = 'Try it.';
    await app.send();
    assert.equal(app.timeline.find(item => item.type === 'tool').status, 'Failed');
    assert.match(app.timeline.find(item => item.type === 'tool').result, /read-only/);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('attaches plaintext files and pasted text as sources', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Used the notes.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const storage = characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    app.prompt = 'Frozen prompt';
    app.promptSettings = app.promptSettingsKey;
    await app.attachTextFiles({
      target: {
        files: [new File(['# Notes\nA cold kingdom.'], 'world-notes.md', { type: 'text/markdown' })],
        value: 'world-notes.md'
      }
    });
    assert.equal(app.error, '');
    assert.equal(app.sources.length, 1);
    const fileSource = app.sources[0];
    assert.equal(fileSource.kind, 'plaintext');
    assert.equal(fileSource.label, 'world-notes');
    assert.equal(fileSource.path, 'source/text/world-notes');
    assert.equal(fileSource.fileName, 'world-notes.md');
    assert.equal(fileSource.files['world-notes.md'], '# Notes\nA cold kingdom.');
    assert.equal(app.prompt, '');
    assert.equal(app.sourceMeta(fileSource), 'world-notes.md · 23 characters');
    assert.equal(storage.value.aiedit.sources[0].kind, 'plaintext');

    app.prompt = 'Frozen prompt';
    app.promptSettings = app.promptSettingsKey;
    app.openPasteText();
    app.pastedLabel = 'Voice guide';
    app.pastedText = 'Keep sentences short.';
    await app.addPastedText();
    assert.equal(app.pastingText, false);
    assert.equal(app.pastedText, '');
    assert.equal(app.sources.length, 2);
    const pastedSource = app.sources[1];
    assert.equal(pastedSource.kind, 'plaintext');
    assert.equal(pastedSource.label, 'Voice guide');
    assert.equal(pastedSource.path, 'source/text/Voice guide');
    assert.equal(pastedSource.fileName, 'text.txt');
    assert.equal(pastedSource.files['text.txt'], 'Keep sentences short.');
    assert.equal(app.prompt, '');
    assert.equal(storage.value.aiedit.sources.length, 2);

    app.conversation = [{ role: 'user', content: 'Use the attached notes.' }];
    await app.runTurn();
    const request = harness.requests('POST', '/api/generate').at(-1);
    const prompt = request.json.messages[0].content;
    assert.match(prompt, /source\/text\/world-notes\/world-notes\.md: plain text "world-notes"/);
    assert.match(prompt, /source\/text\/Voice guide\/text\.txt: plain text "Voice guide"/);
    assert.match(prompt, /attached text files are reference material/);

    app.prompt = 'Frozen prompt';
    await app.attachTextFiles({
      target: {
        files: [new File([''], 'empty.txt', { type: 'text/plain' })],
        value: 'empty.txt'
      }
    });
    assert.equal(app.error, 'empty.txt: Text is empty.');
    assert.equal(app.sources.length, 2);

    await app.removeSource(fileSource);
    assert.equal(app.sources.length, 1);
    assert.equal(app.sources[0].label, 'Voice guide');
    assert.equal(storage.value.aiedit.sources.length, 1);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('attaches a chat and its characters as separate sources', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters', () => ({
    characters: [{ id: 'hana', name: 'Hana', hasAvatar: false, creatorNotes: 'A cook.', hasCard: true }],
    total: 1,
    allTotal: 1,
    page: 1,
    pageCount: 1,
    deletedCount: 0,
    personas: []
  }));
  env.route('GET', '/api/characters/hana', () => ({
    character: { id: 'hana', name: 'Hana', description: 'A cook.', tags: ['cook'] }
  }));
  env.route('GET', '/api/characters/hana/chats', () => ({
    chats: [{ name: 'Campfire', messageCount: 2, lastMessage: 'Hello there.' }]
  }));
  env.route('GET', '/api/characters/hana/chats/Campfire', () => ({
    header: { chat_metadata: {} },
    messages: canonicalMessages([
      textMessageFixture('Hana hums while baking.', { speaker: { name: 'Hana' } }),
      textMessageFixture('Hello there.', { name: 'User', role: 'user' })
    ])
  }));
  const storage = characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    const picking = app.openPicker();
    await harness.settle();
    assert.equal(harness.app.referencePickMode, 'character');
    assert.equal(harness.app.characterPanelOpen, true);
    assert.equal(harness.app.chatPanelOpen, true);
    assert.equal(harness.app.sidebarTab, 'chats');

    await harness.app.loadCharacters();
    await harness.app.chooseReferenceCharacter(harness.app.characters[0]);
    assert.equal(harness.app.referencePickMode, 'chat');
    assert.deepEqual(harness.app.referenceChats.map(chat => chat.name), ['Campfire']);

    harness.app.pickReferenceChat(harness.app.referenceChats[0]);
    await picking;
    assert.equal(harness.app.referencePickMode, '');
    assert.equal(app.sources.length, 2);
    const chatSource = app.sources.find(source => source.chatName);
    const characterSource = app.sources.find(source => !source.chatName);
    assert.equal(chatSource.path, 'source/hana');
    assert.equal(chatSource.chatFile, 'chat.txt');
    assert.equal(characterSource.path, 'source/hana');
    assert.equal(characterSource.chatFile, '');
    assert.equal(chatSource.characterName, 'Hana');
    assert.equal(chatSource.chatName, 'Campfire');
    assert.deepEqual(Object.keys(chatSource.files), ['chat.txt']);
    assert.match(chatSource.files['chat.txt'], /Hana hums while baking/);
    assert.equal(characterSource.files['description.txt'], 'A cook.');
    assert.match(characterSource.files['tags.txt'], /cook/);
    assert.ok(storage.value.aiedit.sources.length === 2);

    app.conversation = [{ role: 'user', content: 'Use the attached chat.' }];
    await app.runTurn();
    const request = harness.requests('POST', '/api/generate').at(-1);
    assert.match(request.json.messages[0].content, /Source characters:\n- source\/hana: Hana/);
    assert.match(request.json.messages[0].content, /source\/hana\/chat\.txt/);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('attaches every character from a group chat separately', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters', () => ({
    characters: [{ id: 'hana', name: 'Hana', hasAvatar: false, hasCard: true }],
    total: 1,
    allTotal: 1,
    page: 1,
    pageCount: 1,
    deletedCount: 0,
    personas: []
  }));
  env.route('GET', '/api/characters/hana', () => ({
    character: { id: 'hana', name: 'Hana', description: 'A cook.', tags: ['cook'] }
  }));
  env.route('GET', '/api/characters/bob', () => ({
    character: { id: 'bob', name: 'Bob', description: 'A baker.', tags: ['baker'] }
  }));
  env.route('GET', '/api/characters/hana/chats', () => ({
    chats: [{ name: 'Group', messageCount: 2, lastMessage: 'Hello there.' }]
  }));
  env.route('GET', '/api/characters/hana/chats/Group', () => ({
    header: { chat_metadata: {} },
    group: {
      characters: [
        { id: 'hana', name: 'Hana' },
        { id: 'bob', name: 'Bob' }
      ]
    },
    messages: canonicalMessages([
      textMessageFixture('Hana hums while baking.', { speaker: { name: 'Hana' } }),
      textMessageFixture('Bob brings the bread.', { speaker: { name: 'Bob' } })
    ])
  }));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    const picking = app.openPicker(true);
    await harness.settle();
    await harness.app.loadCharacters();
    await harness.app.chooseReferenceCharacter(harness.app.characters[0]);
    harness.app.pickReferenceChat(harness.app.referenceChats[0]);
    await picking;

    assert.equal(app.sources.length, 3);
    const chatSource = app.sources.find(source => source.chatName);
    const cardSources = app.sources.filter(source => !source.chatName);
    assert.equal(cardSources.map(source => source.characterName).sort().join(','), 'Bob,Hana');
    assert.equal(chatSource.path, 'source/hana');
    assert.equal(chatSource.chatFile, 'chat.txt');
    assert.deepEqual(Object.keys(chatSource.files), ['chat.txt']);
    assert.equal(cardSources.find(source => source.characterName === 'Hana').path, chatSource.path);
    assert.equal(cardSources.find(source => source.characterName === 'Bob').path, 'source/bob');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('attaches a chat without character files', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters', () => ({
    characters: [{ id: 'hana', name: 'Hana', hasAvatar: false, hasCard: true }],
    total: 1,
    allTotal: 1,
    page: 1,
    pageCount: 1,
    deletedCount: 0,
    personas: []
  }));
  env.route('GET', '/api/characters/hana/chats', () => ({
    chats: [{ name: 'Campfire', messageCount: 2, lastMessage: 'Hello there.' }]
  }));
  env.route('GET', '/api/characters/hana/chats/Campfire', () => ({
    header: { chat_metadata: {} },
    messages: canonicalMessages([
      textMessageFixture('Hana hums while baking.', { speaker: { name: 'Hana' } }),
      textMessageFixture('Hello there.', { name: 'User', role: 'user' })
    ])
  }));
  env.route('GET', '/api/characters/hana', () => ({
    character: { id: 'hana', name: 'Hana', description: 'A cook.', tags: ['cook'] }
  }));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    const picking = app.openPicker(false);
    await harness.settle();
    await harness.app.loadCharacters();
    await harness.app.chooseReferenceCharacter(harness.app.characters[0]);
    harness.app.pickReferenceChat(harness.app.referenceChats[0]);
    await picking;

    assert.equal(app.sources.length, 1);
    assert.equal(app.sources[0].chatName, 'Campfire');
    assert.equal(app.sources[0].path, 'source/hana');
    assert.equal(app.sources[0].chatFile, 'chat.txt');
    assert.equal(app.sources[0].includeCharacters, false);
    assert.deepEqual(Object.keys(app.sources[0].files), ['chat.txt']);
    assert.equal(app.sources[0].files['description.txt'], undefined);

    const characterPicking = app.attachAnotherCharacter();
    await harness.settle();
    await harness.app.loadCharacters();
    harness.app.chooseReferenceCharacter(harness.app.characters[0]);
    await characterPicking;
    assert.equal(app.sources.length, 2);
    const chatSource = app.sources.find(source => source.chatName);
    const characterSource = app.sources.find(source => !source.chatName);
    assert.equal(characterSource.path, chatSource.path);
    assert.equal(characterSource.files['description.txt'], 'A cook.');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('attaches another character without a chat', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters', () => ({
    characters: [{ id: 'hana', name: 'Hana', hasAvatar: false, hasCard: true }],
    total: 1,
    allTotal: 1,
    page: 1,
    pageCount: 1,
    deletedCount: 0,
    personas: []
  }));
  env.route('GET', '/api/characters/hana/chats', () => ({
    chats: [{ name: 'Campfire', messageCount: 2, lastMessage: 'Hello there.' }]
  }));
  env.route('GET', '/api/characters/hana/chats/Campfire', () => ({
    header: { chat_metadata: {} },
    messages: canonicalMessages([
      textMessageFixture('Hana hums while baking.', { speaker: { name: 'Hana' } }),
      textMessageFixture('Hello there.', { name: 'User', role: 'user' })
    ])
  }));
  env.route('GET', '/api/characters/hana', () => ({
    character: { id: 'hana', name: 'Hana', description: 'A cook.', tags: ['cook'] }
  }));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    const picking = app.attachAnotherCharacter();
    await harness.settle();
    assert.equal(harness.app.referencePickExcludeId, 'iris');
    assert.deepEqual(await harness.app.chooseReferenceCharacter({ id: 'iris', name: 'Iris' }), []);
    assert.equal(harness.app.referencePickMode, 'character');
    await harness.app.loadCharacters();
    harness.app.chooseReferenceCharacter(harness.app.characters[0]);
    await picking;

    assert.equal(app.sources.length, 1);
    assert.equal(app.sources[0].chatName, '');
    assert.equal(app.sources[0].characterName, 'Hana');
    assert.equal(app.sources[0].path, 'source/hana');
    assert.equal(app.sources[0].chatFile, '');
    assert.equal(app.sources[0].files['description.txt'], 'A cook.');
    assert.match(app.sources[0].files['tags.txt'], /cook/);
    assert.equal(app.sources[0].files['chat.txt'], undefined);

    const chatPicking = app.openPicker(false);
    await harness.settle();
    await harness.app.loadCharacters();
    await harness.app.chooseReferenceCharacter(harness.app.characters[0]);
    harness.app.pickReferenceChat(harness.app.referenceChats[0]);
    await chatPicking;
    assert.equal(app.sources.length, 2);
    const characterSource = app.sources.find(source => !source.chatName);
    const chatSource = app.sources.find(source => source.chatName);
    assert.equal(chatSource.path, characterSource.path);
    assert.deepEqual(Object.keys(chatSource.files), ['chat.txt']);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('attaches the avatar only when vision is available and enabled', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/vision-support', () => ({ provider: 'generic', model: 'vision-model', vision: true }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Done.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, {
      form,
      original: null,
      characterId: 'iris',
      avatarUrl: 'data:image/png;base64,AAAA'
    });
    await app.loadState();
    assert.equal(harness.requests('GET', '/api/vision-support').length, 0);
    app.input = 'Describe the avatar.';
    await app.send();
    assert.equal(app.vision, true);
    const request = harness.requests('POST', '/api/generate')[0];
    const content = request.json.messages[1].content;
    assert.ok(Array.isArray(content));
    assert.equal(content[0].text, 'Describe the avatar.');
    assert.deepEqual(content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } });
    assert.match(request.json.messages[0].content, /Avatar image:/);
    assert.match(request.json.messages[0].content, /character avatar/);
    const stored = harness.requests('PUT', '/api/characters/iris/settings').at(-1);
    assert.equal(stored.json.settings.aiedit.conversation[0].content, 'Describe the avatar.');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('omits the avatar when showing it is disabled', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/vision-support', () => ({ provider: 'generic', model: 'vision-model', vision: true }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Done.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, {
      form,
      original: null,
      characterId: 'iris',
      avatarUrl: 'data:image/png;base64,AAAA'
    });
    await app.loadState();
    app.showAvatar = false;
    app.input = 'Describe the card.';
    await app.send();
    const request = harness.requests('POST', '/api/generate')[0];
    assert.equal(request.json.messages[1].content, 'Describe the card.');
    assert.doesNotMatch(request.json.messages[0].content, /Avatar image:/);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('keeps the avatar preference captured when the turn starts', async () => {
  const env = createBrowserEnvironment();
  const storage = characterSettings(env, 'iris');
  let app;
  env.route('GET', '/api/vision-support', () => ({ provider: 'generic', model: 'model', vision: false }));
  env.route('POST', '/api/generate', () => {
    app.showAvatar = false;
    return streamResponse([
      { type: 'delta', text: 'Done.' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();
    app.showAvatar = true;
    app.conversation = [{ role: 'user', content: 'Start.' }];
    await app.runTurn();
    assert.equal(app.showAvatar, false);
    assert.equal(storage.value.aiedit.showAvatar, true);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('the send button continues an unfinished turn without stopping a running one', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Continued.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();
    app.conversation = [{ role: 'user', content: 'Start.' }];
    assert.equal(app.canSend, false);
    assert.equal(app.canResume, true);
    assert.equal(app.canSubmit, true);

    await app.submit();
    assert.equal(app.conversation.at(-1).role, 'assistant');
    assert.equal(app.timeline.at(-1).text, 'Continued.');

    let aborted = false;
    app.running = true;
    app.controller = { abort() { aborted = true; } };
    app.submit();
    assert.equal(aborted, false);
    app.stopEdit();
    assert.equal(aborted, true);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('clears the AI edit conversation without touching the card', async () => {
  const env = createBrowserEnvironment();
  const storage = characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris', description: 'Keep me.' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();
    app.conversation = [{ role: 'user', content: 'Old message.' }];
    app.timeline = [{ type: 'user', text: 'Old message.' }];
    await app.clearConversation();
    assert.deepEqual(app.conversation, []);
    assert.deepEqual(app.timeline, []);
    assert.equal(form.description, 'Keep me.');
    assert.deepEqual(storage.value.aiedit.conversation, []);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('attaches the open character chat from the current-chat button', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/iris', () => ({
    character: { id: 'iris', name: 'Iris', description: 'A mage.' }
  }));
  env.route('GET', '/api/characters/iris/chats/Campfire', () => ({
    header: { chat_metadata: {} },
    messages: canonicalMessages([
      textMessageFixture('Iris reads by the fire.', { speaker: { name: 'Iris' } }),
      textMessageFixture('Hello.', { name: 'User', role: 'user' })
    ])
  }));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    harness.app.selectedCharacter = { id: 'iris', name: 'Iris' };
    harness.app.selectedChat = { name: 'Campfire', draft: false };
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    assert.equal(app.canIncludeCurrentChat, true);
    await app.attachCurrentChat();
    assert.equal(app.sources.length, 1);
    const chatSource = app.sources[0];
    assert.equal(chatSource.chatName, 'Campfire');
    assert.equal(chatSource.path, 'source/iris');
    assert.equal(chatSource.chatFile, 'chat.txt');
    assert.match(chatSource.files['chat.txt'], /Iris reads by the fire/);
    assert.equal(chatSource.files['description.txt'], undefined);

    await app.removeSource(chatSource);
    assert.deepEqual(app.sources, []);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('drops a stored source for the edited character', async () => {
  const env = createBrowserEnvironment();
  const storage = characterSettings(env, 'iris');
  storage.value.aiedit = {
    sources: [
      { path: 'source/iris', label: 'Iris', characterId: 'iris', chatName: '', files: { 'description.txt': 'A mage.' } },
      { path: 'source/iris', label: 'Campfire', characterId: 'iris', chatName: 'Campfire', chatFile: 'chat.txt', files: { 'chat.txt': 'Iris reads by the fire.' } }
    ]
  };
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    assert.equal(app.sources.length, 1);
    assert.equal(app.sources[0].chatName, 'Campfire');
    assert.equal(app.sources[0].files['description.txt'], undefined);
    assert.equal(app.upsertCharacterSource({ id: 'iris', name: 'Iris' }), null);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('puts a failed message back into the chatbox', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'error', error: 'Provider failed' },
    { type: 'done', finishReason: 'error' }
  ]));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();
    app.input = 'Please fail.';
    await app.send();
    assert.equal(app.error, 'Provider failed');
    assert.deepEqual(app.conversation, []);
    assert.deepEqual(app.timeline, []);
    assert.equal(app.input, 'Please fail.');
    assert.equal(app.running, false);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('keeps a failed turn that already wrote card edits', async () => {
  const env = createBrowserEnvironment();
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'tool_call', index: 0, id: 'call_0', name: 'write_file', argumentsDelta: '{"path":"character/description.txt","content":"Written before the failure."}' },
        { type: 'done', finishReason: 'tool_calls' }
      ]);
    }
    return streamResponse([
      { type: 'error', error: 'Provider failed later' },
      { type: 'done', finishReason: 'error' }
    ]);
  });
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris', description: 'Old.' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();
    app.input = 'Rewrite it.';
    await app.send();

    assert.equal(app.error, 'Provider failed later');
    assert.equal(form.description, 'Written before the failure.');
    assert.equal(app.conversation.length, 3);
    assert.equal(app.conversation[0].role, 'user');
    assert.equal(app.input, '');
    assert.equal(app.timeline.some(item => item.type === 'tool' && item.status === 'Done'), true);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('does not save over the card while the character settings are still loading', async () => {
  const env = createBrowserEnvironment();
  characterSettings(env, 'iris');
  let resolveSettings;
  env.route('GET', '/api/characters/iris/settings', () => new Promise(resolve => {
    resolveSettings = resolve;
  }));
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    const loading = app.loadState();
    await harness.settle();
    component.beforeUnmount.call(app);
    assert.equal(harness.requests('PUT', '/api/characters/iris/settings').length, 0);

    resolveSettings(env.json({ settings: {} }));
    await loading;
    env.route('GET', '/api/characters/iris/settings', () => ({ settings: {} }));
    assert.equal(app.loadedCharacterId, 'iris');
    app.conversation = [{ role: 'user', content: 'Now it can save.' }];
    await app.saveState();
    assert.equal(harness.requests('PUT', '/api/characters/iris/settings').length, 1);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('refreshes vision support for every send', async () => {
  const env = createBrowserEnvironment();
  let vision = false;
  env.route('GET', '/api/vision-support', () => ({ provider: 'generic', model: 'model', vision }));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Done.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, {
      form,
      original: null,
      characterId: 'iris',
      avatarUrl: 'data:image/png;base64,AAAA'
    });
    await app.loadState();
    assert.equal(app.vision, false);

    vision = true;
    app.input = 'Describe the avatar.';
    await app.send();
    const request = harness.requests('POST', '/api/generate')[0];
    assert.ok(Array.isArray(request.json.messages[1].content));
    assert.equal(request.json.messages[1].content[1].type, 'image_url');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('blocks a resumed turn while another action is running', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Should not run.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();
    app.conversation = [{ role: 'user', content: 'Start.' }];

    ext.api.activity.begin('other');
    try {
      const outcome = await app.runTurn();
      assert.equal(outcome.failed, false);
      assert.equal(app.error, 'Another action is running.');
      assert.equal(app.running, false);
      assert.equal(harness.requests('POST', '/api/generate').length, 0);
    } finally {
      ext.api.activity.end('other');
    }
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('drops a send that resolves after the character changed', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Should not run.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  env.route('GET', '/api/vision-support', () => ({ provider: 'generic', model: 'model', vision: false }));
  characterSettings(env, 'iris');
  characterSettings(env, 'nova');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    let release;
    const waiting = new Promise(resolve => {
      release = resolve;
    });
    app.userContent = () => waiting.then(() => 'Old prompt');
    app.input = 'Old prompt';
    const sending = app.send();
    await harness.settle();
    app.characterId = 'nova';
    await app.loadState();
    release();
    await sending;

    assert.deepEqual(app.conversation, []);
    assert.equal(harness.requests('POST', '/api/generate').length, 0);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('drops a send whose save finishes after the character changed', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Should not run.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  env.route('GET', '/api/vision-support', () => ({ provider: 'generic', model: 'model', vision: false }));
  characterSettings(env, 'iris');
  characterSettings(env, 'nova');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    let release;
    const waiting = new Promise(resolve => {
      release = resolve;
    });
    app.saveState = () => waiting;
    app.input = 'Old prompt';
    const sending = app.send();
    await harness.settle();
    app.characterId = 'nova';
    await app.loadState();
    release();
    await sending;

    assert.deepEqual(app.conversation, []);
    assert.equal(harness.requests('POST', '/api/generate').length, 0);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('blocks a second send while the first is still preparing', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'delta', text: 'Done.' },
    { type: 'done', finishReason: 'stop' }
  ]));
  env.route('GET', '/api/vision-support', () => ({ provider: 'generic', model: 'model', vision: false }));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    let release;
    const waiting = new Promise(resolve => {
      release = resolve;
    });
    app.userContent = text => waiting.then(() => text);
    app.input = 'First.';
    const sending = app.send();
    await harness.settle();

    assert.equal(app.sending, true);
    assert.equal(app.canSend, false);
    assert.equal(app.canSubmit, false);
    app.input = 'Second.';
    await app.send();
    app.submit();
    release();
    await sending;

    assert.equal(app.sending, false);
    assert.equal(app.conversation.filter(message => message.role === 'user').length, 1);
    assert.equal(app.conversation[0].content, 'First.');
    assert.equal(app.input, 'Second.');
    assert.equal(harness.requests('POST', '/api/generate').length, 1);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('keeps the chat scrolled to the bottom only when the user is near it', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const app = createInstance(ext.module.createComponent(ext.api), { form, original: null, characterId: 'iris' });
    const callbacks = [];
    app.$nextTick = callback => callbacks.push(callback);
    app.$refs = { chatLog: { scrollTop: 0, scrollHeight: 1000, clientHeight: 200 } };

    app.scrollChat();
    callbacks.splice(0).forEach(callback => callback());
    assert.equal(app.$refs.chatLog.scrollTop, 0);

    app.$refs.chatLog.scrollTop = 750;
    app.scrollChat();
    callbacks.splice(0).forEach(callback => callback());
    assert.equal(app.$refs.chatLog.scrollTop, 1000);

    app.$refs.chatLog.scrollTop = 0;
    app.scrollChat(true);
    callbacks.splice(0).forEach(callback => callback());
    assert.equal(app.$refs.chatLog.scrollTop, 1000);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('attaches a group chat from a viewing participant through the owner', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters/alice', () => ({
    character: { id: 'alice', name: 'Alice', description: 'A host.' }
  }));
  env.route('GET', '/api/characters/bob', () => ({
    character: { id: 'bob', name: 'Bob', description: 'A guest.' }
  }));
  env.route('GET', '/api/characters/alice/chats/tavern', () => ({
    header: { chat_metadata: { group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] } } },
    group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] },
    messages: canonicalMessages([textMessageFixture('Welcome to the tavern.', { speaker: { name: 'Alice' } })])
  }));
  characterSettings(env, 'bob');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    harness.app.selectedCharacter = { id: 'bob', name: 'Bob' };
    harness.app.selectedChat = {
      characterId: 'bob',
      characterName: 'Bob',
      name: 'tavern',
      groupSource: { characterId: 'alice', chatName: 'tavern', characterName: 'Alice' }
    };
    const form = characterFormFromCard({ name: 'Bob' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'bob' });
    await app.loadState();

    assert.equal(app.canIncludeCurrentChat, true);
    await app.attachCurrentChat();

    const chatSource = app.sources.find(source => source.chatName);
    assert.equal(chatSource.characterId, 'alice');
    assert.equal(chatSource.chatCharacterId, 'alice');
    assert.equal(chatSource.chatName, 'tavern');
    assert.equal(chatSource.path, 'source/alice');
    assert.match(chatSource.files['chat.txt'], /Welcome to the tavern/);
    assert.equal(harness.requests('GET', '/api/characters/alice/chats/tavern').length, 1);
    assert.equal(harness.requests('GET', '/api/characters/bob/chats/tavern').length, 0);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('loads a picked participant group row from the owner chat', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/characters', () => ({
    characters: [{ id: 'bob', name: 'Bob', hasAvatar: false, hasCard: true }],
    total: 1,
    allTotal: 1,
    page: 1,
    pageCount: 1,
    deletedCount: 0,
    personas: []
  }));
  env.route('GET', '/api/characters/bob/chats', () => ({
    chats: [{
      name: 'tavern 2',
      messageCount: 1,
      groupRef: { characterId: 'alice', chatName: 'tavern', characterName: 'Alice' }
    }]
  }));
  env.route('GET', '/api/characters/alice/chats/tavern', () => ({
    header: { chat_metadata: { group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] } } },
    group: { characters: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] },
    messages: canonicalMessages([textMessageFixture('Welcome to the tavern.', { speaker: { name: 'Alice' } })])
  }));
  env.route('GET', '/api/characters/alice', () => ({
    character: { id: 'alice', name: 'Alice', description: 'A host.' }
  }));
  env.route('GET', '/api/characters/bob', () => ({
    character: { id: 'bob', name: 'Bob', description: 'A guest.' }
  }));
  characterSettings(env, 'iris');
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = characterFormFromCard({ name: 'Iris' });
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, characterId: 'iris' });
    await app.loadState();

    const picking = app.openPicker(true);
    await harness.settle();
    await harness.app.loadCharacters();
    await harness.app.chooseReferenceCharacter(harness.app.characters[0]);
    harness.app.pickReferenceChat(harness.app.referenceChats[0]);
    await picking;

    const chatSource = app.sources.find(source => source.chatName);
    assert.equal(chatSource.characterId, 'alice');
    assert.equal(chatSource.chatName, 'tavern');
    assert.equal(chatSource.path, 'source/alice');
    assert.match(chatSource.files['chat.txt'], /Welcome to the tavern/);
    assert.equal(harness.requests('GET', '/api/characters/alice/chats/tavern').length, 1);
    assert.equal(harness.requests('GET', '/api/characters/bob/chats/tavern 2').length, 0);
  } finally {
    await ext.close();
    await harness.dispose();
  }
});
