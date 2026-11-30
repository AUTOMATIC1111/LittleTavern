import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstBlockSource } from '../extensions/strudel/client.js';

test('editor playback keeps the title line and stops before the second block', () => {
  const text = '/// Bell\nnote("c4")\n\n/// Rain\ns("bd")\n';
  assert.equal(firstBlockSource(text), '/// Bell\nnote("c4")\n\n');
});

test('editor playback treats leading untitled code as the first block', () => {
  const text = 'note("c4")\n\n/// Rain\ns("bd")\n';
  assert.equal(firstBlockSource(text), 'note("c4")\n\n');
});

test('editor playback keeps leading blank lines before a first title', () => {
  const text = '\n\n/// Bell\nnote("c4")\n\n/// Rain\ns("bd")\n';
  assert.equal(firstBlockSource(text), '\n\n/// Bell\nnote("c4")\n\n');
});
