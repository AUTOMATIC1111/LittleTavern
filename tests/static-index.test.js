import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { baseStylesheetHref, injectStylesheetHref, serveIndex } from '../lib/static.js';

function responseRecorder(request) {
  return {
    req: request,
    headersSent: false,
    destroyed: false,
    writableEnded: false,
    status: 0,
    headers: {},
    body: null,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    end(body) {
      this.body = body;
      this.writableEnded = true;
    }
  };
}

test('builds a content-versioned base stylesheet href', () => {
  const href = baseStylesheetHref('body { color: red; }');
  assert.match(href, /^\/styles\/style\.css\?v=[A-Za-z0-9_-]{10}$/);
  assert.equal(baseStylesheetHref('body { color: red; }'), href);
  assert.notEqual(baseStylesheetHref('body { color: blue; }'), href);
  assert.equal(baseStylesheetHref(''), '/styles/style.css');
});

test('injects the stylesheet href into the index link', async () => {
  const index = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const href = '/styles/style.css?v=abc123';
  const html = injectStylesheetHref(index, href);
  assert.ok(html.includes(`href="${href}"`));
  assert.ok(injectStylesheetHref(html, '/styles/style.css?v=def456').includes('href="/styles/style.css?v=def456"'));
  assert.ok(injectStylesheetHref("<link rel=\"stylesheet\" href='/styles/style.css'>", '/styles/style.css?v=xyz').includes("href='/styles/style.css?v=xyz'"));
  assert.equal(injectStylesheetHref('<div data-href="/styles/style.css"></div>', href), '<div data-href="/styles/style.css"></div>');
});

test('serveIndex serves the versioned stylesheet link with a matching etag', async () => {
  const request = { method: 'GET', headers: {} };
  const response = responseRecorder(request);
  await serveIndex(request, response);
  assert.equal(response.status, 200);
  const html = response.body.toString('utf8');
  assert.match(html, /href="\/styles\/style\.css\?v=[A-Za-z0-9_-]{10}"/);
  assert.match(response.headers.ETag, /^W\/"/);
  assert.equal(response.headers.Vary, 'Cookie, Accept-Encoding');

  const cachedRequest = { method: 'GET', headers: { 'if-none-match': response.headers.ETag } };
  const cachedResponse = responseRecorder(cachedRequest);
  await serveIndex(cachedRequest, cachedResponse);
  assert.equal(cachedResponse.status, 304);
});
