import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const VOID_TAGS = new Set(['input', 'img', 'br', 'hr', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr']);

function balance(template) {
  const stack = [];
  const errors = [];
  let index = 0;
  while (index < template.length) {
    if (template.startsWith('<!--', index)) {
      const end = template.indexOf('-->', index + 4);
      index = end < 0 ? template.length : end + 3;
      continue;
    }
    if (template[index] !== '<') {
      index += 1;
      continue;
    }
    let end = index + 1;
    let quote = '';
    while (end < template.length) {
      const character = template[end];
      if (quote) {
        if (character === quote) quote = '';
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === '>') {
        break;
      }
      end += 1;
    }
    if (end >= template.length) break;
    const raw = template.slice(index, end + 1);
    const name = raw.match(/^<\/?([a-zA-Z][\w-]*)/)?.[1]?.toLowerCase();
    index = end + 1;
    if (!name) continue;
    const line = template.slice(0, end).split('\n').length;
    if (raw.startsWith('</')) {
      const open = stack.pop();
      if (open?.name !== name) {
        errors.push(`line ${line}: expected </${open?.name}> from line ${open?.line} but found </${name}>`);
        if (open) stack.push(open);
      }
      continue;
    }
    if (/\/\s*>$/.test(raw) || VOID_TAGS.has(name)) continue;
    stack.push({ name, line });
  }
  return { errors, remaining: stack.map(item => `${item.name}@${item.line}`) };
}

test('index template tags balance', async () => {
  const template = await fs.readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const result = balance(template);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.remaining, []);
});
