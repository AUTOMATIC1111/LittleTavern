import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEnvironment } from './support/browser-environment.js';
import { createAppHarness } from './support/app-harness.js';
import { registerTool } from '../public/extension-core/tools.js';
import { bindApp } from '../public/extension-core/services.js';
import { api } from '../public/api.js';
import { resetExtensionState } from './support/reset.js';

beforeEach(() => {
  resetExtensionState();
});

after(() => {
  resetExtensionState();
});

function registerStatsTools() {
  registerTool({
    id: 'stats_read',
    name: 'stats_read',
    description: 'Read a stat.',
    group: { id: 'stats', name: 'Stats' },
    parameters: { type: 'object', properties: {} },
    execute() {
      return { content: 'ok' };
    }
  });
  registerTool({
    id: 'stats_write',
    name: 'stats_write',
    description: 'Write a stat.',
    group: { id: 'stats', name: 'Stats' },
    parameters: { type: 'object', properties: {} },
    execute() {
      return { content: 'ok' };
    }
  });
  registerTool({
    id: 'roll',
    name: 'roll',
    description: 'Roll dice.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return { content: 'ok' };
    }
  });
}

test('builds identifying classes for tool groups', async () => {
  registerStatsTools();
  registerTool({
    id: 'web_search',
    name: 'web_search',
    description: 'Search the web.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return { content: 'ok' };
    }
  });
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    const stats = app.toolGroups.find(group => group.id === 'group:stats');
    const roll = app.toolGroups.find(group => group.id === 'tool:roll');
    const webSearch = app.toolGroups.find(group => group.id === 'tool:web_search');
    assert.equal(app.toolGroupClass(stats), 'tool-group-stats');
    assert.equal(app.toolGroupClass(roll), 'tool-group-roll');
    assert.equal(app.toolGroupClass(webSearch), 'tool-group-web-search');
    assert.equal(app.toolEntryClass({ id: 'register-stat', name: 'register_stat' }), 'tool-entry-register-stat');
    assert.equal(app.extensionItemClass({ id: 'phonon-voice', name: 'Phonon Voice' }), 'extension-item-phonon-voice');
  } finally {
    await harness.dispose();
  }
});

test('reloads global tool choices and selected character overrides', async () => {
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    const calls = [];
    app.selectedCharacter = { id: 'iris', name: 'Iris' };
    app.toolsLoaded = true;
    app.loadTools = async () => {
      calls.push('tools');
    };
    app.loadToolOverrides = async id => {
      calls.push(`overrides:${id}`);
    };
    bindApp(app);
    await api.tools.reload();
    assert.deepEqual(calls, ['tools', 'overrides:iris']);
  } finally {
    bindApp(null);
    await harness.dispose();
  }
});

test('derives tool group selection from global state and character overrides', async () => {
  registerStatsTools();
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.selectedCharacter = { id: 'iris', name: 'Iris' };
    app.toolsLoaded = true;
    app.toolsDraft = { stats_read: true, stats_write: true, roll: false };
    app.toolOverrides = { 'group:stats': false, 'tool:roll': true };

    const stats = app.toolGroups.find(group => group.id === 'group:stats');
    const roll = app.toolGroups.find(group => group.id === 'tool:roll');
    assert.equal(stats.selection, 3);
    assert.equal(roll.selection, 2);
    assert.equal(app.isToolEnabled({ id: 'stats_read', group: { id: 'stats' } }), false);
    assert.equal(app.isToolEnabled({ id: 'roll' }), true);
  } finally {
    await harness.dispose();
  }
});

test('global tool selection keeps per-tool settings and clears the character override', async () => {
  registerStatsTools();
  const env = createBrowserEnvironment();
  env.route('PUT', '/api/tools', request => request.json);
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.selectedCharacter = { id: 'iris', name: 'Iris' };
    app.toolsLoaded = true;
    app.toolsDraft = { stats_read: true, stats_write: false, roll: false };
    app.toolOverrides = { 'group:stats': false, 'tool:roll': true };

    await app.setToolGroupSelection('group:stats', 1);
    await harness.settle();

    const request = harness.requests('PUT', '/api/tools').at(-1);
    assert.deepEqual(request.json, {
      tools: { stats_write: false, roll: false },
      groups: { stats: { enabled: true, individual: false } },
      characterId: 'iris',
      overrides: { 'tool:roll': true }
    });
    assert.equal(app.toolGroups.find(group => group.id === 'group:stats').selection, 1);
    assert.equal(app.toolGroups.find(group => group.id === 'tool:roll').selection, 2);
  } finally {
    await harness.dispose();
  }
});

test('character selection writes an override and preserves the group default', async () => {
  registerStatsTools();
  const env = createBrowserEnvironment();
  env.route('PUT', '/api/tools', request => request.json);
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.selectedCharacter = { id: 'iris', name: 'Iris' };
    app.toolsLoaded = true;
    app.toolsDraft = { stats_read: true, stats_write: true, roll: false };
    app.toolOverrides = {};

    await app.setToolGroupSelection('group:stats', 2);
    await harness.settle();

    const request = harness.requests('PUT', '/api/tools').at(-1);
    assert.deepEqual(request.json, {
      tools: { roll: false },
      groups: { stats: { enabled: true, individual: false } },
      characterId: 'iris',
      overrides: { 'group:stats': true }
    });
    assert.equal(app.toolGroups.find(group => group.id === 'group:stats').selection, 2);
  } finally {
    await harness.dispose();
  }
});

test('switches multi-tool groups between group and per-tool controls', async () => {
  registerTool({
    id: 'mcp_one',
    name: 'mcp_one',
    description: 'First MCP tool.',
    group: { id: 'mcp', name: 'MCP' },
    parameters: { type: 'object', properties: {} },
    execute() {
      return { content: 'ok' };
    }
  });
  registerTool({
    id: 'mcp_two',
    name: 'mcp_two',
    description: 'Second MCP tool.',
    group: { id: 'mcp', name: 'MCP' },
    parameters: { type: 'object', properties: {} },
    execute() {
      return { content: 'ok' };
    }
  });
  const env = createBrowserEnvironment();
  env.route('PUT', '/api/tools', request => request.json);
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.selectedCharacter = { id: 'iris', name: 'Iris' };
    app.toolsLoaded = true;
    app.toolsDraft = {};
    app.toolGroupsDraft = {};
    app.toolOverrides = {};

    let group = app.toolGroups.find(item => item.id === 'group:mcp');
    assert.equal(group.grouped, true);
    assert.equal(group.individual, false);
    assert.equal(group.selection, 4);

    await app.setToolGroupSelection('group:mcp', 1);
    await harness.settle();
    assert.deepEqual(harness.requests('PUT', '/api/tools').at(-1).json, {
      tools: {},
      groups: { mcp: { enabled: true, individual: false } },
      characterId: 'iris',
      overrides: {}
    });

    await app.setToolGroupIndividual('group:mcp', true);
    await harness.settle();
    group = app.toolGroups.find(item => item.id === 'group:mcp');
    assert.equal(group.individual, true);
    assert.equal(group.selection, 1);
    assert.deepEqual(harness.requests('PUT', '/api/tools').at(-1).json, {
      tools: {},
      groups: { mcp: { enabled: true, individual: true } },
      characterId: 'iris',
      overrides: {}
    });

    const one = app.availableTools.find(tool => tool.id === 'mcp_one');
    const two = app.availableTools.find(tool => tool.id === 'mcp_two');
    assert.equal(app.toolSelection(one), 1);
    assert.equal(app.toolSelection(two), 1);

    await app.setToolSelection('mcp_two', 4);
    await harness.settle();
    assert.equal(app.toolSelection(one), 1);
    assert.equal(app.toolSelection(two), 4);
    assert.equal(app.isToolEnabled(one), true);
    assert.equal(app.isToolEnabled(two), false);
    assert.deepEqual(harness.requests('PUT', '/api/tools').at(-1).json, {
      tools: { mcp_two: false },
      groups: { mcp: { enabled: true, individual: true } },
      characterId: 'iris',
      overrides: {}
    });

    await app.setToolGroupIndividual('group:mcp', false);
    await harness.settle();
    group = app.toolGroups.find(item => item.id === 'group:mcp');
    assert.equal(group.individual, false);
    assert.equal(group.selection, 1);
    assert.equal(app.isToolEnabled(one), true);
    assert.equal(app.isToolEnabled(two), true);
    assert.deepEqual(harness.requests('PUT', '/api/tools').at(-1).json, {
      tools: { mcp_two: false },
      groups: { mcp: { enabled: true, individual: false } },
      characterId: 'iris',
      overrides: {}
    });

    await app.setToolGroupSelection('group:mcp', 4);
    await harness.settle();
    await app.setToolGroupSelection('group:mcp', 1);
    await harness.settle();
    await app.setToolGroupIndividual('group:mcp', true);
    await harness.settle();
    assert.equal(app.toolSelection(one), 1);
    assert.equal(app.toolSelection(two), 4);
    assert.equal(app.isToolEnabled(one), true);
    assert.equal(app.isToolEnabled(two), false);
    assert.deepEqual(harness.requests('PUT', '/api/tools').at(-1).json, {
      tools: { mcp_two: false },
      groups: { mcp: { enabled: true, individual: true } },
      characterId: 'iris',
      overrides: {}
    });
  } finally {
    await harness.dispose();
  }
});

test('applies group character overrides as per-tool defaults and ignores individual settings in group mode', async () => {
  registerStatsTools();
  const env = createBrowserEnvironment();
  env.route('PUT', '/api/tools', request => request.json);
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.selectedCharacter = { id: 'iris', name: 'Iris' };
    app.toolsLoaded = true;
    app.toolsDraft = {};
    app.toolGroupsDraft = { stats: { enabled: true, individual: true } };
    app.toolOverrides = { 'group:stats': false };

    const read = app.availableTools.find(tool => tool.id === 'stats_read');
    const write = app.availableTools.find(tool => tool.id === 'stats_write');
    assert.equal(app.toolSelection(read), 3);
    assert.equal(app.toolSelection(write), 3);
    assert.equal(app.isToolEnabled(read), false);
    assert.equal(app.isToolEnabled(write), false);

    await app.setToolSelection('stats_read', 2);
    await harness.settle();
    assert.equal(app.toolSelection(read), 2);
    assert.equal(app.toolSelection(write), 3);
    assert.equal(app.isToolEnabled(read), true);
    assert.equal(app.isToolEnabled(write), false);
    assert.deepEqual(harness.requests('PUT', '/api/tools').at(-1).json, {
      tools: {},
      groups: { stats: { enabled: true, individual: true } },
      characterId: 'iris',
      overrides: { 'group:stats': false, 'tool:stats_read': true }
    });

    await app.setToolGroupIndividual('group:stats', false);
    await harness.settle();
    assert.equal(app.toolSelection(read), 3);
    assert.equal(app.toolSelection(write), 3);
    assert.equal(app.isToolEnabled(read), false);
    assert.equal(app.isToolEnabled(write), false);

    await app.setToolGroupIndividual('group:stats', true);
    await harness.settle();
    assert.equal(app.toolSelection(read), 2);
    assert.equal(app.toolSelection(write), 3);
    assert.equal(app.isToolEnabled(read), true);
    assert.equal(app.isToolEnabled(write), false);

    await app.setToolSelection('stats_read', 1);
    await harness.settle();
    assert.equal(app.toolSelection(read), 1);
    assert.equal(app.isToolEnabled(read), true);
    assert.deepEqual(harness.requests('PUT', '/api/tools').at(-1).json, {
      tools: { stats_read: true },
      groups: { stats: { enabled: true, individual: true } },
      characterId: 'iris',
      overrides: { 'group:stats': false }
    });
  } finally {
    await harness.dispose();
  }
});

test('does not offer per-tool controls for single-tool groups', async () => {
  registerTool({
    id: 'solo_one',
    name: 'solo_one',
    description: 'Only tool.',
    group: { id: 'solo', name: 'Solo' },
    parameters: { type: 'object', properties: {} },
    execute() {
      return { content: 'ok' };
    }
  });
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.toolsDraft = {};
    app.toolGroupsDraft = { solo: { enabled: true, individual: true } };
    const group = app.toolGroups.find(item => item.id === 'group:solo');
    assert.equal(group.tools.length, 1);
    assert.equal(group.individual, false);
    assert.equal(group.selection, 1);
    await app.setToolGroupIndividual('group:solo', true);
    assert.equal(app.toolGroups.find(item => item.id === 'group:solo').individual, false);
  } finally {
    await harness.dispose();
  }
});

test('builds per-tool definition details and toggles them', async () => {
  registerStatsTools();
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.toolsLoaded = true;
    app.toolsDraft = { stats_read: true, stats_write: false, roll: false };

    const details = app.toolDetails;
    assert.equal(details.stats_read.view.name, 'stats_read');
    assert.equal(details.roll.view.name, 'roll');
    assert.match(details.roll.json, /"name": "roll"/);

    assert.equal(app.toolDetailsOpen['json:roll'], undefined);
    app.toggleToolDetails('roll', 'json');
    assert.equal(app.toolDetailsOpen['json:roll'], true);
    app.toggleToolDetails('roll', 'json');
    assert.equal(app.toolDetailsOpen['json:roll'], false);
  } finally {
    await harness.dispose();
  }
});

test('reports tool support from the active backend through the API', async () => {
  registerStatsTools();
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.backends = [{ id: 'openai-text', kind: 'text' }];
    app.providers = [{ id: 'txt', type: 'openai-text' }];
    app.activeProviderId = 'txt';
    app.toolsLoaded = true;
    app.toolsDraft = { roll: true };
    bindApp(app);

    assert.equal(app.activeProviderSupportsTools, false);
    assert.deepEqual(app.activeProviderToolSupport, {
      supported: false,
      reason: 'Function tools are not implemented for text completion.'
    });
    assert.deepEqual(app.enabledToolDefinitions(), []);
    assert.deepEqual(api.tools.support(), {
      supported: false,
      reason: 'Function tools are not implemented for text completion.'
    });

    app.backends = [{ id: 'generic', kind: 'chat', supportsTools: true }];
    app.providers = [{ id: 'chat', type: 'generic' }];
    app.activeProviderId = 'chat';
    assert.equal(app.activeProviderSupportsTools, true);
    assert.deepEqual(app.activeProviderToolSupport, { supported: true, reason: '' });
    assert.deepEqual(app.enabledToolDefinitions().map(tool => tool.function.name), ['roll']);
    assert.deepEqual(api.tools.support(), { supported: true, reason: '' });

    app.backends = [{
      id: 'generic',
      kind: 'chat',
      supportsTools: false,
      toolsUnsupportedReason: 'This server cannot call tools.'
    }];
    assert.deepEqual(app.activeProviderToolSupport, {
      supported: false,
      reason: 'This server cannot call tools.'
    });
    assert.deepEqual(api.tools.support(), {
      supported: false,
      reason: 'This server cannot call tools.'
    });
  } finally {
    await harness.dispose();
  }
});

function registerInlineAndFunctionTools() {
  registerTool({
    id: 'inline_note',
    name: 'inline_note',
    description: 'Write a note.',
    inline: true,
    parameters: { type: 'object', properties: { text: { type: 'string' } } },
    execute() {
      return { content: 'ok' };
    }
  });
  registerTool({
    id: 'lookup',
    name: 'lookup',
    description: 'Look something up.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return { content: 'ok' };
    }
  });
}

test('evaluates tool include in generation mode for every request mode', async () => {
  resetExtensionState();
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.backends = [{ id: 'generic', kind: 'chat', supportsTools: true }];
    app.providers = [{ id: 'test', type: 'generic' }];
    app.activeProviderId = 'test';
    app.toolsLoaded = true;
    app.toolsDraft = { generation_tool: true };
    registerTool({
      id: 'generation_tool',
      name: 'generation_tool',
      description: 'Only for replies.',
      include: context => context.mode === 'generation',
      parameters: { type: 'object', properties: {} },
      execute() {
        return { content: 'ok' };
      }
    });
    try {
      assert.deepEqual(app.enabledToolDefinitions({ mode: 'impersonate' }).map(tool => tool.function.name), ['generation_tool']);
      assert.deepEqual(app.enabledToolDefinitions({ mode: 'summary' }).map(tool => tool.function.name), ['generation_tool']);
    } finally {
      resetExtensionState();
    }
  } finally {
    await harness.dispose();
  }
});

test('skips fallback tool definitions when every enabled tool is inline', async () => {
  registerInlineAndFunctionTools();
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.toolsLoaded = true;
    app.toolsDraft = { inline_note: true, lookup: false };
    assert.deepEqual(app.enabledToolDefinitions(), []);

    app.toolsDraft = { inline_note: true, lookup: true };
    assert.deepEqual(app.enabledToolDefinitions().map(tool => tool.function.name), ['inline_note', 'lookup']);
    assert.match(app.enabledToolDefinitions()[0].function.description, /fallback tool/);
  } finally {
    await harness.dispose();
  }
});

test('uses full tool descriptions when the macros block is disabled', async () => {
  registerInlineAndFunctionTools();
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.toolsLoaded = true;
    app.toolsDraft = { inline_note: true, lookup: true };
    app.contextDoc = { blocks: [{ kind: 'macros', enabled: false }] };

    const definitions = app.enabledToolDefinitions();
    assert.deepEqual(definitions.map(tool => tool.function.name), ['inline_note', 'lookup']);
    assert.equal(definitions[0].function.description, 'Write a note.');
    assert.doesNotMatch(app.toolDetails.inline_note.json, /fallback tool/);

    app.toolsDraft = { inline_note: true, lookup: false };
    assert.deepEqual(app.enabledToolDefinitions().map(tool => tool.function.name), ['inline_note']);
    assert.equal(app.enabledToolMap().has('inline_note'), true);

    app.toolsDraft = { inline_note: true, lookup: true };
    app.uiSettings = { ...app.uiSettings, inlineMacros: 'without-fallbacks' };
    assert.deepEqual(app.enabledToolDefinitions().map(tool => tool.function.name), ['inline_note', 'lookup']);
    assert.equal(app.enabledToolMap().has('inline_note'), true);

    app.contextDoc = { blocks: [{ kind: 'macros', enabled: true }] };
    app.uiSettings = { ...app.uiSettings, inlineMacros: 'with-fallbacks' };
    assert.deepEqual(app.enabledToolDefinitions().map(tool => tool.function.name), ['inline_note', 'lookup']);
    assert.match(app.enabledToolDefinitions()[0].function.description, /fallback tool/);
  } finally {
    await harness.dispose();
  }
});

test('disables function tools while keeping inline macros available', async () => {
  registerInlineAndFunctionTools();
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.toolsLoaded = true;
    app.toolsDraft = { inline_note: true, lookup: true };
    app.uiSettings = { ...app.uiSettings, toolCalling: 'disabled', inlineMacros: 'with-fallbacks' };

    assert.deepEqual(app.enabledToolDefinitions(), []);
    assert.equal(app.enabledToolMap().size, 0);
    assert.deepEqual(app.enabledInlineTools({ mode: 'generation' }).map(tool => tool.name), ['inline_note']);
    assert.deepEqual(app.runtimeInlineTools.map(tool => tool.name), ['inline_note']);
  } finally {
    await harness.dispose();
  }
});

test('sends only non-inline definitions when fallbacks are off', async () => {
  registerInlineAndFunctionTools();
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.toolsLoaded = true;
    app.toolsDraft = { inline_note: true, lookup: true };
    app.uiSettings = { ...app.uiSettings, inlineMacros: 'without-fallbacks' };

    assert.deepEqual(app.enabledToolDefinitions().map(tool => tool.function.name), ['lookup']);
    assert.equal(app.enabledToolMap().has('inline_note'), false);
    assert.equal(app.enabledToolMap().has('lookup'), true);
    assert.deepEqual(app.enabledInlineTools({ mode: 'generation' }).map(tool => tool.name), ['inline_note']);

    app.toolsDraft = { inline_note: true, lookup: false };
    assert.deepEqual(app.enabledToolDefinitions(), []);
  } finally {
    await harness.dispose();
  }
});

test('offers inline tools as full function tools when macros are disabled', async () => {
  registerInlineAndFunctionTools();
  const env = createBrowserEnvironment();
  const harness = createAppHarness({ environment: env, mount: false });
  try {
    const app = harness.app;
    app.toolsLoaded = true;
    app.toolsDraft = { inline_note: true, lookup: true };
    app.uiSettings = { ...app.uiSettings, inlineMacros: 'disabled' };

    const definitions = app.enabledToolDefinitions();
    assert.deepEqual(definitions.map(tool => tool.function.name), ['inline_note', 'lookup']);
    assert.equal(definitions[0].function.description, 'Write a note.');
    assert.equal(app.enabledInlineTools({ mode: 'generation' }).length, 0);
    assert.deepEqual(app.runtimeInlineTools.map(tool => tool.name), ['inline_note']);
    assert.equal(app.isToolInline(app.availableTools.find(tool => tool.id === 'inline_note')), false);
    assert.equal(app.enabledToolMap().has('inline_note'), true);
  } finally {
    await harness.dispose();
  }
});
