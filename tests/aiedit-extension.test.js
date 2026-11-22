import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computed, reactive } from 'vue';
import { createBrowserEnvironment, streamResponse } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { setupExtension } from './support/extension-harness.js';
import { characterFormFromCard } from '../public/forms.js';
import { characterEditTabs } from '../public/extension-core/registry.js';

function editRoutes(env, toolCalls) {
  let round = 0;
  env.route('POST', '/api/generate', () => {
    round += 1;
    if (round === 1) {
      return streamResponse([
        { type: 'reasoning', text: 'Reading the request.' },
        { type: 'delta', text: 'Updating the card.' },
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

function createForm() {
  return characterFormFromCard({
    name: 'Iris',
    description: 'Old description.',
    alternate_greetings: ['Old greeting.']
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
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('runs the AI edit tools, shows a diff, and applies accepted changes', async () => {
  const env = createBrowserEnvironment();
  editRoutes(env, [
    { type: 'tool_call', index: 0, id: 'call_0', name: 'read', argumentsDelta: '{"field":"scenario"}' },
    { type: 'tool_call', index: 1, id: 'call_1', name: 'set', argumentsDelta: '{"field":"description","content":"A warm description."}' },
    { type: 'tool_call', index: 2, id: 'call_2', name: 'set', argumentsDelta: '{"field":"greeting_1","content":"A warm greeting."}' }
  ]);
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = createForm();
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, reasoningMode: 'streaming' });
    app.request = 'Make it warmer.';
    app.fieldIds = ['description', 'greeting_1'];

    assert.deepEqual(app.fieldOptions.map(field => field.id), [
      'description', 'personality', 'scenario', 'mes_example', 'system_prompt',
      'post_history_instructions', 'creator_notes', 'tags', 'greeting_0', 'greeting_1'
    ]);

    const running = app.runEdit();
    assert.equal(ext.api.activity.isBusy(), true);
    await running;
    assert.equal(ext.api.activity.isBusy(), false);

    assert.equal(app.error, '');
    assert.equal(app.reasoning, 'Reading the request.');
    assert.equal(app.text, 'Updating the card.Updated the card.');
    assert.deepEqual(app.timeline.map(item => item.type), ['reasoning', 'text', 'tool', 'tool', 'tool', 'text']);
    assert.deepEqual(app.visibleTimeline.map(item => item.type), ['text', 'tool', 'tool', 'tool', 'text']);
    assert.equal(app.hasReasoning, true);
    assert.equal(app.reasoningOpen, false);
    app.toggleReasoning();
    assert.equal(app.reasoningOpen, true);
    assert.deepEqual(app.visibleTimeline.map(item => item.type), ['reasoning', 'text', 'tool', 'tool', 'tool', 'text']);
    assert.deepEqual(app.timeline.filter(item => item.type === 'tool').map(call => [call.name, call.status]), [
      ['read', 'Done'],
      ['set', 'Done'],
      ['set', 'Done']
    ]);
    assert.deepEqual(app.changes.map(change => change.id), ['description', 'greeting_1']);
    assert.equal(form.description, 'Old description.');

    const descriptionDiff = JSON.parse(JSON.stringify(app.changes[0].lines));
    assert.deepEqual(descriptionDiff, [
      { type: 'add', text: 'A warm description.' }
    ]);

    const requests = harness.requests('POST', '/api/generate');
    assert.deepEqual(requests[0].json.tools.map(tool => tool.function.name), ['read', 'set', 'replace']);
    assert.deepEqual(requests[0].json.tools[0].function.parameters.properties.field.enum, [
      'name', 'creator', 'character_version', 'description', 'personality', 'scenario',
      'mes_example', 'system_prompt', 'post_history_instructions', 'creator_notes', 'tags',
      'greeting_0', 'greeting_1'
    ]);
    assert.deepEqual(requests[0].json.tools[1].function.parameters.properties.field.enum, ['description', 'greeting_1']);
    assert.match(requests[0].json.tools[0].function.description, /description \(Description, 2 words\)/);
    assert.match(requests[0].json.tools[0].function.description, /scenario \(Scenario, empty\)/);
    assert.match(requests[0].json.messages[0].content, /personality \(Personality, empty\)/);
    assert.equal(app.argumentsPreview('{"field":"scenario"}'), 'scenario');
    assert.equal(app.argumentsPreview('{"field":"description","find":"Old","replace":"New"}'), 'description, Old, New');
    const longPreview = app.argumentsPreview(JSON.stringify({ field: 'description', content: 'x'.repeat(60) }));
    assert.equal(longPreview.length, 53);
    assert.ok(longPreview.endsWith('...'));

    app.acceptChanges();
    assert.equal(app.changes, null);
    assert.equal(form.description, 'A warm description.');
    assert.deepEqual([...form.alternate_greetings], ['A warm greeting.']);
    assert.equal(app.notice, 'Changes applied. Save the card to keep them.');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('replaces text inside a field and can reject the proposal', async () => {
  const env = createBrowserEnvironment();
  editRoutes(env, [
    { type: 'tool_call', index: 0, id: 'call_1', name: 'replace', argumentsDelta: '{"field":"description","find":"Old","replace":"New"}' }
  ]);
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = createForm();
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, { form, original: null, reasoningMode: 'streaming' });
    app.request = 'Make it warmer.';
    app.fieldIds = ['description', 'greeting_1'];

    await app.runEdit();
    assert.equal(app.changes.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(app.changes[0].lines)), [
      { type: 'add', text: 'New description.' }
    ]);
    assert.equal(form.description, 'Old description.');

    app.rejectChanges();
    assert.equal(app.changes, null);
    assert.equal(form.description, 'Old description.');
    assert.equal(app.notice, '');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('attaches the character avatar when the backend supports vision', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/vision-support', () => ({ provider: 'generic', model: 'vision-model', vision: true }));
  editRoutes(env, []);
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = createForm();
    const component = ext.module.createComponent(ext.api);
    const avatarUrl = 'data:image/png;base64,AAAA';
    const app = createInstance(component, { form, original: null, reasoningMode: 'streaming', avatarUrl });
    app.request = 'Add a detail.';
    app.fieldIds = ['description'];

    await app.runEdit();

    const request = harness.requests('POST', '/api/generate')[0];
    const content = request.json.messages[1].content;
    assert.ok(Array.isArray(content));
    assert.match(content[0].text, /Add a detail\./);
    assert.match(content[0].text, /represents how the user sees the character/);
    assert.deepEqual(content[1], { type: 'image_url', image_url: { url: avatarUrl } });
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('omits the character avatar when showing it is disabled', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/vision-support', () => ({ provider: 'generic', model: 'vision-model', vision: true }));
  editRoutes(env, []);
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = createForm();
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, {
      form,
      original: null,
      reasoningMode: 'streaming',
      avatarUrl: 'data:image/png;base64,AAAA'
    });
    app.showAvatar = false;
    app.request = 'Add a detail.';
    app.fieldIds = ['description'];

    await app.runEdit();

    const request = harness.requests('POST', '/api/generate')[0];
    assert.equal(request.json.messages[1].content, 'Add a detail.');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});

test('omits the character avatar when the backend does not support vision', async () => {
  const env = createBrowserEnvironment();
  env.route('GET', '/api/vision-support', () => ({ provider: 'generic', model: 'text-model', vision: false }));
  editRoutes(env, []);
  const harness = createAppHarness({ environment: env, mount: false });
  const ext = await setupExtension(harness, 'aiedit');
  try {
    const form = createForm();
    const component = ext.module.createComponent(ext.api);
    const app = createInstance(component, {
      form,
      original: null,
      reasoningMode: 'streaming',
      avatarUrl: 'data:image/png;base64,AAAA'
    });
    app.request = 'Add a detail.';
    app.fieldIds = ['description'];

    await app.runEdit();

    const request = harness.requests('POST', '/api/generate')[0];
    assert.equal(request.json.messages[1].content, 'Add a detail.');
  } finally {
    await ext.close();
    await harness.dispose();
  }
});
