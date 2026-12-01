import { jsonResponse } from './browser-environment.js';

export function applyChatOps(base, ops) {
  const messages = [];
  let cursor = 0;
  for (const op of ops) {
    for (let index = cursor; index < op.index; index += 1) messages.push(base[index]);
    for (const message of op.insert || []) messages.push(message);
    cursor = op.index + (op.delete || 0);
  }
  for (let index = cursor; index < base.length; index += 1) messages.push(base[index]);
  return messages;
}

export function prepareChat(harness) {
  const app = harness.app;
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
  app.selectedChat = { characterId: 'iris', characterName: 'Iris', name: 'tavern' };
  app.chatRevision = 'r1';
  app.chatHeader = { name: 'Iris' };
  app.characterCard = { id: 'iris', name: 'Iris', description: 'A radio operator.' };
  app.toolsLoaded = true;
  app.toolsDraft = {};
  app.messages = [];
  app.savedMessages = null;
  app.draftMessage = '';
  return app;
}

export function chatRoutes(env, options = {}) {
  let revision = 1;
  let stored = Array.isArray(options.messages) ? options.messages : null;
  env.route('GET', '/api/characters/iris/settings', () => ({ settings: {} }));
  env.route('PUT', '/api/characters/iris/chats/tavern', request => {
    const body = request.json || {};
    let pending = null;
    if (Array.isArray(body.ops) && Array.isArray(stored)) {
      pending = applyChatOps(stored, body.ops);
      body.messages = pending;
    } else if (Array.isArray(body.messages)) {
      pending = body.messages;
    }
    const result = typeof options.save === 'function'
      ? options.save(request)
      : (options.conflict ? jsonResponse({ error: 'Revision conflict' }, { status: 409 }) : { revision: `r${++revision}` });
    const status = result instanceof Response ? result.status : 200;
    if (status < 400 && pending) stored = pending;
    return result;
  });
  env.route('GET', '/api/characters/iris/chats', () => ({ chats: [] }));
}
