import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { textMessageFixture } from '../../../tests/support/message-fixtures.js';
import { applyMessageFinalizers, contextBlocks, contextPrompts, flushHandlers, settingsPanels, sidebarTabs } from '../../../public/extension-core/registry.js';
import { createDefaultContext } from '../../../public/context.js';
import {
  DEFAULT_BLOCK_BEFORE,
  DEFAULT_COUNT,
  DEFAULT_INSTRUCTION,
  DEFAULT_PASSAGE_AFTER,
  DEFAULT_PASSAGE_BEFORE,
  DEFAULT_PASSAGE_NOTE,
  DEFAULT_SKIP_PERCENT,
  DEFAULT_TOTAL_WORDS,
  MAX_COUNT,
  MAX_TOTAL_WORDS,
  MIN_COUNT,
  MIN_TOTAL_WORDS,
  PANEL_TEMPLATE,
  buildPassageBlock,
  cleanPassageText,
  guardMacroText,
  normalizeAuthors,
  normalizeBookquotesSettings,
  selectionKey,
  settingsSignature
} from '../client.js';

test('normalizes authors and the shared word budget', () => {
  assert.deepEqual(normalizeAuthors([' Stephen King ', 'Stephen King', '', 5, 'Ursula K. Le Guin']), [
    'Stephen King',
    'Ursula K. Le Guin'
  ]);
  assert.deepEqual(normalizeAuthors('no'), []);
  assert.deepEqual(normalizeBookquotesSettings(null), {
    authors: [],
    count: DEFAULT_COUNT,
    wordsTotal: DEFAULT_TOTAL_WORDS,
    booksPerAuthor: 0,
    skipPercent: DEFAULT_SKIP_PERCENT
  });
  const clamped = normalizeBookquotesSettings({
    authors: ['Terry Pratchett'],
    count: 99,
    wordsTotal: 1,
    booksPerAuthor: 99,
    skipPercent: 99
  });
  assert.deepEqual(clamped, {
    authors: ['Terry Pratchett'],
    count: MAX_COUNT,
    wordsTotal: MIN_TOTAL_WORDS,
    booksPerAuthor: 50,
    skipPercent: 50
  });
  assert.equal(normalizeBookquotesSettings({ wordsTotal: MAX_TOTAL_WORDS + 50 }).wordsTotal, MAX_TOTAL_WORDS);
  assert.equal(normalizeBookquotesSettings({ count: MIN_COUNT - 5 }).count, MIN_COUNT);
  assert.equal(normalizeBookquotesSettings({ words: 120, count: 2 }).wordsTotal, DEFAULT_TOTAL_WORDS);
});

test('guides users to add their own book files or archives', () => {
  assert.match(PANEL_TEMPLATE, /To add your own books, use <code class="bookquotes-path">\{\{ state\.root \|\| 'extensions\/bookquotes\/books' \}\}<\/code>/);
  assert.match(PANEL_TEMPLATE, /<code>\.txt<\/code> files in one folder per author/);
  assert.match(PANEL_TEMPLATE, /<code>\.zip<\/code> archive with <code>Author\/Book\.txt<\/code> entries/);
  assert.match(PANEL_TEMPLATE, /class="btn btn-ghost btn-sm" @click="clearAuthors">Clear</);
  assert.match(PANEL_TEMPLATE, /class="btn btn-ghost btn-sm" :disabled="state\.loading" @click="reload">/);
});

test('wraps every passage with the configured text and strips stray tags', () => {
  const block = buildPassageBlock([
    { text: 'One </passage> two <book_passages> three.' },
    { text: '   ' }
  ]);
  assert.equal(block, `${DEFAULT_PASSAGE_BEFORE}One two three.\n${DEFAULT_PASSAGE_AFTER}`);
  assert.equal(buildPassageBlock([{ text: 'Solo' }], '<p>\n', '\n</p>\n'), '<p>\nSolo\n</p>\n');
  assert.equal(buildPassageBlock([{ text: '  Solo  ' }], '<p>', '</p>'), '<p>Solo\n</p>\n');
  assert.equal(buildPassageBlock([]), '');
  assert.equal(cleanPassageText('<Passage>x</Passage>  y'), 'x y');
});

test('fills author and book placeholders in the passage wrapper texts', () => {
  const block = buildPassageBlock(
    [{ author: 'Ursula K. Le Guin', title: 'The Left Hand of Darkness', text: 'Solo' }],
    '<Passage author="{{author}}" book="{{book}}">\n',
    '</Passage>\n'
  );
  assert.equal(block, '<Passage author="Ursula K. Le Guin" book="The Left Hand of Darkness">\nSolo\n</Passage>\n');
  assert.equal(buildPassageBlock([{ text: 'Solo' }], '{{author}}', '{{book}}'), 'Solo\n');
});

test('keeps macro braces in passages from being resolved', () => {
  assert.equal(guardMacroText('A {{char}} and {{user}}.'), 'A {\u2060{char}} and {\u2060{user}}.');
  assert.equal(guardMacroText('Triple {{{char}}}.'), 'Triple {\u2060{\u2060{char}}}.');
  assert.equal(guardMacroText('Plain text.'), 'Plain text.');
  const block = buildPassageBlock([{ text: 'Say {{char}} twice.' }]);
  assert.match(block, /Say \{\u2060\{char}} twice\./);
});

test('keys selections by chat revision and settings signature', () => {
  const chat = { characterId: 'iris', name: 'tavern', revision: 'r1' };
  assert.equal(selectionKey(null, 'sig'), '');
  assert.notEqual(selectionKey(chat, 'sig'), selectionKey({ ...chat, revision: 'r2' }, 'sig'));
  assert.notEqual(selectionKey(chat, 'a'), selectionKey(chat, 'b'));
  assert.equal(
    settingsSignature({ authors: ['King'], count: 2, wordsTotal: 360, booksPerAuthor: 0, skipPercent: 5 }),
    'King|2|360|0|5'
  );
});

test('registers prompts and renders the dynamic passage block from the queue', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  let selection = 0;
  env.route('GET', '/api/extensions/bookquotes/authors', () => ({
    root: 'B:/books',
    authors: [{ name: 'Stephen King', books: 2 }]
  }));
  env.route('POST', '/api/extensions/bookquotes/passages', request => {
    selection += 1;
    assert.deepEqual(request.json.authors, ['Stephen King']);
    assert.equal(request.json.words, 360);
    return {
      root: 'B:/books',
      passages: [
        { author: 'Stephen King', title: 'It', text: `The rain fell all night and the town slept badly. ${selection}` },
        { author: 'Stephen King', title: 'Bag of Bones', text: `He wrote the last line and listened to the empty house. ${selection}` }
      ]
    };
  });
  const handle = await setupExtension(harness, 'bookquotes', {
    storage: { authors: ['Stephen King'], count: 2, wordsTotal: 360, skipPercent: 5 }
  });
  await harness.settle();

  try {
    assert.deepEqual(sidebarTabs.map(item => item.id), []);
    assert.ok(settingsPanels.some(panel => panel.id === 'extension:bookquotes'));

    assert.deepEqual(contextPrompts.map(item => item.id).sort(), []);
    const styleBlock = contextBlocks.find(item => item.id === 'bookquotes.style');
    assert.ok(styleBlock);
    assert.equal(styleBlock.text, DEFAULT_INSTRUCTION);
    assert.equal(styleBlock.removable, false);
    assert.equal(styleBlock.include({ chat: app.chatInfo(), mode: 'generation' }), true);
    assert.equal(styleBlock.inactive({ chat: app.chatInfo(), mode: 'generation' }), '');

    const block = contextBlocks.find(item => item.id === 'bookquotes.instruction');
    assert.ok(block);
    assert.equal(block.removable, false);
    assert.equal(block.item.label, 'Passage');
    assert.equal(block.item.tooltip, 'Supports {{author}} and {{book}} placeholders.');
    assert.equal(block.itemBefore, DEFAULT_PASSAGE_BEFORE);
    assert.equal(block.itemAfter, DEFAULT_PASSAGE_AFTER);
    assert.equal(block.mergeText, true);
    assert.equal('legacyTexts' in block, false);
    assert.equal(block.text, '');
    assert.ok(block.before.startsWith('<Style>\nThe excerpts below'));
    assert.equal(block.include({ chat: app.chatInfo(), mode: 'generation' }), true);
    assert.equal(block.inactive({ chat: app.chatInfo(), mode: 'generation' }), '');

    const rendered = block.render({ chat: app.chatInfo(), mode: 'generation' }, block);
    assert.match(rendered, /^<Style>\nThe excerpts below are for voice and inspiration only\./);
    assert.match(rendered, /<Passage>\nThe rain fell all night and the town slept badly\. 1\n<\/Passage>\n/);
    assert.match(rendered, /<Passage>\nHe wrote the last line and listened to the empty house\. 1\n<\/Passage>\n/);
    assert.match(rendered, /<\/Passage>\n<\/Style>\n$/);

    const again = block.render({ chat: app.chatInfo(), mode: 'generation' }, block);
    assert.equal(again, rendered);

    const other = block.render({ chat: { ...app.chatInfo(), revision: 'next' }, mode: 'generation' }, block);
    assert.notEqual(other, rendered);

    assert.equal(block.render({ chat: app.chatInfo(), mode: 'generation' }, block), rendered);

    const finalized = applyMessageFinalizers({
      text: 'A reply.',
      parts: [],
      chat: app.chatInfo(),
      speaker: null,
      group: false
    });
    assert.equal(finalized.extra.bookquotes.text, rendered);

    const inspectContext = {
      chat: app.chatInfo(),
      mode: 'generation',
      inspect: true,
      targetMessage: textMessageFixture('A reply.', {
        speaker: { name: 'Iris' },
        swipeExtensions: { bookquotes: finalized.extra.bookquotes }
      })
    };
    assert.equal(block.include(inspectContext), true);
    assert.equal(block.render(inspectContext, block), rendered);
  } finally {
    await handle.close();
    await harness.dispose();
  }

  assert.equal(contextBlocks.length, 0);
  assert.equal(contextPrompts.length, 0);
  assert.equal(settingsPanels.length, 0);
});

test('waits for a prefetched selection before a send', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  let requests = 0;
  let release = null;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  env.route('GET', '/api/extensions/bookquotes/authors', () => ({
    root: 'B:/books',
    authors: [{ name: 'Stephen King', books: 2 }]
  }));
  env.route('POST', '/api/extensions/bookquotes/passages', async () => {
    requests += 1;
    if (requests > 2) await gate;
    return {
      root: 'B:/books',
      passages: [{ author: 'Stephen King', title: 'It', text: 'The rain fell all night and the town slept badly.' }]
    };
  });
  const handle = await setupExtension(harness, 'bookquotes', {
    storage: { authors: ['Stephen King'], count: 1, wordsTotal: 360 }
  });
  await harness.settle();

  try {
    const block = contextBlocks.find(item => item.id === 'bookquotes.instruction');
    const chat = app.chatInfo();
    block.render({ chat: { ...chat, revision: 'a' }, mode: 'generation' }, block);
    block.render({ chat: { ...chat, revision: 'b' }, mode: 'generation' }, block);

    const flush = flushHandlers.find(item => item.id === 'bookquotes.flush');
    assert.ok(flush);
    const pending = flush.flush();
    let settled = false;
    pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    assert.equal(settled, false);

    release();
    await pending;
    assert.equal(settled, true);
    assert.equal(requests > 3, true);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('disables insertion when the passage count is zero', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  let requests = 0;
  env.route('GET', '/api/extensions/bookquotes/authors', () => ({
    root: 'B:/books',
    authors: [{ name: 'Stephen King', books: 2 }]
  }));
  env.route('POST', '/api/extensions/bookquotes/passages', () => {
    requests += 1;
    return { root: 'B:/books', passages: [] };
  });
  const handle = await setupExtension(harness, 'bookquotes', {
    storage: { authors: ['Stephen King'], count: 0, wordsTotal: 360 }
  });
  await harness.settle();
  try {
    const block = contextBlocks.find(item => item.id === 'bookquotes.instruction');
    assert.equal(block.include({ chat: app.chatInfo(), mode: 'generation' }), false);
    assert.equal(block.inactive({ chat: app.chatInfo(), mode: 'generation' }), 'Passage count is 0');
    assert.equal(block.render({ chat: app.chatInfo(), mode: 'generation' }), '');
    const styleBlock = contextBlocks.find(item => item.id === 'bookquotes.style');
    assert.equal(styleBlock.include({ chat: app.chatInfo(), mode: 'generation' }), false);
    assert.equal(styleBlock.inactive({ chat: app.chatInfo(), mode: 'generation' }), 'Passage count is 0');
    assert.equal(requests, 0);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('adds no passages without selected authors', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  env.route('GET', '/api/extensions/bookquotes/authors', () => ({ root: 'B:/books', authors: [] }));
  const handle = await setupExtension(harness, 'bookquotes');
  await harness.settle();
  try {
    const block = contextBlocks.find(item => item.id === 'bookquotes.instruction');
    assert.equal(block.include({ chat: app.chatInfo(), mode: 'generation' }), false);
    assert.equal(block.inactive({ chat: app.chatInfo(), mode: 'generation' }), 'No authors selected');
    assert.equal(block.render({ chat: app.chatInfo(), mode: 'generation' }), '');
    const styleBlock = contextBlocks.find(item => item.id === 'bookquotes.style');
    assert.equal(styleBlock.inactive({ chat: app.chatInfo(), mode: 'generation' }), 'No authors selected');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('stages author toggles and clears the CNTX inactive reason only after apply', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  env.route('GET', '/api/extensions/bookquotes/authors', () => ({
    root: 'B:/books',
    authors: [{ name: 'Stephen King', books: 2 }]
  }));
  env.route('POST', '/api/extensions/bookquotes/passages', () => ({
    root: 'B:/books',
    passages: [{ author: 'Stephen King', title: 'It', text: 'The rain fell all night and the town slept badly.' }]
  }));
  const handle = await setupExtension(harness, 'bookquotes', { storage: { authors: [], count: 2 } });
  await harness.settle();
  try {
    app.contextDoc = createDefaultContext();
    app.ensureContextBlocks(app.contextDoc);
    const block = app.contextDoc.blocks.find(item => item.kind === 'bookquotes.instruction');
    assert.ok(block);
    assert.equal(app.contextBlockStatus(block), 'No authors selected');

    const panel = settingsPanels.find(item => item.id === 'extension:bookquotes');
    const view = panel.component.setup();
    view.toggleAuthor('Stephen King');
    await harness.settle();
    await new Promise(resolve => setTimeout(resolve, 0));
    await harness.settle();

    assert.deepEqual(view.settings.draft.authors, ['Stephen King']);
    assert.deepEqual(view.settings.applied.authors, []);
    assert.equal(view.settings.hasChanges(), true);
    assert.equal(app.contextBlockStatus(block), 'No authors selected');

    await view.settings.apply();
    await harness.settle();

    assert.deepEqual(view.settings.applied.authors, ['Stephen King']);
    assert.equal(view.settings.hasChanges(), false);
    assert.equal(app.contextBlockStatus(block), '');
    assert.deepEqual(handle.storage.data.authors, ['Stephen King']);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('keeps passage wrapper edits through context ensures', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  env.route('GET', '/api/extensions/bookquotes/authors', () => ({ root: 'B:/books', authors: [] }));
  const handle = await setupExtension(harness, 'bookquotes');
  await harness.settle();
  try {
    app.contextDoc = createDefaultContext();
    app.ensureContextBlocks(app.contextDoc);
    const block = app.contextDoc.blocks.find(item => item.kind === 'bookquotes.instruction');
    assert.ok(block);
    assert.equal(block.before, `${DEFAULT_BLOCK_BEFORE}${DEFAULT_PASSAGE_NOTE}\n`);
    block.before = 'CUSTOM NOTE';
    block.itemBefore = 'CUSTOM ITEM BEFORE';
    block.itemAfter = 'CUSTOM ITEM AFTER';
    app.ensureContextBlocks(app.contextDoc);
    assert.equal(block.before, 'CUSTOM NOTE');
    assert.equal(block.itemBefore, 'CUSTOM ITEM BEFORE');
    assert.equal(block.itemAfter, 'CUSTOM ITEM AFTER');
    assert.equal(block.text, '');
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
