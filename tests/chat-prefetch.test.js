import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prefetchStartup, takePrefetchedCard, takePrefetchedChat, takePrefetchedChats } from '../public/chat-prefetch.js';

function loaders(values) {
  return {
    chat: () => Promise.resolve(values.chat),
    card: () => Promise.resolve(values.card),
    chats: () => Promise.resolve(values.chats)
  };
}

test('takes each startup read once for its own character and chat', async () => {
  prefetchStartup('iris', 'Chat 1', loaders({ chat: { messages: [] }, card: { id: 'iris' }, chats: { chats: [] } }));

  const chat = takePrefetchedChat('iris', 'Chat 1');
  const card = takePrefetchedCard('iris');
  const chats = takePrefetchedChats('iris');
  assert.ok(chat);
  assert.ok(card);
  assert.ok(chats);
  assert.deepEqual(await chat, { messages: [] });
  assert.deepEqual(await card, { id: 'iris' });
  assert.deepEqual(await chats, { chats: [] });

  assert.equal(takePrefetchedChat('iris', 'Chat 1'), null);
  assert.equal(takePrefetchedCard('iris'), null);
  assert.equal(takePrefetchedChats('iris'), null);
});

test('drops reads taken for another character or chat', () => {
  prefetchStartup('iris', 'Chat 1', loaders({ chat: {}, card: {}, chats: {} }));
  assert.equal(takePrefetchedChat('iris', 'Chat 2'), null);
  assert.equal(takePrefetchedChat('iris', 'Chat 1'), null);
  assert.equal(takePrefetchedCard('other'), null);
  assert.equal(takePrefetchedCard('iris'), null);
  assert.equal(takePrefetchedChats('other'), null);
  assert.equal(takePrefetchedChats('iris'), null);
});

test('replaces the previous prefetch and ignores a missing character', () => {
  prefetchStartup('iris', 'Chat 1', loaders({ chat: { first: true }, card: { first: true }, chats: { first: true } }));
  prefetchStartup('iris', 'Chat 2', loaders({ chat: { second: true }, card: { second: true }, chats: { second: true } }));
  assert.ok(takePrefetchedChat('iris', 'Chat 2'));
  prefetchStartup('', 'Chat 3', loaders({ chat: {}, card: {}, chats: {} }));
  assert.equal(takePrefetchedChat('', 'Chat 3'), null);
  assert.equal(takePrefetchedCard(''), null);
});
