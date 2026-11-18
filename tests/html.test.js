import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeHtml } from '../public/html.js';
import { MarkdownStreamParser, parseMarkdown } from '../public/parser.js';

function renderWithChunks(text, chunks) {
  const parser = new MarkdownStreamParser({ html: true });
  const html = [];
  for (const chunk of chunks) {
    html.push(...parser.feed(chunk).newHtmlLines);
  }
  html.push(...parser.flush());
  return html.join('');
}

test('removes script tags and their contents', () => {
  const html = sanitizeHtml('<script>alert(1)</script><p>ok</p>');
  assert.equal(html.includes('script'), false);
  assert.equal(html.includes('alert'), false);
  assert.ok(html.includes('<p>ok</p>'));
});

test('strips event handler attributes', () => {
  const html = sanitizeHtml('<img src="https://example.com/a.png" onerror="alert(1)">');
  assert.ok(html.includes('src="https://example.com/a.png"'));
  assert.equal(html.includes('onerror'), false);
});

test('rejects javascript links and keeps safe links', () => {
  const unsafe = sanitizeHtml('<a href="javascript:alert(1)">x</a>');
  assert.equal(unsafe.includes('javascript'), false);
  assert.ok(unsafe.includes('>x</a>'));

  const safe = sanitizeHtml('<a href="https://example.com" target="_blank">x</a>');
  assert.ok(safe.includes('href="https://example.com"'));
  assert.ok(safe.includes('target="_blank"'));
  assert.ok(safe.includes('rel="noopener noreferrer"'));
});

test('rejects entity-encoded javascript links', () => {
  const html = sanitizeHtml('<a href="java&#115;cript:alert(1)">x</a>');
  assert.equal(html.includes('href'), false);
});

test('sanitizes inline style values', () => {
  const html = sanitizeHtml('<div style="color: red; background: url(javascript:alert(1)); width: expression(alert(1))">x</div>');
  assert.ok(html.includes('color: red'));
  assert.equal(html.includes('javascript'), false);
  assert.equal(html.includes('expression'), false);
});

test('respects the images setting', () => {
  const enabled = sanitizeHtml('<img src="https://example.com/a.png"><div style="background: url(https://example.com/b.png)">x</div>', { images: true });
  assert.ok(enabled.includes('<img'));
  assert.ok(enabled.includes('url(https://example.com/b.png)'));

  const disabled = sanitizeHtml('<img src="https://example.com/a.png"><div style="background: url(https://example.com/b.png); color: red">x</div>', { images: false });
  assert.equal(disabled.includes('<img'), false);
  assert.equal(disabled.includes('url('), false);
  assert.ok(disabled.includes('color: red'));
});

test('allows data image urls only when images are enabled', () => {
  const source = '<img src="data:image/png;base64,AAAA">';
  assert.ok(sanitizeHtml(source, { images: true }).includes('data:image/png'));
  assert.equal(sanitizeHtml(source, { images: false }).includes('<img'), false);
});

test('sanitizes style tags', () => {
  const html = sanitizeHtml('<style>@import url("https://example.com/a.css"); .card { color: red; background: url(https://example.com/b.png); }</style><div class="card">x</div>', { images: false });
  assert.ok(html.includes('<style>'));
  assert.ok(html.includes('.card { color: red;'));
  assert.equal(html.includes('@import'), false);
  assert.equal(html.includes('url('), false);
});

test('drops comments, declarations, and iframe content', () => {
  const html = sanitizeHtml('<!-- secret --><iframe src="https://example.com"></iframe><p>after</p>');
  assert.equal(html.includes('secret'), false);
  assert.equal(html.includes('iframe'), false);
  assert.ok(html.includes('<p>after</p>'));
});

test('normalizes self closing void tags', () => {
  assert.ok(sanitizeHtml('<br/>').includes('<br>'));
});

test('keeps boolean attributes', () => {
  assert.ok(sanitizeHtml('<details open>x</details>').includes('<details open>'));
});

test('renders HTML blocks without wrapping them in paragraphs', () => {
  const html = parseMarkdown('<div class="card">**bold**</div>');
  assert.ok(html.includes('<div class="card">**bold**</div>'));
  assert.equal(html.includes('<p'), false);
  assert.equal(html.includes('<strong>'), false);
});

test('renders inline HTML inside markdown', () => {
  const html = parseMarkdown('Hello <span style="color: red">**world**</span>');
  assert.ok(html.includes('Hello <span style="color: red"><strong>world</strong></span>'));
});

test('sanitizes HTML inside messages', () => {
  const html = parseMarkdown('<div onclick="alert(1)">x</div>');
  assert.ok(html.includes('<div>x</div>'));
  assert.equal(html.includes('onclick'), false);
});

test('drops inline scripts without losing surrounding text', () => {
  const html = parseMarkdown('before <script>alert(1)</script> after');
  assert.ok(html.includes('before'));
  assert.ok(html.includes('after'));
  assert.equal(html.includes('alert'), false);
});

test('renders unclosed HTML blocks at flush', () => {
  const html = parseMarkdown('<div>hello');
  assert.ok(html.includes('<div>hello'));
});

test('finalizes HTML blocks with multiline opening tags', () => {
  const html = parseMarkdown('<div style="\ncolor: red;\n">\nhello\n</div>\n\nAfter **bold**');
  assert.ok(html.includes('<div style="color: red">'));
  assert.ok(html.includes('<strong>bold</strong>'));
});

test('keeps HTML escaped when rendering is disabled', () => {
  const html = parseMarkdown('<div class="card">x</div>', { html: false });
  assert.ok(html.includes('&lt;div'));
  assert.equal(html.includes('<div'), false);
});

test('streamed HTML matches whole HTML', () => {
  const source = '<div class="card">\n<span>hello</span>\n</div>';
  const expected = parseMarkdown(source);
  const chunks = source.match(/[\s\S]{1,3}/g);
  assert.equal(renderWithChunks(source, chunks), expected);
});

test('renders markdown mixed with HTML tags for notes', () => {
  const html = parseMarkdown('**bold** and <span style="color: red">red</span>', { html: true });
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<span style="color: red">red</span>'));
});
