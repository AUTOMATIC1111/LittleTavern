import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment, streamResponse } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { on } from '../../../public/extension-core/events.js';
import { settingsPanels } from '../../../public/extension-core/registry.js';
import { streamGenerate } from '../../../public/http.js';
import {
  diffHunks,
  evaluateRequest,
  matchedChars,
  insertEntry,
  normalizeSettings,
  requestToLines,
  totalChars
} from '../logic.js';

const settings = normalizeSettings({
  maxRequests: 4,
  minChars: 10,
  breakPercent: 25,
  similarityPercent: 50,
  ttlMinutes: 10
});

test('defaults the minimum context size to 20000 characters', () => {
  assert.equal(normalizeSettings({}).minChars, 20000);
});

test('builds request lines with tools first, role headers, and image placeholders', () => {
  const lines = requestToLines([
    { role: 'system', content: 'Rule one\nRule two' },
    { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } }] },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', content: 'result text', tool_call_id: 'call-1' }
  ], [{ type: 'function', function: { name: 'read' } }]);

  assert.equal(lines[0], '[tools]');
  assert.ok(lines.some(line => /"name": "read"/.test(line)));
  assert.ok(lines.includes('[system]'));
  assert.ok(lines.includes('Rule one'));
  assert.ok(lines.includes('Rule two'));
  assert.ok(lines.includes('[user]'));
  assert.ok(lines.includes('Look'));
  assert.ok(lines.some(line => line.startsWith('[image ')));
  assert.ok(lines.includes('[tool call]'));
  assert.ok(lines.some(line => line.includes('"id": "call-1"')));
  assert.ok(lines.includes('[tool call id]'));
  assert.ok(lines.includes('[tool]'));
  assert.ok(lines.includes('call-1'));
  assert.ok(lines.includes('result text'));
});

test('pretty-prints tools so unchanged lines still match', () => {
  const before = requestToLines([], [{ type: 'function', function: { name: 'read', description: 'Read a file.' } }]);
  const after = requestToLines([], [{ type: 'function', function: { name: 'read', description: 'Read a document.' } }]);
  assert.ok(before.length > 3);
  assert.ok(matchedChars(before, after) > 0);
});

test('extends a request without reporting a break', () => {
  const entries = [];
  const base = ['[system]', 'alpha', 'beta'];
  const first = evaluateRequest(entries, base, settings, 1000);
  assert.equal(first.decision, 'add');
  assert.equal(entries.length, 1);

  const extended = ['[system]', 'alpha', 'beta', 'gamma'];
  const second = evaluateRequest(entries, extended, settings, 2000);
  assert.equal(second.decision, 'replace');
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].lines, extended);
  assert.equal(entries[0].lastSeen, 2000);
});

test('reports an early change that invalidates most of the prefix', () => {
  const entries = [];
  const oldLines = ['[system]', 'S'.repeat(100), '[user]', 'U'.repeat(100)];
  const newLines = ['[system]', 'T'.repeat(100), '[user]', 'U'.repeat(100)];
  evaluateRequest(entries, oldLines, settings, 1000);

  const result = evaluateRequest(entries, newLines, settings, 2000);
  assert.equal(result.decision, 'alert');
  assert.equal(result.prefix.index, 1);
  assert.ok(result.breakValue >= 0.25);
  assert.ok(result.similarity >= 0.5);
  assert.equal(entries.length, 2);
});

test('ignores unrelated requests and requests below the size gate', () => {
  const entries = [];
  evaluateRequest(entries, ['[system]', 'alpha beta gamma'], settings, 1000);

  const unrelated = evaluateRequest(entries, ['[user]', 'completely different words here'], settings, 2000);
  assert.equal(unrelated.decision, 'add');
  assert.equal(entries.length, 2);

  const small = evaluateRequest(entries, ['tiny'], settings, 3000);
  assert.equal(small.decision, 'skip');
  assert.equal(entries.length, 2);
});

test('prunes expired entries before comparing', () => {
  const entries = [{ lines: ['[system]', 'S'.repeat(100)], chars: totalChars(['[system]', 'S'.repeat(100)]), lastSeen: 0 }];
  const result = evaluateRequest(entries, ['[system]', 'S'.repeat(100)], settings, 11 * 60 * 1000);
  assert.equal(result.decision, 'add');
  assert.equal(entries.length, 1);
  assert.notEqual(entries[0].lastSeen, 0);
});

test('evicts the least recently seen entry when full', () => {
  const entries = [
    { lines: ['a'], chars: 2, lastSeen: 1 },
    { lines: ['b'], chars: 2, lastSeen: 3 }
  ];
  insertEntry(entries, { lines: ['c'], chars: 2, lastSeen: 4 }, 2);
  assert.deepEqual(entries.map(entry => entry.lines[0]), ['b', 'c']);
});

test('trims excess entries when the request limit is lowered', () => {
  const entries = [
    { lines: ['one'], chars: 4, lastSeen: 1 },
    { lines: ['two'], chars: 4, lastSeen: 2 },
    { lines: ['three'], chars: 4, lastSeen: 3 },
    { lines: ['four'], chars: 4, lastSeen: 4 }
  ];
  insertEntry(entries, { lines: ['five'], chars: 5, lastSeen: 5 }, 2);
  assert.deepEqual(entries.map(entry => entry.lines[0]), ['four', 'five']);
});

test('shows every changed region and marks the first as the cache break', () => {
  const oldLines = ['head', 'first old', 'same one', 'same two', 'same three', 'second old', 'tail'];
  const newLines = ['head', 'first new', 'same one', 'same two', 'same three', 'second new', 'tail'];
  const hunks = diffHunks(oldLines, newLines, 1);
  assert.equal(hunks.length, 2);
  assert.equal(hunks[0].break, true);
  assert.equal(hunks[1].break, false);
  assert.deepEqual(hunks[0].rows.map(row => row.type), ['same', 'del', 'add', 'same']);
  assert.deepEqual(hunks[1].rows.map(row => row.type), ['same', 'del', 'add', 'same']);
  assert.equal(hunks[0].rows[1].break, true);
  assert.equal(hunks[0].rows[2].break, true);
});

test('emits requestPrepared before sending the generation request', async () => {
  const env = createBrowserEnvironment();
  const seen = [];
  const dispose = on('requestPrepared', payload => seen.push(payload));
  env.route('POST', '/api/generate', () => streamResponse([
    { type: 'start', provider: 'demo', model: 'demo-model' },
    { type: 'done' }
  ]));

  try {
    await streamGenerate(
      [{ role: 'user', content: 'Hello' }],
      null,
      () => {},
      { tools: [{ type: 'function', function: { name: 'read' } }], llmRequestType: 'chat' }
    );
    assert.equal(seen.length, 1);
    assert.equal(seen[0].messages[0].content, 'Hello');
    assert.equal(seen[0].tools[0].function.name, 'read');
    assert.equal(env.requests.length, 1);
  } finally {
    dispose();
    env.restore();
  }
});

test('alerts on a cache break and opens the diff tab from the toast action', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'cache-alert', {
    name: 'Cache alert',
    storage: {
      enabled: true,
      maxRequests: 5,
      minChars: 50,
      breakPercent: 25,
      similarityPercent: 30,
      ttlMinutes: 10
    }
  });

  const panel = settingsPanels.find(item => item.id === 'extension:cache-alert');
  assert.ok(panel.keywords.includes('cache loss'));

  const shared = [
    { role: 'user', content: 'U'.repeat(200) },
    { role: 'assistant', content: 'A'.repeat(200) }
  ];
  const first = [{ role: 'system', content: 'S'.repeat(200) }, ...shared];
  const second = [{ role: 'system', content: 'T'.repeat(200) }, ...shared];

  try {
    handle.api.events.emit('requestPrepared', { messages: first });
    assert.equal(harness.app.activeToasts.length, 0);

    handle.api.events.emit('requestPrepared', { messages: second });
    assert.equal(harness.app.activeToasts.length, 1);
    const toast = harness.app.activeToasts[0];
    assert.equal(toast.action.label, 'View diff');
    assert.ok(toast.timer);
    assert.equal(harness.app.toastHistory[0].action.label, 'View diff');

    await harness.app.runToastAction(harness.app.toastHistory[0]);
    assert.equal(toast.leaving, true);
    assert.equal(harness.app.temporaryTab.label, 'Cache break');
    assert.equal(harness.app.temporaryTab.icon, 'icon-cache-break');
    assert.ok(harness.app.temporaryTab.props.comparison.breakPercent >= 25);
    assert.equal(harness.app.temporaryTab.props.comparison.breakIndex, 1);
    assert.ok(harness.app.temporaryTab.props.comparison.hunks.length > 0);
    assert.equal('previousLines' in harness.app.temporaryTab.props.comparison, false);
    assert.equal('currentLines' in harness.app.temporaryTab.props.comparison, false);

    await harness.app.runToastAction(toast);
    assert.equal(harness.app.temporaryTab.label, 'Cache break');

    handle.api.events.emit('requestPrepared', { messages: second });
    assert.equal(harness.app.activeToasts.length, 1);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});
