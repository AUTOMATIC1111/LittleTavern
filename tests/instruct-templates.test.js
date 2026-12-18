import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-instruct-'));
process.env.TAVERN_STORAGE = root;
const templates = await import('../lib/instruct-templates.js');

const user = { handle: 'template-user' };

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('lists built-in templates', async () => {
  const list = await templates.listInstructTemplates(user);
  assert.deepEqual(list.filter(entry => entry.builtin).map(entry => entry.id), ['alpaca']);
  const alpaca = await templates.loadInstructTemplate(user, 'alpaca');
  assert.equal(alpaca.template.name, 'Alpaca');
});

test('saves, lists, reads, exports, and deletes a user template', async () => {
  const saved = await templates.saveInstructTemplate(user, {
    name: 'My Template',
    input_sequence: '<u>',
    input_suffix: '</u>',
    output_sequence: '<a>',
    output_suffix: '</a>',
    custom_field: 'kept'
  });
  assert.equal(saved.id, 'my-template');

  const list = await templates.listInstructTemplates(user);
  const entry = list.find(item => item.id === 'my-template');
  assert.ok(entry);
  assert.equal(entry.builtin, false);
  assert.equal(entry.template.custom_field, 'kept');

  const loaded = await templates.loadInstructTemplate(user, 'my-template');
  assert.equal(loaded.template.name, 'My Template');

  const exported = templates.exportInstructTemplate(loaded);
  assert.equal(exported.custom_field, 'kept');
  assert.equal(exported.enabled, undefined);

  await templates.deleteInstructTemplate(user, 'my-template');
  const afterDelete = await templates.listInstructTemplates(user);
  assert.equal(afterDelete.some(item => item.id === 'my-template'), false);
});

test('stores and clears the active template', async () => {
  assert.equal(await templates.loadActiveInstructTemplateId(user), '');
  await templates.saveActiveInstructTemplate(user, 'alpaca');
  assert.equal(await templates.loadActiveInstructTemplateId(user), 'alpaca');
  const saved = await templates.saveInstructTemplate(user, { name: 'Active One' });
  await templates.saveActiveInstructTemplate(user, saved.id);
  assert.equal(await templates.loadActiveInstructTemplateId(user), 'active-one');
  await templates.deleteInstructTemplate(user, saved.id);
  assert.equal(await templates.loadActiveInstructTemplateId(user), '');
});

test('imports a bare SillyTavern template and a master bundle', async () => {
  const bare = await templates.importInstructTemplate(user, {
    name: 'Imported',
    input_sequence: 'U:',
    output_sequence: 'A:'
  }, 'Imported.json');
  assert.equal(bare.name, 'Imported');

  const master = await templates.importInstructTemplate(user, {
    instruct: {
      name: 'Master',
      input_sequence: 'MU:',
      output_sequence: 'MA:'
    },
    context: { name: 'Ignored', story_string: '{{system}}' }
  }, 'Master.json');
  assert.equal(master.name, 'Master');
  const loaded = await templates.loadInstructTemplate(user, master.id);
  assert.equal(loaded.template.input_sequence, 'MU:');
});

test('rejects deletion of built-in templates', async () => {
  await assert.rejects(
    () => templates.deleteInstructTemplate(user, 'alpaca'),
    /Built-in/
  );
});

test('overrides a built-in id with a user template', async () => {
  const saved = await templates.saveInstructTemplate(user, {
    name: 'Alpaca',
    input_sequence: 'CUSTOM:',
    output_sequence: 'CUSTOM:'
  }, 'alpaca');
  assert.equal(saved.id, 'alpaca');
  const loaded = await templates.loadInstructTemplate(user, 'alpaca');
  assert.equal(loaded.builtin, false);
  assert.equal(loaded.template.input_sequence, 'CUSTOM:');
  await templates.deleteInstructTemplate(user, 'alpaca');
  const fallback = await templates.loadInstructTemplate(user, 'alpaca');
  assert.equal(fallback.builtin, true);
});

test('reads SillyTavern files with spaces and uppercase names', async () => {
  const directory = path.join(root, 'users', 'template-user', 'instruct');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(
    path.join(directory, 'Llama 3 Instruct.json'),
    JSON.stringify({ name: 'Llama 3 Instruct', input_sequence: 'U:', output_sequence: 'A:' }),
    'utf8'
  );
  const list = await templates.listInstructTemplates(user);
  const entry = list.find(item => item.id === 'Llama 3 Instruct');
  assert.ok(entry);
  assert.equal(entry.name, 'Llama 3 Instruct');
  const loaded = await templates.loadInstructTemplate(user, 'Llama 3 Instruct');
  assert.equal(loaded.template.input_sequence, 'U:');
});
