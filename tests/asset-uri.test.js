import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGreetingAssetUri,
  encodeAssetSegment,
  formatAssetImageMarkdown,
  isCanonicalAssetUri,
  referencedAssetUris,
  sanitizeAssetFileName,
  transformAssetImageLinks
} from '../public/asset-uri.js';
import { parseMarkdown } from '../public/parser.js';

test('normalizes and validates canonical embedded asset URIs', () => {
  assert.equal(encodeAssetSegment('acting coy (1).webp'), 'acting%20coy%20%281%29.webp');
  const uri = 'embeded://assets/other/image/acting%20coy%20%281%29.webp';
  assert.equal(isCanonicalAssetUri(uri), true);
  assert.equal(isCanonicalAssetUri('embeded://assets/other/image/photo(1).png'), true);
  assert.equal(isCanonicalAssetUri('embeded://assets/other/image/caf%c3%a9.png'), true);
  assert.equal(isCanonicalAssetUri('embeded://assets/other/image/acting coy.webp'), false);
  assert.equal(isCanonicalAssetUri('embeded://assets/other/image/%2e%2e'), false);
  assert.equal(isCanonicalAssetUri('embeded://assets/other/image/photo%2fone.png'), false);
  assert.equal(isCanonicalAssetUri('embeded://assets/../image/abc.webp'), false);
  assert.equal(isCanonicalAssetUri('https://example.com/image.png'), false);
});

test('derives unique greeting asset URIs from original filenames', () => {
  const used = new Set();
  const first = createGreetingAssetUri('My Photo (1).PNG', used);
  used.add(first);
  const second = createGreetingAssetUri('My Photo (1).PNG', used);
  assert.equal(first, 'embeded://assets/other/image/My%20Photo%20%281%29.PNG');
  assert.equal(second, 'embeded://assets/other/image/My%20Photo%20%281%29-2.PNG');
  assert.equal(createGreetingAssetUri('a/b/photo.png', used), 'embeded://assets/other/image/photo.png');
});

test('formats and finds local asset markdown references', () => {
  const uri = 'embeded://assets/other/image/abc.webp';
  const text = `Before.\n\n${formatAssetImageMarkdown(uri, 'A picture')}\n\nAfter.`;
  assert.deepEqual([...referencedAssetUris(text)], [uri]);
  assert.equal(referencedAssetUris('Remote ![pic](https://example.com/a.png)').size, 0);
  const spaced = `![]( ${uri} )`;
  assert.deepEqual([...referencedAssetUris(spaced)], [uri]);
  const titled = `![](${uri} "Title")`;
  assert.equal(referencedAssetUris(titled).size, 0);
  const parenUri = 'embeded://assets/other/image/photo(1).png';
  assert.deepEqual([...referencedAssetUris(`![](${parenUri})`)], [parenUri]);
  assert.deepEqual([...referencedAssetUris(`![](${uri})\n![](${parenUri})`)], [uri, parenUri]);
  const code = `Before.\n\n\`\`\`\n![](${uri})\n\`\`\`\n\nInline \`![](${uri})\` done.`;
  assert.equal(referencedAssetUris(code).size, 0);
});

test('transforms asset markdown links outside inline code and fences', () => {
  const uri = 'embeded://assets/other/image/abc.webp';
  const other = 'embeded://assets/other/image/other.webp';
  const text = `Before ${formatAssetImageMarkdown(uri, 'Art')} and \`![](${other})\`.\n\n\`\`\`\n![](${uri})\n\`\`\`\n\n${formatAssetImageMarkdown(other)}`;
  const replaced = transformAssetImageLinks(text, ({ uri: target }) => (target === uri ? '<img="Art">' : undefined));
  assert.equal(replaced, `Before <img="Art"> and \`![](${other})\`.\n\n\`\`\`\n![](${uri})\n\`\`\`\n\n${formatAssetImageMarkdown(other)}`);
  const stripped = transformAssetImageLinks(`A ${formatAssetImageMarkdown(uri)} B`, ({ uri: target }) => (target === uri ? '' : undefined));
  assert.equal(stripped, 'A  B');
  assert.equal(transformAssetImageLinks('plain ![x](https://example.com/a.png)', () => 'wrong'), 'plain ![x](https://example.com/a.png)');
  const unmatched = `It's a \`typo ${formatAssetImageMarkdown(uri, 'Art')} trailing`;
  assert.equal(
    transformAssetImageLinks(unmatched, ({ uri: target }) => (target === uri ? '<img="Art">' : undefined)),
    'It\'s a `typo <img="Art"> trailing'
  );
});

test('truncates long asset filenames without splitting unicode characters', () => {
  const name = `${'😀'.repeat(60)}.png`;
  const sanitized = sanitizeAssetFileName(name);
  assert.equal(sanitized.endsWith('.png'), true);
  assert.equal(sanitized.length <= name.length, true);
  assert.doesNotThrow(() => createGreetingAssetUri(name));
  assert.equal([...sanitized].some(character => character.codePointAt(0) > 0xFFFF), true);
});

test('formats and parses asset image alt text with escaped brackets', () => {
  const uri = 'embeded://assets/other/image/abc.webp';
  const markdown = formatAssetImageMarkdown(uri, 'A [bracketed] picture');
  assert.deepEqual([...referencedAssetUris(markdown)], [uri]);
  const resolved = parseMarkdown(markdown, {
    resolveAssetImage: value => (value === uri ? { src: '/images/abc.webp' } : null)
  });
  assert.match(resolved, /class="message-image markdown-asset-image-wrap"/);
  assert.match(resolved, /alt="A \[bracketed\] picture"/);
});

test('ignores inline code spans and all fence styles when scanning asset references', () => {
  const uri = 'embeded://assets/other/image/code.webp';
  const outside = 'embeded://assets/other/image/outside.webp';
  const inline = `\`\`\`![](${uri})\`\`\` before ![](${outside})`;
  assert.deepEqual([...referencedAssetUris(inline)], [outside]);
  const tilde = `~~~\n![](${uri})\n~~~\n![](${outside})`;
  assert.deepEqual([...referencedAssetUris(tilde)], [outside]);
  const longFence = `\`\`\`\`\n\`\`\`\n![](${uri})\n\`\`\`\n\`\`\`\`\n![](${outside})`;
  assert.deepEqual([...referencedAssetUris(longFence)], [outside]);
});

test('decodes HTML entities in canonical asset URIs before lookup and rendering', () => {
  const ampUri = 'embeded://assets/other/image/a&b.png';
  const straightQuoteUri = "embeded://assets/other/image/cat's.webp";
  for (const uri of [ampUri, straightQuoteUri]) {
    const seen = [];
    const html = parseMarkdown(`![pic](${uri})`, {
      resolveAssetImage: value => {
        seen.push(value);
        return value === uri ? { src: '/images/abc.webp' } : null;
      }
    });
    assert.ok(seen.length > 0);
    assert.equal(seen.every(value => value === uri), true);
    assert.match(html, /class="message-image markdown-asset-image-wrap"/);
    assert.equal(html.includes('&amp;amp;'), false);
    assert.equal(html.includes('&amp;#039;'), false);
  }
});

test('renders local asset markdown only through a canonical resolver', () => {
  const uri = 'embeded://assets/other/image/abc.webp';
  const resolved = parseMarkdown(`![](${uri})`, {
    resolveAssetImage: value => (value === uri
      ? { src: '/api/characters/iris/images/abc.png', fullsize: true, modelVisible: true, modelControl: true }
      : null)
  });
  assert.match(resolved, /class="message-image markdown-asset-image-wrap fullsize"/);
  assert.match(resolved, /src="\/api\/characters\/iris\/images\/abc\.png"/);
  assert.match(resolved, /data-asset-uri="embeded:\/\/assets\/other\/image\/abc\.webp"/);
  assert.match(resolved, /<button[^>]*data-asset-action="open"[^>]*data-asset-uri="embeded:\/\/assets\/other\/image\/abc\.webp"/);
  assert.doesNotMatch(resolved, /<img[^>]*data-asset-uri/);
  assert.match(resolved, /class="message-image-fullsize active"/);
  assert.match(resolved, /class="message-image-model active"/);
  assert.match(resolved, /data-asset-action="model"/);
  assert.match(parseMarkdown(`![](${uri})`), /<span class="markdown-asset-missing">abc\.webp<\/span>/);
  assert.match(parseMarkdown('![A cat](embeded://assets/other/image/abc.webp)'), /<span class="markdown-asset-missing">A cat<\/span>/);
  assert.doesNotMatch(parseMarkdown('![] (embeded://assets/other/image/abc def.webp)'), /markdown-asset-image/);
  assert.doesNotMatch(parseMarkdown('![](embeded://assets/other/image/abc def.webp)'), /markdown-asset-image/);
  const resolveAny = value => (value === uri ? { src: '/api/characters/iris/images/abc.png' } : null);
  assert.doesNotMatch(parseMarkdown(`![](${uri} "Title")`, { resolveAssetImage: resolveAny }), /data-asset-uri/);
  assert.doesNotMatch(parseMarkdown('![](embeded://assets/other/image/abc def.webp)', { resolveAssetImage: resolveAny }), /data-asset-uri/);
  assert.match(parseMarkdown(`![]( ${uri} )`, { resolveAssetImage: resolveAny }), /data-asset-uri/);
  const noModelControl = parseMarkdown(`![](${uri})`, {
    resolveAssetImage: value => (value === uri
      ? { src: '/api/characters/iris/images/abc.png', modelControl: false }
      : null)
  });
  assert.doesNotMatch(noModelControl, /data-asset-action="model"/);
  const linked = parseMarkdown(`[![](${uri})](https://example.com)`, { resolveAssetImage: resolveAny });
  assert.doesNotMatch(linked, /<button/);
  assert.match(linked, /<a [^>]*><span data-asset-uri="embeded:\/\/assets\/other\/image\/abc\.webp"><img [^>]*src="\/api\/characters\/iris\/images\/abc\.png"/);
  const noOpenControl = parseMarkdown(`![](${uri})`, {
    resolveAssetImage: value => (value === uri
      ? { src: '/api/characters/iris/images/abc.png', openControl: false }
      : null)
  });
  assert.doesNotMatch(noOpenControl, /data-asset-action="open"/);
  assert.doesNotMatch(noOpenControl, /title="Open image"/);
  assert.match(noOpenControl, /<span[^>]*class="message-image markdown-asset-image-wrap"[^>]*data-asset-uri="embeded:\/\/assets\/other\/image\/abc\.webp"><img /);
  assert.match(noOpenControl, /data-asset-action="fullsize"/);
  const disabled = parseMarkdown(`![](${uri})`, {
    resolveAssetImage: value => (value === uri
      ? { src: '/api/characters/iris/images/abc.png', disabled: true }
      : null)
  });
  assert.match(disabled, /class="message-image-fullsize"[^>]*disabled/);
  assert.match(disabled, /class="message-image-model"[^>]*disabled/);
});

test('keeps asset markdown in prompt and display projections', async () => {
  const { projectSwipePromptParts } = await import('../public/message-projections.js');
  const { messageDisplayText } = await import('../public/round-text.js');
  const uri = 'embeded://assets/other/image/abc.webp';
  const raw = `Look.\n\n${formatAssetImageMarkdown(uri)}\n\nDone.`;
  const swipe = { id: 'sw', rounds: [{ segments: [{ id: 'seg', type: 'text', raw }] }] };
  const projected = projectSwipePromptParts(swipe);
  assert.equal(projected.text, raw);
  assert.equal(projected.parts[0].text, raw);
  const message = { role: 'assistant', activeSwipeId: 'sw', swipes: [swipe] };
  assert.equal(messageDisplayText(message), raw);
});
