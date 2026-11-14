import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown } from '../public/parser.js';

test('escapes raw HTML from messages', () => {
  const html = parseMarkdown('<img src=x onerror="alert(1)">');
  assert.equal(html.includes('<img'), false);
  assert.ok(html.includes('&lt;img'));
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
