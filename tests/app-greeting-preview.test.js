import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppHarness } from './support/app-harness.js';
import { registerTool } from '../public/extension-core/tools.js';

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

test('renders visible inline macros in greeting previews and hides hidden tools', async () => {
  const harness = createAppHarness({ mount: false });
  const stampComponent = {
    props: ['part', 'preview'],
    template: '<div class="stamp-preview">{{ part.display }}</div>'
  };
  let executed = 0;
  const unregisterStamp = registerTool({
    id: 'stamp',
    name: 'stamp',
    inline: true,
    description: 'Stamp a preview label.',
    component: stampComponent,
    parameters: {
      type: 'object',
      properties: { content: { type: 'string' } },
      required: ['content'],
      additionalProperties: false
    },
    preview(args, part) {
      return {
        display: `Stamp ${args.content}`,
        data: { content: args.content, callId: part.callId }
      };
    },
    execute() {
      executed += 1;
      return '';
    }
  });
  const unregisterHidden = registerTool({
    id: 'hidden-note',
    name: 'hidden-note',
    inline: true,
    hidden: true,
    description: 'Hidden preview tool.',
    parameters: {
      type: 'object',
      properties: { content: { type: 'string' } },
      required: ['content'],
      additionalProperties: false
    },
    preview(args) {
      return { display: args.content };
    },
    execute() {
      return '';
    }
  });
  try {
    const app = harness.app;
    prepareGreeting(app, 'Before <stamp>hello</stamp> <hidden-note>secret</hidden-note>after.');
    const segments = app.greetingPreviewSegments;
    assert.equal(segments.length, 1);
    assert.deepEqual(segments[0].parts.map(part => part.type), ['text', 'tool', 'text']);
    const tool = segments[0].parts[1];
    assert.equal(tool.name, 'stamp');
    assert.equal(tool.inline, true);
    assert.deepEqual(JSON.parse(tool.arguments), { content: 'hello' });
    assert.equal(tool.display, 'Stamp hello');
    assert.deepEqual(tool.data, { content: 'hello', callId: tool.callId });
    assert.ok(app.greetingPreviewToolBody(tool));
    assert.doesNotMatch(segments[0].html, /hidden-note|secret|<stamp/);
    assert.match(segments[0].html, /Before/);
    assert.match(segments[0].html, /after\./);
    assert.equal(executed, 0);
  } finally {
    unregisterHidden();
    unregisterStamp();
    await harness.dispose();
  }
});
