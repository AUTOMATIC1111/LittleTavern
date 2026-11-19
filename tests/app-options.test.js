import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appOptions } from '../public/app-options.js';
import * as characters from '../public/app/characters.js';
import * as chat from '../public/app/chat.js';
import * as context from '../public/app/context.js';
import * as extensions from '../public/app/extensions.js';
import * as generation from '../public/app/generation.js';
import * as images from '../public/app/images.js';
import * as providers from '../public/app/providers.js';
import * as settings from '../public/app/settings.js';

const groups = [
  { name: 'characters', module: characters, computed: true, watch: true },
  { name: 'chat', module: chat, computed: true, watch: false },
  { name: 'context', module: context, computed: true, watch: true },
  { name: 'extensions', module: extensions, computed: true, watch: true },
  { name: 'generation', module: generation, computed: false, watch: false },
  { name: 'images', module: images, computed: true, watch: false },
  { name: 'providers', module: providers, computed: true, watch: true },
  { name: 'settings', module: settings, computed: true, watch: false }
];

test('spreads every grouped method without collisions', () => {
  for (const group of groups) {
    const methods = group.module[`${group.name}Methods`];
    assert.ok(methods, `${group.name} methods are missing`);
    for (const [name, method] of Object.entries(methods)) {
      assert.equal(appOptions.methods[name], method, `${group.name} method was overwritten: ${name}`);
    }
  }
});

test('spreads every grouped computed property without collisions', () => {
  for (const group of groups) {
    const computed = group.module[`${group.name}Computed`];
    if (!group.computed) {
      assert.equal(computed, undefined, `${group.name} unexpectedly exports computed properties`);
      continue;
    }
    assert.ok(computed, `${group.name} computed properties are missing`);
    for (const [name, definition] of Object.entries(computed)) {
      assert.equal(appOptions.computed[name], definition, `${group.name} computed was overwritten: ${name}`);
    }
  }
});

test('spreads every grouped watch handler without collisions', () => {
  for (const group of groups) {
    const watch = group.module[`${group.name}Watch`];
    if (!group.watch) {
      assert.equal(watch, undefined, `${group.name} unexpectedly exports watch handlers`);
      continue;
    }
    assert.ok(watch, `${group.name} watch handlers are missing`);
    for (const [name, definition] of Object.entries(watch)) {
      assert.equal(appOptions.watch[name], definition, `${group.name} watch handler was overwritten: ${name}`);
    }
  }
});

test('reasoning blocks follow the always mode until toggled', () => {
  const state = { openReasoning: [], uiSettings: { reasoningMode: 'streaming' } };
  state.isReasoningOpen = index => appOptions.methods.isReasoningOpen.call(state, index);
  assert.equal(appOptions.methods.isReasoningOpen.call(state, 0), false);
  appOptions.methods.toggleReasoning.call(state, 0);
  assert.equal(appOptions.methods.isReasoningOpen.call(state, 0), true);
  appOptions.methods.toggleReasoning.call(state, 0);
  assert.equal(appOptions.methods.isReasoningOpen.call(state, 0), false);

  state.uiSettings.reasoningMode = 'always';
  state.openReasoning = [];
  assert.equal(appOptions.methods.isReasoningOpen.call(state, 0), true);
  state.uiSettings.reasoningMode = 'hidden';
  state.openReasoning = [];
  assert.equal(appOptions.methods.isReasoningOpen.call(state, 0), false);
});

test('toggling streaming reasoning overrides automatic open and close', () => {
  const state = { draftReasoningOpen: false, draftReasoningOverride: false };
  appOptions.methods.toggleStreamingReasoning.call(state);
  assert.equal(state.draftReasoningOpen, true);
  assert.equal(state.draftReasoningOverride, true);
  appOptions.methods.toggleStreamingReasoning.call(state);
  assert.equal(state.draftReasoningOpen, false);
  assert.equal(state.draftReasoningOverride, true);
});
