import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { settingsPanels, uiTabs } from '../../../public/extension-core/registry.js';

function componentView(component, refs = {}) {
  const view = {
    $refs: refs,
    $nextTick: () => Promise.resolve()
  };
  for (const [name, method] of Object.entries(component.methods || {})) {
    view[name] = method.bind(view);
  }
  for (const [name, getter] of Object.entries(component.computed || {})) {
    Object.defineProperty(view, name, {
      configurable: true,
      enumerable: true,
      get: () => getter.call(view)
    });
  }
  return view;
}

async function waitUntil(predicate, message = 'condition') {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > 1500) throw new Error(`Timed out waiting for ${message}`);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

function enableTextProvider(app) {
  app.backends = [{ id: 'openai-text', kind: 'text', name: 'OpenAI-compatible text' }];
  app.providers = [{ id: 'text-conn', type: 'openai-text', defaultModel: 'model' }];
  app.providerRoutes = {};
  app.activeProviderId = 'text-conn';
}

test('declares the Scratchpad main tab only for text completion connections', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'scratchpad', { name: 'Scratchpad' });
  try {
    const tab = uiTabs.find(item => item.id === 'scratchpad');
    assert.ok(tab);
    assert.equal(tab.label, 'Scratchpad');
    assert.equal(tab.shortLabel, 'PAD');
    assert.equal(tab.icon, 'icon-tab-scratchpad');
    assert.equal(tab.order, 20);
    const template = tab.component.template;
    assert.equal(template.includes('Reasoning'), false);
    assert.equal(template.includes('scratchpad-toolbar'), false);
    assert.equal(template.includes('scratchpad-controls'), false);
    assert.ok(template.includes('class="scratchpad-frame"'));
    const actionsStart = template.indexOf('class="scratchpad-input-actions"');
    const editorStart = template.indexOf('class="scratchpad-editor-wrap"');
    const panelStart = template.indexOf('class="scratchpad-panel"');
    const popupStart = template.indexOf('class="scratchpad-popup"', panelStart);
    assert.ok(actionsStart !== -1 && editorStart > actionsStart && panelStart > editorStart && popupStart > panelStart);
    const actionsHtml = template.slice(actionsStart, editorStart);
    assert.ok(actionsHtml.includes('label="Insert chat prompt"'));
    assert.ok(actionsHtml.includes('label="Clear scratchpad"'));
    const panelHtml = template.slice(panelStart, popupStart);
    assert.equal(panelHtml.includes('Insert chat prompt'), false);
    assert.equal(panelHtml.includes('Clear scratchpad'), false);
    assert.ok(panelHtml.indexOf('aria-label="Max tokens per continuation"') < panelHtml.indexOf('aria-label="Alternatives per token"'));
    assert.ok(panelHtml.indexOf('aria-label="Alternatives per token"') < panelHtml.indexOf('aria-label="Stop sequences, one per line"'));
    assert.ok(panelHtml.indexOf('aria-label="Stop sequences, one per line"') < panelHtml.indexOf('>Continue<'));
    assert.ok(panelHtml.includes('v-if="canRetry"'));
    assert.ok(panelHtml.indexOf('>Continue<') < panelHtml.indexOf('>Retry<'));
    assert.ok(panelHtml.indexOf('>Retry<') < panelHtml.indexOf('>Stop<'));
    assert.equal(panelHtml.split('btn btn-primary scratchpad-action').length - 1, 2);
    assert.equal(settingsPanels.some(item => item.id === 'extension:scratchpad'), false);
    enableTextProvider(harness.app);
    assert.equal(tab.when(), true);
    harness.app.backends = [{ id: 'openai-text', kind: 'chat', name: 'Chat' }];
    assert.equal(tab.when(), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('streams raw prompt completion with controls and logprobs', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const requests = [];
  env.route('POST', '/api/generate', request => {
    requests.push(request.json);
    if (requests.length === 1) {
      return streamResponse([
        { type: 'start', model: 'model' },
        { type: 'delta', text: ' a' },
        {
          type: 'logprobs',
          tokens: [{
            token: ' a',
            logprob: -0.2,
            probability: Math.exp(-0.2),
            alternatives: [
              { token: ' a', logprob: -0.2 },
              { token: ' the', logprob: -1.2 }
            ]
          }]
        },
        { type: 'delta', text: ' cat' },
        {
          type: 'logprobs',
          tokens: [{
            token: ' cat',
            logprob: -0.1,
            probability: Math.exp(-0.1),
            alternatives: [
              { token: ' cat', logprob: -0.1 },
              { token: ' dog', logprob: -1.5 }
            ]
          }]
        },
        { type: 'done', finishReason: 'stop' }
      ]);
    }
    return streamResponse([
      { type: 'start', model: 'model' },
      { type: 'delta', text: ' dog' },
      {
        type: 'logprobs',
        tokens: [{
          token: ' dog',
          logprob: -0.15,
          probability: Math.exp(-0.15),
          alternatives: [
            { token: ' dog', logprob: -0.15 },
            { token: ' fox', logprob: -1.1 }
          ]
        }]
      },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const handle = await setupExtension(harness, 'scratchpad', {
    name: 'Scratchpad',
    storage: { text: 'Once upon' }
  });
  try {
    const component = uiTabs.find(item => item.id === 'scratchpad').component;
    const view = componentView(component);
    assert.equal(view.state.text, 'Once upon');
    await view.continueText();
    await waitUntil(() => !view.state.running && requests.length === 1, 'first completion');
    assert.equal(requests[0].llmRequestType, 'scratchpad');
    assert.equal(requests[0].textPrompt, 'Once upon');
    assert.deepEqual(requests[0].messages, []);
    assert.equal(requests[0].logprobs, 5);
    assert.deepEqual(requests[0].params, { max_tokens: 256 });
    assert.equal(view.state.text, 'Once upon a cat');
    assert.equal(view.state.tokens.length, 2);
    assert.equal(view.state.tokens[0].start, 9);
    assert.equal(view.state.tokens[1].end, 15);

    view.state.popup = { index: 0, left: 0, top: 0, anchorTop: 0, anchorBottom: 0, pinned: true };
    assert.deepEqual(view.hoverCells.map(cell => cell.token), [' a', ' the']);
    view.chooseAlternative(view.hoverCells[1]);
    await waitUntil(() => !view.state.running && requests.length === 2, 'replacement completion');
    assert.equal(requests[1].textPrompt, 'Once upon the');
    assert.equal(view.state.text, 'Once upon the dog');
    assert.equal(view.state.tokens.length, 1);
    assert.equal(view.state.tokens[0].token, ' dog');
    assert.equal(view.state.tokens[0].start, 13);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('retries the last continuation from its starting position', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const requests = [];
  env.route('POST', '/api/generate', request => {
    requests.push(request.json);
    return streamResponse([
      { type: 'delta', text: requests.length === 1 ? ' first' : ' second' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const handle = await setupExtension(harness, 'scratchpad', {
    name: 'Scratchpad',
    storage: { text: 'Prompt' }
  });
  try {
    const component = uiTabs.find(item => item.id === 'scratchpad').component;
    const view = componentView(component);
    assert.equal(view.canRetry, false);
    await view.continueText();
    await waitUntil(() => !view.state.running && requests.length === 1, 'first continuation');
    assert.equal(view.state.text, 'Prompt first');
    assert.equal(view.canRetry, true);
    view.retryContinuation();
    await waitUntil(() => !view.state.running && requests.length === 2, 'retried continuation');
    assert.equal(requests[1].textPrompt, 'Prompt');
    assert.equal(view.state.text, 'Prompt second');
    assert.equal(view.canRetry, true);
    view.onInput({ target: { value: 'Changed prompt' } });
    assert.equal(view.canRetry, false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('writes every streamed text event into the pad', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'reasoning', text: 'plan ' },
    { type: 'delta', text: 'answer' },
    { type: 'done', finishReason: 'stop' }
  ]));
  const handle = await setupExtension(harness, 'scratchpad', {
    name: 'Scratchpad',
    storage: { text: 'Prompt' }
  });
  try {
    const component = uiTabs.find(item => item.id === 'scratchpad').component;
    const view = componentView(component);
    await view.continueText();
    await waitUntil(() => !view.state.running && view.state.text === 'Promptplan answer', 'streamed text completion');
    assert.equal(view.state.text, 'Promptplan answer');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('commits max tokens and stop controls before generating', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  let requestBody = null;
  env.route('POST', '/api/generate', request => {
    requestBody = request.json;
    return streamResponse([
      { type: 'delta', text: '!' },
      { type: 'done', finishReason: 'stop' }
    ]);
  });
  const handle = await setupExtension(harness, 'scratchpad', {
    name: 'Scratchpad',
    storage: { text: 'Hello' }
  });
  try {
    const component = uiTabs.find(item => item.id === 'scratchpad').component;
    const view = componentView(component);
    view.settings.draft.maxTokens = 2560;
    view.settings.draft.stopSequences = 'END\nSTOP\nEND';
    view.settings.draft.logprobs = 7;
    await view.continueText();
    await waitUntil(() => !view.state.running && requestBody, 'controlled completion');
    assert.equal(requestBody.textPrompt, 'Hello');
    assert.equal(requestBody.logprobs, 7);
    assert.deepEqual(requestBody.params, { max_tokens: 2560, stop: ['END', 'STOP'] });
    assert.equal(view.state.text, 'Hello!');
    await waitUntil(() => (
      handle.storage.data.maxTokens === 2560
      && handle.storage.data.stopSequences === 'END\nSTOP\nEND'
      && handle.storage.data.logprobs === 7
    ), 'control save');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('inserts a simple sample chat prompt at the cursor and clears token marks', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = harness.app;
  app.instructTemplateActiveId = 'simple';
  app.instructTemplatesLoaded = true;
  app.instructTemplates = [{
    id: 'simple',
    name: 'Simple',
    template: {
      name: 'Simple',
      system_sequence: 'SYS: ',
      system_suffix: '\n',
      input_sequence: 'USER: ',
      input_suffix: '\n',
      output_sequence: 'ASSISTANT: ',
      output_suffix: '\n',
      wrap: false,
      macro: false,
      names_behavior: 'none'
    }
  }];
  const handle = await setupExtension(harness, 'scratchpad', {
    name: 'Scratchpad',
    storage: { text: 'AB' }
  });
  try {
    const component = uiTabs.find(item => item.id === 'scratchpad').component;
    const view = componentView(component, {
      textarea: { selectionStart: 1, selectionEnd: 1, focus() {}, setSelectionRange() {} }
    });
    view.insertChatPrompt();
    assert.equal(view.state.text, `A${[
      'SYS: You are a helpful assistant.\n',
      'USER: Why is the sky blue? Answer in one sentence.\n',
      'ASSISTANT: The user wants a short explanation of Rayleigh scattering.\nTiny bits of air scatter blue sunlight much more than red, so the sky looks blue.\n',
      'USER: Explain it to a child.\n',
      'ASSISTANT: Keep it simple and picture sunlight as a mix of colors.\nSunlight has many colors, and the air bounces the blue ones around the most, so the whole sky glows blue.\n'
    ].join('')}B`);
    assert.deepEqual(view.state.tokens, []);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('persists the edited pad text and clears on confirmation', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'scratchpad', {
    name: 'Scratchpad',
    storage: { text: 'Saved text' }
  });
  try {
    const component = uiTabs.find(item => item.id === 'scratchpad').component;
    const view = componentView(component);
    view.onInput({ target: { value: 'Changed text' } });
    assert.equal(view.state.text, 'Changed text');
    await waitUntil(() => handle.storage.data.text === 'Changed text', 'text save');
    env.window.confirm = () => true;
    view.clearPad();
    await waitUntil(() => handle.storage.data.text === '', 'cleared text save');
    assert.equal(view.state.text, '');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
