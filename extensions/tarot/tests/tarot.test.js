import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_STYLE, MAJOR_CARDS } from '../deck.js';
import { deckFromMessages, setup } from '../client.js';
import { messageFixture } from '../../../tests/support/message-fixtures.js';

function toolMessage(data) {
  return messageFixture({
    swipes: [{ rounds: [{ segments: [], tools: [{ callId: 'call_tarot', name: data.name, arguments: '{}', result: '', display: '', data: data.data }] }] }]
  });
}

test('derives the latest deck snapshot from message history', () => {
  const messages = [
    toolMessage({ name: 'tarot_draw', data: { deck: [3, 4, 5] } }),
    toolMessage({ name: 'tarot_shuffle', data: { deck: [9, 10] } })
  ];
  assert.deepEqual(deckFromMessages(messages), [9, 10]);
  assert.equal(deckFromMessages([]), null);
  assert.equal(deckFromMessages([toolMessage({ name: 'other', data: { deck: [1] } })]), null);
});

test('draws and shuffles from the deck recorded in chat history', async () => {
  const messages = [];
  const tools = [];
  const api = {
    storage: {
      async get() {
        return {};
      },
      async set() {}
    },
    settings: {
      async define() {
        return { applied: { styleId: DEFAULT_STYLE }, dispose() {} };
      }
    },
    tools: {
      register(tool) {
        tools.push(tool);
        return () => {};
      }
    },
    messages: {
      get() {
        return messages;
      }
    },
    ui: {
      registerSettingsPanel() {
        return () => {};
      }
    }
  };

  const dispose = await setup(api, { id: 'tarot' });
  const draw = tools.find(tool => tool.name === 'tarot_draw');
  const shuffle = tools.find(tool => tool.name === 'tarot_shuffle');

  try {
    const first = await draw.execute({ count: 2 });
    assert.equal(first.data.deck.length, MAJOR_CARDS.length - 2);
    assert.equal(new Set([...first.data.cards.map(card => card.index), ...first.data.deck]).size, MAJOR_CARDS.length);
    messages.push(toolMessage({ name: 'tarot_draw', data: first.data }));

    const second = await draw.execute({ count: 1 });
    assert.equal(second.data.cards[0].index, first.data.deck[0]);
    assert.equal(second.data.deck.length, MAJOR_CARDS.length - 3);

    const shuffled = await shuffle.execute({ minor: true });
    assert.equal(shuffled.data.deck.length, 78);
    messages.push(toolMessage({ name: 'tarot_shuffle', data: shuffled.data }));

    const afterShuffle = await draw.execute({ count: 3 });
    assert.equal(afterShuffle.data.deck.length, 75);

    messages.pop();
    const reverted = await draw.execute({ count: 3 });
    assert.equal(reverted.data.deck.length, MAJOR_CARDS.length - 5);
  } finally {
    dispose();
  }
});

test('offers a segmented card set choice when multiple sources exist', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    assert.match(String(url), /\/api\/extensions\/tarot\/sources$/);
    return {
      ok: true,
      async json() {
        return { sources: [{ id: 'default', name: 'Default' }, { id: 'alt.zip', name: 'Alt' }] };
      }
    };
  };
  let definition = null;
  let saved = null;
  const api = {
    storage: {
      async get() {
        return { cardSet: 'alt.zip' };
      },
      async set(id, value) {
        saved = { id, value };
      }
    },
    settings: {
      async define(config) {
        definition = config;
        return { applied: { styleId: DEFAULT_STYLE, cardSet: 'alt.zip' }, dispose() {} };
      }
    },
    tools: {
      register() {
        return () => {};
      }
    },
    messages: {
      get() {
        return [];
      }
    },
    ui: {
      registerSettingsPanel() {
        return () => {};
      }
    }
  };

  try {
    const dispose = await setup(api, { id: 'tarot' });
    dispose();
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.ok(definition);
  assert.equal(definition.defaults.cardSet, 'alt.zip');
  assert.equal(definition.normalize({ styleId: DEFAULT_STYLE, cardSet: 'missing' }).cardSet, 'alt.zip');
  const field = definition.fields.find(item => item.path === 'cardSet');
  assert.equal(field.type, 'enum');
  assert.equal(field.control, 'segmented');
  assert.deepEqual(field.options, [
    { id: 'default', label: 'Default' },
    { id: 'alt.zip', label: 'Alt' }
  ]);
  assert.equal(field.show(), true);
  await definition.save({ styleId: DEFAULT_STYLE, cardSet: 'default' });
  assert.deepEqual(saved, { id: 'tarot', value: { cardSet: 'default', style: DEFAULT_STYLE } });
});
