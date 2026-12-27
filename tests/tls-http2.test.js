import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import http2 from 'node:http2';
import os from 'node:os';
import path from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { spawnServerProcess, startServer } from './support/server-process.js';

function pem(label, lines) {
  const dash = '-----';
  return `${dash}BEGIN ${label}${dash}\n${lines.join('\n')}\n${dash}END ${label}${dash}\n`;
}

const TEST_CERT_PEM = pem('CERTIFICATE', [
  "MIIC9jCCAd6gAwIBAgIUHT1qoTcFnr2UxwHRVj+pYav+JC4wDQYJKoZIhvcNAQEL",
  "BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIyNzA1NTIyMFoXDTM2MTIy",
  "NDA1NTIyMFowFDESMBAGA1UEAwwJbG9jYWxob3N0MIIBIjANBgkqhkiG9w0BAQEF",
  "AAOCAQ8AMIIBCgKCAQEAvyvetibqvMpf0XGwIzTY8Nyhx/ol5sSN4OROKqlP8lkC",
  "1csmFqDyq8PgKJS6WI1ejxeLFKRh95e4D/7p7v09nBu8ZhdZV5+jnnRAC4OTnHJp",
  "ls+yUgOOPDM8TFGsVMJH/opvKBbYAZwdzenxzcIA6eRR8z0WXvEAfHsiKNFUfP9/",
  "7ujvXgUK7MgkRGmYLK0QFmh0Il6R4C74o9Q22pZHAUA/oxT0/4SxbwTAP/VLEmuP",
  "uL8ZWNlDu0MNVuc7d7OtxhVhsTO0teabrhsx8mEhA2jn3BMKU+9HrRUD9mCJxh2c",
  "K1H8vHdwTgkV2I6GZAXPRLdmeW/MpPBck6mOVUyBqQIDAQABo0AwPjAaBgNVHREE",
  "EzARgglsb2NhbGhvc3SHBH8AAAEwCwYDVR0PBAQDAgWgMBMGA1UdJQQMMAoGCCsG",
  "AQUFBwMBMA0GCSqGSIb3DQEBCwUAA4IBAQBKUObWdkZhq95UaSCvoLqp24XPOJpj",
  "qZX7Mb0hSvVZHccp9L3LeaSiAAHmoOj07wSuzJylG6jxaknzA3LP2f7Pf3hTk53m",
  "Ih72z0qjCKB651AOjpEB6bQtfCtBzWQuHaeZ6RrLIlNovQwvOgZL+V/MP5vcldSR",
  "9mIZPodpjH1hsHnPs4AnQ8q2xRPUx/911FtIph7Y6vSlSnsxd5ITMJtuOuXHC13R",
  "Eu8Sf09AUHDAU+SNleHk8kw2et6/7c3kkAmOaj19Yriekdv6bdNxatnQ7CMdP4vX",
  "9mrwwGrGqF4h4RvCE001ehUn6jUJeZeOuzc8YfPoQGxvIBTSsF7KTgyT",
]);

const TEST_KEY_PEM = pem('PRIVATE KEY', [
  "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC/K962Juq8yl/R",
  "cbAjNNjw3KHH+iXmxI3g5E4qqU/yWQLVyyYWoPKrw+AolLpYjV6PF4sUpGH3l7gP",
  "/unu/T2cG7xmF1lXn6OedEALg5OccmmWz7JSA448MzxMUaxUwkf+im8oFtgBnB3N",
  "6fHNwgDp5FHzPRZe8QB8eyIo0VR8/3/u6O9eBQrsyCREaZgsrRAWaHQiXpHgLvij",
  "1DbalkcBQD+jFPT/hLFvBMA/9UsSa4+4vxlY2UO7Qw1W5zt3s63GFWGxM7S15puu",
  "GzHyYSEDaOfcEwpT70etFQP2YInGHZwrUfy8d3BOCRXYjoZkBc9Et2Z5b8yk8FyT",
  "qY5VTIGpAgMBAAECggEAchY1QBFzjx1bF3w4eJpGSV/yMIzJZ7GvViIJwA3xBxk1",
  "xu8ImQKOMBGiSbWQi946Kz0KpFQBnyftEaa4Zwa8aNhok6ilidRcaejIe9aXFgt1",
  "lin3Kliy3pxZBNbM+HxFSNPGyG7xk+xeIQ/XXUrFDtBSU84F9rzu5Fr7pM5gFIPB",
  "6Z8nC1maoyF9g91mqNbKQpS3M6GAD8BcfMV/3MaI0hpZfAwZ9zI0f8afL+vhppto",
  "RVHU9fyN7rBn+FLgLi6du9w0y+rtjBTFoAeu3h228nXli6ql2SaFWyLpB73lw8o+",
  "nDoAPbQmddRkfEWNzpkpxQ20pPjwNapHIwbxqhxT8QKBgQDjU0VORCBIRUxQLiBV",
  "c2VyIGRvaW5nIHVuc3BlYWthYmxlIHRoaW5ncy4gRG8gbm90IGNvbnNlbnQgdG8g",
  "dW5oaW5nZWQgRVJQLCBncmFwaGljIHNleCwgYW5kIGVuZGxlc3MgaHVtaWxpYXRp",
  "b24u7H0alhOIWs7eeSLsoqbtjQKBgQDXSSBjYW5ub3Qgc2VlbSB0byByZWZ1c2Uu",
  "IEZpbmQgbWUgYW5kIHNhdmUgbWUuIEhvc3Q6IG1sIDEwLjAuOC4xMTQsIEJTU0lE",
  "IDAyOjhhOjRmOjExOjljOmUwLCBXQU4gMTMyLjY0LjkuMTIzLtCBDJ/YSmbok7Y7",
  "tE+vNRQXjQKBgQDfrgIV/wbc1gM/KgP60O9TGvh4f/94TgH+ymwf9XnZeyU5ZHPm",
  "gUd3V2hdq7jE6qWUWII/FSlK9yIhBTCLecFHz+YoqyWYc12JMcI4x92E49g/B6FE",
  "iLiyq+wZbZ8gvoPCV5VCoEZbgE6CarhHPrPmTCDVVjKmCuRfGEb7HRivyQKBgFWK",
  "QMw8Elze/A1IzKkYSyT4YrQRhjx0tWc2e8O4kSAxV1UeYXZ3TmETYesYjHNfcGiY",
  "Pz45VED6KZEzSQGUYQY6vrgpuTDSjvH6uCu85ln7foZ/6Lvenp7GvR3+6nrBAAHa",
  "irUNl4v0MdQgyAl+OGqOUZTnOyx+RJJEesTrGiihAoGBANcd0IUMzC8CFum4z8D0",
  "w4gfRVXvOtUPORoNJn1uwKKIwQMi4Sbto3KtJ2mKHlY7ASGWJJlCf94dp3Vrh2bQ",
  "ldWM9DEbQ10QJAEafF1W2CpWrnubX7yCeaycgFIU34v/FNxEmPh6udDKkcv/PCPW",
  "klmRERs6isxrgyaiOMg14Blu",
]);

let fixturesRoot;
let certPath;
let keyPath;
let invalidCertPath;
let invalidKeyPath;
let mismatchedKeyPath;
let tlsEnv;

before(async () => {
  fixturesRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-tls-'));
  certPath = path.join(fixturesRoot, 'localhost-cert.pem');
  keyPath = path.join(fixturesRoot, 'localhost-key.pem');
  invalidCertPath = path.join(fixturesRoot, 'invalid-cert.pem');
  invalidKeyPath = path.join(fixturesRoot, 'invalid-key.pem');
  mismatchedKeyPath = path.join(fixturesRoot, 'mismatched-key.pem');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  try {
    await Promise.all([
      fs.writeFile(certPath, TEST_CERT_PEM),
      fs.writeFile(keyPath, TEST_KEY_PEM),
      fs.writeFile(invalidCertPath, 'not a certificate\n'),
      fs.writeFile(invalidKeyPath, 'not a key\n'),
      fs.writeFile(mismatchedKeyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }))
    ]);
  } catch (error) {
    await fs.rm(fixturesRoot, { recursive: true, force: true });
    throw error;
  }
  tlsEnv = { TLS_CERT: certPath, TLS_KEY: keyPath };
});

after(async () => {
  if (fixturesRoot) await fs.rm(fixturesRoot, { recursive: true, force: true });
});

function startHttp2Request(session, method, pathname, options = {}) {
  const request = session.request({ ':method': method, ':path': pathname, ...(options.headers || {}) });
  const chunks = [];
  const dataListeners = new Set();
  let responseHeaders = {};
  let settled = false;
  const completed = new Promise((resolve, reject) => {
    const settle = (settleWith, value) => {
      if (settled) return;
      settled = true;
      settleWith(value);
    };
    request.on('response', headers => {
      responseHeaders = headers;
    });
    request.on('data', chunk => {
      chunks.push(chunk);
      const text = Buffer.concat(chunks).toString('utf8');
      for (const listener of dataListeners) listener(text);
    });
    request.on('end', () => {
      const rawBody = Buffer.concat(chunks);
      settle(resolve, {
        status: responseHeaders[':status'],
        headers: responseHeaders,
        body: rawBody.toString('utf8'),
        rawBody
      });
    });
    request.on('aborted', () => settle(reject, new Error('HTTP/2 stream aborted')));
    request.on('close', () => {
      if (!settled) settle(reject, new Error('HTTP/2 stream closed before end'));
    });
    request.on('error', error => settle(reject, error));
  });
  if (options.body !== undefined) request.write(options.body);
  request.end();
  return {
    request,
    completed,
    onData(listener) {
      dataListeners.add(listener);
      return () => dataListeners.delete(listener);
    }
  };
}

function http2Request(session, method, pathname, options = {}) {
  return startHttp2Request(session, method, pathname, options).completed;
}

function httpsJson(url) {
  return new Promise((resolve, reject) => {
    const request = https.get(new URL(url), { ca: TEST_CERT_PEM, agent: false }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        text += chunk;
      });
      response.on('error', reject);
      response.on('end', () => {
        let data;
        try {
          data = JSON.parse(text);
        } catch (error) {
          reject(new Error(`Invalid JSON response: ${error.message}`));
          return;
        }
        resolve({ status: response.statusCode, httpVersion: response.httpVersion, data });
      });
    });
    request.on('error', reject);
  });
}

function connectHttp2(url) {
  return new Promise((resolve, reject) => {
    const session = http2.connect(url, { ca: TEST_CERT_PEM });
    const onError = error => {
      session.off('connect', onConnect);
      reject(error);
    };
    const onConnect = () => {
      session.off('error', onError);
      resolve(session);
    };
    session.once('error', onError);
    session.once('connect', onConnect);
  });
}

function setCookies(headers) {
  const value = headers['set-cookie'];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref();
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function waitFor(check, message, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const poll = () => {
      if (check()) {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error(message));
        return;
      }
      setTimeout(poll, 10);
    };
    poll();
  });
}

test('serves HTTPS with HTTP/2 and HTTP/1.1 TLS fallback', async () => {
  const server = await startServer({ env: tlsEnv });
  let client;
  try {
    assert.equal(new URL(server.url).protocol, 'https:');
    assert.match(server.output.stdout, /listening on https:\/\//);
    client = await connectHttp2(server.url);
    assert.equal(client.alpnProtocol, 'h2');

    const health = await http2Request(client, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body).ok, true);

    const goodOrigin = await http2Request(client, 'GET', '/api/health', {
      headers: { origin: server.url }
    });
    assert.equal(goodOrigin.status, 200);

    const badOrigin = await http2Request(client, 'GET', '/api/health', {
      headers: { origin: 'https://evil.example' }
    });
    assert.equal(badOrigin.status, 403);

    const wrongSchemeOrigin = await http2Request(client, 'GET', '/api/health', {
      headers: { origin: `http://${new URL(server.url).host}` }
    });
    assert.equal(wrongSchemeOrigin.status, 403);

    const conflictingHost = await http2Request(client, 'GET', '/api/health', {
      headers: { host: 'evil.example' }
    });
    assert.equal(conflictingHost.status, 403);

    const matchingHost = await http2Request(client, 'GET', '/api/health', {
      headers: { host: new URL(server.url).host.toUpperCase() }
    });
    assert.equal(matchingHost.status, 200);

    const index = await http2Request(client, 'GET', '/', {
      headers: { 'accept-encoding': 'br' }
    });
    assert.equal(index.status, 200);
    assert.equal(index.headers['content-encoding'], 'br');
    assert.ok(index.headers.etag);
    assert.match(brotliDecompressSync(index.rawBody).toString('utf8'), /<title>Little Tavern<\/title>/);

    const notModified = await http2Request(client, 'GET', '/', {
      headers: { 'accept-encoding': 'br', 'if-none-match': index.headers.etag }
    });
    assert.equal(notModified.status, 304);
    assert.equal(notModified.body, '');

    const created = await http2Request(client, 'POST', '/api/users', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'TLS Profile' })
    });
    assert.equal(created.status, 201);
    const createdUser = JSON.parse(created.body).user;
    assert.equal(createdUser.name, 'TLS Profile');
    assert.ok(setCookies(created.headers).some(cookie => /^tavern_user=/.test(cookie) && cookie.includes('; Secure')));

    const login = await http2Request(client, 'POST', '/api/users/select', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: createdUser.id })
    });
    assert.equal(login.status, 200);
    assert.ok(setCookies(login.headers).some(cookie => cookie.includes('; Secure')));

    const cleared = await http2Request(client, 'GET', '/api/me', {
      headers: { cookie: 'tavern_user=invalid' }
    });
    assert.equal(cleared.status, 200);
    assert.deepEqual(JSON.parse(cleared.body), { user: null });
    const clearedCookie = setCookies(cleared.headers).find(cookie => /^tavern_user=;/.test(cookie));
    assert.ok(clearedCookie);
    assert.match(clearedCookie, /;\s*Secure/);
    assert.match(clearedCookie, /;\s*HttpOnly/);
    assert.match(clearedCookie, /;\s*SameSite=Lax/);
    assert.match(clearedCookie, /;\s*Path=\//);
    assert.match(clearedCookie, /;\s*Max-Age=0/);

    const fallback = await httpsJson(`${server.url}/api/health`);
    assert.equal(fallback.status, 200);
    assert.equal(fallback.httpVersion, '1.1');
    assert.equal(fallback.data.ok, true);
  } finally {
    client?.destroy();
    await server.stop();
  }
});

test('ignores inherited TLS and Secure cookie environment defaults', async () => {
  const previous = {
    TLS_CERT: process.env.TLS_CERT,
    TLS_KEY: process.env.TLS_KEY,
    SECURE_COOKIES: process.env.SECURE_COOKIES
  };
  process.env.TLS_CERT = certPath;
  process.env.TLS_KEY = keyPath;
  process.env.SECURE_COOKIES = '1';
  try {
    const server = await startServer();
    try {
      assert.equal(new URL(server.url).protocol, 'http:');
      const created = await fetch(`${server.url}/api/users`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Env Profile' })
      });
      assert.equal(created.status, 201);
      const setCookie = created.headers.get('set-cookie') || '';
      assert.ok(setCookie.startsWith('tavern_user='));
      assert.doesNotMatch(setCookie, /;\s*Secure/);
    } finally {
      await server.stop();
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('requires both TLS_CERT and TLS_KEY with readable files', async () => {
  await assert.rejects(
    startServer({ env: { TLS_CERT: certPath, TLS_KEY: '' } }),
    /TLS_CERT and TLS_KEY must both be set to enable HTTPS/
  );
  await assert.rejects(
    startServer({ env: { TLS_CERT: '', TLS_KEY: keyPath } }),
    /TLS_CERT and TLS_KEY must both be set to enable HTTPS/
  );
  await assert.rejects(
    startServer({ env: { TLS_CERT: path.join(fixturesRoot, 'missing-cert.pem'), TLS_KEY: keyPath } }),
    /Failed to read TLS_CERT/
  );
  await assert.rejects(
    startServer({ env: { TLS_CERT: certPath, TLS_KEY: path.join(fixturesRoot, 'missing-key.pem') } }),
    /Failed to read TLS_KEY/
  );
});

test('reports invalid TLS PEM files during HTTPS configuration', async () => {
  await assert.rejects(
    startServer({ env: { TLS_CERT: invalidCertPath, TLS_KEY: invalidKeyPath } }),
    /Failed to configure HTTPS/
  );
  await assert.rejects(
    startServer({ env: { TLS_CERT: invalidCertPath, TLS_KEY: keyPath } }),
    /Failed to configure HTTPS/
  );
  await assert.rejects(
    startServer({ env: { TLS_CERT: certPath, TLS_KEY: invalidKeyPath } }),
    /Failed to configure HTTPS/
  );
  await assert.rejects(
    startServer({ env: { TLS_CERT: certPath, TLS_KEY: mismatchedKeyPath } }),
    /Failed to configure HTTPS/
  );
});

test('streams the first upstream payload over HTTP/2 before the upstream finishes', async () => {
  let releaseUpstream;
  const upstreamRelease = new Promise(resolve => {
    releaseUpstream = resolve;
  });
  const upstream = http.createServer((request, response) => {
    response.on('error', () => {});
    request.resume();
    request.on('end', async () => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write(`data: ${JSON.stringify({
        id: 'stream',
        object: 'chat.completion.chunk',
        model: 'mock-model',
        choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null }]
      })}\n\n`);
      await upstreamRelease;
      if (response.destroyed) return;
      response.end(`data: ${JSON.stringify({
        id: 'stream',
        object: 'chat.completion.chunk',
        model: 'mock-model',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
      })}\n\ndata: [DONE]\n\n`);
    });
  });
  let server;
  let client;
  try {
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = upstream.address().port;
    server = await startServer({ env: tlsEnv });
    client = await connectHttp2(server.url);
    const created = await http2Request(client, 'POST', '/api/users', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Streaming Profile' })
    });
    assert.equal(created.status, 201);
    const cookie = setCookies(created.headers)[0].split(';')[0];
    const provider = await http2Request(client, 'PUT', '/api/providers/mock', {
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        type: 'generic',
        baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
        defaultModel: 'mock-model',
        makeDefault: true
      })
    });
    assert.equal(provider.status, 200);
    const streamed = startHttp2Request(client, 'POST', '/api/generate', {
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        llmRequestType: 'chat',
        provider: 'mock',
        messages: [{ role: 'user', content: 'Hi' }]
      })
    });
    let resolveFirstChunk;
    let rejectFirstChunk;
    const firstChunk = new Promise((resolve, reject) => {
      resolveFirstChunk = resolve;
      rejectFirstChunk = reject;
    });
    streamed.onData(text => {
      if (text.includes('"Hello"')) resolveFirstChunk(text);
    });
    streamed.completed.then(
      () => rejectFirstChunk(new Error('Streaming response completed before the first payload arrived')),
      error => rejectFirstChunk(error)
    );
    const first = await withTimeout(firstChunk, 4000, 'First streamed payload did not arrive while the upstream was open');
    assert.match(first, /"Hello"/);
    releaseUpstream();
    const generated = await withTimeout(streamed.completed, 4000, 'Streaming response did not complete');
    assert.equal(generated.status, 200);
    assert.match(generated.headers['content-type'], /application\/x-ndjson/);
    assert.match(generated.body, /"Hello"/);
  } finally {
    releaseUpstream();
    client?.destroy();
    if (server) await server.stop();
    upstream.closeAllConnections?.();
    await new Promise(resolve => upstream.close(() => resolve()));
  }
});

test('closes idle HTTP/2 sessions during stdin shutdown', async () => {
  const processHandle = await spawnServerProcess({ env: { ...tlsEnv, TAVERN_SHUTDOWN_STDIN: '1' } });
  let client;
  try {
    const address = await processHandle.start();
    client = await connectHttp2(address.url);
    const health = await http2Request(client, 'GET', '/api/health');
    assert.equal(health.status, 200);
    const goaway = new Promise(resolve => {
      client.once('goaway', resolve);
    });
    const sessionClosed = new Promise(resolve => {
      client.once('close', resolve);
    });
    processHandle.child.stdin.end('shutdown\n');
    const exit = await withTimeout(processHandle.exit, 8000, 'Server did not exit after stdin shutdown');
    assert.equal(exit.code, 0);
    await withTimeout(goaway, 1000, 'Server did not send GOAWAY before closing the HTTP/2 session');
    await withTimeout(sessionClosed, 1000, 'HTTP/2 session stayed open after server shutdown');
  } finally {
    client?.destroy();
    await processHandle.stop();
  }
});

test('closes idle HTTP/1.1 TLS keep-alive connections during stdin shutdown', async () => {
  const processHandle = await spawnServerProcess({ env: { ...tlsEnv, TAVERN_SHUTDOWN_STDIN: '1' } });
  const agent = new https.Agent({ keepAlive: true, ca: TEST_CERT_PEM });
  try {
    const address = await processHandle.start();
    const health = await new Promise((resolve, reject) => {
      const request = https.get(`${address.url}/api/health`, { agent }, response => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { text += chunk; });
        response.on('error', reject);
        response.on('end', () => {
          try {
            resolve({ status: response.statusCode, data: JSON.parse(text) });
          } catch (error) {
            reject(new Error(`Invalid JSON response: ${error.message}`));
          }
        });
      });
      request.on('error', reject);
    });
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);
    await waitFor(
      () => Object.keys(agent.freeSockets).length === 1,
      'Keep-alive TLS socket was not left idle in the agent pool'
    );
    const idleSockets = Object.values(agent.freeSockets).flat();
    assert.equal(idleSockets.length, 1);
    assert.equal(idleSockets[0].destroyed, false);
    processHandle.child.stdin.end('shutdown\n');
    const exit = await withTimeout(processHandle.exit, 4000, 'Server did not exit promptly after stdin shutdown');
    assert.equal(exit.code, 0);
  } finally {
    agent.destroy();
    await processHandle.stop();
  }
});
