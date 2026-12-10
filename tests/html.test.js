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

test('sanitizes style tags when styles are enabled', () => {
  const html = sanitizeHtml('<style>@import url("https://example.com/a.css"); .card { color: red; background: url(https://example.com/b.png); }</style><div class="card">x</div>', { images: false, styles: true });
  assert.ok(html.includes('<style>'));
  assert.ok(html.includes('.card { color: red;'));
  assert.equal(html.includes('@import'), false);
  assert.equal(html.includes('url('), false);
});

test('drops style tags by default', () => {
  const html = sanitizeHtml('<style>body { display: none }</style><p>ok</p>');
  assert.equal(html.includes('<style'), false);
  assert.equal(html.includes('display'), false);
  assert.ok(html.includes('<p>ok</p>'));
});

test('drops style tags in markdown unless styles are enabled', () => {
  const dropped = parseMarkdown('<style>body { display: none }</style>\n\nHello');
  assert.equal(dropped.includes('<style'), false);
  assert.equal(dropped.includes('display'), false);
  assert.ok(dropped.includes('Hello'));

  const kept = parseMarkdown('<style>.card { color: red }</style>', { styles: true });
  assert.ok(kept.includes('<style>.card { color: red }</style>'));
});

test('strips markup from style content', () => {
  const html = sanitizeHtml('<svg><style>.x { color: red }<img src=x onerror=alert(1)></style></svg>', { styles: true });
  assert.ok(html.includes('.x { color: red }'));
  assert.equal(html.includes('<img'), false);
});

test('blocks CSS escapes in style content', () => {
  const html = sanitizeHtml('<style>@\\69 mport url("https://example.com/a.css"); .card { color: red }</style>', { styles: true });
  assert.equal(html.includes('@import'), false);
  assert.equal(html.includes('example.com'), false);
  assert.equal(html.includes('.card'), false);
});

test('blocks CSS escapes in style attributes', () => {
  const html = sanitizeHtml('<div style="width: \\65 xpression(alert(1)); background: u\\72 l(javascript:alert(1)); color: red">x</div>');
  assert.equal(html.includes('expression'), false);
  assert.equal(html.includes('javascript'), false);
  assert.ok(html.includes('color: red'));
  assert.equal(sanitizeHtml('<div style="background: u\\72 l(https://example.com/b.png); color: red">x</div>', { images: false }).includes('url'), false);
});

test('drops SVG animation, foreignObject, mpath, and math content', () => {
  const html = sanitizeHtml('<svg viewBox="0 0 10 10"><a><animate attributeName="href" to="javascript:alert(1)"/><animateMotion dur="1s"/><rect width="10" height="10"/></a><set attributeName="href" to="javascript:alert(1)"/><foreignObject><div>bad</div></foreignObject><mpath href="#p"/></svg><math><mtext><script>alert(1)</script></mtext></math>');
  assert.equal(html.includes('animate'), false);
  assert.equal(html.includes('foreignObject'), false);
  assert.equal(html.includes('foreignobject'), false);
  assert.equal(html.includes('<set'), false);
  assert.equal(html.includes('mpath'), false);
  assert.equal(html.includes('<math'), false);
  assert.equal(html.includes('javascript'), false);
  assert.equal(html.includes('bad'), false);
  assert.ok(html.includes('<rect width="10" height="10">'));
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

test('preserves case-sensitive SVG attributes and element names', () => {
  const html = sanitizeHtml('<svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid"><defs><linearGradient id="g" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="red"/></linearGradient></defs><rect fill="url(#g)" width="10" height="10"/></svg>');
  assert.ok(html.includes('viewBox="0 0 100 100"'));
  assert.ok(html.includes('preserveAspectRatio="xMidYMid"'));
  assert.ok(html.includes('<linearGradient id="g" gradientUnits="userSpaceOnUse">'));
  assert.ok(html.includes('</linearGradient>'));
  assert.equal(html.includes('viewbox='), false);
  assert.equal(html.includes('lineargradient'), false);
});

test('sanitizes script and handlers inside SVG while keeping titles', () => {
  const html = sanitizeHtml('<svg viewBox="0 0 10 10" onload="alert(1)"><title>Chart</title><script>alert(1)</script><a xlink:href="javascript:alert(1)">x</a></svg>');
  assert.ok(html.includes('<title>Chart</title>'));
  assert.ok(html.includes('<svg viewBox="0 0 10 10">'));
  assert.equal(html.includes('onload'), false);
  assert.equal(html.includes('script'), false);
  assert.equal(html.includes('javascript'), false);
});

test('renders SVG blocks and inline SVG through markdown', () => {
  const block = parseMarkdown('<svg viewBox="0 0 10 10">\n<path d="M0 0L10 10"/>\n</svg>');
  assert.ok(block.includes('<svg viewBox="0 0 10 10">'));
  assert.ok(block.includes('<path d="M0 0L10 10"></path>'));

  const inline = parseMarkdown('Look <svg viewBox="0 0 10 10"><linearGradient id="g"/></svg> here');
  assert.ok(inline.includes('<svg viewBox="0 0 10 10"><linearGradient id="g"></linearGradient></svg>'));
});

test('streamed SVG matches whole SVG', () => {
  const source = '<svg viewBox="0 0 10 10">\n<linearGradient id="g" gradientUnits="userSpaceOnUse"/>\n</svg>';
  const expected = parseMarkdown(source);
  const chunks = source.match(/[\s\S]{1,3}/g);
  assert.equal(renderWithChunks(source, chunks), expected);
});

test('renders SVG inside markdown blockquotes', () => {
  const oneLine = parseMarkdown('> <svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>');
  assert.ok(oneLine.includes('<blockquote><svg viewBox="0 0 10 10">'));
  assert.ok(oneLine.includes('<path d="M0 0L10 10"></path></svg></blockquote>'));

  const multiLine = parseMarkdown('> Look:\n> <svg viewBox="0 0 10 10">\n> <linearGradient id="g" gradientUnits="userSpaceOnUse"/>\n> </svg>');
  assert.ok(multiLine.includes('<blockquote><p class="markdown-paragraph">Look:</p><svg viewBox="0 0 10 10">'));
  assert.ok(multiLine.includes('<linearGradient id="g" gradientUnits="userSpaceOnUse"></linearGradient>'));

  const nested = parseMarkdown('>> <svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>');
  assert.ok(nested.includes('<blockquote><blockquote><svg viewBox="0 0 10 10">'));
});

test('renders SVG inside HTML blockquotes', () => {
  const html = parseMarkdown('<blockquote>\n<svg viewBox="0 0 10 10">\n<clipPath id="c"/>\n</svg>\n</blockquote>');
  assert.ok(html.includes('<blockquote>\n<svg viewBox="0 0 10 10">'));
  assert.ok(html.includes('<clipPath id="c"></clipPath>'));
});

test('streamed blockquoted SVG matches whole blockquoted SVG', () => {
  const source = '> Here:\n> <svg viewBox="0 0 10 10">\n> <clipPath id="c" clipPathUnits="userSpaceOnUse"/>\n> </svg>';
  const expected = parseMarkdown(source);
  const chunks = source.match(/[\s\S]{1,3}/g);
  assert.equal(renderWithChunks(source, chunks), expected);
});

test('renders fenced SVG blocks with and without a language tag', () => {
  const tagged = parseMarkdown('```svg\n<svg viewBox="0 0 10 10"><clipPath id="c" clipPathUnits="userSpaceOnUse"/></svg>\n```');
  assert.ok(tagged.startsWith('<svg viewBox="0 0 10 10">'));
  assert.ok(tagged.includes('<clipPath id="c" clipPathUnits="userSpaceOnUse"></clipPath>'));
  assert.equal(tagged.includes('<pre'), false);

  const plain = parseMarkdown('```\n<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>\n```');
  assert.ok(plain.startsWith('<svg viewBox="0 0 10 10">'));
  assert.ok(plain.includes('<circle cx="5" cy="5" r="4"></circle>'));
  assert.equal(plain.includes('<pre'), false);

  const withProlog = parseMarkdown('```svg\n<?xml version="1.0" encoding="UTF-8"?>\n<svg viewBox="0 0 10 10"><path d="M0 0"/></svg>\n```');
  assert.ok(withProlog.startsWith('<svg viewBox="0 0 10 10">'));
  assert.equal(withProlog.includes('<?xml'), false);
});

test('keeps non-SVG fenced blocks as code', () => {
  const html = parseMarkdown('```svg\n<div>not svg</div>\n```');
  assert.ok(html.includes('<pre class="markdown-code-block">'));
  assert.ok(html.includes('&lt;div&gt;'));
});

test('keeps fenced SVG as code when HTML rendering is disabled', () => {
  const html = parseMarkdown('```svg\n<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>\n```', { html: false });
  assert.ok(html.includes('<pre class="markdown-code-block">'));
  assert.ok(html.includes('&lt;svg'));
});

test('renders blockquoted fenced SVG', () => {
  const html = parseMarkdown('> ```svg\n> <svg viewBox="0 0 10 10"><clipPath id="c"/></svg>\n> ```');
  assert.ok(html.includes('<blockquote><svg viewBox="0 0 10 10">'));
  assert.ok(html.includes('<clipPath id="c"></clipPath>'));
});

test('streamed fenced SVG matches whole fenced SVG', () => {
  const source = '```svg\n<svg viewBox="0 0 10 10">\n<clipPath id="c" clipPathUnits="userSpaceOnUse"/>\n</svg>\n```';
  const expected = parseMarkdown(source);
  const chunks = source.match(/[\s\S]{1,3}/g);
  assert.equal(renderWithChunks(source, chunks), expected);
});

test('renders fenced SVG immediately while streaming', () => {
  const tagged = new MarkdownStreamParser({ html: true });
  assert.equal(tagged.feed('```svg\n').currentLineHtml, '');
  const open = tagged.feed('<svg viewBox="0 0 10 10">\n').currentLineHtml;
  assert.ok(open.startsWith('<svg viewBox="0 0 10 10">'));
  assert.equal(open.includes('<pre'), false);
  const partial = tagged.feed('<circle cx="5" cy="5"').currentLineHtml;
  assert.ok(partial.startsWith('<svg viewBox="0 0 10 10">'));
  assert.equal(partial.includes('<pre'), false);

  const untagged = new MarkdownStreamParser({ html: true });
  assert.ok(untagged.feed('```\n').currentLineHtml.includes('<pre'));
  const detected = untagged.feed('<svg viewBox="0 0 10 10">').currentLineHtml;
  assert.ok(detected.startsWith('<svg viewBox="0 0 10 10">'));
  assert.equal(detected.includes('<pre'), false);
});

test('renders unfinished fenced SVG at flush', () => {
  const html = parseMarkdown('```svg\n<svg viewBox="0 0 10 10">\n<circle cx="5" cy="5"');
  assert.ok(html.startsWith('<svg viewBox="0 0 10 10">'));
  assert.equal(html.includes('<pre'), false);
});

test('does not let an unfinished tag swallow a later closing SVG tag', () => {
  const html = sanitizeHtml('<svg viewBox="0 0 10 10">\n<circle cx="5" cy="5"\n</svg>');
  assert.equal(html, '<svg viewBox="0 0 10 10">\n&lt;circle cx="5" cy="5"\n&lt;/svg&gt;');
});

test('shows unknown tags as text instead of HTML', () => {
  assert.equal(sanitizeHtml('<foo>x</foo>'), '&lt;foo&gt;x&lt;/foo&gt;');
  assert.equal(sanitizeHtml('<my-tag a="1">x</my-tag>'), '&lt;my-tag a="1"&gt;x&lt;/my-tag&gt;');
  assert.ok(sanitizeHtml('<div class="card">x</div>').includes('<div class="card">'));
});

test('escapes comparisons that look like tags', () => {
  const html = parseMarkdown('x<y and z>w');
  assert.ok(html.includes('x&lt;y and z&gt;w'));
  assert.equal(html.includes('<y '), false);
});

test('escapes an incomplete tag at the end', () => {
  assert.equal(sanitizeHtml('one <b two'), 'one &lt;b two');
  assert.equal(sanitizeHtml('one </b two'), 'one &lt;/b two');
  assert.ok(parseMarkdown('one <b two').includes('one &lt;b two'));
});
