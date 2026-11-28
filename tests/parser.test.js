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

test('escapes raw HTML from messages when HTML rendering is disabled', () => {
  const html = parseMarkdown('<img src=x onerror="alert(1)">', { html: false });
  assert.equal(html.includes('<img'), false);
  assert.ok(html.includes('&lt;img'));
});

test('renders markdown image links', () => {
  const html = parseMarkdown('Before ![](https://example.com/image.png) after');
  assert.ok(html.includes('<img class="markdown-image" src="https://example.com/image.png" alt=""'));
});

test('renders known image dimensions before the image loads', () => {
  const html = parseMarkdown('![](https://example.com/image.png)', {
    imageMetadata: { 'https://example.com/image.png': { width: 640, height: 480 } }
  });
  assert.ok(html.includes(' width="640" height="480"'));
});

test('applies known dimensions to HTML images', () => {
  const html = parseMarkdown('<img src="https://example.com/html.png">', {
    imageMetadata: { 'https://example.com/html.png': { width: 800, height: 600 } }
  });
  assert.ok(html.includes(' width="800" height="600"'));
});

test('matches metadata for images with query strings', () => {
  const html = parseMarkdown('![](https://example.com/image.png?a=1&b=2)', {
    imageMetadata: { 'https://example.com/image.png?a=1&b=2': { width: 128, height: 64 } }
  });
  assert.ok(html.includes(' width="128" height="64"'));
});

test('matches metadata for protocol-relative image links', () => {
  const html = parseMarkdown('![](//example.com/image.png)', {
    imageMetadata: { 'https://example.com/image.png': { width: 320, height: 200 } }
  });
  assert.ok(html.includes(' src="//example.com/image.png"'));
  assert.ok(html.includes(' width="320" height="200"'));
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
  assert.ok(html.includes('class="markdown-code-frame"'));
  assert.ok(html.includes('<pre class="markdown-code-block">'));
  assert.ok(html.includes('data-code-action="download"'));
  assert.ok(html.includes('data-code-action="copy"'));
  assert.ok(html.includes('data-code-action="collapse"'));
  assert.ok(html.includes('&lt; 2'));
  assert.ok(html.includes('<ul>'));
  assert.ok(html.includes('<li>one</li>'));
});

test('numbers fenced code block lines', () => {
  const html = parseMarkdown('```js\na\nb\nc\n```');
  assert.ok(html.includes('class="code-block-gutter" aria-hidden="true"><span>1</span><span>2</span><span>3</span>'));
});

test('renders tables without outer pipes', () => {
  const html = parseMarkdown('Name | Value\n--- | ---\na | 1');
  assert.ok(html.includes('<thead><tr><th>Name</th><th>Value</th></tr></thead>'));
  assert.ok(html.includes('<tbody><tr><td>a</td><td>1</td></tr></tbody>'));
});

test('applies table column alignment', () => {
  const html = parseMarkdown('| Left | Center | Right |\n| :--- | :---: | ---: |\n| a | b | c |');
  assert.ok(html.includes('<th style="text-align: left">Left</th>'));
  assert.ok(html.includes('<th style="text-align: center">Center</th>'));
  assert.ok(html.includes('<th style="text-align: right">Right</th>'));
  assert.ok(html.includes('<td style="text-align: center">b</td>'));
});

test('does not turn prose with a pipe into a table', () => {
  const html = parseMarkdown('Use the pipe | character\nright here');
  assert.equal(html.includes('<table'), false);
  assert.ok(html.includes('Use the pipe | character'));
  assert.ok(html.includes('right here'));
});

test('keeps prose before a table separate', () => {
  const html = parseMarkdown('intro text\nName | Value\n--- | ---\na | 1');
  assert.ok(html.includes('intro text'));
  assert.ok(html.includes('<thead>'));
});

test('handles escaped pipes in table rows', () => {
  const html = parseMarkdown('a | b\n--- | ---\n1 \\| 2 | 3');
  assert.ok(html.includes('<td>1 | 2</td>'));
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

test('renders inline code with multiple backticks', () => {
  const html = parseMarkdown('Here is ``code with ` a tick`` inside');
  assert.ok(html.includes('<code>code with ` a tick</code>'));
});

test('strips one padding space from inline code spans', () => {
  const html = parseMarkdown('`` ` ``');
  assert.ok(html.includes('<code>`</code>'));
});

test('keeps longer backtick runs literal when unclosed', () => {
  const html = parseMarkdown('``a`b');
  assert.ok(html.includes('``a`b'));
  assert.equal(html.includes('<code>'), false);
});

test('renders markdown links with a safe target', () => {
  const html = parseMarkdown('[Example](https://example.com/path)');
  assert.ok(html.includes('<a class="markdown-link" href="https://example.com/path" title="example.com" target="_blank" rel="noopener noreferrer">Example</a>'));
});

test('renders formatting inside link text', () => {
  const html = parseMarkdown('[**bold** link](https://example.com)');
  assert.ok(html.includes('<strong>bold</strong> link</a>'));
});

test('rejects unsafe link schemes', () => {
  const html = parseMarkdown('[x](javascript:alert(1))');
  assert.equal(html.includes('<a '), false);
  assert.ok(html.includes('javascript:alert(1)'));
});

test('keeps links and images separate', () => {
  const html = parseMarkdown('![alt](https://example.com/i.png) [link](https://example.com)');
  assert.ok(html.includes('<img '));
  assert.ok(html.includes('<a '));
});

test('keeps link syntax literal inside code spans', () => {
  const html = parseMarkdown('`[x](https://example.com)`');
  assert.ok(html.includes('<code>[x](https://example.com)</code>'));
  assert.equal(html.includes('<a '), false);
});

test('renders angle-bracket autolinks', () => {
  const html = parseMarkdown('Autolink: <https://example.com>');
  assert.ok(html.includes('<a class="markdown-link" href="https://example.com" title="example.com" target="_blank" rel="noopener noreferrer">https://example.com</a>'));
});

test('rejects unsafe autolink schemes', () => {
  const html = parseMarkdown('<javascript:alert(1)>');
  assert.equal(html.includes('<a '), false);
  assert.ok(html.includes('&lt;javascript:alert(1)&gt;'));
});

test('renders backslash escapes literally', () => {
  const html = parseMarkdown('\\*not italic\\* and \\_not italic\\_ and \\`not code\\`');
  assert.ok(html.includes('*not italic* and _not italic_ and `not code`'));
  assert.equal(html.includes('<em>'), false);
  assert.equal(html.includes('<code>'), false);
});

test('keeps other formatting after escapes', () => {
  const html = parseMarkdown('\\*literal\\* and **bold**');
  assert.ok(html.includes('*literal*'));
  assert.ok(html.includes('<strong>bold</strong>'));
});

test('handles escaped backslashes and brackets', () => {
  assert.ok(parseMarkdown('\\\\').includes('\\'));
  const html = parseMarkdown('\\[x](https://example.com)');
  assert.equal(html.includes('<a '), false);
  assert.ok(html.includes('[x](https://example.com)'));
});

test('does not autolink escaped angle brackets', () => {
  const html = parseMarkdown('\\<https://example.com>');
  assert.equal(html.includes('<a '), false);
  assert.ok(html.includes('&lt;https://example.com&gt;'));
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

test('renders task list checkboxes', () => {
  const html = parseMarkdown('- [ ] todo\n- [x] done\n- [X] also done');
  assert.ok(html.includes('<li class="task-list-item"><span class="markdown-task" role="checkbox" aria-checked="false" aria-disabled="true"></span> todo</li>'));
  assert.ok(html.includes('<li class="task-list-item"><span class="markdown-task checked" role="checkbox" aria-checked="true" aria-disabled="true"></span> done</li>'));
  assert.equal((html.match(/markdown-task checked/g) || []).length, 2);
});

test('does not treat a link as a task marker', () => {
  const html = parseMarkdown('- [ ](https://example.com)');
  assert.equal(html.includes('markdown-task'), false);
});

test('renders blockquotes', () => {
  const html = parseMarkdown('> quoted\n> second');
  assert.ok(html.includes('<blockquote><p class="markdown-paragraph">quoted<br>second</p></blockquote>'));
});

test('renders nested blockquotes', () => {
  const html = parseMarkdown('> outer\n>> inner');
  assert.ok(html.includes('<blockquote><p class="markdown-paragraph">outer</p><blockquote>'));
});

test('renders strikethrough', () => {
  const html = parseMarkdown('a ~~struck~~ b');
  assert.ok(html.includes('<del>struck</del>'));
});

test('styles unclosed strikethrough in the streaming draft', () => {
  const parser = new MarkdownStreamParser();
  parser.feed('~~gone');
  assert.equal(parser.getDraftHtml(), '<p class="markdown-paragraph"><del>gone</del></p>');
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
  const text = '# Head\n\nFirst *line*\nsecond **line** with `**raw**` and ~~old~~ and ``a ` tick``.\n\n[Example](https://example.com) [bad](javascript:void(0)) <https://example.com>\n\nEscapes: \\*not italic\\* and \\`not code\\` and \\[x](https://example.com)\n\n![pic](https://example.com/pic.png)\n\n> quoted **bold**\n> second line\n\n- one\n  - nested two\n    - deeper\n  - nested again\n- three\n\n- [ ] todo\n- [x] done\n\n1. first\n2. second\n\n```js\nconst x = 1 < 2;\n```\n\n| a | b |\n| :--- | ---: |\n| 1 | 2 |\n\nName | Value\n--- | :---:\na | 1\n\n---\n\ntail';

  for (let index = 0; index <= text.length; index++) {
    const chunked = renderWithChunks(text, [text.slice(0, index), text.slice(index)]);
    assert.equal(chunked, parseMarkdown(text), `split at ${index}`);
  }
});

test('keeps HTML tags literal inside inline code spans', () => {
  const image = parseMarkdown('Use `<img>` here');
  assert.ok(image.includes('<code>&lt;img&gt;</code>'));
  assert.equal(image.includes('<img'), false);

  const disabled = parseMarkdown('Use `<img>` here', { images: false });
  assert.ok(disabled.includes('<code>&lt;img&gt;</code>'));

  const block = parseMarkdown('Use `<div class="x">` here');
  assert.ok(block.includes('<code>&lt;div class=&quot;x&quot;&gt;</code>'));
  assert.equal(block.includes('<div'), false);

  const mixed = parseMarkdown('Before <span>x</span> `a <b> c` after <b>y</b>');
  assert.ok(mixed.includes('<span>x</span>'));
  assert.ok(mixed.includes('<code>a &lt;b&gt; c</code>'));
  assert.ok(mixed.includes('<b>y</b>'));
});
