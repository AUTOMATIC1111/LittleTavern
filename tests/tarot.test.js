import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_STYLE, MAJOR_CARDS } from '../extensions/tarot/deck.js';
import { deckFromMessages, setup } from '../extensions/tarot/client.js';

function toolPart(name, data) {
  return { type: 'tool', name, arguments: '{}', result: '', display: '', error: '', data };
}

test('derives the latest deck snapshot from message history', () => {
  const messages = [
    { extra: { parts: [toolPart('tarot_draw', { deck: [3, 4, 5] })] } },
    { extra: { parts: [toolPart('tarot_shuffle', { deck: [9, 10] })] } }
  ];
  assert.deepEqual(deckFromMessages(messages), [9, 10]);
  assert.equal(deckFromMessages([]), null);
  assert.equal(deckFromMessages([{ extra: { parts: [toolPart('other', { deck: [1] })] } }]), null);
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
      async createDraft() {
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
    messages.push({ extra: { parts: [toolPart('tarot_draw', first.data)] } });

    const second = await draw.execute({ count: 1 });
    assert.equal(second.data.cards[0].index, first.data.deck[0]);
    assert.equal(second.data.deck.length, MAJOR_CARDS.length - 3);

    const shuffled = await shuffle.execute({ minor: true });
    assert.equal(shuffled.data.deck.length, 78);
    messages.push({ extra: { parts: [toolPart('tarot_shuffle', shuffled.data)] } });

    const afterShuffle = await draw.execute({ count: 3 });
    assert.equal(afterShuffle.data.deck.length, 75);

    messages.pop();
    const reverted = await draw.execute({ count: 3 });
    assert.equal(reverted.data.deck.length, MAJOR_CARDS.length - 5);
  } finally {
    dispose();
  }
});
