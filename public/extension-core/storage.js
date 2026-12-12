function dataPath(id) {
  return `/api/extensions/${encodeURIComponent(id)}/data`;
}

function characterSettingsPath(id) {
  return `/api/characters/${encodeURIComponent(id)}/settings`;
}

async function responseData(response) {
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : null;
  if (!response.ok) throw new Error(data?.error || response.statusText || 'Request failed');
  return data;
}

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

const primedData = new Map();

export function primeExtensionData(extensions) {
  if (!Array.isArray(extensions)) return;
  for (const extension of extensions) {
    if (!extension || typeof extension.id !== 'string') continue;
    if (!Object.hasOwn(extension, 'data')) continue;
    primedData.set(extension.id, plainObject(extension.data));
  }
}

export function resetExtensionDataCache() {
  primedData.clear();
}

export async function readExtensionData(id) {
  if (primedData.has(id)) return primedData.get(id);
  const data = await responseData(await fetch(dataPath(id)));
  return plainObject(data?.data);
}

export async function writeExtensionData(id, value) {
  const data = await responseData(await fetch(dataPath(id), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value)
  }));
  const saved = plainObject(data?.data);
  primedData.delete(id);
  return saved;
}

export async function readCharacterSettings(id) {
  const data = await responseData(await fetch(characterSettingsPath(id)));
  return plainObject(data?.settings);
}

export async function writeCharacterSettings(id, value) {
  const data = await responseData(await fetch(characterSettingsPath(id), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: value })
  }));
  return plainObject(data?.settings);
}

function chatTarget(chat) {
  const source = chat?.groupSource;
  if (source?.characterId && source?.chatName) {
    return { characterId: source.characterId, chatName: source.chatName };
  }
  return { characterId: chat?.characterId, chatName: chat?.name };
}

function chatDataPath(chat) {
  const target = chatTarget(chat);
  return `/api/characters/${encodeURIComponent(target.characterId)}/chats/${encodeURIComponent(target.chatName)}/data`;
}

function legacyChatDataKey(id) {
  return id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

export async function readChatExtensionData(id, chat) {
  if (!chat) throw new Error('No chat is open');
  if (chat.draft) return {};
  const data = plainObject((await responseData(await fetch(chatDataPath(chat))))?.data);
  if (Object.hasOwn(data, id)) return plainObject(data[id]);
  return plainObject(data[legacyChatDataKey(id)]);
}

export async function writeChatExtensionData(id, chat, value) {
  if (!chat) throw new Error('No chat is open');
  if (chat.draft) throw new Error('Save the chat before changing its data');
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Chat data must be an object');
  }
  const data = await responseData(await fetch(chatDataPath(chat), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: id, value })
  }));
  return plainObject(data?.data);
}
