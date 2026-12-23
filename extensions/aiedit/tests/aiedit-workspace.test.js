import { test } from 'node:test';
import assert from 'node:assert/strict';
import { characterFormFromCard } from '../../../public/forms.js';
import {
  deleteFile,
  greetingPath,
  listEntries,
  readFile,
  replaceInFile,
  replaceLines,
  searchFiles,
  targetEntries,
  targetProblems,
  writeFile
} from '../workspace.js';
import { buildCharacterSource, buildSource, buildTextSource, nextChatFile, normalizeSources, sourcePathForCharacter, textSourceKey } from '../references.js';
import { executeTool, systemPrompt } from '../prompts.js';
import { requestMessages, storedConversation, timelineFromConversation } from '../conversation.js';
import { canonicalMessages,
  textMessageFixture
} from '../../../tests/support/message-fixtures.js';

function stateFor(options = {}) {
  const holder = { lorebook: options.lorebook ?? null };
  return {
    form: options.form ?? characterFormFromCard({ name: 'Iris', description: 'Old.' }),
    getLorebook: () => holder.lorebook,
    setLorebook: value => {
      holder.lorebook = value;
    },
    sources: options.sources ?? []
  };
}

test('writes card fields, tags, and greetings as files', () => {
  const state = stateFor();
  writeFile(state, 'character/name.txt', 'Aria');
  writeFile(state, 'character/description.txt', 'A wandering scholar.');
  writeFile(state, 'character/tags.txt', 'scholar\nmage\n');
  writeFile(state, greetingPath(1), 'Aria looks up.');
  writeFile(state, greetingPath(2), 'Aria closes the book.');

  assert.equal(state.form.name, 'Aria');
  assert.equal(state.form.description, 'A wandering scholar.');
  assert.equal(state.form.tags, 'scholar, mage');
  assert.equal(state.form.first_mes, 'Aria looks up.');
  assert.deepEqual(state.form.alternate_greetings, ['Aria closes the book.']);
  assert.equal(readFile(state, 'character/tags.txt').text, '1: scholar\n2: mage');
  assert.match(readFile(state, greetingPath(1)).text, /Aria looks up\./);
  assert.throws(() => writeFile(state, greetingPath(4), 'Gap'), /next/);

  deleteFile(state, 'character/name.txt');
  assert.equal(state.form.name, '');
  assert.throws(() => deleteFile(state, greetingPath(1)), /cannot be deleted/);
  assert.equal(state.form.first_mes, 'Aria looks up.');
  assert.deepEqual(state.form.alternate_greetings, ['Aria closes the book.']);
  assert.throws(() => writeFile(state, 'source/chat.txt', 'Nope'), /read-only/);
});

test('labels greeting edits with the editor greeting number', () => {
  const state = stateFor({
    form: characterFormFromCard({ name: 'Aria', first_mes: 'Hello.', alternate_greetings: ['One.', 'Two.'] })
  });
  const write = executeTool('write_file', { path: 'character/greetings/2.txt', content: 'Changed.' }, state);
  assert.match(write.result, /greeting 2 in the editor/);
  assert.equal(state.form.alternate_greetings[0], 'Changed.');
  const replace = executeTool('replace_in_file', { path: 'character/greetings/1.txt', find: 'Hello.', replace: 'Hi.' }, state);
  assert.match(replace.result, /greeting 1 in the editor/);
  assert.equal(state.form.first_mes, 'Hi.');
  assert.throws(() => executeTool('write_file', { path: 'character/greetings/0.txt', content: 'Nope.' }, state), /start at 1/);
  assert.throws(() => executeTool('read_file', { path: 'character/greetings/0.txt' }, state), /start at 1/);
  assert.throws(() => executeTool('read_file', { path: 'character/first_mes.txt' }, state), /replaced by character\/greetings\/1\.txt/);
  assert.throws(() => executeTool('write_file', { path: 'character/first_mes.txt', content: 'Nope.' }, state), /replaced by character\/greetings\/1\.txt/);
});

test('keeps the name within the character limit', () => {
  const state = stateFor();
  assert.throws(() => writeFile(state, 'character/name.txt', 'x'.repeat(101)), /100/);
  assert.equal(state.form.name, 'Iris');
});

test('normalizes lorebook JSON and exposes it as a file', () => {
  const state = stateFor();
  writeFile(state, 'character/lorebook.json', JSON.stringify({
    name: 'Guild',
    entries: [{ name: 'Hall', keys: ['hall', 'guild'], content: 'A hall.', depth: '4' }]
  }));
  const book = state.getLorebook();
  assert.equal(book.name, 'Guild');
  assert.equal(book.entries[0].id, 1);
  assert.equal(book.entries[0].keysText, 'hall, guild');
  assert.equal(book.entries[0].depth, 4);
  assert.match(readFile(state, 'character/lorebook.json').text, /"keysText": "hall, guild"/);
  assert.throws(() => writeFile(state, 'character/lorebook.json', '{bad'), /valid JSON/);
  deleteFile(state, 'character/lorebook.json');
  assert.equal(state.getLorebook(), null);
  assert.equal(targetEntries(state).some(entry => entry.path.endsWith('lorebook.json')), false);
});

test('replaces text and lines in a field', () => {
  const state = stateFor({ form: characterFormFromCard({ name: 'Iris', description: 'one\ntwo\nthree' }) });
  assert.equal(replaceInFile(state, 'character/description.txt', 'two', 'TWO'), 1);
  assert.equal(state.form.description, 'one\nTWO\nthree');
  assert.equal(replaceLines(state, 'character/description.txt', 1, 2, 'first\nsecond'), 2);
  assert.equal(state.form.description, 'first\nsecond\nthree');
});

test('searches target and source files', () => {
  const source = {
    key: 'hana\u0000chat',
    label: 'Hana',
    path: 'source/hana',
    chatName: 'chat',
    messageCount: 2,
    files: {
      'chat.txt': '[0] Hana: I only bake bread.\n[1] User: Tell me about the guild.'
    }
  };
  const state = stateFor({ sources: [source] });
  writeFile(state, 'character/description.txt', 'A baker from the guild.');
  const result = searchFiles(state, 'guild');
  assert.deepEqual(result.results.map(hit => hit.path), ['character/description.txt', 'source/hana/chat.txt']);
  assert.equal(readFile(state, 'source/hana/chat.txt', 1, 1).text, '1: [0] Hana: I only bake bread.');
  assert.match(executeTool('list_files', {}, state).result, /source\/hana\/chat\.txt/);
});

test('builds one source directory per character id', () => {
  const card = {
    name: 'Hana',
    description: 'A cook.',
    tags: ['cook'],
    first_mes: 'Hana waves.',
    alternate_greetings: ['Hello.']
  };
  const source = buildSource({
    chat: {
      messages: canonicalMessages([
        textMessageFixture('Hana hums.', { speaker: { name: 'Hana' } }),
        textMessageFixture('Hello.', { name: 'User', role: 'user' })
      ])
    },
    chatName: 'Campfire',
    chatCharacterId: 'hana',
    owner: { id: 'hana', name: 'Hana' },
    cards: new Map([['hana', card]])
  });
  assert.equal(source.path, 'source/hana');
  assert.equal(source.chatFile, 'chat.txt');
  assert.equal(source.key, 'hana\u0000Campfire');
  assert.match(source.files['chat.txt'], /Chat: Campfire/);
  assert.equal(source.files['description.txt'], 'A cook.');
  assert.equal(source.files['greetings/1.txt'], 'Hana waves.');
  assert.equal(source.files['greetings/2.txt'], 'Hello.');
  assert.match(source.files['tags.txt'], /cook/);

  const second = buildSource({
    chat: { messages: [] },
    chatName: 'Other',
    chatCharacterId: 'hana',
    owner: { id: 'hana', name: 'Hana' },
    cards: new Map(),
    chatFile: nextChatFile(source.path, [source])
  });
  assert.equal(second.path, 'source/hana');
  assert.equal(second.chatFile, 'chat-2.txt');
  assert.deepEqual(normalizeSources([source]).map(item => [item.path, item.chatFile]), [['source/hana', 'chat.txt']]);

  const chatOnly = buildSource({
    chat: {
      messages: canonicalMessages([
        textMessageFixture('Hana hums.', { speaker: { name: 'Hana' } })
      ])
    },
    chatName: 'Campfire',
    chatCharacterId: 'hana',
    owner: { id: 'hana', name: 'Hana' },
    cards: new Map([['hana', card]]),
    includeCharacters: false
  });
  assert.deepEqual(Object.keys(chatOnly.files), ['chat.txt']);
  assert.equal(chatOnly.includeCharacters, false);
  assert.equal(chatOnly.path, 'source/hana');

  const characterOnly = buildCharacterSource({ character: { id: 'hana', ...card } });
  assert.equal(characterOnly.key, 'hana\u0000');
  assert.equal(characterOnly.path, 'source/hana');
  assert.equal(characterOnly.chatFile, '');
  assert.equal(characterOnly.chatName, '');
  assert.equal(characterOnly.files['description.txt'], 'A cook.');
  assert.match(characterOnly.files['tags.txt'], /cook/);
  assert.equal(characterOnly.files['chat.txt'], undefined);
});

test('builds plaintext sources with unique paths and read-only files', () => {
  const first = buildTextSource({
    content: '\uFEFFLine one.\r\nLine two.\r\n',
    fileName: 'world-notes.md'
  });
  assert.equal(first.kind, 'plaintext');
  assert.equal(first.label, 'world-notes');
  assert.equal(first.fileName, 'world-notes.md');
  assert.equal(first.path, 'source/text/world-notes');
  assert.equal(first.key, textSourceKey(first.path));
  assert.equal(first.files['world-notes.md'], 'Line one.\nLine two.\n');
  assert.equal(first.omittedChars, 0);
  assert.ok(first.capturedAt);

  const second = buildTextSource({
    content: 'More notes.',
    fileName: 'world-notes.md',
    sources: [first]
  });
  assert.equal(second.path, 'source/text/world-notes-2');
  assert.equal(second.files['world-notes.md'], 'More notes.');

  const pasted = buildTextSource({ content: 'Pasted body.', label: 'Lore rules' });
  assert.equal(pasted.label, 'Lore rules');
  assert.equal(pasted.fileName, 'text.txt');
  assert.equal(pasted.path, 'source/text/Lore rules');
  assert.equal(pasted.files['text.txt'], 'Pasted body.');

  const normalized = normalizeSources([first]);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].kind, 'plaintext');
  assert.equal(normalized[0].key, first.key);
  assert.equal(normalized[0].path, first.path);
  assert.equal(normalized[0].label, first.label);
  assert.equal(normalized[0].fileName, 'world-notes.md');
  assert.equal(normalized[0].files['world-notes.md'], 'Line one.\nLine two.\n');

  const state = stateFor({ sources: normalized });
  assert.match(readFile(state, 'source/text/world-notes/world-notes.md').text, /1: Line one\.\n2: Line two\./);
  assert.ok(listEntries(state).some(entry => entry.path === 'source/text/world-notes/world-notes.md'));
  assert.equal(searchFiles(state, 'Line two').results[0].path, 'source/text/world-notes/world-notes.md');
  assert.throws(() => writeFile(state, 'source/text/world-notes/world-notes.md', 'Nope'), /read-only/);
  const prompt = systemPrompt(state);
  assert.match(prompt, /source\/text\/world-notes\/world-notes\.md: plain text "world-notes"/);
  assert.match(prompt, /attached text files are reference material/);
});

test('truncates oversized plaintext sources and rejects empty or binary text', () => {
  const source = buildTextSource({ content: 'x'.repeat(500), label: 'Long', maxChars: 120 });
  assert.ok(source.files['text.txt'].length <= 120);
  assert.match(source.files['text.txt'], /truncated to fit the source limit/);
  assert.ok(source.omittedChars > 0);
  assert.match(systemPrompt(stateFor({ sources: [source] })), /characters omitted/);
  assert.throws(() => buildTextSource({ content: '   \n', label: 'Empty' }), /empty/);
  assert.throws(() => buildTextSource({ content: 'a\u0000b', label: 'Binary' }), /plain text/);
});

test('formats macro speaker turns in chat sources', () => {
  const source = buildSource({
    chat: {
      messages: canonicalMessages([
        textMessageFixture('<speaker>{{char}}</speaker> Hana hums. <speaker>{{user}}</speaker> Hi.', { speaker: { name: 'Hana' } })
      ])
    },
    chatName: 'Campfire',
    chatCharacterId: 'hana',
    owner: { id: 'hana', name: 'Hana' },
    cards: new Map(),
    includeCharacters: false,
    userName: 'Master'
  });
  assert.match(source.files['chat.txt'], /\[0\] Hana: Hana hums\./);
  assert.match(source.files['chat.txt'], /\[0\] Master: Hi\./);
});

test('keeps one key for a group chat opened from any participant', () => {
  const owner = { id: 'hana', name: 'Hana' };
  const chat = { messages: [] };
  const fromOwner = buildSource({ chat, chatName: 'Camp', chatCharacterId: 'hana', owner });
  const fromOther = buildSource({ chat, chatName: 'Camp', chatCharacterId: 'bob', owner });
  assert.equal(fromOwner.key, fromOther.key);
  assert.equal(fromOwner.path, 'source/hana');
  assert.equal(fromOwner.path, fromOther.path);

  const normalized = normalizeSources([{
    key: 'bob\u0000Camp',
    label: 'Hana',
    path: 'source/hana',
    chatCharacterId: 'bob',
    characterId: 'hana',
    chatName: 'Camp',
    chatFile: 'chat.txt',
    files: { 'chat.txt': 'Hello.' }
  }]);
  assert.equal(normalized[0].key, 'hana\u0000Camp');
});

test('keeps truncated chat sources within the size limit', () => {
  const messages = canonicalMessages(Array.from({ length: 200 }, (value, index) => (textMessageFixture(`Line ${index} ${'x'.repeat(40)}`, { speaker: { name: 'Hana' } }))));
  const source = buildSource({
    chat: { messages },
    chatName: 'Long',
    chatCharacterId: 'hana',
    owner: { id: 'hana', name: 'Hana' },
    maxChars: 500
  });
  assert.ok(source.files['chat.txt'].length <= 500);
  assert.ok(source.omitted > 0);
});

test('reports missing card fields and builds a prompt', () => {
  const state = stateFor({ form: characterFormFromCard({ name: '', description: '' }) });
  assert.deepEqual(targetProblems(state), ['character/name.txt is empty', 'character/description.txt is empty']);
  const prompt = systemPrompt(state);
  assert.match(prompt, /character\/name\.txt/);
  assert.match(prompt, /character\/lorebook\.json/);
  assert.match(prompt, /source\/ is read-only/);
  assert.match(prompt, /character\/greetings\/1\.txt is the first greeting/);
  assert.match(prompt, /character\/greetings\/2\.txt is the second greeting/);
  assert.match(prompt, /no character\/greetings\/0\.txt/);
  assert.doesNotMatch(prompt, /first_mes\.txt/);
  assert.match(prompt, /\{\{char\}\}/);
  assert.doesNotMatch(prompt, /Avatar image:/);
  const avatarPrompt = systemPrompt(state, { avatar: true });
  assert.match(avatarPrompt, /Avatar image:/);
  assert.match(avatarPrompt, /character avatar/);
  assert.match(avatarPrompt, /visual context/);
  const finished = executeTool('finish', {}, state);
  assert.match(finished.result, /not ready/);
  assert.equal(finished.finished, false);
});

test('lists files with sizes', () => {
  const state = stateFor();
  const entries = listEntries(state);
  assert.ok(entries.some(entry => entry.path === 'character/description.txt' && entry.size > 0));
  assert.ok(entries.some(entry => entry.path === 'character/greetings/1.txt'));
  assert.equal(entries.some(entry => entry.path.endsWith('first_mes.txt')), false);
});

test('stores text without avatar images and bounds oversized tool results', () => {
  const recent = [
    { role: 'user', content: [{ type: 'text', text: 'Hello.' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'x'.repeat(9000) },
    { role: 'user', content: 'Next' }
  ];
  const stored = storedConversation(recent);
  assert.equal(stored[0].content, 'Hello.');
  assert.equal(requestMessages(recent)[0].content, 'Hello.');
  assert.match(stored[2].content, /truncated$/);
  assert.equal(stored[2].content.length < 9000, true);
  const storedOnly = [{ role: 'user', content: 'Hello.' }];
  assert.equal(requestMessages(storedOnly)[0].content, 'Hello.');
  assert.equal(storedConversation(storedOnly)[0].content, 'Hello.');

  const old = [
    { role: 'user', content: 'One' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'old result' }
  ];
  for (let index = 0; index < 7; index += 1) old.push({ role: 'user', content: `More ${index}` });
  assert.equal(storedConversation(old)[2].content, 'old result');
  assert.equal(requestMessages(old)[2].content, 'old result');
  assert.equal(requestMessages(recent)[2].content.length < 9000, true);
});

test('keeps assistant reasoning from previous turns in requests', () => {
  const conversation = [
    { role: 'user', content: 'One' },
    { role: 'assistant', content: 'First.', reasoning_content: 'First thought.' },
    { role: 'assistant', content: null, reasoning_content: 'Tool thought.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'result' },
    { role: 'user', content: 'Two' },
    { role: 'assistant', content: 'Second.', reasoning_content: 'Second thought.' },
    { role: 'user', content: 'Three' }
  ];
  const messages = requestMessages(conversation);
  assert.equal(messages[1].reasoning_content, 'First thought.');
  assert.equal(messages[2].reasoning_content, 'Tool thought.');
  assert.equal(messages[5].reasoning_content, 'Second thought.');
});

test('rejects malformed tool text arguments', () => {
  const state = stateFor({ form: characterFormFromCard({ name: 'Iris', description: 'Keep me.' }) });
  assert.throws(() => writeFile(state, 'character/description.txt', undefined), /string/);
  assert.throws(() => writeFile(state, 'character/description.txt', { text: 'Nope' }), /string/);
  assert.throws(() => replaceInFile(state, 'character/description.txt', 'Keep', undefined), /string/);
  assert.throws(() => replaceLines(state, 'character/description.txt', 1, 1, undefined), /string/);
  assert.equal(state.form.description, 'Keep me.');
});

test('rejects newlines in single-line card fields', () => {
  const state = stateFor();
  assert.throws(() => writeFile(state, 'character/name.txt', 'Aria\nIris'), /single line/);
  assert.throws(() => writeFile(state, 'character/creator.txt', 'Someone\nElse'), /single line/);
  assert.throws(() => writeFile(state, 'character/character_version.txt', '1.0\n2.0'), /single line/);
  assert.equal(state.form.name, 'Iris');
});

test('reports a start line past the end of the file', () => {
  const state = stateFor({ form: characterFormFromCard({ name: 'Iris', description: 'one\ntwo' }) });
  assert.throws(() => readFile(state, 'character/description.txt', 3), /past the end/);
});

test('treats dollar patterns in replacements as literal text', () => {
  const state = stateFor({ form: characterFormFromCard({ name: 'Iris', description: 'Cost: 5 coins.' }) });
  assert.equal(replaceInFile(state, 'character/description.txt', '5', '$& and $` and $\' and $$'), 1);
  assert.equal(state.form.description, 'Cost: $& and $` and $\' and $$ coins.');
  replaceInFile(state, 'character/description.txt', 'Cost', 'Total', true);
  assert.equal(state.form.description, 'Total: $& and $` and $\' and $$ coins.');
});

test('ignores null and empty optional numeric parameters', () => {
  const description = Array.from({ length: 210 }, (value, index) => `line ${index + 1}`).join('\n');
  const state = stateFor({ form: characterFormFromCard({ name: 'Iris', description }) });
  const page = readFile(state, 'character/description.txt', null, null);
  assert.equal(page.start, 1);
  assert.equal(page.end, 200);
  assert.equal(page.truncated, true);

  const small = stateFor({ form: characterFormFromCard({ name: 'Iris', description: 'one\nmatch\nthree' }) });
  const hit = searchFiles(small, 'match', { contextLines: null, limit: null });
  assert.equal(hit.results[0].context.length, 3);
  const many = stateFor({ form: characterFormFromCard({ name: 'Iris', description: Array.from({ length: 60 }, () => 'match').join('\n') }) });
  assert.equal(searchFiles(many, 'match', { limit: null }).results.length, 50);
});

test('defaults lorebook entry depth when it is null or empty', () => {
  const state = stateFor();
  writeFile(state, 'character/lorebook.json', JSON.stringify({
    entries: [{ name: 'Null', depth: null }, { name: 'Blank', depth: '' }]
  }));
  assert.deepEqual(state.getLorebook().entries.map(entry => entry.depth), [4, 4]);
});

test('writes single-line card fields without trailing whitespace', () => {
  const state = stateFor();
  writeFile(state, 'character/name.txt', '  Aria\n');
  writeFile(state, 'character/creator.txt', 'Someone\n\n');
  writeFile(state, 'character/character_version.txt', '1.0 ');
  writeFile(state, 'character/description.txt', 'Line\n');
  assert.equal(state.form.name, 'Aria');
  assert.equal(state.form.creator, 'Someone');
  assert.equal(state.form.character_version, '1.0');
  assert.equal(state.form.description, 'Line\n');
});

test('maps the author note from a source character card', () => {
  const source = buildCharacterSource({
    character: { id: 'hana', name: 'Hana', authorNote: { text: 'Remember the oven.', depth: 4, role: 'system' } }
  });
  assert.equal(source.files['author_note.txt'], 'Remember the oven.');
  assert.equal(source.files['creator_notes.txt'], '');
});

test('keeps long character ids in separate source directories', () => {
  const prefix = 'a'.repeat(60);
  const first = sourcePathForCharacter(`${prefix}1`);
  const second = sourcePathForCharacter(`${prefix}2`);
  assert.notEqual(first, second);
  assert.ok(first.startsWith('source/'));
  assert.ok(first.length <= 'source/'.length + 48);
  assert.equal(sourcePathForCharacter('hana'), 'source/hana');
});

test('marks completed tool calls with empty results as done', () => {
  const timeline = timelineFromConversation([
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'list_files', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: '' }
  ]);
  assert.equal(timeline[0].status, 'Done');

  const pending = timelineFromConversation([
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'list_files', arguments: '{}' } }] }
  ]);
  assert.equal(pending[0].status, 'Running');
});

test('keeps card files readable when their writing is turned off', () => {
  const state = {
    ...stateFor({ form: characterFormFromCard({ name: 'Iris', description: 'Old.', first_mes: 'Hello.' }) }),
    writable: { description: false, tags: false, lorebook: false, greetings: false }
  };
  assert.throws(() => writeFile(state, 'character/description.txt', 'New'), /turned off/);
  assert.equal(readFile(state, 'character/description.txt').text, '1: Old.');
  assert.throws(() => replaceInFile(state, 'character/description.txt', 'Old', 'New'), /turned off/);
  assert.throws(() => deleteFile(state, 'character/tags.txt'), /turned off/);
  assert.throws(() => writeFile(state, 'character/lorebook.json', '{}'), /turned off/);
  assert.throws(() => writeFile(state, 'character/greetings/1.txt', 'New'), /turned off/);
  assert.equal(readFile(state, 'character/greetings/1.txt').text, '1: Hello.');
  assert.equal(state.form.description, 'Old.');
  assert.equal(searchFiles(state, 'Old').results.length, 1);

  const paths = targetEntries(state).map(entry => entry.path);
  assert.equal(paths.includes('character/description.txt'), true);
  assert.equal(paths.includes('character/name.txt'), true);
  assert.equal(paths.includes('character/greetings/1.txt'), true);
  assert.equal(paths.includes('character/tags.txt'), true);
  assert.ok(listEntries(state).some(entry => entry.path === 'character/description.txt'));

  const prompt = systemPrompt(state);
  assert.match(prompt, /- character\/description\.txt: Description \(read-only\)/);
  assert.match(prompt, /- character\/tags\.txt: one tag per line \(read-only\)/);
  assert.match(prompt, /- character\/greetings\/N\.txt: greeting N in the editor, starting at 1\.txt \(read-only\)/);
  assert.match(prompt, /- character\/name\.txt: Name\n/);
  assert.doesNotMatch(prompt, /character\/name\.txt: Name \(read-only\)/);
  assert.match(prompt, /Greeting numbering:/);
  assert.match(prompt, /Files marked read-only can be read but not written or deleted/);
});

test('reports missing fields even when they are read-only', () => {
  const state = {
    ...stateFor({ form: characterFormFromCard({ name: '', description: '' }) }),
    writable: { name: false }
  };
  assert.deepEqual(targetProblems(state), ['character/name.txt is empty', 'character/description.txt is empty']);
});

test('appends extra user instructions to the system prompt', () => {
  const state = stateFor();
  const prompt = systemPrompt(state, { extraInstructions: ' Keep descriptions under two paragraphs. ' });
  assert.match(prompt, /Extra instructions from the user:\nKeep descriptions under two paragraphs\.$/);
  assert.doesNotMatch(systemPrompt(state, { extraInstructions: '   ' }), /Extra instructions/);
});

test('applies a custom tool result cap', () => {
  const conversation = [
    { role: 'tool', tool_call_id: 'call_1', content: 'y'.repeat(12000) }
  ];
  assert.equal(storedConversation(conversation, 6000)[0].content.length < 6100, true);
  assert.match(storedConversation(conversation, 6000)[0].content, /truncated$/);
  assert.equal(requestMessages(conversation, 6000)[0].content.length < 6100, true);
  assert.equal(storedConversation(conversation)[0].content.length < 8100, true);
});
