import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { charactersMethods } from '../public/app/characters.js';

function appState(overrides = {}) {
  return {
    ...charactersMethods,
    selectedCharacter: { id: 'iris' },
    characterEditId: 'iris',
    characterEditForm: {
      name: 'Iris',
      description: 'A careful innkeeper.',
      personality: '',
      scenario: '',
      mes_example: '',
      system_prompt: '',
      post_history_instructions: '',
      author_note: ''
    },
    selectedGreetingText: 'Hello there.',
    characterTokenCounts: {},
    characterTokenPending: {},
    characterTokenProvider: null,
    characterTokenRun: 1,
    uiSettings: { tokenCounting: 'backend' },
    backends: [{ id: 'vllm', supportsTokenCounting: true }],
    requestTypeProvider: () => ({ id: 'route', type: 'vllm' }),
    requestTypeModel: () => 'model',
    ensureBackendInfo: async () => {},
    showError: () => {},
    ...overrides
  };
}

test('approximate token counting measures fields without asking the backend', async () => {
  const env = createBrowserEnvironment();
  try {
    const app = appState({ uiSettings: { tokenCounting: 'approximate' } });
    assert.equal(app.characterTokenTarget().canCountTokens, false);

    await app.countCharacterFields(1);

    assert.equal(env.requests.length, 0);
    assert.equal(app.characterTokenCounts.name.count, 1);
    assert.equal(app.characterTokenCounts.name.approximate, true);
    assert.equal(app.characterFieldCount('name'), '~1 token');
    assert.equal(app.characterTokenCounts.personality.count, 0);
    assert.equal(app.characterFieldCount('personality'), '0 tokens');
  } finally {
    env.restore();
  }
});

test('backend token counting uses the route when the backend supports it', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/token-count', () => ({ count: 12 }));
  try {
    const app = appState();
    assert.equal(app.characterTokenTarget().canCountTokens, true);

    await app.countCharacterFields(1);

    const requests = env.requests.filter(request => request.path === '/api/token-count');
    assert.equal(requests.length, 3);
    assert.equal(app.characterTokenCounts.name.count, 12);
    assert.equal(app.characterTokenCounts.name.approximate, false);
    assert.equal(app.characterFieldCount('name'), '12 tokens');

    app.uiSettings = { tokenCounting: 'approximate' };
    assert.ok(app.characterTokenStaleFields().includes('name'));
  } finally {
    env.restore();
  }
});

test('keeps the visible count while a new count is pending', () => {
  const app = appState();
  app.characterTokenCounts = { name: { text: 'Iris', count: 1, approximate: true, failed: false } };
  app.characterTokenPending = { name: true };
  assert.equal(app.characterFieldCount('name'), '~1 token');

  app.characterTokenCounts = {};
  assert.equal(app.characterFieldCount('name'), '...');
});

test('clicking an approximate count asks the backend for a precise count', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/token-count', () => ({ count: 42 }));
  try {
    const app = appState({ uiSettings: { tokenCounting: 'approximate' } });
    await app.countCharacterFields(1);
    assert.equal(app.characterFieldCount('name'), '~1 token');
    assert.equal(app.characterFieldCountCanRefine('name'), true);
    assert.equal(app.characterFieldCountCanRefine('greeting'), true);

    await app.refineCharacterFieldCount('name');

    assert.equal(env.requests.filter(request => request.path === '/api/token-count').length, 1);
    assert.equal(app.characterFieldCount('name'), '42 tokens');
    assert.equal(app.characterFieldCountCanRefine('name'), false);

    await app.countCharacterFields(1);
    assert.equal(app.characterFieldCount('name'), '42 tokens');
    assert.equal(env.requests.filter(request => request.path === '/api/token-count').length, 1);

    app.characterEditForm = { ...app.characterEditForm, name: 'Iris the Second' };
    assert.ok(app.characterTokenStaleFields().includes('name'));
  } finally {
    env.restore();
  }
});

test('a failed precise count keeps the approximate count', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/token-count', () => env.json({ error: 'not supported' }, { status: 400 }));
  const errors = [];
  try {
    const app = appState({
      uiSettings: { tokenCounting: 'approximate' },
      showError: (message, title) => errors.push({ message, title })
    });
    await app.countCharacterFields(1);

    await app.refineCharacterFieldCount('name');

    assert.equal(app.characterFieldCount('name'), '~1 token');
    assert.equal(app.characterTokenPending.name, undefined);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].title, 'Precise count failed');
  } finally {
    env.restore();
  }
});

test('backend token counting falls back to an estimate when the request fails', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/token-count', () => env.json({ error: 'not supported' }, { status: 400 }));
  try {
    const app = appState();

    await app.countCharacterFields(1);

    assert.equal(app.characterTokenCounts.name.approximate, true);
    assert.equal(app.characterTokenCounts.name.failed, true);
    assert.equal(app.characterFieldCount('name'), '~1 token');
    assert.ok(app.characterTokenStaleFields().includes('name'));
  } finally {
    env.restore();
  }
});
