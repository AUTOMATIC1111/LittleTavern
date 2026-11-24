import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnServerProcess, startServer } from './support/server-process.js';

async function withServer(run) {
  const server = await startServer();
  try {
    await run(server);
  } finally {
    await server.stop();
  }
}

async function api(server, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.cookie) headers.cookie = options.cookie;
  let body = options.rawBody;
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const init = {
    method: options.method || 'GET',
    headers
  };
  if (body !== undefined) init.body = body;
  const response = await fetch(`${server.url}${pathname}`, init);
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  const setCookie = response.headers.get('set-cookie') || '';
  return {
    status: response.status,
    json,
    text,
    setCookie,
    cookie: setCookie ? setCookie.split(';')[0] : ''
  };
}

function rawGet(server, pathname) {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: '127.0.0.1', port: server.port, path: pathname }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body }));
    });
    request.on('error', reject);
  });
}

test('serves an unauthenticated health check', async () => {
  await withServer(async server => {
    const response = await api(server, '/api/health');
    assert.equal(response.status, 200);
    assert.equal(response.json.ok, true);
    assert.equal(typeof response.json.uptime, 'number');
  });
});

test('requires a user for protected routes', async () => {
  await withServer(async server => {
    const settings = await api(server, '/api/ui-settings');
    assert.equal(settings.status, 401);
    assert.equal(settings.json.error, 'Select a user first');

    const me = await api(server, '/api/me');
    assert.equal(me.status, 200);
    assert.equal(me.json.user, null);

    const stale = await api(server, '/api/me', { cookie: 'tavern_user=missing-user' });
    assert.equal(stale.status, 200);
    assert.equal(stale.json.user, null);
    assert.match(stale.setCookie, /Max-Age=0/);
  });
});

test('isolates users, settings, and characters by cookie', async () => {
  await withServer(async server => {
    const first = await api(server, '/api/users', { method: 'POST', body: { name: 'Alpha' } });
    assert.equal(first.status, 201);
    assert.ok(first.cookie);

    const second = await api(server, '/api/users', { method: 'POST', body: { name: 'Beta' } });
    assert.equal(second.status, 201);
    assert.ok(second.cookie);
    assert.notEqual(first.cookie, second.cookie);

    const saved = await api(server, '/api/ui-settings', {
      method: 'PUT',
      cookie: first.cookie,
      body: { hideMessageButtons: false, characterPageSize: 7 }
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.settings.hideMessageButtons, false);

    const firstSettings = await api(server, '/api/ui-settings', { cookie: first.cookie });
    assert.equal(firstSettings.json.settings.hideMessageButtons, false);
    assert.equal(firstSettings.json.settings.characterPageSize, 7);

    const secondSettings = await api(server, '/api/ui-settings', { cookie: second.cookie });
    assert.equal(secondSettings.json.settings.hideMessageButtons, true);
    assert.equal(secondSettings.json.settings.characterPageSize, 20);

    const created = await api(server, '/api/characters', {
      method: 'POST',
      cookie: first.cookie,
      body: { name: 'Secret Character' }
    });
    assert.equal(created.status, 201);
    const characterId = created.json.character.id;

    const ownMeta = await api(server, `/api/characters/${characterId}/meta`, { cookie: first.cookie });
    assert.equal(ownMeta.status, 200);
    assert.equal(ownMeta.json.character.name, 'Secret Character');

    const otherMeta = await api(server, `/api/characters/${characterId}/meta`, { cookie: second.cookie });
    assert.equal(otherMeta.status, 404);

    const otherList = await api(server, '/api/characters', { cookie: second.cookie });
    assert.equal(otherList.status, 200);
    assert.equal(otherList.json.characters.some(character => character.id === characterId), false);
  });
});

test('stores per-character settings and tool overrides', async () => {
  await withServer(async server => {
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Settings' } });
    assert.equal(user.status, 201);

    const created = await api(server, '/api/characters', {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'Settings Character' }
    });
    assert.equal(created.status, 201);
    const characterId = created.json.character.id;

    const empty = await api(server, `/api/characters/${characterId}/settings`, { cookie: user.cookie });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.json.settings, {});

    const saved = await api(server, `/api/characters/${characterId}/settings`, {
      method: 'PUT',
      cookie: user.cookie,
      body: { settings: { extensions: { stats: { score: 4 } } } }
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json.settings, { extensions: { stats: { score: 4 } } });

    const tools = await api(server, '/api/tools', {
      method: 'PUT',
      cookie: user.cookie,
      body: {
        tools: { roll: true },
        characterId,
        overrides: { 'group:stats': false }
      }
    });
    assert.equal(tools.status, 200);
    assert.deepEqual(tools.json.tools, { roll: true });
    assert.deepEqual(tools.json.overrides, { 'group:stats': false });

    const perCharacter = await api(server, `/api/characters/${characterId}/settings`, { cookie: user.cookie });
    assert.deepEqual(perCharacter.json.settings, {
      extensions: { stats: { score: 4 } },
      tools: { overrides: { 'group:stats': false } }
    });
  });
});

test('maps domain errors to HTTP status codes', async () => {
  await withServer(async server => {
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Errors' } });
    assert.equal(user.status, 201);

    const created = await api(server, '/api/characters', {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'Error Character' }
    });
    assert.equal(created.status, 201);
    const characterId = created.json.character.id;

    const deleted = await api(server, `/api/characters/${characterId}`, {
      method: 'DELETE',
      cookie: user.cookie
    });
    assert.equal(deleted.status, 200);

    const missing = await api(server, `/api/characters/${characterId}`, {
      method: 'DELETE',
      cookie: user.cookie
    });
    assert.equal(missing.status, 404);

    const image = await api(server, '/api/characters/missing-character/images', {
      method: 'POST',
      cookie: user.cookie,
      rawBody: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      headers: { 'content-type': 'image/png' }
    });
    assert.equal(image.status, 404);
  });
});

test('rejects malformed JSON and oversized bodies', async () => {
  await withServer(async server => {
    const malformed = await api(server, '/api/users', {
      method: 'POST',
      rawBody: '{"name":',
      headers: { 'content-type': 'application/json' }
    });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.json.error, 'Invalid JSON body');

    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Uploader' } });
    const oversizedJson = await api(server, '/api/ui-settings', {
      method: 'PUT',
      cookie: user.cookie,
      rawBody: 'x'.repeat(9 * 1024 * 1024),
      headers: { 'content-type': 'application/json' }
    });
    assert.equal(oversizedJson.status, 413);
    assert.equal(oversizedJson.json.error, 'Request body is too large');

    const oversized = await api(server, '/api/characters/import', {
      method: 'POST',
      cookie: user.cookie,
      rawBody: 'x'.repeat(33 * 1024 * 1024),
      headers: { 'content-type': 'application/octet-stream' }
    });
    assert.equal(oversized.status, 413);
    assert.equal(oversized.json.error, 'Card file is too large');
  });
});

test('blocks static and extension path traversal', async () => {
  await withServer(async server => {
    const staticTraversal = await rawGet(server, '/%2e%2e/package.json');
    assert.equal(staticTraversal.status, 404);
    assert.equal(staticTraversal.body.includes('"name": "little-tavern"'), false);

    const extensionTraversal = await rawGet(server, '/extensions/%2e%2e/package.json');
    assert.equal(extensionTraversal.status, 404);
    assert.equal(extensionTraversal.body.includes('"name": "little-tavern"'), false);
  });
});

test('refuses to start with an invalid users registry', async () => {
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-corrupt-'));
  await fs.writeFile(path.join(storage, 'users.json'), '{"users":"not-an-array"}\n');
  const processHandle = await spawnServerProcess({ storage });
  try {
    const result = await processHandle.exit;
    assert.equal(result.code, 1);
    assert.match(processHandle.output.stderr, /Failed to initialize storage/);
    assert.match(processHandle.output.stderr, /Invalid storage\/users\.json/);
  } finally {
    await processHandle.stop();
    await fs.rm(storage, { recursive: true, force: true });
  }
});

test('rejects encoded path traversal in trash records', async () => {
  await withServer(async server => {
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Traversal' } });
    assert.equal(user.status, 201);
    const created = await api(server, '/api/characters', {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'Traversal Target' }
    });
    assert.equal(created.status, 201);
    const characterId = created.json.character.id;

    const traversal = `2026-01-01-00-00-00-%2F..%2F..%2Fcharacters%2F${encodeURIComponent(characterId)}`;
    const purge = await api(server, `/api/trash/characters/${traversal}`, {
      method: 'DELETE',
      cookie: user.cookie
    });
    assert.equal(purge.status, 400);

    const meta = await api(server, `/api/characters/${encodeURIComponent(characterId)}/meta`, { cookie: user.cookie });
    assert.equal(meta.status, 200);
  });
});

test('serializes concurrent user creation', async () => {
  await withServer(async server => {
    const responses = await Promise.all(Array.from({ length: 8 }, () => (
      api(server, '/api/users', { method: 'POST', body: { name: 'Race' } })
    )));
    assert.equal(responses.every(response => response.status === 201), true);

    const users = await api(server, '/api/users');
    assert.equal(users.status, 200);
    const raced = users.json.users.filter(user => user.name === 'Race');
    assert.equal(raced.length, 8);
    assert.equal(new Set(users.json.users.map(user => user.id)).size, users.json.users.length);
    assert.equal(new Set(users.json.users.map(user => user.handle)).size, users.json.users.length);
    assert.equal(users.json.users.filter(user => user.role === 'admin').length, 1);
  });
});

test('stores chat data beside the chat without rewriting messages', async () => {
  await withServer(async server => {
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Chat Data' } });
    assert.equal(user.status, 201);

    const created = await api(server, '/api/characters', {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'Chat Data Character' }
    });
    assert.equal(created.status, 201);
    const characterId = created.json.character.id;
    const base = `/api/characters/${characterId}/chats`;

    const chat = await api(server, base, {
      method: 'POST',
      cookie: user.cookie,
      body: {
        name: 'data chat',
        messages: [{ name: 'Reader', is_user: true, is_system: false, mes: 'Hi.', extra: {} }]
      }
    });
    assert.equal(chat.status, 201);
    const chatPath = `${base}/${encodeURIComponent('data chat')}`;

    const empty = await api(server, `${chatPath}/data`, { cookie: user.cookie });
    assert.deepEqual(empty.json.data, {});

    const saved = await api(server, `${chatPath}/data`, {
      method: 'PUT',
      cookie: user.cookie,
      body: { data: { authorsNote: { text: 'Rule.' } } }
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json.data, { authorsNote: { text: 'Rule.' } });

    const loaded = await api(server, `${chatPath}/data`, { cookie: user.cookie });
    assert.deepEqual(loaded.json.data, { authorsNote: { text: 'Rule.' } });

    const download = await api(server, `${chatPath}/download`, { cookie: user.cookie });
    const exportedLines = download.text.split('\n');
    assert.deepEqual(JSON.parse(exportedLines[0]).chat_data, { authorsNote: { text: 'Rule.' } });
    assert.equal(JSON.parse(exportedLines[1]).mes, 'Hi.');

    const messages = await api(server, chatPath, { cookie: user.cookie });
    assert.equal(messages.json.messages.length, 1);
    assert.equal(messages.json.messages[0].mes, 'Hi.');

    const renamed = await api(server, chatPath, {
      method: 'PATCH',
      cookie: user.cookie,
      body: { name: 'renamed data chat' }
    });
    assert.equal(renamed.status, 200);
    const renamedPath = `${base}/${encodeURIComponent('renamed data chat')}`;
    const moved = await api(server, `${renamedPath}/data`, { cookie: user.cookie });
    assert.deepEqual(moved.json.data, { authorsNote: { text: 'Rule.' } });

    const imported = await api(server, base, {
      method: 'POST',
      cookie: user.cookie,
      body: {
        name: 'imported data chat',
        header: { chat_metadata: {} },
        messages: [{ name: 'Reader', is_user: true, is_system: false, mes: 'Imported.', extra: {} }],
        data: { authorsNote: { text: 'Imported rule.' } }
      }
    });
    assert.equal(imported.status, 201);
    const importedPath = `${base}/${encodeURIComponent('imported data chat')}`;
    const importedData = await api(server, `${importedPath}/data`, { cookie: user.cookie });
    assert.deepEqual(importedData.json.data, { authorsNote: { text: 'Imported rule.' } });
    const importedChat = await api(server, importedPath, { cookie: user.cookie });
    assert.equal(importedChat.json.header.chat_data, undefined);
  });
});

test('creates group chat links and removes them cleanly', async () => {
  await withServer(async server => {
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Group User' } });
    assert.equal(user.status, 201);
    const alice = await api(server, '/api/characters', {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'Alice Group' }
    });
    const bob = await api(server, '/api/characters', {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'Bob Group' }
    });
    assert.equal(alice.status, 201);
    assert.equal(bob.status, 201);
    const aliceId = alice.json.character.id;
    const bobId = bob.json.character.id;
    const base = `/api/characters/${aliceId}/chats`;

    const chat = await api(server, base, {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'group chat', messages: [{ name: 'Alice Group', is_user: false, mes: 'Hello.' }] }
    });
    assert.equal(chat.status, 201);

    const added = await api(server, `${base}/${encodeURIComponent('group chat')}/group`, {
      method: 'POST',
      cookie: user.cookie,
      body: { characterId: bobId, expectedRevision: chat.json.chat.revision }
    });
    assert.equal(added.status, 200);
    assert.equal(added.json.header.chat_metadata.group.characters.length, 2);

    const bobChats = await api(server, `/api/characters/${bobId}/chats`, { cookie: user.cookie });
    assert.equal(bobChats.status, 200);
    assert.equal(bobChats.json.chats.length, 1);
    assert.equal(bobChats.json.chats[0].groupRef.characterId, aliceId);
    assert.equal(bobChats.json.chats[0].groupRef.chatName, 'group chat');
    assert.deepEqual(bobChats.json.chats[0].groupCharacters.map(item => item.name), ['Alice Group', 'Bob Group']);

    const dummyName = bobChats.json.chats[0].name;
    const dummy = await api(server, `/api/characters/${bobId}/chats/${encodeURIComponent(dummyName)}`, { cookie: user.cookie });
    assert.equal(dummy.status, 200);
    assert.equal(dummy.json.messages.length, 0);
    assert.equal(dummy.json.groupRef.characterId, aliceId);

    const removed = await api(server, `/api/characters/${bobId}/chats/${encodeURIComponent(dummyName)}`, {
      method: 'DELETE',
      cookie: user.cookie
    });
    assert.equal(removed.status, 200);
    assert.equal(removed.json.group.dummy, true);

    const primary = await api(server, `${base}/${encodeURIComponent('group chat')}`, { cookie: user.cookie });
    assert.equal(primary.json.header.chat_metadata.group, undefined);
    const bobAfter = await api(server, `/api/characters/${bobId}/chats`, { cookie: user.cookie });
    assert.deepEqual(bobAfter.json.chats, []);
  });
});
