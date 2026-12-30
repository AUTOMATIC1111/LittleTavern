import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServerPool, spawnServerProcess, startServer } from './support/server-process.js';
import { isLoopbackAddress } from '../lib/identity.js';
import { APP_CSP } from '../lib/static.js';
import { messageDisplayText } from '../public/message-view.js';
import { messageFixture, textSegment,
  textMessageFixture
} from './support/message-fixtures.js';
import { makeZip } from './support/zip.js';

async function allowProfileCreation(server) {
  const listing = await api(server, '/api/users');
  assert.equal(listing.status, 200);
  let admin = listing.json.users.find(user => user.role === 'admin');
  if (!admin) {
    const created = await api(server, '/api/users', { method: 'POST', body: { name: 'Initial Admin' } });
    assert.equal(created.status, 201);
    assert.equal(created.json.user.role, 'admin');
    admin = created.json.user;
  }
  const session = await api(server, '/api/users/select', { method: 'POST', body: { userId: admin.id } });
  assert.equal(session.status, 200);
  const enabled = await api(server, '/api/admin/settings', {
    method: 'PUT',
    cookie: session.cookie,
    body: { allowNewProfiles: true }
  });
  assert.equal(enabled.status, 200);
}

const servers = createServerPool();

after(async () => {
  await servers.close();
});

async function withServer(run, options = {}) {
  const { server, fresh } = await servers.acquire({ fresh: options.fresh });
  try {
    if (options.allowProfileCreation !== false) await allowProfileCreation(server);
    await run(server);
  } finally {
    if (fresh) await server.stop();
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
    etag: response.headers.get('etag'),
    allow: response.headers.get('allow'),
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

test('recognizes loopback source addresses', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('127.0.0.2'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.20'), false);
  assert.equal(isLoopbackAddress('::ffff:192.168.1.20'), false);
  assert.equal(isLoopbackAddress(''), false);
});

test('checks whether requested directories are served', async () => {
  await withServer(async server => {
    const publicDir = path.resolve(fileURLToPath(new URL('../public/', import.meta.url)));
    const extensionsDir = path.resolve(fileURLToPath(new URL('../extensions/', import.meta.url)));
    const matched = await api(server, '/api/server/check-dirs', {
      method: 'POST',
      body: { dirs: [publicDir, extensionsDir] }
    });
    assert.equal(matched.status, 200);
    assert.equal(matched.json.app, 'little-tavern');
    assert.equal(matched.json.match, true);

    const mismatched = await api(server, '/api/server/check-dirs', {
      method: 'POST',
      body: { dirs: [publicDir, path.join(publicDir, 'missing')] }
    });
    assert.equal(mismatched.status, 200);
    assert.equal(mismatched.json.match, false);

    const invalid = await api(server, '/api/server/check-dirs', {
      method: 'POST',
      body: { dirs: [] }
    });
    assert.equal(invalid.status, 400);

    const badOrigin = await api(server, '/api/server/check-dirs', {
      method: 'POST',
      headers: { origin: 'http://evil.example' },
      body: { dirs: [publicDir, extensionsDir] }
    });
    assert.equal(badOrigin.status, 403);

    const badOriginMalformed = await api(server, '/api/server/check-dirs', {
      method: 'POST',
      headers: { origin: 'http://evil.example', 'content-type': 'application/json' },
      rawBody: '{"dirs":'
    });
    assert.equal(badOriginMalformed.status, 403);
  });
});

test('compresses compressible responses when the client asks for it', async () => {
  await withServer(async server => {
    const response = await fetch(`${server.url}/app.js`, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-encoding'), 'gzip');
    assert.equal(response.headers.get('vary'), 'Accept-Encoding');
    assert.match(await response.text(), /createApp/);

    const image = await fetch(`${server.url}/favicon-small.png`, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(image.headers.get('content-encoding'), null);
  });
});

test('serves the assembled index without view include markers', async () => {
  await withServer(async server => {
    const response = await fetch(`${server.url}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.equal(response.headers.get('content-security-policy'), APP_CSP);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    const html = await response.text();
    assert.doesNotMatch(html, /@include/);
    assert.match(html, /class="workspace"/);
    assert.match(html, /class="tab-panel chat-tab"/);

    const alias = await fetch(`${server.url}/index.html`);
    assert.equal(await alias.text(), html);
    assert.equal(alias.headers.get('content-security-policy'), APP_CSP);
    assert.equal(alias.headers.get('x-frame-options'), 'DENY');

    const cached = await fetch(`${server.url}/`, { headers: { 'if-none-match': response.headers.get('etag') } });
    assert.equal(cached.status, 304);
    assert.equal(cached.headers.get('content-security-policy'), APP_CSP);
    assert.equal(cached.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(cached.headers.get('x-frame-options'), 'DENY');
  });
});

test('preloads only client extensions enabled for the signed-in user', async () => {
  await withServer(async server => {
    const guest = await api(server, '/');
    assert.equal(guest.status, 200);
    assert.match(guest.text, /\/extensions\/strudel\/client\.js\?v=/);
    assert.doesNotMatch(guest.text, /\/extensions\/autosuggest\/client\.js\?v=/);

    const created = await api(server, '/api/users', { method: 'POST', body: { name: 'Preloads' } });
    assert.equal(created.status, 201);
    const disabled = await api(server, '/api/extensions/strudel', {
      method: 'PUT',
      cookie: created.cookie,
      body: { enabled: false }
    });
    assert.equal(disabled.status, 200);

    const signedIn = await api(server, '/', { cookie: created.cookie });
    assert.equal(signedIn.status, 200);
    assert.doesNotMatch(signedIn.text, /\/extensions\/strudel\/client\.js\?v=/);
    assert.match(signedIn.text, /\/extensions\/notes\/client\.js\?v=/);
    assert.notEqual(signedIn.etag, guest.etag);
  });
});

test('serves HEAD without a body and without compressing', async () => {
  await withServer(async server => {
    const response = await fetch(`${server.url}/app.js`, {
      method: 'HEAD',
      headers: { 'accept-encoding': 'gzip' }
    });
    assert.equal(response.status, 200);
    assert.ok(Number(response.headers.get('content-length')) > 0);
    assert.equal(response.headers.get('content-encoding'), null);
    assert.equal(await response.text(), '');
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

    const invalidExtension = await api(server, '/api/extensions/INVALID_ID');
    assert.equal(invalidExtension.status, 404);
  });
});

test('resolves replacement font families for the signed-in user', async () => {
  await withServer(async server => {
    const unauthorized = await api(server, '/api/fonts/resolve', { method: 'POST', body: { families: ['Roboto'] } });
    assert.equal(unauthorized.status, 401);

    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Fonts' } });
    assert.equal(user.status, 201);

    const wrongMethod = await api(server, '/api/fonts/resolve', { cookie: user.cookie });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.allow, 'POST');

    for (const pathname of ['/api/fonts/refresh', '/api/fonts/clear']) {
      const unauthorized = await api(server, pathname);
      assert.equal(unauthorized.status, 401);
      const forbiddenMethod = await api(server, pathname, { cookie: user.cookie });
      assert.equal(forbiddenMethod.status, 405);
      assert.equal(forbiddenMethod.allow, 'POST');
    }

    const empty = await api(server, '/api/fonts/resolve', {
      method: 'POST',
      cookie: user.cookie,
      body: { families: [] }
    });
    assert.equal(empty.status, 200);
    assert.equal(empty.json.css, '');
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
        groups: { stats: { enabled: false, individual: true } },
        characterId,
        overrides: { 'group:stats': false }
      }
    });
    assert.equal(tools.status, 200);
    assert.deepEqual(tools.json.tools, { roll: true });
    assert.deepEqual(tools.json.groups, { stats: { enabled: false, individual: true } });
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

    const limit = await api(server, '/api/ui-settings', {
      method: 'PUT',
      cookie: user.cookie,
      body: { cardImportMaxCardMb: 1 }
    });
    assert.equal(limit.status, 200);
    const oversized = await api(server, '/api/characters/import', {
      method: 'POST',
      cookie: user.cookie,
      rawBody: JSON.stringify({
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: { name: 'Oversized Card', description: 'x'.repeat(1024 * 1024 + 16) }
      }),
      headers: { 'content-type': 'application/json' }
    });
    assert.equal(oversized.status, 413);
    assert.equal(oversized.json.error, 'Card file is too large');
    const unmatched = await api(server, '/api/characters/import', {
      method: 'POST',
      cookie: user.cookie,
      rawBody: 'x'.repeat(1024 * 1024 + 16),
      headers: { 'content-type': 'application/octet-stream' }
    });
    assert.equal(unmatched.status, 400);
    assert.equal(unmatched.json.error, 'Unsupported character card file');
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

    const extensionTest = await rawGet(server, '/extensions/notes/tests/notes.test.js');
    assert.equal(extensionTest.status, 404);

    const extensionClient = await rawGet(server, '/extensions/notes/client.js');
    assert.equal(extensionClient.status, 200);

    const extensionEncodedClient = await rawGet(server, '/extensions/notes%2Fclient.js');
    assert.equal(extensionEncodedClient.status, 200);

    const extensionModule = await rawGet(server, '/extensions/aiedit/conversation.js');
    assert.equal(extensionModule.status, 200);

    const extensionDeck = await rawGet(server, '/extensions/tarot/deck.js');
    assert.equal(extensionDeck.status, 200);

    const extensionStyle = await rawGet(server, '/extensions/tarot/styles/gem1-art-deco.css');
    assert.equal(extensionStyle.status, 200);
    assert.match(extensionStyle.body, /\.tarot-sheet\.tarot-style-gem1-art-deco/);

    const noteStyle = await rawGet(server, '/extensions/notes/styles/deep-peeling-corner.css');
    assert.equal(noteStyle.status, 200);
    assert.match(noteStyle.body, /\.message-note\.note-style-deep-peeling-corner/);

    const askStyle = await rawGet(server, '/extensions/tool-ask/styles/editorial.css');
    assert.equal(askStyle.status, 200);
    assert.match(askStyle.body, /\.ask-style-editorial/);

    const extensionCard = await rawGet(server, '/extensions/tarot/cards/00-the-fool.png');
    assert.equal(extensionCard.status, 404);

    const extensionFont = await rawGet(server, '/extensions/tarot/fonts/cinzel-latin.woff2');
    assert.equal(extensionFont.status, 404);

    const extensionManifest = await rawGet(server, '/extensions/notes/manifest.json');
    assert.equal(extensionManifest.status, 404);

    const extensionFiles = await rawGet(server, '/extensions/notes/FILES.txt');
    assert.equal(extensionFiles.status, 404);

    const extensionPackage = await rawGet(server, '/extensions/backend-opencode-zen/package.json');
    assert.equal(extensionPackage.status, 404);

    const extensionCapture = await rawGet(server, '/extensions/backend-opencode-zen/captures/opencode-capture.jsonl');
    assert.equal(extensionCapture.status, 404);

    const extensionNodeModules = await rawGet(server, '/extensions/backend-opencode-zen/node_modules/');
    assert.equal(extensionNodeModules.status, 404);

    const extensionDotfile = await rawGet(server, '/extensions/notes/.env');
    assert.equal(extensionDotfile.status, 404);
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

test('starts empty then disallows new profiles by default once a profile exists', async () => {
  await withServer(async server => {
    const empty = await api(server, '/api/users');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.json, { users: [], hasHiddenProfiles: false, allowNewProfiles: true });

    const first = await api(server, '/api/users', { method: 'POST', body: { name: 'First' } });
    assert.equal(first.status, 201);
    assert.equal(first.json.user.role, 'admin');

    const listing = await api(server, '/api/users');
    assert.equal(listing.json.allowNewProfiles, false);
    assert.equal(listing.json.users.length, 1);
    assert.equal(listing.json.users[0].role, 'admin');

    const rejected = await api(server, '/api/users', { method: 'POST', body: { name: 'Blocked' } });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.json.error, 'Creating new profiles is disabled');
    const afterRejection = await api(server, '/api/users');
    assert.equal(afterRejection.json.users.length, 1);
  }, { fresh: true, allowProfileCreation: false });
});

test('ignores the profile creation setting while no profiles exist', async () => {
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-empty-'));
  await fs.writeFile(path.join(storage, 'users.json'), '{"users":[],"allowNewProfiles":false}\n');
  const server = await startServer({ storage });
  try {
    const listing = await api(server, '/api/users');
    assert.equal(listing.status, 200);
    assert.equal(listing.json.users.length, 0);
    assert.equal(listing.json.allowNewProfiles, true);
    const created = await api(server, '/api/users', { method: 'POST', body: { name: 'First' } });
    assert.equal(created.status, 201);
    assert.equal(created.json.user.role, 'admin');
    const rejected = await api(server, '/api/users', { method: 'POST', body: { name: 'Second' } });
    assert.equal(rejected.status, 403);
  } finally {
    await server.stop();
    await fs.rm(storage, { recursive: true, force: true });
  }
});

test('lets admins manage profile roles and profile creation', async () => {
  await withServer(async server => {
    const initialListing = await api(server, '/api/users');
    const initialAdmin = initialListing.json.users.find(user => user.role === 'admin');
    assert.ok(initialAdmin);
    const admin = await api(server, '/api/users/select', {
      method: 'POST',
      body: { userId: initialAdmin.id }
    });
    assert.equal(admin.status, 200);
    assert.equal(admin.json.user.role, 'admin');
    const baseline = await api(server, '/api/admin/users', { cookie: admin.cookie });
    assert.equal(baseline.status, 200);
    const baselineCount = baseline.json.users.length;
    const member = await api(server, '/api/users', { method: 'POST', body: { name: 'Member' } });
    assert.equal(member.status, 201);
    assert.equal(member.json.user.role, 'user');
    const third = await api(server, '/api/users', { method: 'POST', body: { name: 'Third' } });
    assert.equal(third.status, 201);

    const publicListing = await api(server, '/api/users');
    assert.equal(publicListing.json.allowNewProfiles, true);
    assert.equal(publicListing.json.users.length, initialListing.json.users.length + 2);

    const anonymousAdmin = await api(server, '/api/admin/users');
    assert.equal(anonymousAdmin.status, 401);
    const memberAdmin = await api(server, '/api/admin/users', { cookie: member.cookie });
    assert.equal(memberAdmin.status, 403);
    assert.equal(memberAdmin.json.error, 'Admin access required');
    const memberRole = await api(server, `/api/admin/users/${encodeURIComponent(third.json.user.id)}/role`, {
      method: 'PUT',
      cookie: member.cookie,
      body: { role: 'admin' }
    });
    assert.equal(memberRole.status, 403);
    const memberSetting = await api(server, '/api/admin/settings', {
      method: 'PUT',
      cookie: member.cookie,
      body: { allowNewProfiles: false }
    });
    assert.equal(memberSetting.status, 403);
    const anonymousAdminWrongMethod = await api(server, '/api/admin/users', { method: 'POST' });
    assert.equal(anonymousAdminWrongMethod.status, 401);
    const memberAdminWrongMethod = await api(server, '/api/admin/users', { method: 'POST', cookie: member.cookie });
    assert.equal(memberAdminWrongMethod.status, 403);
    const adminWrongMethod = await api(server, '/api/admin/users', { method: 'POST', cookie: admin.cookie });
    assert.equal(adminWrongMethod.status, 405);
    assert.equal(adminWrongMethod.allow, 'GET');

    const hidden = await api(server, '/api/me/login-visibility', {
      method: 'PUT',
      cookie: third.cookie,
      body: { hiddenFromLogin: true }
    });
    assert.equal(hidden.status, 200);
    const listing = await api(server, '/api/admin/users', { cookie: admin.cookie });
    assert.equal(listing.status, 200);
    assert.equal(listing.json.users.length, baselineCount + 2);
    assert.equal(listing.json.users.find(user => user.id === third.json.user.id).hiddenFromLogin, true);
    assert.equal(listing.json.allowNewProfiles, true);

    const selfDemote = await api(server, `/api/admin/users/${encodeURIComponent(admin.json.user.id)}/role`, {
      method: 'PUT',
      cookie: admin.cookie,
      body: { role: 'user' }
    });
    assert.equal(selfDemote.status, 400);
    assert.equal(selfDemote.json.error, 'You cannot change your own role');

    const invalidRole = await api(server, `/api/admin/users/${encodeURIComponent(member.json.user.id)}/role`, {
      method: 'PUT',
      cookie: admin.cookie,
      body: { role: 'owner' }
    });
    assert.equal(invalidRole.status, 400);
    const missingUser = await api(server, '/api/admin/users/missing/role', {
      method: 'PUT',
      cookie: admin.cookie,
      body: { role: 'admin' }
    });
    assert.equal(missingUser.status, 404);

    const promoted = await api(server, `/api/admin/users/${encodeURIComponent(member.json.user.id)}/role`, {
      method: 'PUT',
      cookie: admin.cookie,
      body: { role: 'admin' }
    });
    assert.equal(promoted.status, 200);
    assert.equal(promoted.json.user.role, 'admin');
    const promotedAdmin = await api(server, '/api/admin/users', { cookie: member.cookie });
    assert.equal(promotedAdmin.status, 200);
    assert.equal(promotedAdmin.json.users.find(user => user.id === member.json.user.id).role, 'admin');

    const demoted = await api(server, `/api/admin/users/${encodeURIComponent(member.json.user.id)}/role`, {
      method: 'PUT',
      cookie: admin.cookie,
      body: { role: 'user' }
    });
    assert.equal(demoted.status, 200);
    assert.equal(demoted.json.user.role, 'user');
    const demotedAdmin = await api(server, '/api/admin/users', { cookie: member.cookie });
    assert.equal(demotedAdmin.status, 403);

    const blocked = await api(server, '/api/admin/settings', {
      method: 'PUT',
      cookie: admin.cookie,
      body: { allowNewProfiles: false }
    });
    assert.equal(blocked.status, 200);
    assert.deepEqual(blocked.json, { allowNewProfiles: false });
    const blockedListing = await api(server, '/api/users');
    assert.equal(blockedListing.json.allowNewProfiles, false);
    const rejectedCreate = await api(server, '/api/users', { method: 'POST', body: { name: 'Blocked' } });
    assert.equal(rejectedCreate.status, 403);
    assert.equal(rejectedCreate.json.error, 'Creating new profiles is disabled');
    const afterReject = await api(server, '/api/admin/users', { cookie: admin.cookie });
    assert.equal(afterReject.json.users.length, baselineCount + 2);

    const invalidSetting = await api(server, '/api/admin/settings', {
      method: 'PUT',
      cookie: admin.cookie,
      body: { allowNewProfiles: 'yes' }
    });
    assert.equal(invalidSetting.status, 400);

    const allowed = await api(server, '/api/admin/settings', {
      method: 'PUT',
      cookie: admin.cookie,
      body: { allowNewProfiles: true }
    });
    assert.equal(allowed.status, 200);
    assert.deepEqual(allowed.json, { allowNewProfiles: true });
    const created = await api(server, '/api/users', { method: 'POST', body: { name: 'Allowed' } });
    assert.equal(created.status, 201);
    assert.equal(created.json.user.role, 'user');
  });
});

test('deletes user entries while keeping files, blocks hidden-name reuse, and restores or permanently deletes them', async () => {
  await withServer(async server => {
    const listing = await api(server, '/api/users');
    const initialAdmin = listing.json.users.find(user => user.role === 'admin');
    const admin = await api(server, '/api/users/select', { method: 'POST', body: { userId: initialAdmin.id } });
    assert.equal(admin.status, 200);

    const member = await api(server, '/api/users', { method: 'POST', body: { name: 'Reusable', password: 'secret pass' } });
    assert.equal(member.status, 201);
    const memberHandle = member.json.user.handle;
    const character = await api(server, '/api/characters', {
      method: 'POST',
      cookie: member.cookie,
      body: { name: 'Keeper' }
    });
    assert.equal(character.status, 201);
    const settingsFile = path.join(server.storage, 'users', memberHandle, 'settings.json');
    const cardFile = path.join(server.storage, 'users', memberHandle, 'characters', character.json.character.id, 'card.json');
    const tombstoneFile = path.join(server.storage, 'users', memberHandle, '.tombstone.json');
    const settingsBefore = await fs.readFile(settingsFile, 'utf8');

    const nonAdminRestore = await api(server, `/api/admin/deleted-users/${encodeURIComponent(memberHandle)}/restore`, {
      method: 'POST',
      cookie: member.cookie
    });
    assert.equal(nonAdminRestore.status, 403);
    const nonAdminPurge = await api(server, `/api/admin/deleted-users/${encodeURIComponent(memberHandle)}`, {
      method: 'DELETE',
      cookie: member.cookie
    });
    assert.equal(nonAdminPurge.status, 403);
    const nonAdminDelete = await api(server, `/api/admin/users/${encodeURIComponent(initialAdmin.id)}`, {
      method: 'DELETE',
      cookie: member.cookie
    });
    assert.equal(nonAdminDelete.status, 403);
    const selfDelete = await api(server, `/api/admin/users/${encodeURIComponent(initialAdmin.id)}`, {
      method: 'DELETE',
      cookie: admin.cookie
    });
    assert.equal(selfDelete.status, 400);
    assert.equal(selfDelete.json.error, 'You cannot delete your own user');
    const missingDelete = await api(server, '/api/admin/users/missing', {
      method: 'DELETE',
      cookie: admin.cookie
    });
    assert.equal(missingDelete.status, 404);

    const restoreActive = await api(server, `/api/admin/deleted-users/${encodeURIComponent(memberHandle)}/restore`, {
      method: 'POST',
      cookie: admin.cookie
    });
    assert.equal(restoreActive.status, 409);
    assert.equal(restoreActive.json.error, 'Profile already exists');
    const purgeActive = await api(server, `/api/admin/deleted-users/${encodeURIComponent(memberHandle)}`, {
      method: 'DELETE',
      cookie: admin.cookie
    });
    assert.equal(purgeActive.status, 409);
    assert.equal(purgeActive.json.error, 'Delete the user before permanently deleting its files');
    const missingRestore = await api(server, '/api/admin/deleted-users/missing/restore', {
      method: 'POST',
      cookie: admin.cookie
    });
    assert.equal(missingRestore.status, 404);
    const missingPurge = await api(server, '/api/admin/deleted-users/missing', {
      method: 'DELETE',
      cookie: admin.cookie
    });
    assert.equal(missingPurge.status, 404);
    const invalidRestore = await api(server, '/api/admin/deleted-users/Bad_Handle/restore', {
      method: 'POST',
      cookie: admin.cookie
    });
    assert.equal(invalidRestore.status, 400);
    const invalidPurge = await api(server, '/api/admin/deleted-users/Bad_Handle', {
      method: 'DELETE',
      cookie: admin.cookie
    });
    assert.equal(invalidPurge.status, 400);

    const promoted = await api(server, `/api/admin/users/${encodeURIComponent(member.json.user.id)}/role`, {
      method: 'PUT',
      cookie: admin.cookie,
      body: { role: 'admin' }
    });
    assert.equal(promoted.status, 200);
    const hidden = await api(server, '/api/me/login-visibility', {
      method: 'PUT',
      cookie: member.cookie,
      body: { hiddenFromLogin: true }
    });
    assert.equal(hidden.status, 200);

    const deleted = await api(server, `/api/admin/users/${encodeURIComponent(member.json.user.id)}`, {
      method: 'DELETE',
      cookie: admin.cookie
    });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.user.id, member.json.user.id);
    assert.deepEqual(deleted.json.deletedUser, { handle: memberHandle, name: 'Reusable' });

    const listed = await api(server, '/api/users');
    assert.equal(listed.json.users.some(user => user.id === member.json.user.id), false);
    assert.equal((await api(server, '/api/me', { cookie: member.cookie })).json.user, null);
    assert.equal(await fs.readFile(settingsFile, 'utf8'), settingsBefore);
    assert.ok((await fs.stat(cardFile)).isFile());
    const tombstone = JSON.parse(await fs.readFile(tombstoneFile, 'utf8'));
    assert.equal(tombstone.name, 'Reusable');
    assert.equal(tombstone.handle, memberHandle);
    assert.equal(tombstone.role, 'admin');
    assert.equal(JSON.stringify(tombstone).includes('secret pass'), false);

    const adminListing = await api(server, '/api/admin/users', { cookie: admin.cookie });
    assert.equal(adminListing.json.deletedUsers.some(user => user.handle === memberHandle && user.name === 'Reusable'), true);
    assert.equal(adminListing.json.users.some(user => user.id === member.json.user.id), false);

    const blockedRecreate = await api(server, '/api/users', { method: 'POST', body: { name: 'Reusable' } });
    assert.equal(blockedRecreate.status, 409);
    assert.equal(blockedRecreate.json.error, 'That profile name is not available');
    const blockedVariant = await api(server, '/api/users', { method: 'POST', body: { name: 'Reusable!' } });
    assert.equal(blockedVariant.status, 409);
    assert.equal(blockedVariant.json.error, 'That profile name is not available');

    const restored = await api(server, `/api/admin/deleted-users/${encodeURIComponent(memberHandle)}/restore`, {
      method: 'POST',
      cookie: admin.cookie
    });
    assert.equal(restored.status, 200);
    assert.equal(restored.json.user.id, member.json.user.id);
    assert.equal(restored.json.user.name, 'Reusable');
    assert.equal(restored.json.user.handle, memberHandle);
    assert.equal(restored.json.user.role, 'admin');
    assert.equal(restored.json.user.hasPassword, true);
    assert.equal(restored.json.user.hiddenFromLogin, true);
    assert.equal((await api(server, '/api/me', { cookie: member.cookie })).json.user, null);
    await assert.rejects(fs.stat(tombstoneFile), { code: 'ENOENT' });

    const relogin = await api(server, '/api/users/select', {
      method: 'POST',
      body: { username: 'Reusable', password: 'secret pass' }
    });
    assert.equal(relogin.status, 200);
    assert.equal(relogin.json.user.id, member.json.user.id);
    const characters = await api(server, '/api/characters', { cookie: relogin.cookie });
    assert.equal(characters.status, 200);
    assert.deepEqual(characters.json.characters.map(item => item.id), ['Keeper']);
    assert.equal(await fs.readFile(settingsFile, 'utf8'), settingsBefore);

    const deletedAgain = await api(server, `/api/admin/users/${encodeURIComponent(member.json.user.id)}`, {
      method: 'DELETE',
      cookie: admin.cookie
    });
    assert.equal(deletedAgain.status, 200);
    const permanentlyDeleted = await api(server, `/api/admin/deleted-users/${encodeURIComponent(memberHandle)}`, {
      method: 'DELETE',
      cookie: admin.cookie
    });
    assert.equal(permanentlyDeleted.status, 200);
    await assert.rejects(fs.stat(path.join(server.storage, 'users', memberHandle)), { code: 'ENOENT' });
    const afterPurge = await api(server, '/api/admin/users', { cookie: admin.cookie });
    assert.equal(afterPurge.json.deletedUsers.some(user => user.handle === memberHandle), false);

    const recreated = await api(server, '/api/users', { method: 'POST', body: { name: 'Reusable' } });
    assert.equal(recreated.status, 201);
    assert.notEqual(recreated.json.user.id, member.json.user.id);
    assert.equal(recreated.json.user.handle, memberHandle);
    const freshCharacters = await api(server, '/api/characters', { cookie: recreated.cookie });
    assert.equal(freshCharacters.status, 200);
    assert.deepEqual(freshCharacters.json.characters, []);
  });
});

test('restores orphaned user directories without valid tombstone metadata using the directory name', async () => {
  await withServer(async server => {
    const listing = await api(server, '/api/users');
    const initialAdmin = listing.json.users.find(user => user.role === 'admin');
    const admin = await api(server, '/api/users/select', { method: 'POST', body: { userId: initialAdmin.id } });
    assert.equal(admin.status, 200);

    const member = await api(server, '/api/users', { method: 'POST', body: { name: 'Orphaned Profile' } });
    assert.equal(member.status, 201);
    const handle = member.json.user.handle;
    const deleted = await api(server, `/api/admin/users/${encodeURIComponent(member.json.user.id)}`, {
      method: 'DELETE',
      cookie: admin.cookie
    });
    assert.equal(deleted.status, 200);
    await fs.writeFile(path.join(server.storage, 'users', handle, '.tombstone.json'), '{broken');

    const adminListing = await api(server, '/api/admin/users', { cookie: admin.cookie });
    const row = adminListing.json.deletedUsers.find(user => user.handle === handle);
    assert.equal(row?.name, handle);

    const restored = await api(server, `/api/admin/deleted-users/${encodeURIComponent(handle)}/restore`, {
      method: 'POST',
      cookie: admin.cookie
    });
    assert.equal(restored.status, 200);
    assert.notEqual(restored.json.user.id, member.json.user.id);
    assert.equal(restored.json.user.name, handle);
    assert.equal(restored.json.user.handle, handle);
    assert.equal(restored.json.user.role, 'user');
    assert.equal(restored.json.user.hasPassword, false);
    assert.equal(restored.json.user.lastLoginAt, null);

    const deletedAgain = await api(server, `/api/admin/users/${encodeURIComponent(restored.json.user.id)}`, {
      method: 'DELETE',
      cookie: admin.cookie
    });
    assert.equal(deletedAgain.status, 200);
    const purged = await api(server, `/api/admin/deleted-users/${encodeURIComponent(handle)}`, {
      method: 'DELETE',
      cookie: admin.cookie
    });
    assert.equal(purged.status, 200);
  });
});

test('deletes a profile entry whose directory is already missing without listing it as deleted', async () => {
  await withServer(async server => {
    const listing = await api(server, '/api/users');
    const initialAdmin = listing.json.users.find(user => user.role === 'admin');
    const admin = await api(server, '/api/users/select', { method: 'POST', body: { userId: initialAdmin.id } });
    assert.equal(admin.status, 200);

    const member = await api(server, '/api/users', { method: 'POST', body: { name: 'Gone Directory' } });
    assert.equal(member.status, 201);
    await fs.rm(path.join(server.storage, 'users', member.json.user.handle), { recursive: true, force: true });
    const deleted = await api(server, `/api/admin/users/${encodeURIComponent(member.json.user.id)}`, {
      method: 'DELETE',
      cookie: admin.cookie
    });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.deletedUser, null);
    const afterDelete = await api(server, '/api/admin/users', { cookie: admin.cookie });
    assert.equal(afterDelete.json.deletedUsers.some(user => user.handle === member.json.user.handle), false);
  });
});

test('creates only the profile directories that are used', async () => {
  await withServer(async server => {
    const created = await api(server, '/api/users', { method: 'POST', body: { name: 'Profile Layout' } });
    assert.equal(created.status, 201);
    const root = path.join(server.storage, 'users', created.json.user.handle);
    const entries = await fs.readdir(root, { withFileTypes: true });
    assert.deepEqual(
      entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort(),
      ['backups', 'characters', 'instruct']
    );
    assert.equal(entries.some(entry => entry.name === 'group chats'), false);
  });
});

test('gives new profiles the forest treehouse background by default', async () => {
  await withServer(async server => {
    const created = await api(server, '/api/users', { method: 'POST', body: { name: 'Fresh' } });
    assert.equal(created.status, 201);
    const extensions = await api(server, '/api/extensions', { cookie: created.cookie });
    assert.equal(extensions.status, 200);
    const backgrounds = extensions.json.extensions.find(item => item.id === 'backgrounds');
    assert.equal(backgrounds.enabled, true);
    assert.deepEqual(backgrounds.data.background, { source: 'bundled', file: 'forest treehouse.jpg' });
    assert.equal(extensions.json.extensions.find(item => item.id === 'autosuggest').enabled, false);
    assert.equal(extensions.json.extensions.find(item => item.id === 'cache-alert').enabled, false);
    assert.equal(extensions.json.extensions.find(item => item.id === 'strudel').enabled, true);
    const stored = JSON.parse(await fs.readFile(path.join(server.storage, 'users', created.json.user.handle, 'settings.json'), 'utf8'));
    assert.deepEqual(stored.extensionData.backgrounds.background, { source: 'bundled', file: 'forest treehouse.jpg' });
    assert.deepEqual(stored.extensions, { autosuggest: false, 'cache-alert': false });
  });
});

test('imports the Tutorial Wisp card for new profiles', async () => {
  await withServer(async server => {
    const created = await api(server, '/api/users', { method: 'POST', body: { name: 'Wisp Learner', addTutorialWisp: true } });
    assert.equal(created.status, 201);
    const listing = await api(server, '/api/characters', { cookie: created.cookie });
    assert.equal(listing.status, 200);
    const wisp = listing.json.characters.find(character => character.name === 'Tutorial Wisp');
    assert.ok(wisp);
    assert.equal(wisp.hasAvatar, true);
    const card = await api(server, `/api/characters/${encodeURIComponent(wisp.id)}`, { cookie: created.cookie });
    assert.equal(card.status, 200);
    assert.equal(card.json.character.name, 'Tutorial Wisp');
    assert.equal(card.json.character.alternate_greetings.length, 2);
    assert.match(card.json.character.first_mes, /<tutorial-line>.* -> the right arrow<\/tutorial-line>/);
    const avatarResponse = await fetch(`${server.url}/api/characters/${encodeURIComponent(wisp.id)}/avatar`, {
      headers: { cookie: created.cookie }
    });
    assert.equal(avatarResponse.status, 200);
    assert.equal(avatarResponse.headers.get('content-type'), 'image/svg+xml');
    assert.equal(avatarResponse.headers.get('content-security-policy'), "default-src 'none'; sandbox");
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
        messages: [textMessageFixture('Hi.', { name: 'Reader', role: 'user' })]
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

    const search = await api(server, `${base}?search=hi`, { cookie: user.cookie });
    assert.equal(search.status, 200);
    assert.deepEqual(search.json.matches, [{ name: 'data chat', matches: 1, snippet: 'Hi.', firstIndex: 0 }]);
    const noSearch = await api(server, `${base}?search=dragon`, { cookie: user.cookie });
    assert.deepEqual(noSearch.json.matches, []);

    const messages = await api(server, chatPath, { cookie: user.cookie });
    assert.equal(messages.json.messages.length, 1);
    assert.equal(messageDisplayText(messages.json.messages[0]), 'Hi.');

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
        messages: [textMessageFixture('Imported.', { name: 'Reader', role: 'user' })],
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

test('merges per-chat extension data by key without clobbering other keys', async () => {
  await withServer(async server => {
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Chat Data Merge' } });
    assert.equal(user.status, 201);

    const created = await api(server, '/api/characters', {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'Chat Data Merge Character' }
    });
    assert.equal(created.status, 201);
    const characterId = created.json.character.id;
    const base = `/api/characters/${characterId}/chats`;

    const chat = await api(server, base, {
      method: 'POST',
      cookie: user.cookie,
      body: {
        name: 'merge chat',
        messages: [textMessageFixture('Hi.', { name: 'Reader', role: 'user' })]
      }
    });
    assert.equal(chat.status, 201);
    const chatPath = `${base}/${encodeURIComponent('merge chat')}`;

    const note = await api(server, `${chatPath}/data`, {
      method: 'PATCH',
      cookie: user.cookie,
      body: { key: 'authors-note', value: { text: 'Rule.' } }
    });
    assert.equal(note.status, 200);
    assert.deepEqual(note.json.data, { text: 'Rule.' });

    const stats = await api(server, `${chatPath}/data`, {
      method: 'PATCH',
      cookie: user.cookie,
      body: { key: 'chat-stats', value: { requests: 2, input: 120 } }
    });
    assert.equal(stats.status, 200);
    assert.deepEqual(stats.json.data, { requests: 2, input: 120 });

    const loaded = await api(server, `${chatPath}/data`, { cookie: user.cookie });
    assert.deepEqual(loaded.json.data, {
      'authors-note': { text: 'Rule.' },
      'chat-stats': { requests: 2, input: 120 }
    });

    const invalidKey = await api(server, `${chatPath}/data`, {
      method: 'PATCH',
      cookie: user.cookie,
      body: { key: 'Bad Key', value: { text: 'Rule.' } }
    });
    assert.equal(invalidKey.status, 400);

    const invalidValue = await api(server, `${chatPath}/data`, {
      method: 'PATCH',
      cookie: user.cookie,
      body: { key: 'authors-note', value: ['Rule.'] }
    });
    assert.equal(invalidValue.status, 400);

    const tooLarge = await api(server, `${chatPath}/data`, {
      method: 'PATCH',
      cookie: user.cookie,
      body: { key: 'authors-note', value: { text: 'x'.repeat(300 * 1024) } }
    });
    assert.equal(tooLarge.status, 413);

    const unchanged = await api(server, `${chatPath}/data`, { cookie: user.cookie });
    assert.deepEqual(unchanged.json.data, loaded.json.data);
  });
});

test('lists and saves group chats through the owner, then archives and purges the aggregate', async () => {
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
    const carol = await api(server, '/api/characters', {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'Carol Group' }
    });
    assert.equal(alice.status, 201);
    assert.equal(bob.status, 201);
    assert.equal(carol.status, 201);
    const aliceId = alice.json.character.id;
    const bobId = bob.json.character.id;
    const carolId = carol.json.character.id;
    const base = `/api/characters/${aliceId}/chats`;

    const chat = await api(server, base, {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'group chat', messages: [textMessageFixture('Hello.', { speaker: { name: 'Alice Group' } })] }
    });
    assert.equal(chat.status, 201);

    const addedBob = await api(server, `${base}/${encodeURIComponent('group chat')}/group`, {
      method: 'POST',
      cookie: user.cookie,
      body: { characterId: bobId, expectedRevision: chat.json.chat.revision }
    });
    assert.equal(addedBob.status, 200);
    assert.equal(addedBob.json.header.chat_metadata.group.characters.length, 2);

    const addedCarol = await api(server, `${base}/${encodeURIComponent('group chat')}/group`, {
      method: 'POST',
      cookie: user.cookie,
      body: { characterId: carolId, expectedRevision: addedBob.json.revision }
    });
    assert.equal(addedCarol.status, 200);
    assert.equal(addedCarol.json.header.chat_metadata.group.characters.length, 3);

    const bobChats = await api(server, `/api/characters/${bobId}/chats`, { cookie: user.cookie });
    assert.equal(bobChats.status, 200);
    assert.equal(bobChats.json.chats.length, 1);
    assert.equal(bobChats.json.chats[0].groupRef.characterId, aliceId);
    assert.equal(bobChats.json.chats[0].groupRef.chatName, 'group chat');
    assert.deepEqual(bobChats.json.chats[0].groupCharacters.map(item => item.name), ['Alice Group', 'Bob Group', 'Carol Group']);

    const bobSearch = await api(server, `/api/characters/${bobId}/chats?search=hello`, { cookie: user.cookie });
    assert.equal(bobSearch.status, 200);
    assert.deepEqual(bobSearch.json.matches, [{
      name: bobChats.json.chats[0].name,
      groupRef: { characterId: aliceId, chatName: 'group chat', characterName: 'Alice Group' },
      matches: 1,
      snippet: 'Hello.',
      firstIndex: 0
    }]);

    const ownerChatPath = `${base}/${encodeURIComponent('group chat')}`;
    const groupView = await api(server, ownerChatPath, { cookie: user.cookie });
    assert.equal(groupView.status, 200);
    assert.equal(groupView.json.messages.length, 1);
    assert.equal(messageDisplayText(groupView.json.messages[0]), 'Hello.');
    assert.equal(groupView.json.group.characters.length, 3);

    const savedThroughOwner = await api(server, ownerChatPath, {
      method: 'PUT',
      cookie: user.cookie,
      body: {
        header: groupView.json.header,
        messages: [...groupView.json.messages, messageFixture({ swipes: [{ speaker: { name: 'Bob Group' }, rounds: [{ segments: [textSegment('Hi.')] }] }] })],
        expectedRevision: groupView.json.revision
      }
    });
    assert.equal(savedThroughOwner.status, 200);
    const primary = await api(server, ownerChatPath, { cookie: user.cookie });
    assert.equal(primary.json.messages.length, 2);
    assert.equal(messageDisplayText(primary.json.messages[1]), 'Hi.');

    const savedData = await api(server, `${ownerChatPath}/data`, {
      method: 'PUT',
      cookie: user.cookie,
      body: { data: { from: 'bob' } }
    });
    assert.equal(savedData.status, 200);
    const primaryData = await api(server, `${ownerChatPath}/data`, { cookie: user.cookie });
    assert.deepEqual(primaryData.json.data, { from: 'bob' });

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const uploaded = await api(server, `/api/characters/${aliceId}/images`, {
      method: 'POST',
      cookie: user.cookie,
      rawBody: png,
      headers: { 'content-type': 'image/png' }
    });
    assert.equal(uploaded.status, 201);
    const imagePath = uploaded.json.image.path;
    const ownerImage = await api(server, `/api/characters/${aliceId}${imagePath}`, { cookie: user.cookie });
    assert.equal(ownerImage.status, 200);
    const cachedImage = await api(server, `/api/characters/${aliceId}${imagePath}`, {
      cookie: user.cookie,
      headers: { 'if-none-match': `"other", ${ownerImage.etag}` }
    });
    assert.equal(cachedImage.status, 304);
    const wildcardCachedImage = await api(server, `/api/characters/${aliceId}${imagePath}`, {
      cookie: user.cookie,
      headers: { 'if-none-match': '*' }
    });
    assert.equal(wildcardCachedImage.status, 304);
    const viewerImage = await api(server, `/api/characters/${bobId}${imagePath}`, { cookie: user.cookie });
    assert.equal(viewerImage.status, 404);
    const deletedImage = await api(server, `/api/characters/${aliceId}${imagePath}`, {
      method: 'DELETE',
      cookie: user.cookie
    });
    assert.equal(deletedImage.status, 200);
    assert.equal(deletedImage.json.found, true);

    const removedBob = await api(server, `${ownerChatPath}/group/${bobId}/remove`, {
      method: 'POST',
      cookie: user.cookie
    });
    assert.equal(removedBob.status, 200);
    assert.equal(removedBob.json.removed, true);
    assert.deepEqual(removedBob.json.header.chat_metadata.group.characters.map(item => item.id), [aliceId, carolId]);
    const bobAfter = await api(server, `/api/characters/${bobId}/chats`, { cookie: user.cookie });
    assert.deepEqual(bobAfter.json.chats, []);

    const deleted = await api(server, ownerChatPath, {
      method: 'DELETE',
      cookie: user.cookie
    });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.name, 'group chat');
    assert.equal(deleted.json.characterId, aliceId);

    const missingPrimary = await api(server, `${base}/${encodeURIComponent('group chat')}`, { cookie: user.cookie });
    assert.equal(missingPrimary.status, 404);
    const carolAfter = await api(server, `/api/characters/${carolId}/chats`, { cookie: user.cookie });
    assert.deepEqual(carolAfter.json.chats, []);

    const archived = await api(server, `/api/characters/${aliceId}/archived-chats`, { cookie: user.cookie });
    assert.equal(archived.status, 200);
    assert.deepEqual(archived.json.chats.map(chat => chat.name), ['group chat']);

    const archivedSearch = await api(server, `/api/characters/${aliceId}/archived-chats?search=hello`, { cookie: user.cookie });
    assert.equal(archivedSearch.status, 200);
    assert.deepEqual(archivedSearch.json.matches, [{ name: 'group chat', matches: 1, snippet: 'Hello.', firstIndex: 0 }]);

    const archivedView = await api(server, `/api/characters/${aliceId}/archived-chats/${encodeURIComponent('group chat')}`, { cookie: user.cookie });
    assert.equal(archivedView.status, 200);
    assert.equal(archivedView.json.archived, true);
    assert.deepEqual(archivedView.json.messages.map(message => messageDisplayText(message)), ['Hello.', 'Hi.']);
    assert.equal(archivedView.json.header.chat_metadata.group.characters.length, 2);

    const restored = await api(server, `/api/characters/${aliceId}/archived-chats/${encodeURIComponent('group chat')}/restore`, {
      method: 'POST',
      cookie: user.cookie
    });
    assert.equal(restored.status, 200);
    assert.equal(restored.json.chat.name, 'group chat');
    const carolRestored = await api(server, `/api/characters/${carolId}/chats`, { cookie: user.cookie });
    assert.equal(carolRestored.json.chats.length, 1);

    await api(server, `${base}/${encodeURIComponent('group chat')}`, { method: 'DELETE', cookie: user.cookie });
    const purged = await api(server, `/api/characters/${aliceId}/archived-chats/${encodeURIComponent('group chat')}`, {
      method: 'DELETE',
      cookie: user.cookie
    });
    assert.equal(purged.status, 200);
    assert.equal(purged.json.name, 'group chat');
    const archivedAfter = await api(server, `/api/characters/${aliceId}/archived-chats`, { cookie: user.cookie });
    assert.deepEqual(archivedAfter.json.chats, []);
    const carolPurged = await api(server, `/api/characters/${carolId}/chats`, { cookie: user.cookie });
    assert.deepEqual(carolPurged.json.chats, []);
  });
});

test('hides a stale index entry when the host roster no longer includes the viewer', async () => {
  await withServer(async server => {
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Stale Images' } });
    const create = async name => {
      const result = await api(server, '/api/characters', {
        method: 'POST',
        cookie: user.cookie,
        body: { name }
      });
      return result.json.character.id;
    };
    const aliceId = await create('Image Alice');
    const bobId = await create('Image Bob');
    const base = `/api/characters/${aliceId}/chats`;
    const chat = await api(server, base, {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'stale images', messages: [] }
    });
    await api(server, `${base}/${encodeURIComponent('stale images')}/group`, {
      method: 'POST',
      cookie: user.cookie,
      body: { characterId: bobId, expectedRevision: chat.json.chat.revision }
    });

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const uploaded = await api(server, `/api/characters/${aliceId}/images`, {
      method: 'POST',
      cookie: user.cookie,
      rawBody: png,
      headers: { 'content-type': 'image/png' }
    });
    assert.equal(uploaded.status, 201);
    const imagePath = uploaded.json.image.path;
    const ownerImage = await api(server, `/api/characters/${aliceId}${imagePath}`, { cookie: user.cookie });
    assert.equal(ownerImage.status, 200);
    const viewerImage = await api(server, `/api/characters/${bobId}${imagePath}`, { cookie: user.cookie });
    assert.equal(viewerImage.status, 404);

    const primaryPath = path.join(
      server.storage,
      'users',
      user.json.user.handle,
      'characters',
      aliceId,
      'chats',
      'stale images.jsonl'
    );
    const text = await fs.readFile(primaryPath, 'utf8');
    const lines = text.split('\n');
    const header = JSON.parse(lines[0]);
    header.chat_metadata.group.characters = header.chat_metadata.group.characters
      .filter(participant => participant.id !== bobId);
    lines[0] = JSON.stringify(header);
    await fs.writeFile(primaryPath, lines.join('\n'), 'utf8');

    const bobChats = await api(server, `/api/characters/${bobId}/chats`, { cookie: user.cookie });
    assert.equal(bobChats.status, 200);
    assert.deepEqual(bobChats.json.chats, []);
  });
});

test('rejects a stale group participant removal', async () => {
  await withServer(async server => {
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Stale Removal' } });
    const create = async name => {
      const result = await api(server, '/api/characters', {
        method: 'POST',
        cookie: user.cookie,
        body: { name }
      });
      return result.json.character.id;
    };
    const aliceId = await create('Stale Alice');
    const bobId = await create('Stale Bob');
    const base = `/api/characters/${aliceId}/chats`;
    const chat = await api(server, base, {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'stale room', messages: [] }
    });
    const added = await api(server, `${base}/${encodeURIComponent('stale room')}/group`, {
      method: 'POST',
      cookie: user.cookie,
      body: { characterId: bobId, expectedRevision: chat.json.chat.revision }
    });
    assert.equal(added.status, 200);

    const stale = await api(server, `${base}/${encodeURIComponent('stale room')}/group/${bobId}/remove`, {
      method: 'POST',
      cookie: user.cookie,
      body: { expectedRevision: chat.json.chat.revision }
    });
    assert.equal(stale.status, 409);

    const current = await api(server, `${base}/${encodeURIComponent('stale room')}`, { cookie: user.cookie });
    assert.ok(current.json.header.chat_metadata.group.characters.some(item => item.id === bobId));

    const fresh = await api(server, `${base}/${encodeURIComponent('stale room')}/group/${bobId}/remove`, {
      method: 'POST',
      cookie: user.cookie,
      body: { expectedRevision: added.json.revision }
    });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.json.removed, true);
  });
});

test('purges deleted character references from groups', async () => {
  await withServer(async server => {
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Purge Groups' } });
    const create = async name => {
      const result = await api(server, '/api/characters', {
        method: 'POST',
        cookie: user.cookie,
        body: { name }
      });
      return result.json.character.id;
    };
    const aliceId = await create('Purge Alice');
    const bobId = await create('Purge Bob');
    const carolId = await create('Purge Carol');
    const daveId = await create('Purge Dave');

    const aliceBase = `/api/characters/${aliceId}/chats`;
    const chat = await api(server, aliceBase, {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'purge room', messages: [] }
    });
    await api(server, `${aliceBase}/${encodeURIComponent('purge room')}/group`, {
      method: 'POST',
      cookie: user.cookie,
      body: { characterId: bobId, expectedRevision: chat.json.chat.revision }
    });

    const deletedBob = await api(server, `/api/characters/${bobId}`, {
      method: 'DELETE',
      cookie: user.cookie
    });
    await api(server, `/api/trash/characters/${encodeURIComponent(deletedBob.json.deleted)}`, {
      method: 'DELETE',
      cookie: user.cookie
    });

    const aliceChat = await api(server, `${aliceBase}/${encodeURIComponent('purge room')}`, { cookie: user.cookie });
    assert.equal(aliceChat.status, 200);
    assert.equal(aliceChat.json.header.chat_metadata.group, undefined);

    const carolBase = `/api/characters/${carolId}/chats`;
    const camp = await api(server, carolBase, {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'purge camp', messages: [] }
    });
    await api(server, `${carolBase}/${encodeURIComponent('purge camp')}/group`, {
      method: 'POST',
      cookie: user.cookie,
      body: { characterId: daveId, expectedRevision: camp.json.chat.revision }
    });

    const deletedCarol = await api(server, `/api/characters/${carolId}`, {
      method: 'DELETE',
      cookie: user.cookie
    });
    await api(server, `/api/trash/characters/${encodeURIComponent(deletedCarol.json.deleted)}`, {
      method: 'DELETE',
      cookie: user.cookie
    });

    const daveChats = await api(server, `/api/characters/${daveId}/chats`, { cookie: user.cookie });
    assert.deepEqual(daveChats.json.chats, []);
  });
});

test('keeps a reused character id in groups when purging an older trash record', async () => {
  await withServer(async server => {
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Reuse Groups' } });
    const create = async name => {
      const result = await api(server, '/api/characters', {
        method: 'POST',
        cookie: user.cookie,
        body: { name }
      });
      return result.json.character.id;
    };
    const aliceId = await create('Reuse Alice');
    const bobId = await create('Reuse Bob');
    const base = `/api/characters/${aliceId}/chats`;
    const chat = await api(server, base, {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'reuse room', messages: [] }
    });
    await api(server, `${base}/${encodeURIComponent('reuse room')}/group`, {
      method: 'POST',
      cookie: user.cookie,
      body: { characterId: bobId, expectedRevision: chat.json.chat.revision }
    });

    const deletedBob = await api(server, `/api/characters/${bobId}`, {
      method: 'DELETE',
      cookie: user.cookie
    });
    const newBobId = await create('Reuse Bob');
    assert.equal(newBobId, bobId);

    await api(server, `/api/trash/characters/${encodeURIComponent(deletedBob.json.deleted)}`, {
      method: 'DELETE',
      cookie: user.cookie
    });

    const aliceChat = await api(server, `${base}/${encodeURIComponent('reuse room')}`, { cookie: user.cookie });
    assert.equal(aliceChat.status, 200);
    assert.deepEqual(
      aliceChat.json.header.chat_metadata.group.characters.map(item => item.id),
      [aliceId, bobId]
    );
  });
});

test('applies index chat operations through the API', async () => {
  await withServer(async server => {
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Patch User' } });
    assert.equal(user.status, 201);
    const created = await api(server, '/api/characters', {
      method: 'POST',
      cookie: user.cookie,
      body: { name: 'Patch Character' }
    });
    assert.equal(created.status, 201);
    const characterId = created.json.character.id;
    const base = `/api/characters/${characterId}/chats`;
    const chat = await api(server, base, {
      method: 'POST',
      cookie: user.cookie,
      body: {
        name: 'patch chat',
        messages: [
          textMessageFixture('One.', { name: 'Reader', role: 'user' }),
          textMessageFixture('Two.', { speaker: { name: 'Writer' } }),
          textMessageFixture('Three.', { name: 'Reader', role: 'user' })
        ]
      }
    });
    assert.equal(chat.status, 201);
    const chatPath = `${base}/${encodeURIComponent('patch chat')}`;

    const before = await api(server, chatPath, { cookie: user.cookie });
    const changed = structuredClone(before.json.messages[1]);
    changed.swipes[0].rounds[0].segments[0].raw = 'Two changed.';
    const patched = await api(server, chatPath, {
      method: 'PUT',
      cookie: user.cookie,
      body: {
        header: before.json.header,
        expectedRevision: before.json.revision,
        baseCount: 3,
        ops: [{ index: 1, delete: 1, insert: [changed] }]
      }
    });
    assert.equal(patched.status, 200);

    const loaded = await api(server, chatPath, { cookie: user.cookie });
    assert.deepEqual(loaded.json.messages.map(message => messageDisplayText(message)), ['One.', 'Two changed.', 'Three.']);

    const invalid = await api(server, chatPath, {
      method: 'PUT',
      cookie: user.cookie,
      body: {
        header: loaded.json.header,
        expectedRevision: loaded.json.revision,
        baseCount: 3,
        ops: [{ index: 4, delete: 0, insert: [] }]
      }
    });
    assert.equal(invalid.status, 400);

    const stale = await api(server, chatPath, {
      method: 'PUT',
      cookie: user.cookie,
      body: {
        header: loaded.json.header,
        expectedRevision: loaded.json.revision,
        baseCount: 2,
        ops: [{ index: 0, delete: 1, insert: [] }]
      }
    });
    assert.equal(stale.status, 409);

    const both = await api(server, chatPath, {
      method: 'PUT',
      cookie: user.cookie,
      body: {
        header: loaded.json.header,
        expectedRevision: loaded.json.revision,
        baseCount: 3,
        messages: [],
        ops: []
      }
    });
    assert.equal(both.status, 400);
  });
});

test('refuses LLM requests without a declared request type', async () => {
  await withServer(async server => {
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Routing' } });
    assert.equal(user.status, 201);

    const missing = await api(server, '/api/generate', {
      method: 'POST',
      cookie: user.cookie,
      body: { messages: [{ role: 'user', content: 'Hi' }] }
    });
    assert.equal(missing.status, 400);
    assert.match(missing.json.error, /llmRequestType/);

    const nullBody = await api(server, '/api/generate', {
      method: 'POST',
      cookie: user.cookie,
      body: null
    });
    assert.equal(nullBody.status, 400);
    assert.match(nullBody.json.error, /Request body must be an object/);

    const unknown = await api(server, '/api/generate', {
      method: 'POST',
      cookie: user.cookie,
      body: { llmRequestType: 'missing', messages: [{ role: 'user', content: 'Hi' }] }
    });
    assert.equal(unknown.status, 400);
    assert.match(unknown.json.error, /Unknown llmRequestType/);

    const catalog = await api(server, '/api/llm-request-types', { cookie: user.cookie });
    assert.equal(catalog.status, 200);
    assert.ok(catalog.json.requestTypes.some(row => row.id === 'chat'));
    assert.ok(catalog.json.requestTypes.some(row => row.id === 'compaction'));
  });
});

test('serves the bookquotes author, passage, and refresh routes', async () => {
  const booksRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bookquotes-'));
  const server = await startServer({ env: { TAVERN_BOOKQUOTES_BOOKS: booksRoot } });
  try {
    await allowProfileCreation(server);
    const authorRoot = path.join(booksRoot, 'Ursula K. Le Guin');
    await fs.mkdir(authorRoot);
    const lines = Array.from({ length: 20 }, (_, index) => (
      `line${index} ${Array.from({ length: 20 }, (_, word) => `word${index}_${word}`).join(' ')}`
    ));
    await fs.writeFile(path.join(authorRoot, 'A Wizard of Earthsea.txt'), lines.join('\n'));
    await fs.writeFile(path.join(booksRoot, 'archive.zip'), makeZip([
      { name: 'Terry Pratchett/Guards! Guards!.txt', data: lines.join('\n'), deflate: true }
    ]));

    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'Bookquotes' } });
    assert.equal(user.status, 201);

    const authors = await api(server, '/api/extensions/bookquotes/authors', { cookie: user.cookie });
    assert.equal(authors.status, 200);
    assert.deepEqual(authors.json.authors, [
      { name: 'Terry Pratchett', books: 1 },
      { name: 'Ursula K. Le Guin', books: 1 }
    ]);

    const passages = await api(server, '/api/extensions/bookquotes/passages', {
      method: 'POST',
      cookie: user.cookie,
      body: { authors: ['Ursula K. Le Guin'], count: 1, words: 40, booksPerAuthor: 0, skipPercent: 0 }
    });
    assert.equal(passages.status, 200);
    assert.equal(passages.json.passages.length, 1);
    assert.ok(passages.json.passages[0].text.split(/\s+/).length >= 12);

    const archivedPassages = await api(server, '/api/extensions/bookquotes/passages', {
      method: 'POST',
      cookie: user.cookie,
      body: { authors: ['Terry Pratchett'], count: 1, words: 40, booksPerAuthor: 0, skipPercent: 0 }
    });
    assert.equal(archivedPassages.status, 200);
    assert.equal(archivedPassages.json.passages.length, 1);
    assert.equal(archivedPassages.json.passages[0].title, 'Guards! Guards!');
    assert.ok(archivedPassages.json.passages[0].text.split(/\s+/).length >= 12);

    const empty = await api(server, '/api/extensions/bookquotes/passages', {
      method: 'POST',
      cookie: user.cookie,
      body: { authors: [], count: 1, words: 40 }
    });
    assert.equal(empty.status, 400);

    const refreshed = await api(server, '/api/extensions/bookquotes/refresh', {
      method: 'POST',
      cookie: user.cookie
    });
    assert.equal(refreshed.status, 200);
    assert.deepEqual(refreshed.json, { ok: true });

    const exposed = await api(server, '/extensions/bookquotes/books/Ursula%20K.%20Le%20Guin/A%20Wizard%20of%20Earthsea.txt');
    assert.equal(exposed.status, 404);
  } finally {
    await server.stop();
    await fs.rm(booksRoot, { recursive: true, force: true });
  }
});

test('serves the ask style index route', async () => {
  const server = await startServer();
  try {
    await allowProfileCreation(server);
    const user = await api(server, '/api/users', { method: 'POST', body: { name: 'AskStyles' } });
    assert.equal(user.status, 201);

    const index = await api(server, '/api/extensions/tool-ask/styles', { cookie: user.cookie });
    assert.equal(index.status, 200);
    const editorial = index.json.styles.find(style => style.id === 'editorial');
    assert.deepEqual(editorial, {
      id: 'editorial',
      classes: ['ask-group-krisa'],
      sheets: ['styles/ask-group-krisa.css', 'styles/editorial.css']
    });
    const defaultStyle = index.json.styles.find(style => style.id === 'default');
    assert.deepEqual(defaultStyle, {
      id: 'default',
      classes: [],
      sheets: ['styles/default.css']
    });
  } finally {
    await server.stop();
  }
});

test('rejects non-loopback hosts and mismatched origins on the default bind', async () => {
  await withServer(async server => {
    const rejected = await new Promise((resolve, reject) => {
      const request = http.request({
        host: '127.0.0.1',
        port: server.port,
        path: '/api/health',
        headers: { host: 'evil.example:9123' }
      }, response => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      });
      request.on('error', reject);
      request.end();
    });
    assert.equal(rejected, 403);

    const badOrigin = await api(server, '/api/health', { headers: { origin: 'http://evil.example' } });
    assert.equal(badOrigin.status, 403);

    const goodOrigin = await api(server, '/api/health', {
      headers: { origin: `http://127.0.0.1:${server.port}` }
    });
    assert.equal(goodOrigin.status, 200);
  });
});

test('rejects mismatched origins on non-loopback binds while allowing LAN hosts', async () => {
  const server = await startServer({ env: { HOST: '0.0.0.0' } });
  try {
    const foreignOrigin = await api(server, '/api/health', {
      headers: { origin: 'http://evil.example' }
    });
    assert.equal(foreignOrigin.status, 403);

    const sameOrigin = await api(server, '/api/health', {
      headers: { origin: `http://127.0.0.1:${server.port}` }
    });
    assert.equal(sameOrigin.status, 200);

    const rawStatus = headers => new Promise((resolve, reject) => {
      const request = http.request({
        host: '127.0.0.1',
        port: server.port,
        path: '/api/health',
        headers
      }, response => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      });
      request.on('error', reject);
      request.end();
    });
    const lanHost = `192.168.1.20:${server.port}`;
    assert.equal(await rawStatus({ host: lanHost }), 200);
    assert.equal(await rawStatus({ host: lanHost, origin: `http://${lanHost}` }), 200);
    assert.equal(await rawStatus({ host: lanHost, origin: `https://${lanHost}` }), 200);
    assert.equal(await rawStatus({ host: lanHost, origin: 'http://evil.example' }), 403);
    assert.equal(await rawStatus({ host: lanHost, origin: 'null' }), 403);
  } finally {
    await server.stop();
  }
});

test('accepts HTTPS origins for proxy logins on a plain HTTP backend', async () => {
  const server = await startServer({ env: { HOST: '0.0.0.0', SECURE_COOKIES: '1' } });
  const send = (headers, pathname, body) => new Promise((resolve, reject) => {
    const message = JSON.stringify(body);
    const request = http.request({
      host: '127.0.0.1',
      port: server.port,
      path: pathname,
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(message)
      }
    }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        let json;
        try {
          json = JSON.parse(text);
        } catch (error) {
          reject(new Error(`Invalid JSON response: ${error.message}`));
          return;
        }
        const setCookieHeader = response.headers['set-cookie'];
        resolve({
          status: response.statusCode,
          setCookie: Array.isArray(setCookieHeader) ? setCookieHeader.join('; ') : setCookieHeader || '',
          json
        });
      });
    });
    request.on('error', reject);
    request.end(message);
  });
  try {
    const host = 'tavern.example';
    const origin = `https://${host}`;
    const created = await send({ host, origin }, '/api/users', { name: 'Proxy Profile' });
    assert.equal(created.status, 201);
    assert.match(created.setCookie, /;\s*Secure/);
    const login = await send({ host, origin }, '/api/users/select', { userId: created.json.user.id });
    assert.equal(login.status, 200);
    assert.match(login.setCookie, /;\s*Secure/);
    const foreign = await send({ host, origin: 'https://evil.example' }, '/api/users/select', {
      userId: created.json.user.id
    });
    assert.equal(foreign.status, 403);
  } finally {
    await server.stop();
  }
});

test('requires passwords for protected profiles and signs session cookies', async () => {
  await withServer(async server => {
    const locked = await api(server, '/api/users', {
      method: 'POST',
      body: { name: 'Locked', password: 'secret' }
    });
    assert.equal(locked.status, 201);
    assert.equal(locked.json.user.hasPassword, true);
    assert.equal('password' in locked.json.user, false);

    const listed = await api(server, '/api/users');
    const profile = listed.json.users.find(item => item.id === locked.json.user.id);
    assert.equal(profile.hasPassword, true);
    assert.equal('password' in profile, false);
    assert.equal(JSON.stringify(listed.json).includes('scrypt'), false);

    const me = await api(server, '/api/me', { cookie: locked.cookie });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.name, 'Locked');
    assert.equal(me.json.user.hasPassword, true);

    const forged = await api(server, '/api/ui-settings', {
      cookie: `tavern_user=${locked.json.user.id}`
    });
    assert.equal(forged.status, 401);

    const token = decodeURIComponent(locked.cookie.slice(locked.cookie.indexOf('=') + 1));
    const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    const tamperedMe = await api(server, '/api/me', {
      cookie: `tavern_user=${encodeURIComponent(tampered)}`
    });
    assert.equal(tamperedMe.status, 200);
    assert.equal(tamperedMe.json.user, null);
    assert.match(tamperedMe.setCookie, /Max-Age=0/);

    const wrong = await api(server, '/api/users/select', {
      method: 'POST',
      body: { userId: locked.json.user.id, password: 'wrong' }
    });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.error, 'Incorrect username or password');

    const missing = await api(server, '/api/users/select', {
      method: 'POST',
      body: { userId: locked.json.user.id }
    });
    assert.equal(missing.status, 401);
    assert.equal(missing.json.error, 'Incorrect username or password');

    const selected = await api(server, '/api/users/select', {
      method: 'POST',
      body: { userId: locked.json.user.id, password: 'secret' }
    });
    assert.equal(selected.status, 200);
    assert.ok(selected.cookie);
    assert.equal(selected.json.user.hasPassword, true);

    const open = await api(server, '/api/users', { method: 'POST', body: { name: 'Open' } });
    assert.equal(open.status, 201);
    assert.equal(open.json.user.hasPassword, false);
    const openSelect = await api(server, '/api/users/select', {
      method: 'POST',
      body: { userId: open.json.user.id }
    });
    assert.equal(openSelect.status, 200);
    assert.ok(openSelect.cookie);
  });
});

test('changes and removes profile passwords and invalidates other sessions', async () => {
  await withServer(async server => {
    const created = await api(server, '/api/users', {
      method: 'POST',
      body: { name: 'Rotating', password: 'first' }
    });
    assert.equal(created.status, 201);
    const userId = created.json.user.id;
    const secondSession = await api(server, '/api/users/select', {
      method: 'POST',
      body: { userId, password: 'first' }
    });
    assert.equal(secondSession.status, 200);

    const wrongCurrent = await api(server, '/api/me/password', {
      method: 'PUT',
      cookie: created.cookie,
      body: { currentPassword: 'nope', password: 'second' }
    });
    assert.equal(wrongCurrent.status, 401);
    assert.equal(wrongCurrent.json.error, 'Current password is incorrect');

    const nullPassword = await api(server, '/api/me/password', {
      method: 'PUT',
      cookie: created.cookie,
      body: { currentPassword: 'first', password: null }
    });
    assert.equal(nullPassword.status, 400);

    const changed = await api(server, '/api/me/password', {
      method: 'PUT',
      cookie: created.cookie,
      body: { currentPassword: 'first', password: 'second' }
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.json.user.hasPassword, true);
    assert.ok(changed.cookie);
    assert.notEqual(changed.cookie, created.cookie);

    const oldSession = await api(server, '/api/me', { cookie: secondSession.cookie });
    assert.equal(oldSession.status, 200);
    assert.equal(oldSession.json.user, null);

    const currentSession = await api(server, '/api/me', { cookie: changed.cookie });
    assert.equal(currentSession.status, 200);
    assert.equal(currentSession.json.user.name, 'Rotating');

    const oldPassword = await api(server, '/api/users/select', {
      method: 'POST',
      body: { userId, password: 'first' }
    });
    assert.equal(oldPassword.status, 401);
    const newPassword = await api(server, '/api/users/select', {
      method: 'POST',
      body: { userId, password: 'second' }
    });
    assert.equal(newPassword.status, 200);

    const removeWrong = await api(server, '/api/me/password', {
      method: 'DELETE',
      cookie: changed.cookie,
      body: { currentPassword: 'first' }
    });
    assert.equal(removeWrong.status, 401);
    const removed = await api(server, '/api/me/password', {
      method: 'DELETE',
      cookie: changed.cookie,
      body: { currentPassword: 'second' }
    });
    assert.equal(removed.status, 200);
    assert.equal(removed.json.user.hasPassword, false);
    assert.ok(removed.cookie);

    const afterRemoval = await api(server, '/api/me', { cookie: removed.cookie });
    assert.equal(afterRemoval.status, 200);
    assert.equal(afterRemoval.json.user.name, 'Rotating');

    const openSelect = await api(server, '/api/users/select', {
      method: 'POST',
      body: { userId }
    });
    assert.equal(openSelect.status, 200);

    const removeAgain = await api(server, '/api/me/password', {
      method: 'DELETE',
      cookie: removed.cookie,
      body: {}
    });
    assert.equal(removeAgain.status, 400);
    assert.equal(removeAgain.json.error, 'No password is set');
  });
});

test('rate limits repeated profile password failures', async () => {
  await withServer(async server => {
    const created = await api(server, '/api/users', {
      method: 'POST',
      body: { name: 'Rate', password: 'secret' }
    });
    assert.equal(created.status, 201);
    const userId = created.json.user.id;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await api(server, '/api/users/select', {
        method: 'POST',
        body: { userId, password: 'wrong' }
      });
      assert.equal(response.status, 401);
    }
    const locked = await api(server, '/api/users/select', {
      method: 'POST',
      body: { userId, password: 'secret' }
    });
    assert.equal(locked.status, 429);
    assert.match(locked.json.error, /Too many attempts/);
  });
});

test('reserves login attempts before verifying concurrent passwords', async () => {
  await withServer(async server => {
    const created = await api(server, '/api/users', {
      method: 'POST',
      body: { name: 'Burst', password: 'secret' }
    });
    assert.equal(created.status, 201);
    const userId = created.json.user.id;
    const responses = await Promise.all(Array.from({ length: 8 }, () => api(server, '/api/users/select', {
      method: 'POST',
      body: { userId, password: 'wrong' }
    })));
    const statuses = responses.map(response => response.status).sort();
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429, 429, 429]);
  });
});

test('rejects empty passwords when creating profiles', async () => {
  await withServer(async server => {
    const empty = await api(server, '/api/users', {
      method: 'POST',
      body: { name: 'Empty', password: '' }
    });
    assert.equal(empty.status, 400);
    assert.equal(empty.json.error, 'Password is required');
    const listed = await api(server, '/api/users');
    assert.equal(listed.json.users.some(item => item.name === 'Empty'), false);
  });
});

test('hides profiles from the login list and selects them by username', async () => {
  await withServer(async server => {
    const created = await api(server, '/api/users', {
      method: 'POST',
      body: { name: 'Hidden', password: 'secret' }
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.user.hiddenFromLogin, false);
    assert.equal(typeof created.json.user.lastLoginAt, 'string');

    const hidden = await api(server, '/api/me/login-visibility', {
      method: 'PUT',
      cookie: created.cookie,
      body: { hiddenFromLogin: true }
    });
    assert.equal(hidden.status, 200);
    assert.equal(hidden.json.user.hiddenFromLogin, true);

    const listed = await api(server, '/api/users');
    assert.equal(listed.json.hasHiddenProfiles, true);
    assert.equal(listed.json.users.some(item => item.id === created.json.user.id), false);
    assert.equal(listed.json.users.some(item => item.name === 'Hidden'), false);
    assert.equal(listed.text.includes(created.json.user.id), false);

    const wrong = await api(server, '/api/users/select', {
      method: 'POST',
      body: { username: 'hidden', password: 'wrong' }
    });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.error, 'Incorrect username or password');

    const unknown = await api(server, '/api/users/select', {
      method: 'POST',
      body: { username: 'missing-profile', password: 'wrong' }
    });
    assert.equal(unknown.status, wrong.status);
    assert.deepEqual(unknown.json, wrong.json);

    const selected = await api(server, '/api/users/select', {
      method: 'POST',
      body: { username: 'hidden', password: 'secret' }
    });
    assert.equal(selected.status, 200);
    assert.ok(selected.cookie);
    assert.equal(selected.json.user.name, 'Hidden');

    const removeHiddenPassword = await api(server, '/api/me/password', {
      method: 'DELETE',
      cookie: created.cookie,
      body: { currentPassword: 'secret' }
    });
    assert.equal(removeHiddenPassword.status, 200);
    assert.equal(removeHiddenPassword.json.user.hasPassword, false);

    const selectedWithoutPassword = await api(server, '/api/users/select', {
      method: 'POST',
      body: { username: 'hidden' }
    });
    assert.equal(selectedWithoutPassword.status, 200);
    assert.equal(selectedWithoutPassword.json.user.name, 'Hidden');

    const invalid = await api(server, '/api/me/login-visibility', {
      method: 'PUT',
      cookie: removeHiddenPassword.cookie,
      body: { hiddenFromLogin: 'yes' }
    });
    assert.equal(invalid.status, 400);

    const unauthenticated = await api(server, '/api/me/login-visibility', {
      method: 'PUT',
      body: { hiddenFromLogin: true }
    });
    assert.equal(unauthenticated.status, 401);
  });
});

test('hides passwordless profiles and hides unknown login differences', async () => {
  await withServer(async server => {
    const open = await api(server, '/api/users', {
      method: 'POST',
      body: { name: 'Open hidden' }
    });
    assert.equal(open.status, 201);
    const hide = await api(server, '/api/me/login-visibility', {
      method: 'PUT',
      cookie: open.cookie,
      body: { hiddenFromLogin: true }
    });
    assert.equal(hide.status, 200);
    assert.equal(hide.json.user.hiddenFromLogin, true);

    const listed = await api(server, '/api/users');
    assert.equal(listed.json.hasHiddenProfiles, true);
    assert.equal(listed.json.users.some(user => user.id === open.json.user.id), false);

    const selected = await api(server, '/api/users/select', {
      method: 'POST',
      body: { username: 'open hidden' }
    });
    assert.equal(selected.status, 200);
    assert.equal(selected.json.user.id, open.json.user.id);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const unknown = await api(server, '/api/users/select', {
        method: 'POST',
        body: { username: 'nobody-here', password: 'wrong' }
      });
      assert.equal(unknown.status, 401);
      assert.deepEqual(unknown.json, { error: 'Incorrect username or password' });
    }
    const lockedUnknown = await api(server, '/api/users/select', {
      method: 'POST',
      body: { username: 'nobody-here', password: 'wrong' }
    });
    assert.equal(lockedUnknown.status, 429);
    assert.match(lockedUnknown.json.error, /Too many attempts/);
  });
});

test('serializes concurrent password changes against the current password', async () => {
  await withServer(async server => {
    const created = await api(server, '/api/users', {
      method: 'POST',
      body: { name: 'Atomic', password: 'first' }
    });
    assert.equal(created.status, 201);
    const userId = created.json.user.id;
    const [left, right] = await Promise.all([
      api(server, '/api/me/password', {
        method: 'PUT',
        cookie: created.cookie,
        body: { currentPassword: 'first', password: 'second' }
      }),
      api(server, '/api/me/password', {
        method: 'PUT',
        cookie: created.cookie,
        body: { currentPassword: 'first', password: 'third' }
      })
    ]);
    assert.deepEqual([left.status, right.status].sort(), [200, 401]);
    const second = await api(server, '/api/users/select', {
      method: 'POST',
      body: { userId, password: 'second' }
    });
    const third = await api(server, '/api/users/select', {
      method: 'POST',
      body: { userId, password: 'third' }
    });
    assert.deepEqual([second.status, third.status].sort(), [200, 401]);
  });
});
