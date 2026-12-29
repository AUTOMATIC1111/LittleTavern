import { textMessageFixture } from './support/message-fixtures.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { characterImportFormats, declareCharacterImportFormats, importHandlers, registerImportHandler, resolveImportHandler } from '../public/extension-core/imports.js';
import { findDropZone, registerDropZone } from '../public/extension-core/registry.js';
import { installFileDrop } from '../public/file-drop.js';
import { looksLikeCharacterCard, looksLikeContextTemplate, looksLikeSillyTavernPreset } from '../public/card-files.js';
import { chatNameFromFile, isChatJsonlFile, parseChatJsonl } from '../public/chat-file.js';
import { createAppHarness } from './support/app-harness.js';
import { resetExtensionState } from './support/reset.js';

function fileLike(content, name, type = '') {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return {
    name,
    type,
    arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
    text: async () => buffer.toString('utf8')
  };
}

function pngChunk(type, data) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, data, Buffer.alloc(4)]);
}

function pngWithText(keyword, text) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const data = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'latin1')]);
  return Buffer.concat([signature, pngChunk('tEXt', data), pngChunk('IEND', Buffer.alloc(0))]);
}

afterEach(() => {
  resetExtensionState();
});

test('import handlers validate their shape and ids are unique', () => {
  assert.throws(() => registerImportHandler({ id: 'x' }), /handle/);
  assert.throws(() => registerImportHandler({ id: '', handle() {} }), /id/);

  registerImportHandler({ id: 'x', handle() {} });
  assert.throws(() => registerImportHandler({ id: 'x', handle() {} }), /Duplicate/);
});

test('the first handler by order whose accept and inspect pass receives the file', async () => {
  const file = fileLike('hello', 'data.txt');
  const calls = [];

  registerImportHandler({
    id: 'later',
    order: 10,
    accept: () => true,
    inspect: () => true,
    handle: () => calls.push('later')
  });
  registerImportHandler({
    id: 'declines',
    order: -5,
    inspect: () => false,
    handle: () => calls.push('declines')
  });
  registerImportHandler({
    id: 'first',
    order: 0,
    async inspect(candidate) {
      return candidate.name === 'data.txt';
    },
    handle: () => calls.push('first')
  });

  const handler = await resolveImportHandler(file);
  assert.equal(handler.id, 'first');
  await handler.handle(file);
  assert.deepEqual(calls, ['first']);
});

test('handlers that throw while inspecting are skipped', async () => {
  registerImportHandler({
    id: 'broken',
    inspect: () => {
      throw new Error('bad file');
    },
    handle() {}
  });
  registerImportHandler({ id: 'works', inspect: () => true, handle() {} });

  const handler = await resolveImportHandler(fileLike('x', 'x.bin'));
  assert.equal(handler.id, 'works');
});

test('unclaimed files resolve to no handler', async () => {
  registerImportHandler({ id: 'cards', inspect: () => false, handle() {} });
  assert.equal(await resolveImportHandler(fileLike('x', 'x.bin')), null);
});

test('unregistering a handler removes it from resolution', async () => {
  const remove = registerImportHandler({ id: 'cards', handle() {} });
  remove();
  assert.equal(importHandlers.length, 0);
  assert.equal(await resolveImportHandler(fileLike('x', 'x.bin')), null);
});

test('file drop activates only for files and reports the dropped list', () => {
  const listeners = new Map();
  const target = {
    addEventListener(type, handler) {
      listeners.set(type, handler);
    },
    removeEventListener(type) {
      listeners.delete(type);
    }
  };
  const active = [];
  const dropped = [];
  const targets = [];
  const dispose = installFileDrop({
    target,
    onActive: value => active.push(value),
    onTarget: event => targets.push(event),
    onFiles: files => dropped.push(files)
  });

  const fire = (type, event) => listeners.get(type)(event);
  const fileEvent = (files = []) => {
    const event = {
      dataTransfer: { types: ['Files'], files, dropEffect: '' },
      preventDefault() {
        event.prevented = true;
      }
    };
    return event;
  };

  const textEvent = { dataTransfer: { types: ['text/plain'] }, preventDefault() {} };
  fire('dragenter', textEvent);
  assert.deepEqual(active, []);

  const enter = fileEvent();
  fire('dragenter', enter);
  assert.equal(enter.prevented, true);
  assert.deepEqual(active, [true]);

  const over = fileEvent();
  fire('dragover', over);
  assert.equal(over.dataTransfer.dropEffect, 'copy');
  assert.deepEqual(targets, [enter, over]);

  const files = [fileLike('x', 'card.png')];
  fire('dragover', fileEvent());
  fire('drop', fileEvent(files));
  assert.deepEqual(dropped, [files]);
  assert.deepEqual(active, [true, false]);

  dispose();
  assert.equal(listeners.size, 0);
});

test('drag depth keeps the drop state steady while moving over children', () => {
  const listeners = new Map();
  const target = {
    addEventListener(type, handler) {
      listeners.set(type, handler);
    },
    removeEventListener(type) {
      listeners.delete(type);
    }
  };
  const active = [];
  installFileDrop({ target, onActive: value => active.push(value) });

  const event = () => ({ dataTransfer: { types: ['Files'] }, preventDefault() {} });
  listeners.get('dragenter')(event());
  listeners.get('dragenter')(event());
  listeners.get('dragleave')(event());
  assert.deepEqual(active, [true]);
  listeners.get('dragleave')(event());
  assert.deepEqual(active, [true, false]);
});

test('a matching drop zone receives dropped files before import handlers', async () => {
  const harness = createAppHarness();
  try {
    harness.app.user = { id: 'user', name: 'User' };
    const received = [];
    registerDropZone({
      id: 'zone',
      label: 'Drop to add as background',
      matches: (event, files) => event.target.closest('.zone') && (!files || files.length > 0),
      handle: files => received.push(...files)
    });
    const event = { target: { closest: selector => (selector === '.zone' ? 'zone' : null) } };
    assert.equal(findDropZone(event).label, 'Drop to add as background');

    const file = fileLike('x', 'bg.png', 'image/png');
    await harness.app.handleDroppedFiles([file], event);
    assert.deepEqual(received, [file]);
    assert.equal(harness.app.activeToasts.length, 0);
  } finally {
    await harness.dispose();
  }
});

test('drop zones validate their shape and ids are unique', () => {
  assert.throws(() => registerDropZone({ id: 'x', label: 'X', matches() {} }), /handle/);
  assert.throws(() => registerDropZone({ id: 'x', label: '', matches() {}, handle() {} }), /label/);

  registerDropZone({ id: 'x', label: 'X', matches() {}, handle() {} });
  assert.throws(() => registerDropZone({ id: 'x', label: 'X', matches() {}, handle() {} }), /Duplicate/);
});

test('character card detection accepts declared extension import formats', async () => {
  declareCharacterImportFormats([
    {
      id: 'charx',
      enabled: true,
      characterImports: [{ id: 'charx', extensions: ['.charx'], mimeTypes: ['application/zip'] }]
    }
  ]);
  assert.equal(characterImportFormats.length, 1);
  assert.equal(await looksLikeCharacterCard(fileLike('whatever', 'card.CHARX')), true);
  assert.equal(await looksLikeCharacterCard(fileLike('whatever', 'archive.zip', 'application/zip')), false);
  assert.equal(await looksLikeCharacterCard(fileLike('whatever', 'renamed', 'application/zip')), true);
  declareCharacterImportFormats([
    {
      id: 'charx',
      enabled: false,
      characterImports: [{ id: 'charx', extensions: ['.charx'], mimeTypes: ['application/zip'] }]
    }
  ]);
  assert.equal(await looksLikeCharacterCard(fileLike('whatever', 'card.charx')), false);
});

test('character card detection reads PNG metadata and JSON card shapes', async () => {  const card = await looksLikeCharacterCard(fileLike(
    JSON.stringify({ spec: 'chara_card_v2', data: { name: 'A' } }),
    'card.json',
    'application/json'
  ));
  assert.equal(card, true);

  const legacy = await looksLikeCharacterCard(fileLike(
    JSON.stringify({ name: 'A', description: 'B' }),
    'legacy.json'
  ));
  assert.equal(legacy, true);

  const context = await looksLikeCharacterCard(fileLike(
    JSON.stringify({ format: 'littletavern-context', version: 1, blocks: [] }),
    'context.json'
  ));
  assert.equal(context, false);

  assert.equal(await looksLikeCharacterCard(fileLike(pngWithText('chara', 'eyJkYXRhIjp7fX0='), 'card.png')), true);
  assert.equal(await looksLikeCharacterCard(fileLike(pngWithText('ccv3', 'data'), 'card.png')), true);
  assert.equal(await looksLikeCharacterCard(fileLike(pngWithText('Comment', 'x'), 'image.png')), false);
  assert.equal(await looksLikeCharacterCard(fileLike('not a png', 'image.png')), false);
});

test('context template detection accepts only LittleTavern context files', async () => {
  assert.equal(await looksLikeContextTemplate(fileLike(
    JSON.stringify({ format: 'littletavern.context', version: 1, blocks: [] }),
    'context.json'
  )), true);
  assert.equal(await looksLikeContextTemplate(fileLike(
    JSON.stringify({ format: 'littletavern.context', version: 99 }),
    'context.json'
  )), false);
  assert.equal(await looksLikeContextTemplate(fileLike(
    JSON.stringify({ format: 'other', version: 1 }),
    'context.json'
  )), false);
  assert.equal(await looksLikeContextTemplate(fileLike('{}', 'context.txt')), false);
  assert.equal(await looksLikeContextTemplate(fileLike(
    JSON.stringify({ temperature: 1, prompts: [{ identifier: 'main', content: 'x' }] }),
    'preset.json'
  )), false);
  assert.equal(await looksLikeSillyTavernPreset(fileLike(
    JSON.stringify({ temperature: 1, prompts: [{ identifier: 'main', content: 'x' }] }),
    'preset.json'
  )), true);
});

test('chat jsonl files are recognized by name or mime type', () => {
  assert.equal(isChatJsonlFile(fileLike('', 'Chat.jsonl')), true);
  assert.equal(isChatJsonlFile(fileLike('', 'chat', 'application/jsonl')), true);
  assert.equal(isChatJsonlFile(fileLike('', 'chat', 'application/x-ndjson')), true);
  assert.equal(isChatJsonlFile(fileLike('', 'chat.json')), false);
  assert.equal(chatNameFromFile('My chat.jsonl'), 'My chat');
});

test('chat jsonl parsing keeps the header and messages and ignores a truncated final line', () => {
  const first = textMessageFixture('hello', { speaker: { name: 'A' } });
  const second = textMessageFixture('hi', { speaker: { name: 'B' } });
  const text = [
    '{"chat_metadata":{"note":"keep"}}',
    JSON.stringify(first),
    JSON.stringify(second),
    '{"name":"trunc'
  ].join('\r\n');
  const parsed = parseChatJsonl(`\uFEFF${text}`);
  assert.deepEqual(parsed.header, { chat_metadata: { note: 'keep' } });
  assert.deepEqual(parsed.messages, [first, second]);
  assert.equal(parsed.warnings.length, 1);
  assert.throws(() => parseChatJsonl(''), /empty/);
  assert.throws(() => parseChatJsonl('[]'), /header/);
  assert.throws(() => parseChatJsonl('{"a":1}\nnot json\n{"b":2}'), /line 2/);
});

test('chat jsonl parsing extracts chat data from the header', () => {
  const message = textMessageFixture('hello', { speaker: { name: 'A' } });
  const parsed = parseChatJsonl([
    '{"chat_metadata":{"note":"keep"},"chat_data":{"authorsNote":{"text":"Rule."}}}',
    JSON.stringify(message)
  ].join('\n'));
  assert.deepEqual(parsed.header, { chat_metadata: { note: 'keep' } });
  assert.deepEqual(parsed.data, { authorsNote: { text: 'Rule.' } });
  assert.deepEqual(parsed.messages, [message]);
});

test('dropped files show the handler toast or an unsupported file toast', async () => {
  const harness = createAppHarness();
  try {
    harness.app.user = { id: 'user', name: 'User' };
    registerImportHandler({
      id: 'demo',
      inspect: file => file.name === 'demo.txt',
      handle: () => ({ type: 'info', title: 'Imported', message: 'Demo file' })
    });

    await harness.app.handleDroppedFiles([fileLike('x', 'demo.txt')]);
    assert.equal(harness.app.activeToasts.length, 1);
    assert.equal(harness.app.activeToasts[0].title, 'Imported');
    assert.equal(harness.app.activeToasts[0].message, 'Demo file');

    await harness.app.handleDroppedFiles([fileLike('x', 'other.bin')]);
    assert.equal(harness.app.activeToasts.length, 2);
    assert.equal(harness.app.activeToasts[1].title, 'Unsupported file');
  } finally {
    await harness.dispose();
  }
});

test('dropped files are ignored before a profile is selected', async () => {
  const harness = createAppHarness();
  try {
    registerImportHandler({ id: 'demo', handle() { throw new Error('should not run'); } });
    await harness.app.handleDroppedFiles([fileLike('x', 'demo.txt')]);
    assert.equal(harness.app.activeToasts.length, 0);
  } finally {
    await harness.dispose();
  }
});
