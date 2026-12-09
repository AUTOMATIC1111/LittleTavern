let chatSlot = null;
let cardSlot = null;
let chatsSlot = null;

function keep(promise) {
  promise.catch(() => {});
  return promise;
}

export function prefetchStartup(characterId, chatName, loaders) {
  if (!characterId) return;
  if (chatName) {
    chatSlot = { characterId, chatName, promise: keep(loaders.chat()) };
  }
  cardSlot = { characterId, promise: keep(loaders.card()) };
  chatsSlot = { characterId, promise: keep(loaders.chats()) };
}

export function takePrefetchedChat(characterId, chatName) {
  const entry = chatSlot;
  chatSlot = null;
  if (!entry || entry.characterId !== characterId || entry.chatName !== chatName) return null;
  return entry.promise;
}

export function takePrefetchedCard(characterId) {
  const entry = cardSlot;
  cardSlot = null;
  if (!entry || entry.characterId !== characterId) return null;
  return entry.promise;
}

export function takePrefetchedChats(characterId) {
  const entry = chatsSlot;
  chatsSlot = null;
  if (!entry || entry.characterId !== characterId) return null;
  return entry.promise;
}
