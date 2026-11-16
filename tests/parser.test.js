import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MarkdownStreamParser, parseMarkdown } from '../public/parser.js';

function renderWithChunks(text, chunks) {
  const parser = new MarkdownStreamParser();
  const html = [];
  for (const chunk of chunks) {
    html.push(...parser.feed(chunk).newHtmlLines);
  }
  html.push(...parser.flush());
  return html.join('');
}

test('escapes raw HTML from messages', () => {
  const html = parseMarkdown('<img src=x onerror="alert(1)">');
  assert.equal(html.includes('<img'), false);
  assert.ok(html.includes('&lt;img'));
});

test('renders markdown image links', () => {
  const html = parseMarkdown('Before ![](https://example.com/image.png) after');
  assert.ok(html.includes('<img class="markdown-image" src="https://example.com/image.png" alt=""'));
});

test('can disable markdown image links', () => {
  const html = parseMarkdown('![](https://example.com/image.png)', { images: false });
  assert.equal(html.includes('<img'), false);
  assert.ok(html.includes('![](https://example.com/image.png)'));
});

test('rejects unsafe image links', () => {
  const html = parseMarkdown('![](javascript:alert(1))');
  assert.equal(html.includes('<img'), false);
});

test('keeps image syntax literal inside code spans', () => {
  const html = parseMarkdown('`![alt](https://example.com/image.png)`');
  assert.ok(html.includes('<code>![alt](https://example.com/image.png)</code>'));
  assert.equal(html.includes('<img'), false);
});

test('renders inline formatting and line breaks', () => {
  const html = parseMarkdown('First *line*\nsecond **line**');
  assert.ok(html.includes('<br>'));
  assert.ok(html.includes('<em>line</em>'));
  assert.ok(html.includes('<strong>line</strong>'));
});

test('renders fenced code blocks and lists', () => {
  const html = parseMarkdown('```js\nconst value = 1 < 2;\n```\n\n- one\n- two');
  assert.ok(html.includes('<pre class="markdown-code-block">'));
  assert.ok(html.includes('&lt; 2'));
  assert.ok(html.includes('<ul>'));
  assert.ok(html.includes('<li>one</li>'));
});

test('returns nothing for blank input', () => {
  assert.equal(parseMarkdown(''), '');
  assert.equal(parseMarkdown('   \n'), '');
});

test('keeps emphasis inside code spans literal', () => {
  const html = parseMarkdown('`**not bold**` and **bold**');
  assert.ok(html.includes('<code>**not bold**</code>'));
  assert.ok(html.includes('<strong>bold</strong>'));
});

test('marks quoted text separately from code spans', () => {
  const html = parseMarkdown('She said "hello" and `"literal"`');
  assert.ok(html.includes('<span class="quoted">&quot;hello&quot;</span>'));
  assert.ok(html.includes('<code>&quot;literal&quot;</code>'));
  assert.equal(html.includes('<span class="quoted">&quot;literal&quot;</span>'), false);
});

test('marks curly quoted text', () => {
  const html = parseMarkdown('“hello there”');
  assert.ok(html.includes('<span class="quoted">“hello there”</span>'));
});

test('renders nested lists with indentation', () => {
  const html = parseMarkdown('- one\n  - two\n    - three\n  - four\n- five');
  assert.ok(html.includes('<ul><li>one<ul><li>two<ul><li>three</li></ul></li><li>four</li></ul></li><li>five</li></ul>'));
});

test('styles unclosed quotes and italics in the streaming draft', () => {
  const parser = new MarkdownStreamParser();
  parser.feed('She says "hello *wor');
  assert.equal(parser.getDraftHtml(), '<p class="markdown-paragraph">She says <span class="quoted">&quot;hello <em>wor</em>&quot;</span></p>');
});

test('does not style unclosed markers in finalized markdown', () => {
  const html = parseMarkdown('She says "hello *wor');
  assert.ok(html.includes('&quot;hello *wor'));
  assert.equal(html.includes('class="quoted"'), false);
  assert.equal(html.includes('<em>'), false);
});

test('draft renderer does not invent a blank line', () => {
  const parser = new MarkdownStreamParser();
  parser.feed('Hello\n');
  assert.equal(parser.getDraftHtml(), '<p class="markdown-paragraph">Hello</p>');
  parser.feed('world');
  assert.equal(parser.getDraftHtml(), '<p class="markdown-paragraph">Hello<br>world</p>');
});

test('incremental rendering matches one-shot rendering for every split', () => {
  const text = '# Head\n\nFirst *line*\nsecond **line** with `**raw**`.\n\n![pic](https://example.com/pic.png)\n\n- one\n  - nested two\n    - deeper\n  - nested again\n- three\n\n1. first\n2. second\n\n```js\nconst x = 1 < 2;\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n---\n\ntail';

  for (let index = 0; index <= text.length; index++) {
    const chunked = renderWithChunks(text, [text.slice(0, index), text.slice(index)]);
    assert.equal(chunked, parseMarkdown(text), `split at ${index}`);
  }
});
