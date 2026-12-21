import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from 'vue';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { prepareChat } from '../../../tests/support/chat-fixture.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { anchorItems, settingsPanels } from '../../../public/extension-core/registry.js';
import { messageFixture, textSegment, userMessageFixture,
  textMessageFixture
} from '../../../tests/support/message-fixtures.js';
import {
  categoryShares,
  collectMessageUsage,
  currentUsage,
  formatCost,
  formatTokens,
  gaugeState,
  normalizeSettings
} from '../client.js';

test('normalizes settings and reads provider usage shapes', () => {
  assert.deepEqual(normalizeSettings(null), { contextWindow: 0, warnPercent: 70, dangerPercent: 90 });
  assert.deepEqual(
    normalizeSettings({ contextWindow: -5, warnPercent: 0, dangerPercent: 500 }),
    { contextWindow: 0, warnPercent: 1, dangerPercent: 100 }
  );

  assert.deepEqual(currentUsage(null), {
    prompt: null,
    completion: null,
    reasoning: null,
    cacheRead: null,
    cacheWrite: null,
    cost: null
  });

  assert.deepEqual(
    currentUsage({ usage: { prompt_tokens: 10, completion_tokens: 4, completion_tokens_details: { reasoning_tokens: 2 } } }),
    { prompt: 10, completion: 4, reasoning: 2, cacheRead: null, cacheWrite: null, cost: null }
  );

  assert.equal(currentUsage({ timings: { prompt_n: 7, predicted_n: 3, cache_n: 5 } }).prompt, 7);
  assert.equal(currentUsage({ usageTotal: { prompt_tokens: 9 } }).prompt, 9);
  assert.equal(currentUsage({ startUsage: { prompt_tokens: 21 } }).prompt, 21);
});

test('totals recorded usage and ignores messages without it', () => {
  const chat = { userName: 'Reader', characterName: 'Iris' };
  const messages = [
    messageFixture({
      swipes: [{
        speaker: { name: 'Iris' },
        rounds: [{ segments: [textSegment('One.')] }],
        generation: { usage: { prompt_tokens: 1200, completion_tokens: 80, cost: 0.001 } }
      }]
    }),
    userMessageFixture('Two.', { name: 'Reader' }),
    messageFixture({
      swipes: [
        { speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Three.')] }], generation: {
          usage: {
            prompt_tokens: 40000,
            completion_tokens: 612,
            prompt_tokens_details: { cached_tokens: 21000 },
            cost: 0.02
          },
          usageTotal: {
            prompt_tokens: 45000,
            completion_tokens: 700,
            prompt_tokens_details: { cached_tokens: 22000 },
            cost: 0.05
          }
        } },
        { speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Alt.')] }] },
        { speaker: { name: 'Iris' }, rounds: [{ segments: [textSegment('Alt 2.')] }] }
      ]
    })
  ];

  const result = collectMessageUsage(messages, chat);
  assert.equal(result.totals.replies, 2);
  assert.equal(result.totals.prompt, 46200);
  assert.equal(result.totals.completion, 780);
  assert.equal(result.totals.cacheRead, 22000);
  assert.equal(result.totals.costed, 2);
  assert.ok(Math.abs(result.totals.cost - 0.051) < 1e-12);
  assert.equal(result.totals.swipes, 2);
  assert.deepEqual(result.rows.map(row => row.index), [0, 2]);
  assert.equal(result.rows[0].cost, 0.001);
  assert.equal(result.rows[1].cost, 0.05);
  assert.equal(result.last.prompt, 40000);
  assert.equal(result.last.cacheRead, 21000);
  assert.equal(result.last.cost, 0.05);
});

test('sums generation usage across a continuation parent chain', () => {
  const message = messageFixture({
    activeSwipeId: 'sw_cont',
    swipes: [
      {
        id: 'sw_parent',
        speaker: { name: 'Iris' },
        rounds: [{ segments: [textSegment('Hello.', { id: 'seg_parent' })] }],
        generation: { usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0.01 } }
      },
      {
        id: 'sw_cont',
        speaker: { name: 'Iris' },
        parent: { swipeId: 'sw_parent', cut: { round: 0, segment: 1 } },
        rounds: [{
          segments: [
            textSegment('Hello.', { id: 'seg_parent_copy' }),
            textSegment(' More.', { id: 'seg_cont' })
          ]
        }],
        generation: { usage: { prompt_tokens: 150, completion_tokens: 5, cost: 0.02 } }
      }
    ]
  });
  const result = collectMessageUsage([message], { userName: 'Reader', characterName: 'Iris' });
  assert.equal(result.totals.replies, 1);
  assert.equal(result.totals.prompt, 250);
  assert.equal(result.totals.completion, 15);
  assert.ok(Math.abs(result.totals.cost - 0.03) < 1e-12);
  assert.equal(result.rows[0].prompt, 150);
  assert.equal(result.rows[0].completion, 5);
});

test('groups prompt segments by category and formats token counts', () => {
  const shares = categoryShares([
    { category: 'card', text: 'A radio operator.' },
    { category: 'character', text: 'The lanterns were already lit.' },
    { category: 'user', text: 'Then we are late.' }
  ], [{ type: 'function', function: { name: 'lookup', parameters: {} } }]);

  assert.equal(shares.items.length, 4);
  assert.equal(shares.items[0].id, 'tools');
  assert.equal(Math.round(shares.items.reduce((sum, item) => sum + item.percent, 0)), 100);

  assert.equal(formatTokens(999), '999');
  assert.equal(formatTokens(1200), '1.2k');
  assert.equal(formatTokens(45000), '45k');
  assert.equal(formatTokens(1200000), '1.2m');
  assert.equal(formatTokens(null), 'n/a');

  assert.equal(formatCost(0), '$0.00');
  assert.equal(formatCost(0.0123), '$0.012');
  assert.equal(formatCost(0.00042), '$0.0004');
  assert.equal(formatCost(0.00000042), '$0.00000042');
  assert.equal(formatCost(1.5), '$1.50');
  assert.equal(formatCost(null), 'n/a');
});

test('colors the gauge by the configured thresholds', () => {
  assert.equal(gaugeState(30000, 60000, { warnPercent: 70, dangerPercent: 90 }).tone, '');
  assert.equal(gaugeState(45000, 60000, { warnPercent: 70, dangerPercent: 90 }).tone, 'is-warning');
  assert.equal(gaugeState(57000, 60000, { warnPercent: 70, dangerPercent: 90 }).tone, 'is-danger');
  const unknown = gaugeState(45000, null, { warnPercent: 70, dangerPercent: 90 });
  assert.equal(unknown.percent, null);
  assert.equal(unknown.tone, '');
});

test('registers a chat header gauge and opens the stats tab with the chat report', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  const app = prepareChat(harness);
  app.messages = [
    textMessageFixture('One.', { speaker: { name: 'Iris' }, generation: { usage: { prompt_tokens: 1200, completion_tokens: 80 } } }),
    textMessageFixture('Two.', { name: 'Reader', role: 'user' }),
    textMessageFixture('Three.', { speaker: { name: 'Iris' }, generation: { usage: {
          prompt_tokens: 45000,
          completion_tokens: 612,
          prompt_tokens_details: { cached_tokens: 21000 },
          cost: 0.02
        } } })
  ];
  const handle = await setupExtension(harness, 'chat-stats', {
    storage: { contextWindow: 60000, warnPercent: 60, dangerPercent: 90 }
  });

  try {
    const anchor = anchorItems.find(item => item.id === 'chat-stats.gauge');
    assert.ok(anchor);
    assert.equal(anchor.anchor, 'chat.header.actions');
    assert.equal(anchor.when(), true);
    assert.equal(settingsPanels[0].category, 'context');

    handle.api.events.emit('chatOpened', { chat: app.chatInfo(), messages: app.messages });
    await harness.settle();

    const gauge = anchor.component.computed.gauge.call({});
    assert.equal(gauge.tokens, 45000);
    assert.equal(gauge.window, 60000);
    assert.equal(gauge.tone, 'is-warning');
    assert.ok(Math.abs(gauge.percent - 75) < 0.01);

    await anchor.component.methods.open.call({});
    await harness.settle();

    assert.equal(app.temporaryTab.label, 'Chat stats');
    assert.equal(app.temporaryTab.icon, 'icon-chat-stats');
    const report = app.temporaryTab.props.report;
    assert.equal(report.usage.totals.prompt, 46200);
    assert.equal(report.usage.totals.completion, 692);
    assert.equal(report.usage.totals.cost, 0.02);
    assert.equal(report.usage.totals.costed, 1);
    assert.equal(report.usage.last.prompt, 45000);
    assert.equal(report.usage.last.cost, 0.02);
    assert.equal(report.window.value, 60000);
    assert.equal(report.window.source, 'override');
    assert.equal(report.messageCount, 3);
    assert.deepEqual(report.usage.rows.map(row => row.index), [0, 2]);
    assert.equal(report.usage.rows[1].cost, 0.02);

    assert.doesNotThrow(() => compile(anchor.component.template));
    assert.doesNotThrow(() => compile(app.temporaryTab.component.template));
  } finally {
    await handle.close();
  }

  assert.equal(anchorItems.length, 0);
  assert.equal(settingsPanels.length, 0);
  await harness.dispose();
});
