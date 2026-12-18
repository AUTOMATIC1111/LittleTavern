import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { chatRoutes, prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { actionButtons, messageBodyRenderers, reasoningBodyRenderers, settingsPanels, toolBodyRenderers } from '../../../public/extension-core/registry.js';
import { deriveStats } from '../../stats/history.js';

test('sets up and tears down message editing registrations', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'message-editing', {
    name: 'Message Editing',
    storage: { toolEditing: true }
  });

  try {
    assert.deepEqual(actionButtons.map(item => item.id), ['message-editing.edit', 'message-editing.delete']);
    assert.deepEqual(messageBodyRenderers.map(item => item.id), ['message-editing.body']);
    assert.deepEqual(toolBodyRenderers.map(item => item.id), ['message-editing.tool']);
    assert.deepEqual(reasoningBodyRenderers.map(item => item.id), ['message-editing.reasoning']);
    assert.equal(settingsPanels.length, 1);
    assert.equal(settingsPanels[0].id, 'extension:message-editing');
    assert.equal(settingsPanels[0].label, 'Message Editing');
    assert.equal(settingsPanels[0].category, 'chat');
    assert.equal(messageBodyRenderers[0].when(null, 0), false);
    assert.equal(toolBodyRenderers[0].when(null, 0, { type: 'tool' }), false);
    assert.ok(harness.request('GET', '/api/extensions/message-editing/data'));
  } finally {
    await handle.close();
  }

  assert.equal(actionButtons.length, 0);
  assert.equal(messageBodyRenderers.length, 0);
  assert.equal(toolBodyRenderers.length, 0);
  assert.equal(reasoningBodyRenderers.length, 0);
  assert.equal(settingsPanels.length, 0);
  await harness.dispose();
});

test('editing reasoning updates the reasoning parts used by prompts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [{
    name: 'Iris',
    is_user: false,
    is_system: false,
    send_date: 's1',
    mes: 'Done.',
    extra: {
      reasoning: 'Old thought.',
      parts: [
        { type: 'reasoning', text: 'Old thought.', signature: 'sig-old' },
        { type: 'text', text: 'Done.' },
        { type: 'tool', callId: 'call_1', name: 'lookup', arguments: '{"query":"x"}', result: 'ok', display: '', error: '' }
      ]
    }
  }];
  const handle = await setupExtension(harness, 'message-editing', { name: 'Message Editing' });

  try {
    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    edit.methods.edit.call({ index: 0 });
    const reasoning = reasoningBodyRenderers.find(item => item.id === 'message-editing.reasoning').component;
    reasoning.methods.onInput.call({}, { target: { value: 'Edited thought.' } });
    edit.methods.save.call({ index: 0 });
    await harness.settle();
    await harness.settle();

    const message = app.messages[0];
    assert.equal(message.extra.reasoning, 'Edited thought.');
    assert.deepEqual(
      message.extra.parts.filter(part => part.type === 'reasoning').map(part => part.text),
      ['Edited thought.']
    );
    assert.equal(message.extra.parts[0].signature, undefined);

    const built = await app.assemblePrompt({ mode: 'inspect' });
    const reasoningContent = built.messages
      .map(item => item.reasoning_content)
      .filter(value => typeof value === 'string');
    assert.deepEqual(reasoningContent, ['Edited thought.']);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('editing inline macro text updates tool parts and keeps text in order', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'message-editing', { name: 'Message Editing' });
  const statsModule = await import('../../stats/client.js');
  const disposeStats = await statsModule.setup(handle.api, {
    id: 'stats',
    name: 'Stats',
    description: '',
    version: '1.0.0'
  });
  const original = 'Before <set_stat>{"emoji":"✨","value":"25/100"}</set_stat>\n\nasdasd\n\n<set_stat>{"emoji":"❤️","value":"4/5"}</set_stat> after';
  const edited = 'Before <set_stat>{"emoji":"✨","value":"27/100"}</set_stat>\n\nasdasd\n\n<set_stat>{"emoji":"❤️","value":"4/5"}</set_stat> after';

  try {
    app.messages = [
      {
        name: 'Iris',
        is_user: false,
        is_system: false,
        mes: '',
        extra: {
          parts: [
            { type: 'tool', callId: 'reg-xp', name: 'register_stat', arguments: '{"emoji":"✨","value":"25/100","description":"XP"}', result: '✨ 25/100 registered', display: '', error: '' },
            { type: 'tool', callId: 'reg-hp', name: 'register_stat', arguments: '{"emoji":"❤️","value":"5/5","description":"HP"}', result: '❤️ 5/5 registered', display: '', error: '' }
          ]
        }
      },
      {
        name: 'Iris',
        is_user: false,
        is_system: false,
        mes: original,
        extra: {
          parts: [
            { type: 'text', text: original },
            { type: 'tool', inline: true, callId: 'inline-7-1', name: 'set_stat', arguments: '{"emoji":"✨","value":"25/100"}', result: '✨ 25/100', display: '', error: '' },
            { type: 'tool', inline: true, callId: 'inline-60-2', name: 'set_stat', arguments: '{"emoji":"❤️","value":"4/5"}', result: '❤️ 4/5', display: '', error: '' }
          ]
        }
      }
    ];

    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    edit.methods.edit.call({ index: 1 });
    const body = messageBodyRenderers.find(item => item.id === 'message-editing.body').component;
    const view = { hasPart: true, partIndex: 0, message: app.messages[1] };
    view.group = body.computed.group.call(view);
    body.methods.onInput.call(view, { target: { value: edited } });
    edit.methods.save.call({ index: 1 });
    await harness.settle();
    await harness.settle();

    const message = app.messages[1];
    assert.equal(message.mes, edited);
    const inline = message.extra.parts.filter(part => part.type === 'tool');
    assert.deepEqual(inline.map(part => part.callId), ['inline-7-1', 'inline-60-2']);
    assert.equal(inline[0].arguments, '{"emoji":"✨","value":"27/100"}');
    assert.equal(inline[0].result, '✨ 27/100');
    assert.equal(inline[1].arguments, '{"emoji":"❤️","value":"4/5"}');
    assert.equal(inline[1].result, '❤️ 4/5');

    const viewParts = app.messageDisplayParts(message);
    assert.deepEqual(viewParts.map(part => part.type), ['text', 'tool', 'text', 'tool', 'text']);
    assert.equal(viewParts[2].text, '\n\nasdasd\n\n');
    assert.deepEqual(deriveStats(app.messages).snapshot.map(stat => [stat.emoji, stat.value]), [
      ['✨', '27/100'],
      ['❤️', '4/5']
    ]);
  } finally {
    await disposeStats?.();
    await handle.close();
    await harness.dispose();
  }
});

test('saving an unchanged edited message repairs inline macro parts', async () => {
  const env = createBrowserEnvironment();
  chatRoutes(env);
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  const handle = await setupExtension(harness, 'message-editing', { name: 'Message Editing' });
  const statsModule = await import('../../stats/client.js');
  const disposeStats = await statsModule.setup(handle.api, {
    id: 'stats',
    name: 'Stats',
    description: '',
    version: '1.0.0'
  });
  const text = '<set_stat>{"emoji":"✨","value":"27/100"}</set_stat>';

  try {
    app.messages = [
      {
        name: 'Iris',
        is_user: false,
        is_system: false,
        mes: '',
        extra: {
          parts: [
            { type: 'tool', callId: 'reg-xp', name: 'register_stat', arguments: '{"emoji":"✨","value":"25/100","description":"XP"}', result: '✨ 25/100 registered', display: '', error: '' }
          ]
        }
      },
      {
        name: 'Iris',
        is_user: false,
        is_system: false,
        mes: text,
        extra: {
          parts: [
            { type: 'text', text },
            { type: 'tool', inline: true, callId: 'inline-7-1', name: 'set_stat', arguments: '{"emoji":"✨","value":"25/100"}', result: '✨ 25/100', display: '', error: '' }
          ]
        }
      }
    ];

    const edit = actionButtons.find(item => item.id === 'message-editing.edit').component;
    edit.methods.edit.call({ index: 1 });
    edit.methods.save.call({ index: 1 });
    await harness.settle();
    await harness.settle();

    const part = app.messages[1].extra.parts.find(item => item.type === 'tool');
    assert.equal(part.arguments, '{"emoji":"✨","value":"27/100"}');
    assert.equal(part.result, '✨ 27/100');
    assert.equal(deriveStats(app.messages).snapshot[0].value, '27/100');
  } finally {
    await disposeStats?.();
    await handle.close();
    await harness.dispose();
  }
});
