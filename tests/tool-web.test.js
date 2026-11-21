import test from 'node:test';
import assert from 'node:assert/strict';
import { extractText } from '../extensions/tool-web/html.js';
import { parseBing, parseDuckDuckGo, toMarkdown } from '../extensions/tool-web/search.js';
import { pageText } from '../extensions/tool-web/server.js';
import { readResponseText, ResponseTooLargeError } from '../extensions/tool-web/response.js';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { setupExtension } from './support/extension-harness.js';
import { registeredTools } from '../public/extension-core/tools.js';

test('extracts readable text with markdown links and tables', () => {
  const html = `
    <html>
      <head><title>Ignored title</title></head>
      <body>
        <header>Skip this</header>
        <h1>Hello</h1>
        <p>World <a href="/x">X</a>.</p>
        <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
        <script>bad()</script>
      </body>
    </html>
  `;
  const text = extractText(html, 'https://example.com/page');
  assert.match(text, /Hello/);
  assert.match(text, /World \[X\]\(https:\/\/example\.com\/x\)/);
  assert.match(text, /\| A \| B \|/);
  assert.match(text, /\| 1 \| 2 \|/);
  assert.doesNotMatch(text, /Skip this/);
  assert.doesNotMatch(text, /bad\(\)/);
});

test('parses DuckDuckGo results and unwraps redirect links', () => {
  const html = `
    <div class="result">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">Title A</a>
      <a class="result__url" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">example.com</a>
      <a class="result__snippet">Snippet <b>A</b></a>
    </div>
    <div class="result">
      <a class="result__a" href="https://example.com/b">Title B</a>
      <a class="result__url" href="https://example.com/b">example.com</a>
      <a class="result__snippet">Snippet B</a>
    </div>
  `;
  assert.deepEqual(parseDuckDuckGo(html, 5), [
    { title: 'Title A', url: 'https://example.com/a', snippet: 'Snippet A' },
    { title: 'Title B', url: 'https://example.com/b', snippet: 'Snippet B' }
  ]);
});

test('parses Bing results and decodes redirect links', () => {
  const encoded = Buffer.from('https://example.com/b').toString('base64url');
  const html = `
    <ol>
      <li class="b_algo">
        <h2><a href="https://example.com/a"><strong>Title</strong> A</a></h2>
        <div class="b_caption"><p>Snippet A<a class="b_algoReadMore" href="#">Read more</a></p></div>
      </li>
      <li class="b_algo">
        <h2><a href="https://www.bing.com/ck/a?u=a1${encoded}">Title B</a></h2>
        <div class="b_caption"><p>Snippet B</p></div>
      </li>
    </ol>
  `;
  assert.deepEqual(parseBing(html, 5), [
    { title: 'Title A', url: 'https://example.com/a', snippet: 'Snippet A' },
    { title: 'Title B', url: 'https://example.com/b', snippet: 'Snippet B' }
  ]);
});

test('formats results as markdown', () => {
  assert.equal(toMarkdown([]), 'No results found.');
  assert.equal(
    toMarkdown([{ title: 'A [x]', url: 'https://example.com', snippet: 'S' }]),
    '# [A \\[x\\]](<https://example.com>)\nS\n'
  );
});

test('paginates page text with offsets', () => {
  assert.equal(pageText('abcdefghij', 0, 4), 'abcd\n\n[truncated: showing characters 0-4 of 10; continue with offset=4]');
  assert.equal(pageText('abcdefghij', 4, 10), 'efghij');
  assert.equal(pageText('abcdefghij', 50, 10), '[offset 50 is beyond the text length of 10 characters]');
  assert.equal(pageText('abcdefghij', 'bad', 100), 'abcdefghij');
});

test('reads response text within the byte limit', async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('hello '));
      controller.enqueue(new TextEncoder().encode('world'));
      controller.close();
    }
  });
  const response = { headers: { get: () => null }, body };
  assert.equal(await readResponseText(response, 100), 'hello world');
});

test('rejects and cancels responses over the byte limit', async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(8));
    },
    cancel() {
      cancelled = true;
    }
  });
  const response = { headers: { get: () => null }, body };
  await assert.rejects(readResponseText(response, 4), error => error instanceof ResponseTooLargeError);
  assert.equal(cancelled, true);
});

test('rejects oversized responses before streaming', async () => {
  const body = new ReadableStream({ start(controller) { controller.close(); } });
  const response = { headers: { get: name => name === 'content-length' ? '9' : null }, body };
  await assert.rejects(readResponseText(response, 4), error => error.code === 'RESPONSE_TOO_LARGE');
});

test('registers web search and fetch tools', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/extensions/tool-web/search', request => ({
    markdown: `# [${request.json.query}](<https://example.com>)\nSnippet`,
    count: 1
  }));
  env.route('POST', '/api/extensions/tool-web/fetch', request => ({
    content: `Read ${request.json.url} from ${request.json.offset}`
  }));

  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'tool-web', { name: 'Web tools' });

  try {
    const search = registeredTools.find(item => item.name === 'web_search');
    const fetchPage = registeredTools.find(item => item.name === 'web_fetch');
    assert.ok(search);
    assert.ok(fetchPage);
    assert.equal(search.hidden, true);
    assert.equal(fetchPage.hidden, true);
    assert.equal(search.group.id, 'web');
    assert.equal(fetchPage.group.id, 'web');

    const searchResult = await search.execute({ query: 'cats', limit: 5 });
    assert.match(searchResult.content, /# \[cats\]/);
    assert.deepEqual(env.requests.at(-1).json, { query: 'cats', limit: 5 });

    const fetchResult = await fetchPage.execute({ url: 'https://example.com', offset: 10, max_chars: 50 });
    assert.equal(fetchResult.content, 'Read https://example.com from 10');
    assert.deepEqual(env.requests.at(-1).json, { url: 'https://example.com', offset: 10, max_chars: 50 });
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('reports server errors from web tools', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/extensions/tool-web/search', () => env.json({ error: 'search is unavailable' }, { status: 502 }));

  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'tool-web', { name: 'Web tools' });

  try {
    const search = registeredTools.find(item => item.name === 'web_search');
    await assert.rejects(search.execute({ query: 'cats' }), /search is unavailable/);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
