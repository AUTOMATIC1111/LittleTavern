import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppHarness } from './support/app-harness.js';

test('temporary tab survives switching to another tab', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  try {
    app.extensionOpenTemporaryTab({ label: 'Inspect', icon: 'icon-context', component: {} });
    assert.equal(app.activeTab, 'temporary');

    await app.selectTab('settings');
    assert.equal(app.activeTab, 'settings');
    assert.equal(app.temporaryTab.label, 'Inspect');

    await app.selectTab('temporary');
    assert.equal(app.activeTab, 'temporary');

    app.closeTemporaryTab();
    assert.equal(app.temporaryTab, null);
    assert.equal(app.activeTab, 'settings');
  } finally {
    await harness.dispose();
  }
});

test('closing an inactive temporary tab keeps the current tab', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  try {
    app.extensionOpenTemporaryTab({ label: 'Inspect', component: {} });
    await app.selectTab('chat');
    assert.equal(app.activeTab, 'chat');

    app.closeTemporaryTab();
    assert.equal(app.temporaryTab, null);
    assert.equal(app.activeTab, 'chat');
  } finally {
    await harness.dispose();
  }
});

test('a new temporary tab replaces the previous one', async () => {
  const harness = createAppHarness({ mount: false });
  const app = harness.app;
  try {
    app.extensionOpenTemporaryTab({ label: 'First', component: {} });
    app.extensionOpenTemporaryTab({ label: 'Second', component: {} });
    assert.equal(app.temporaryTab.label, 'Second');
    assert.equal(app.activeTab, 'temporary');
  } finally {
    await harness.dispose();
  }
});
