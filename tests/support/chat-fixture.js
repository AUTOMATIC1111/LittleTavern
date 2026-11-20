import { jsonResponse } from './browser-environment.js';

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
  app.draftMessage = '';
  return app;
}

export function chatRoutes(env, options = {}) {
  let revision = 1;
  env.route('GET', '/api/characters/iris/settings', () => ({ settings: {} }));
  env.route('PUT', '/api/characters/iris/chats/tavern', request => {
    if (typeof options.save === 'function') return options.save(request);
    return options.conflict
      ? jsonResponse({ error: 'Revision conflict' }, { status: 409 })
      : { revision: `r${++revision}` };
  });
  env.route('GET', '/api/characters/iris/chats', () => ({ chats: [] }));
}
