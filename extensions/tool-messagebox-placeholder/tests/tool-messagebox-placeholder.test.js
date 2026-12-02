import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { composerPlaceholders } from '../../../public/extension-core/registry.js';
import { registeredTools } from '../../../public/extension-core/tools.js';

function toolPart(placeholder, extra = {}) {
  return {
    type: 'tool',
    inline: true,
    callId: 'inline-0-1',
    name: 'set_messagebox_placeholder',
    arguments: JSON.stringify({ placeholder }),
    result: '',
    display: '',
    error: '',
    ...extra
  };
}

function assistant(parts) {
  return {
    name: 'Narrator',
    is_user: false,
    is_system: false,
    send_date: 's1',
    mes: 'Text.',
    extra: { parts: [{ type: 'text', text: 'Text.', blocks: [], draft: '' }, ...parts] }
  };
}

test('registers a composer placeholder provider and tool', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'tool-messagebox-placeholder');

  try {
    assert.equal(composerPlaceholders.length, 1);
    assert.ok(registeredTools.some(tool => tool.name === 'set_messagebox_placeholder'));
    assert.equal(harness.app.composerPlaceholder, 'Message...');
  } finally {
    await handle.close();
    await harness.dispose();
  }

  assert.equal(composerPlaceholders.length, 0);
});

test('applies the placeholder from the last assistant message', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'tool-messagebox-placeholder');

  try {
    harness.app.messages = [assistant([toolPart('Say your last words...')])];
    assert.equal(harness.app.composerPlaceholder, 'Say your last words...');

    harness.app.messages = [
      assistant([toolPart('Old turn')]),
      { name: 'Reader', is_user: true, is_system: false, send_date: 's2', mes: 'Hi.', extra: {} }
    ];
    assert.equal(harness.app.composerPlaceholder, 'Message...');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('reverts when the call is edited away and uses the last call', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'tool-messagebox-placeholder');

  try {
    harness.app.messages = [assistant([toolPart('First'), toolPart('Second')])];
    assert.equal(harness.app.composerPlaceholder, 'Second');

    harness.app.messages = [assistant([])];
    assert.equal(harness.app.composerPlaceholder, 'Message...');

    harness.app.messages = [assistant([toolPart('Broken', { error: 'failed' })])];
    assert.equal(harness.app.composerPlaceholder, 'Message...');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('normalizes the placeholder when the tool executes', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'tool-messagebox-placeholder');

  try {
    const tool = registeredTools.find(item => item.name === 'set_messagebox_placeholder');
    const result = await tool.execute({ placeholder: '  Say your last words...  ' });
    assert.deepEqual(result.data, { placeholder: 'Say your last words...' });
    assert.throws(() => tool.execute({ placeholder: '   ' }), /placeholder is required/);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
