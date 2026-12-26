import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRouter } from '../lib/router.js';
import { sendJson } from '../lib/http.js';

const server = await new Promise(resolve => {
  const router = createRouter();

  router.get('/api/items/special', async ({ response }) => {
    sendJson(response, 200, { special: true });
  });

  router.get('/api/items/:id', async ({ response, params }) => {
    sendJson(response, 200, { id: params.id, decoded: decodeURIComponent(params.id) });
  });

  router.all('/api/items/:id/files/*rest', async ({ response, params }) => {
    sendJson(response, 200, { id: params.id, rest: params.rest });
  });

  router.post('/api/records/import', async ({ response }) => {
    sendJson(response, 200, { imported: true });
  });

  router.get('/api/records/:id', async ({ response, params }) => {
    sendJson(response, 200, { record: params.id });
  });

  router.get('/api/tails/special/*rest', async ({ response, params }) => {
    sendJson(response, 200, { handler: 'static', rest: params.rest });
  });

  router.get('/api/tails/:id/*rest', async ({ response, params }) => {
    sendJson(response, 200, { handler: 'param', id: params.id, rest: params.rest });
  });

  router.get('/api/reserved/public', { exactOnly: true }, async ({ response }) => {
    sendJson(response, 200, { reserved: 'public' });
  });

  router.get('/api/reserved/private', { auth: 'user', exactOnly: true }, async ({ response }) => {
    sendJson(response, 200, { reserved: 'private' });
  });

  router.get('/api/reserved/:file', async ({ response, params }) => {
    sendJson(response, 200, { file: params.file });
  });

  router.get('/api/private', { auth: 'user' }, async ({ response }) => {
    sendJson(response, 200, { ok: true });
  });

  router.get('/api/admin-only', { auth: 'admin' }, async ({ response }) => {
    sendJson(response, 200, { ok: true });
  });

  router.post('/api/echo', { body: true }, async ({ response, body }) => {
    sendJson(response, 200, { body });
  });

  router.all('/api/*rest', ({ response }) => {
    sendJson(response, 404, { error: 'Not found' });
  });

  const instance = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (await router.handle(request, response, url)) return;
    sendJson(response, 404, { error: 'Static miss' });
  });

  instance.listen(0, '127.0.0.1', () => resolve(instance));
});

after(() => new Promise(resolve => server.close(resolve)));

function baseUrl() {
  const address = server.address();
  return `http://127.0.0.1:${address.port}`;
}

test('prefers literal segments over parameters', async () => {
  const literal = await fetch(`${baseUrl()}/api/items/special`);
  assert.equal(literal.status, 200);
  assert.deepEqual(await literal.json(), { special: true });

  const parameter = await fetch(`${baseUrl()}/api/items/a%20b`);
  assert.equal(parameter.status, 200);
  assert.deepEqual(await parameter.json(), { id: 'a%20b', decoded: 'a b' });
});

test('returns 405 when a known path lacks the method', async () => {
  const response = await fetch(`${baseUrl()}/api/items/one`, { method: 'POST' });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET');
  assert.deepEqual(await response.json(), { error: 'Method not allowed' });
});

test('keeps exactOnly paths from falling into parameter routes', async () => {
  const exact = await fetch(`${baseUrl()}/api/reserved/public`);
  assert.equal(exact.status, 200);
  assert.deepEqual(await exact.json(), { reserved: 'public' });

  const blocked = await fetch(`${baseUrl()}/api/reserved/public`, { method: 'POST' });
  assert.equal(blocked.status, 405);
  assert.equal(blocked.headers.get('allow'), 'GET');

  const parameter = await fetch(`${baseUrl()}/api/reserved/other`);
  assert.equal(parameter.status, 200);
  assert.deepEqual(await parameter.json(), { file: 'other' });

  const guarded = await fetch(`${baseUrl()}/api/reserved/private`, { method: 'POST' });
  assert.equal(guarded.status, 401);
  assert.deepEqual(await guarded.json(), { error: 'Select a user first' });
});

test('falls back to parameter routes when the exact path lacks the method', async () => {
  const imported = await fetch(`${baseUrl()}/api/records/import`, { method: 'POST' });
  assert.equal(imported.status, 200);
  assert.deepEqual(await imported.json(), { imported: true });

  const record = await fetch(`${baseUrl()}/api/records/import`);
  assert.equal(record.status, 200);
  assert.deepEqual(await record.json(), { record: 'import' });
});

test('prefers static wildcard branches over parameter wildcard branches', async () => {
  const response = await fetch(`${baseUrl()}/api/tails/special/a/b`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { handler: 'static', rest: 'a/b' });

  const parameter = await fetch(`${baseUrl()}/api/tails/other/a/b`);
  assert.equal(parameter.status, 200);
  assert.deepEqual(await parameter.json(), { handler: 'param', id: 'other', rest: 'a/b' });
});

test('matches wildcard tails and keeps them raw', async () => {
  const response = await fetch(`${baseUrl()}/api/items/one/files/a/b%20c.txt`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: 'one', rest: 'a/b%20c.txt' });

  const short = await fetch(`${baseUrl()}/api/items/one/files`, { method: 'DELETE' });
  assert.equal(short.status, 404);
  assert.deepEqual(await short.json(), { error: 'Not found' });
});

test('falls back to the API wildcard on unknown paths', async () => {
  const response = await fetch(`${baseUrl()}/api/missing/thing`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: 'Not found' });
});

test('parses JSON bodies and rejects malformed ones', async () => {
  const accepted = await fetch(`${baseUrl()}/api/echo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ value: 3 })
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { body: { value: 3 } });

  const malformed = await fetch(`${baseUrl()}/api/echo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"value":'
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: 'Invalid JSON body' });
});

test('rejects missing users on guarded routes', async () => {
  const response = await fetch(`${baseUrl()}/api/private`);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'Select a user first' });

  const wrongMethod = await fetch(`${baseUrl()}/api/private`, { method: 'POST' });
  assert.equal(wrongMethod.status, 401);
  assert.deepEqual(await wrongMethod.json(), { error: 'Select a user first' });

  const adminRoute = await fetch(`${baseUrl()}/api/admin-only`);
  assert.equal(adminRoute.status, 401);
  assert.deepEqual(await adminRoute.json(), { error: 'Select a user first' });
});

test('rejects bodies over a custom limit', async () => {
  const router = createRouter({ maxBodyBytes: 4 });
  router.post('/api/limited', { body: true }, async ({ response, body }) => {
    sendJson(response, 200, { body });
  });
  const instance = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (await router.handle(request, response, url)) return;
    sendJson(response, 404, { error: 'Not found' });
  });
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  try {
    const address = instance.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/api/limited`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: 3 })
    });
    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), { error: 'Request body is too large' });
  } finally {
    await new Promise(resolve => instance.close(resolve));
  }
});

test('propagates async handler rejections', async () => {
  const router = createRouter();
  router.get('/api/fail', async () => {
    throw new Error('boom');
  });
  await assert.rejects(
    router.handle({ method: 'GET', headers: {} }, {}, new URL('http://localhost/api/fail')),
    /boom/
  );
});

test('rejects duplicate, conflicting, and empty-segment route patterns', () => {
  const router = createRouter();
  router.get('/api/things/:id', () => {});
  assert.throws(() => router.get('/api/things/:id', () => {}), /Duplicate route/);
  assert.throws(() => router.post('/api/things/:name', () => {}), /Conflicting parameter name/);
  assert.throws(() => router.get('/api/bad/*rest/extra', () => {}), /Wildcard must be the last segment/);
  assert.throws(() => router.get('/api/bad/', () => {}), /empty segment/);
  assert.throws(() => router.get('/api/:id/items/:id', () => {}), /Duplicate parameter name/);
  assert.throws(() => router.get('/api/:rest/*rest', () => {}), /Duplicate parameter name/);
});
