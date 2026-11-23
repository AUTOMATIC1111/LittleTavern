import test from 'node:test';
import assert from 'node:assert/strict';

import { renderedOffsetToRaw } from '../public/greeting-caret.js';

function rawIndexAt(rendered, raw, marker) {
  return renderedOffsetToRaw(rendered.indexOf(marker), rendered, raw);
}

test('maps a rendered word to the same raw word', () => {
  const raw = 'Hello world, this is a greeting.';
  const rendered = 'Hello world, this is a greeting.';
  assert.equal(rawIndexAt(rendered, raw, 'world'), raw.indexOf('world'));
  assert.equal(rawIndexAt(rendered, raw, 'greeting'), raw.indexOf('greeting'));
});

test('ignores markdown emphasis markers', () => {
  const raw = 'Hello **bold** world and *soft* text.';
  const rendered = 'Hello bold world and soft text.';
  assert.equal(rawIndexAt(rendered, raw, 'world'), raw.indexOf('world'));
  assert.equal(rawIndexAt(rendered, raw, 'text'), raw.indexOf('text'));
});

test('skips an image that takes no rendered text', () => {
  const raw = 'First line.\n\n![a cat](https://example.com/cat.png)\n\nSecond line.';
  const rendered = 'First line.\n\n\n\nSecond line.';
  assert.equal(rawIndexAt(rendered, raw, 'Second'), raw.indexOf('Second'));
});

test('keeps later text aligned after a macro expansion before an image', () => {
  const raw = 'Hello {{char}}!\n\n![a cat](https://example.com/cat.png)\n\nHow are you today?';
  const rendered = 'Hello Iris!\n\n\n\nHow are you today?';
  assert.equal(rawIndexAt(rendered, raw, 'How'), raw.indexOf('How'));
  assert.equal(rawIndexAt(rendered, raw, 'today'), raw.indexOf('today'));
});

test('skips link targets and keeps the link text aligned', () => {
  const raw = 'Read [the guide](https://example.com/guide) before you start.';
  const rendered = 'Read the guide before you start.';
  assert.equal(rawIndexAt(rendered, raw, 'guide'), raw.indexOf('guide'));
  assert.equal(rawIndexAt(rendered, raw, 'start'), raw.indexOf('start'));
});

test('clamps offsets beyond the rendered text to the raw length', () => {
  const raw = 'Short greeting.';
  const rendered = 'Short greeting.\n';
  assert.equal(renderedOffsetToRaw(rendered.length + 40, rendered, raw), raw.length);
});

test('maps offsets inside the macro output onto the macro token', () => {
  const raw = 'Hi {{char}}!';
  const rendered = 'Hi Iris!';
  const offset = renderedOffsetToRaw(rendered.indexOf('Iris'), rendered, raw);
  assert.ok(offset >= raw.indexOf('{{'));
  assert.ok(offset <= raw.indexOf('}}') + 2);
});
