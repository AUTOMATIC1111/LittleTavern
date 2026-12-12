import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppHarness } from './support/app-harness.js';

function prepareGreeting(app, greeting) {
  app.selectedCharacter = { id: 'iris', name: 'Iris', hasAvatar: false, avatarUrl: null };
  app.characterEditForm = { ...app.characterEditForm, name: 'Iris', first_mes: greeting, alternate_greetings: [] };
  app.characterGreetingIndex = 0;
  app.personas = [{ id: 'p1', name: 'Master', hasAvatar: true, avatarUrl: '/master.png' }];
  app.uiSettings = { ...app.uiSettings, personaId: 'p1' };
}

test('renders macro speaker turns in the character greeting preview', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = harness.app;
    const greeting = '<speaker>{{char}}</speaker> Hello.\n\n<speaker>{{user}}</speaker> Hi.\n\n<speaker>{{char}}</speaker> Again.';
    prepareGreeting(app, greeting);
    app.selectedChat = { name: 'Chat' };
    assert.equal(app.chatInfo().userAvatarUrl, '/master.png');

    const segments = app.greetingPreviewSegments;
    assert.deepEqual(segments.map(segment => segment.name), ['Iris', 'Master', 'Iris']);
    assert.deepEqual(segments.map(segment => segment.user), [false, true, false]);
    assert.equal(segments[1].avatarUrl, '/master.png');
    assert.equal(segments[0].avatarUrl, null);
    assert.doesNotMatch(segments[0].html, /speaker|\{\{/);
    assert.match(segments[1].html, /Hi\./);
    assert.equal(segments[1].rawText.trim(), 'Hi.');
    assert.equal(segments[1].rawStart, greeting.indexOf(' Hi.'));
    assert.doesNotMatch(app.greetingSnippet(greeting), /speaker|\{\{/);
  } finally {
    await harness.dispose();
  }
});

test('renders an empty greeting preview with the character speaker', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = harness.app;
    prepareGreeting(app, '');
    const segments = app.greetingPreviewSegments;
    assert.equal(segments.length, 1);
    assert.equal(segments[0].name, 'Iris');
    assert.equal(segments[0].html, '');
  } finally {
    await harness.dispose();
  }
});

test('keeps a literal non-character speaker in the greeting preview', async () => {
  const harness = createAppHarness({ mount: false });
  try {
    const app = harness.app;
    prepareGreeting(app, '<speaker>Bob</speaker> Hi.');
    const segments = app.greetingPreviewSegments;
    assert.equal(segments.length, 1);
    assert.equal(segments[0].name, 'Bob');
    assert.equal(segments[0].user, false);
    assert.equal(segments[0].avatarUrl, null);
  } finally {
    await harness.dispose();
  }
});
