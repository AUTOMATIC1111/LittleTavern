import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { compile, reactive } from 'vue';
import {
  buildToolEntries,
  formatHeaderLines,
  formatToolResult,
  isPlainHttpUrl,
  normalizeServerConfig,
  normalizeServerList,
  normalizeUserServers,
  parseFieldLines,
  serverConfigError
} from '../config.js';
import { McpConnection } from '../protocol.js';
import serverHandler from '../server.js';
import { createPanel } from '../panel.js';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtension } from '../../../tests/support/extension-harness.js';
import { registeredTools } from '../../../public/extension-core/tools.js';
import { settingsPanels } from '../../../public/extension-core/registry.js';
import { applySettingsDrafts, revertSettingsDrafts, settingsDraftsHaveChanges } from '../../../public/settings-definition.js';

function decodeEntities(text) {
  return String(text)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function decoderDocument() {
  return {
    createElement() {
      let html = '';
      return {
        children: [],
        get innerHTML() {
          return html;
        },
        set innerHTML(value) {
          html = String(value);
          this.children = [{
            getAttribute(name) {
              const quoted = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const match = new RegExp(`${quoted}="([^"]*)"`).exec(html);
              return match ? decodeEntities(match[1]) : null;
            }
          }];
        },
        get textContent() {
          return decodeEntities(html);
        },
        set textContent(value) {
          html = String(value);
        }
      };
    }
  };
}

function jsonRpc(result, id) {
  return JSON.stringify({ jsonrpc: '2.0', id, result });
}

async function listenHttp(handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
  };
}

async function startFakeMcp() {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    if (request.method === 'DELETE') {
      requests.push({ method: 'DELETE', headers: request.headers });
      response.writeHead(200, { Connection: 'close' });
      response.end();
      return;
    }
    const message = JSON.parse(raw);
    requests.push({ method: request.method, message, headers: request.headers });
    if (message.id === undefined) {
      response.writeHead(202, { Connection: 'close' });
      response.end();
      return;
    }
    if (message.method === 'initialize') {
      response.writeHead(200, {
        'Content-Type': 'application/json',
        'Mcp-Session-Id': 'session-1',
        Connection: 'close'
      });
      response.end(jsonRpc({
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'fake-server', version: '1.2.3' },
        capabilities: { tools: {} }
      }, message.id));
      return;
    }
    if (message.method === 'tools/list') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      response.end(`event: message\ndata: ${jsonRpc({
        tools: [{
          name: 'echo.text',
          description: 'Echo some text.',
          inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }
        }]
      }, message.id)}\n\n`);
      return;
    }
    if (message.method === 'tools/call') {
      response.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      response.end(jsonRpc({
        content: [{ type: 'text', text: `echo: ${message.params.arguments.text}` }]
      }, message.id));
      return;
    }
    response.writeHead(400, { Connection: 'close' });
    response.end('unsupported');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    requests,
    url: `http://127.0.0.1:${address.port}/mcp`,
    async close() {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
  };
}

function config(overrides = {}) {
  return {
    id: 'fake',
    name: 'Fake',
    transport: 'http',
    url: 'http://127.0.0.1:1/mcp',
    timeout: 30,
    ...overrides
  };
}

test('normalizes server configs, ids, and line fields', () => {
  const servers = normalizeServerList([
    { name: 'Filesystem Server', transport: 'http', url: 'https://example.com/mcp' },
    { name: 'Filesystem Server', transport: 'stdio', command: 'node server.js' }
  ]);
  assert.deepEqual(servers.map(server => server.id), ['filesystem-server', 'filesystem-server-2']);
  assert.equal(servers[0].transport, 'http');
  assert.equal(servers[1].transport, 'stdio');
  assert.equal(servers[1].timeout, 180);
  assert.equal(normalizeServerConfig({ name: 'Inferred', command: 'node x' }).transport, 'stdio');
  assert.deepEqual(normalizeUserServers([
    { name: 'Remote', url: 'https://example.com/mcp' },
    { name: 'Filesystem', command: 'node x' }
  ]).map(server => server.name), ['Remote']);

  assert.deepEqual(parseFieldLines('Authorization: Bearer abc\nX-Key = value\n# comment\ninvalid'), {
    Authorization: 'Bearer abc',
    'X-Key': 'value'
  });
  assert.equal(formatHeaderLines({ Authorization: 'Bearer abc', 'X-Key': 'v' }), 'Authorization: Bearer abc\nX-Key: v');
  assert.equal(serverConfigError(normalizeServerConfig({ name: 'X', url: 'ftp://example.com' })), 'URL must start with http:// or https://.');
  assert.equal(serverConfigError(normalizeServerConfig({ name: 'X', transport: 'stdio', command: '' })), 'Command is required.');
});

test('blocks metadata hosts and limits oversized tool results', () => {
  assert.equal(serverConfigError(normalizeServerConfig({
    name: 'Metadata',
    url: 'http://169.254.169.254/latest/meta-data'
  })), 'URL host is not allowed.');
  assert.equal(isPlainHttpUrl('http://example.com/mcp'), true);
  assert.equal(isPlainHttpUrl('https://example.com/mcp'), false);

  const truncated = formatToolResult({ content: [{ type: 'text', text: 'a'.repeat(200001) }] });
  assert.ok(truncated.content.endsWith('[result truncated]'));
  assert.ok(truncated.content.length < 200030);

  const images = formatToolResult({
    content: Array.from({ length: 9 }, () => ({ type: 'image', data: 'AAAA', mimeType: 'image/png' }))
  });
  assert.equal(images.images.length, 8);
  assert.match(images.content, /too many images/);

  const largeImage = formatToolResult({
    content: [{ type: 'image', data: 'A'.repeat(8 * 1024 * 1024 + 1), mimeType: 'image/png' }]
  });
  assert.equal(largeImage.images.length, 0);
  assert.match(largeImage.content, /too large/);
});

test('builds unique tool names, ids, and parameter schemas', () => {
  const server = normalizeServerConfig(config({ id: 'fs', name: 'FS' }));
  const usedNames = new Set(['read_file']);
  const usedIds = new Set(['mcp-user-fs-read_file']);
  const entries = buildToolEntries(server, [
    { name: 'read.file', description: 'Read a file.', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
    { name: 'read_file', description: 'Read a file again.' },
    { name: '', description: 'No name.' }
  ], usedIds, usedNames);

  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, 'fs_read_file');
  assert.equal(entries[0].originalName, 'read.file');
  assert.equal(entries[0].id, 'mcp-user-fs-read_file-2');
  assert.equal(entries[1].name, 'fs_read_file_2');
  assert.equal(entries[1].id, 'mcp-user-fs-read_file-3');
  assert.deepEqual(entries[0].parameters, {
    type: 'object',
    properties: { path: { type: 'string' } }
  });
  assert.deepEqual(entries[1].parameters, { type: 'object', properties: {} });
});

test('keeps full MCP tool descriptions for the tools tab', () => {
  const server = normalizeServerConfig(config({ id: 'long', name: 'Long' }));
  const description = 'Long description text. '.repeat(20).trim();
  const [entry] = buildToolEntries(server, [{ name: 'long_tool', description }]);
  assert.ok(entry.description.length > 160);
  assert.equal(entry.description, description);
  assert.equal(entry.summary, description);
});

test('keeps tool ids stable when another server claims the same tool name', () => {
  const alpha = normalizeServerConfig(config({ id: 'alpha', name: 'Alpha' }));
  const beta = normalizeServerConfig(config({ id: 'beta', name: 'Beta' }));
  const tool = { name: 'search', description: 'Search.' };

  const alone = buildToolEntries(alpha, [tool])[0];
  const collided = buildToolEntries(alpha, [tool], new Set(), new Set(['search']))[0];
  const other = buildToolEntries(beta, [tool])[0];

  assert.equal(alone.name, 'alpha_search');
  assert.equal(collided.name, 'alpha_search');
  assert.equal(other.name, 'beta_search');
  assert.equal(alone.id, 'mcp-user-alpha-search');
  assert.equal(collided.id, 'mcp-user-alpha-search');
  assert.equal(other.id, 'mcp-user-beta-search');
});

test('formats MCP tool results with text, resources, and images', () => {
  const result = formatToolResult({
    content: [
      { type: 'text', text: 'Line one' },
      { type: 'resource', resource: { uri: 'file:///a.txt', text: 'Resource text' } },
      { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      { type: 'audio', mimeType: 'audio/wav' }
    ]
  });
  assert.equal(result.content, 'Line one\n\nResource text\n\n[image: image/png]\n\n[audio: audio/wav]');
  assert.deepEqual(result.images, [{ base64: 'AAAA', mime: 'image/png' }]);
  assert.equal(formatToolResult({ structuredContent: { ok: true } }).content, '{\n  "ok": true\n}');
  assert.equal(formatToolResult({ content: [] }).content, 'The tool returned no content.');
});

test('compiles the MCP settings panel template', () => {
  const panel = createPanel({
    settings: { draft: { servers: [] }, applied: { servers: [] } },
    state: { servers: [], ownerServers: [], ownerError: '', status: {} },
    refreshTools: async () => {},
    refreshServer: async () => {}
  });
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const previous = globalThis.document;
  globalThis.document = decoderDocument();
  try {
    assert.doesNotThrow(() => compile(panel.template));
  } finally {
    if (hadDocument) globalThis.document = previous;
    else delete globalThis.document;
  }
});

test('edits settings draft rows and highlights changed fields', async () => {
  const settings = {
    draft: reactive({ servers: [] }),
    applied: reactive({ servers: [] })
  };
  const state = { ownerServers: [], ownerError: '', status: {} };
  let refreshed = null;
  const panel = createPanel({
    settings,
    state,
    refreshTools: async () => {},
    refreshServer: async server => {
      refreshed = server;
    }
  });
  const ctx = { ...panel.data() };
  for (const [name, method] of Object.entries(panel.methods)) ctx[name] = method.bind(ctx);
  panel.created.call(ctx);

  ctx.add();
  assert.equal(ctx.rows.length, 1);
  assert.equal(settings.draft.servers.length, 1);
  assert.equal(ctx.isPlainHttp('http://example.com/mcp'), true);
  assert.equal(ctx.isPlainHttp('https://example.com/mcp'), false);
  settings.draft.servers[0].name = 'Filesystem';
  assert.equal(ctx.rows[0].server.name, 'Filesystem');
  assert.equal(ctx.fieldChanged(ctx.rows[0], 'name'), true);
  assert.equal(ctx.statusLabel(ctx.rows[0]), 'Not saved');

  ctx.updateHeaders(ctx.rows[0], { target: { value: 'X-Key: 1' } });
  assert.deepEqual(settings.draft.servers[0].headers, { 'X-Key': '1' });

  settings.applied.servers = [{
    id: 'filesystem',
    name: 'Filesystem',
    transport: 'http',
    url: '',
    headers: {},
    timeout: 180
  }];
  settings.draft.servers = [{
    id: 'filesystem',
    name: 'Filesystem',
    transport: 'http',
    url: '',
    headers: {},
    timeout: 180
  }];
  ctx.syncRows();
  assert.equal(ctx.rows.length, 1);
  assert.equal(ctx.fieldChanged(ctx.rows[0], 'name'), false);
  state.status['user:filesystem'] = { phase: 'ready', tools: [{ name: 'a' }, { name: 'b' }], error: '' };
  assert.equal(ctx.statusLabel(ctx.rows[0]), 'Connected');
  await ctx.refreshRow(ctx.rows[0]);
  assert.equal(refreshed.id, 'filesystem');
  ctx.rows[0].server.name = 'Renamed';
  assert.equal(ctx.fieldChanged(ctx.rows[0], 'name'), true);

  ctx.remove(ctx.rows[0]);
  assert.equal(settings.draft.servers.length, 0);
  assert.equal(ctx.rows.length, 0);
});

test('registers discovered MCP tools and calls them through the server', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/extensions/mcp/servers', () => ({ servers: [] }));
  env.route('POST', '/api/extensions/mcp/tools', () => ({
    serverInfo: { name: 'Fake server' },
    protocolVersion: '2025-06-18',
    tools: [{
      name: 'echo.text',
      description: 'Echo some text.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } }
    }]
  }));
  env.route('POST', '/api/extensions/mcp/call', request => ({
    content: [{ type: 'text', text: `echo: ${request.json.arguments.text}` }]
  }));

  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'mcp', {
    name: 'MCP',
    storage: {
      servers: [{ id: 'fake', name: 'Fake', transport: 'http', url: 'http://fake/mcp', timeout: 30 }]
    }
  });

  try {
    await handle.module.toolsReady();
    const tool = registeredTools.find(item => item.id === 'mcp-user-fake-echo_text');
    assert.ok(tool);
    assert.equal(tool.name, 'fake_echo_text');
    assert.equal(tool.hidden, true);
    assert.equal(tool.group.id, 'mcp-user-fake');
    assert.equal(tool.group.name, 'Fake');
    assert.equal(tool.group.individual, undefined);
    assert.equal(tool.pendingLabel, 'Calling Fake');
    assert.equal(handle.module.mcpState.status['user:fake'].phase, 'ready');

    const result = await tool.execute({ text: 'hello' }, { callId: 'call-1', name: tool.name });
    assert.equal(result.content, 'echo: hello');
    assert.equal(result.error, '');
    const call = env.requests.find(request => request.path === '/api/extensions/mcp/call');
    assert.equal(call.json.server.id, 'fake');
    assert.equal(call.json.tool, 'echo.text');
    assert.deepEqual(call.json.arguments, { text: 'hello' });
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('registers server owner tools without exposing their configuration', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/extensions/mcp/servers', () => ({
    servers: [{ id: 'shared', name: 'Shared', transport: 'stdio', owner: true }]
  }));
  env.route('POST', '/api/extensions/mcp/tools', request => {
    assert.deepEqual(request.json, { ownerId: 'shared' });
    return {
      serverInfo: { name: 'Owner server' },
      tools: [{ name: 'owner.echo', description: 'Echo.', inputSchema: { type: 'object' } }]
    };
  });
  env.route('POST', '/api/extensions/mcp/call', request => {
    assert.deepEqual(request.json, { ownerId: 'shared', tool: 'owner.echo', arguments: { text: 'x' } });
    return { content: [{ type: 'text', text: 'owner echo' }] };
  });

  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'mcp', { name: 'MCP', storage: { servers: [] } });

  try {
    await handle.module.toolsReady();
    assert.equal(handle.module.mcpState.ownerServers.length, 1);
    assert.equal(handle.module.mcpState.servers.length, 0);
    const tool = registeredTools.find(item => item.id === 'mcp-owner-shared-owner_echo');
    assert.ok(tool);
    assert.equal(tool.group.id, 'mcp-owner-shared');
    const result = await tool.execute({ text: 'x' }, { callId: 'call-1', name: tool.name });
    assert.equal(result.content, 'owner echo');
    const toolsRequest = env.requests.find(request => request.path === '/api/extensions/mcp/tools');
    assert.equal(toolsRequest.json.server, undefined);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('saves user servers through the global settings draft', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/extensions/mcp/servers', () => ({ servers: [] }));
  env.route('POST', '/api/extensions/mcp/tools', () => env.json({ error: 'server is down' }, { status: 502 }));

  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'mcp', { name: 'MCP', storage: { servers: [] } });

  try {
    await handle.module.toolsReady();
    const panel = settingsPanels.find(item => item.id === 'extension:mcp');
    assert.ok(panel?.settings);
    assert.equal(harness.app.settingsHasChanges, false);

    panel.settings.draft.servers.push({
      id: '',
      name: 'Offline',
      transport: 'http',
      url: 'http://127.0.0.1:1/mcp',
      headers: {},
      timeout: 60
    });
    await harness.settle();
    assert.equal(harness.app.settingsHasChanges, true);
    assert.equal(settingsDraftsHaveChanges(), true);

    await applySettingsDrafts();
    assert.equal(settingsDraftsHaveChanges(), false);
    assert.equal(handle.storage.data.servers.length, 1);
    assert.equal(handle.storage.data.servers[0].id, 'offline');
    assert.equal(handle.storage.data.servers[0].url, 'http://127.0.0.1:1/mcp');
    assert.equal(handle.module.mcpState.servers[0].id, 'offline');

    await handle.module.toolsReady();
    assert.equal(handle.module.mcpState.status['user:offline'].phase, 'error');

    panel.settings.draft.servers[0].name = 'Changed';
    assert.equal(settingsDraftsHaveChanges(), true);
    revertSettingsDrafts();
    assert.equal(panel.settings.draft.servers[0].name, 'Offline');
    assert.equal(settingsDraftsHaveChanges(), false);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('reports MCP connection errors without registering tools', async () => {
  const env = createBrowserEnvironment();
  env.route('POST', '/api/extensions/mcp/servers', () => ({ servers: [] }));
  env.route('POST', '/api/extensions/mcp/tools', () => env.json({ error: 'server is down' }, { status: 502 }));

  const harness = createAppHarness({ environment: env, mount: false });
  const handle = await setupExtension(harness, 'mcp', {
    name: 'MCP',
    storage: { servers: [{ id: 'fake', name: 'Fake', transport: 'http', url: 'http://fake/mcp' }] }
  });

  try {
    await handle.module.toolsReady();
    assert.equal(handle.module.mcpState.status['user:fake'].phase, 'error');
    assert.equal(handle.module.mcpState.status['user:fake'].error, 'server is down');
    assert.equal(registeredTools.length, 0);
  } finally {
    await handle.close();
    await harness.dispose();
  }
});

test('connects over streamable HTTP with a session and reuses the connection', async () => {
  const fake = await startFakeMcp();
  const connection = new McpConnection(config({ url: fake.url, headers: { 'X-Test': 'yes' } }));

  try {
    const tools = await connection.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ['echo.text']);
    assert.equal(connection.serverInfo.name, 'fake-server');
    assert.equal(connection.protocolVersion, '2025-06-18');

    const result = await connection.callTool('echo.text', { text: 'world' });
    assert.equal(result.content[0].text, 'echo: world');

    const listRequest = fake.requests.find(request => request.message?.method === 'tools/list');
    assert.equal(listRequest.headers['mcp-session-id'], 'session-1');
    assert.equal(listRequest.headers['x-test'], 'yes');
    assert.equal(listRequest.headers['mcp-protocol-version'], '2025-06-18');
    assert.equal(fake.requests.filter(request => request.message?.method === 'initialize').length, 1);

    await connection.close();
    assert.ok(fake.requests.some(request => request.method === 'DELETE'));
  } finally {
    await connection.close();
    await fake.close();
  }
});

test('initializes once when tool calls run in parallel', async () => {
  const fake = await startFakeMcp();
  const connection = new McpConnection(config({ url: fake.url }));

  try {
    const [tools, called] = await Promise.all([
      connection.listTools(),
      connection.callTool('echo.text', { text: 'parallel' })
    ]);
    assert.deepEqual(tools.map(tool => tool.name), ['echo.text']);
    assert.equal(called.content[0].text, 'echo: parallel');
    assert.equal(fake.requests.filter(request => request.message?.method === 'initialize').length, 1);
  } finally {
    await connection.close();
    await fake.close();
  }
});

test('server routes list and call MCP tools through a cached connection', async () => {
  const fake = await startFakeMcp();
  const user = { handle: 'tester' };
  const configs = config({ url: fake.url });
  const context = body => ({
    user,
    method: 'POST',
    path: '/tools',
    readJson: async () => body
  });

  try {
    const listed = await serverHandler(context({ server: configs }));
    assert.equal(listed.json.serverInfo.name, 'fake-server');
    assert.equal(listed.json.tools[0].name, 'echo.text');

    const called = await serverHandler({
      ...context({ server: configs, tool: 'echo.text', arguments: { text: 'route' } }),
      path: '/call'
    });
    assert.equal(called.json.content[0].text, 'echo: route');
    assert.equal(fake.requests.filter(request => request.message?.method === 'initialize').length, 1);

    const closed = await serverHandler({ ...context({ server: configs }), path: '/close' });
    assert.equal(closed.json.closed, true);
    assert.ok(fake.requests.some(request => request.method === 'DELETE'));
  } finally {
    await fake.close();
  }
});

test('rejects invalid MCP server routes', async () => {
  await assert.rejects(serverHandler({
    user: { handle: 'tester' },
    method: 'POST',
    path: '/tools',
    readJson: async () => ({ server: { name: 'Bad', transport: 'http', url: '' } })
  }), error => error.status === 400 && error.message === 'URL is required.');

  await assert.rejects(serverHandler({
    user: { handle: 'tester' },
    method: 'POST',
    path: '/tools',
    readJson: async () => ({ server: { name: 'Local', command: 'node server.js' } })
  }), error => error.status === 403 && /server owner/.test(error.message));
});

test('server owner config supplies servers without exposing their configuration', async () => {
  const fake = await startFakeMcp();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-mcp-owner-'));
  const file = path.join(directory, 'mcp.json');
  await fs.writeFile(file, JSON.stringify({
    servers: [
      { name: 'Owner Shared', url: fake.url },
      { name: 'Owner Command', command: 'node never-started.js', env: { SECRET: 'value' } }
    ]
  }), 'utf8');
  const previousConfig = process.env.MCP_CONFIG;
  process.env.MCP_CONFIG = file;
  const context = (routePath, body) => ({
    user: { handle: 'tester' },
    method: 'POST',
    path: routePath,
    readJson: async () => body
  });

  try {
    const listed = await serverHandler(context('/servers', {}));
    assert.deepEqual(listed.json.servers, [
      { id: 'owner-shared', name: 'Owner Shared', transport: 'http', owner: true },
      { id: 'owner-command', name: 'Owner Command', transport: 'stdio', owner: true }
    ]);
    assert.equal(listed.json.servers.some(server => 'url' in server || 'command' in server || 'env' in server), false);

    const listedTools = await serverHandler(context('/tools', { ownerId: 'owner-shared' }));
    assert.equal(listedTools.json.tools[0].name, 'echo.text');

    const called = await serverHandler(context('/call', {
      ownerId: 'owner-shared',
      tool: 'echo.text',
      arguments: { text: 'owner' }
    }));
    assert.equal(called.json.content[0].text, 'echo: owner');

    await assert.rejects(
      serverHandler(context('/tools', { ownerId: 'missing' })),
      error => error.status === 404
    );
  } finally {
    if (previousConfig === undefined) delete process.env.MCP_CONFIG;
    else process.env.MCP_CONFIG = previousConfig;
    await fake.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('reports a broken server owner config without leaking its path', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-mcp-broken-'));
  const file = path.join(directory, 'mcp.json');
  await fs.writeFile(file, '{ "servers": [', 'utf8');
  const previousConfig = process.env.MCP_CONFIG;
  process.env.MCP_CONFIG = file;

  try {
    await assert.rejects(serverHandler({
      user: { handle: 'tester' },
      method: 'POST',
      path: '/servers',
      readJson: async () => ({})
    }), error => error.message === 'MCP server configuration could not be read'
      && !error.message.includes(directory));
  } finally {
    if (previousConfig === undefined) delete process.env.MCP_CONFIG;
    else process.env.MCP_CONFIG = previousConfig;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('connects over stdio and calls a tool', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-mcp-'));
  const script = path.join(directory, 'server.mjs');
  await fs.writeFile(script, `
import readline from 'node:readline';
const lines = readline.createInterface({ input: process.stdin });
lines.on('line', line => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined) return;
  let result = {};
  if (message.method === 'initialize') {
    result = { protocolVersion: '2025-06-18', serverInfo: { name: 'stdio-fake' }, capabilities: { tools: {} } };
  } else if (message.method === 'tools/list') {
    result = { tools: [{ name: 'echo', description: 'Echo.', inputSchema: { type: 'object' } }] };
  } else if (message.method === 'tools/call') {
    result = { content: [{ type: 'text', text: 'stdio says ' + message.params.arguments.text }] };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n');
});
`, 'utf8');

  const connection = new McpConnection(config({
    id: 'stdin',
    name: 'Stdin',
    transport: 'stdio',
    command: `"${process.execPath}" "${script}"`,
    env: {},
    timeout: 20
  }));

  try {
    const tools = await connection.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ['echo']);
    const result = await connection.callTool('echo', { text: 'hello' });
    assert.equal(result.content[0].text, 'stdio says hello');
  } finally {
    await connection.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('marks a crashed stdio connection closed and fails fast', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-mcp-crash-'));
  const script = path.join(directory, 'crash.mjs');
  await fs.writeFile(script, `
import readline from 'node:readline';
const lines = readline.createInterface({ input: process.stdin });
lines.on('line', line => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined) return;
  if (message.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: message.id,
      result: { protocolVersion: '2025-06-18', serverInfo: { name: 'crashy' }, capabilities: { tools: {} } }
    }) + '\\n');
    return;
  }
  if (message.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: message.id,
      result: { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }
    }) + '\\n', () => process.exit(0));
  }
});
`, 'utf8');

  const connection = new McpConnection(config({
    id: 'crashy',
    name: 'Crashy',
    transport: 'stdio',
    command: `"${process.execPath}" "${script}"`,
    env: {},
    timeout: 20
  }));

  try {
    const tools = await connection.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ['echo']);
    const deadline = Date.now() + 5000;
    while (!connection.closed && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(connection.closed, true);
    await assert.rejects(connection.listTools(), /connection is closed/);
  } finally {
    await connection.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('revalidates redirects and strips custom headers across origins', async () => {
  const fake = await startFakeMcp();
  const redirector = await listenHttp((request, response) => {
    response.writeHead(307, { Location: fake.url });
    response.end();
  });
  const connection = new McpConnection(config({
    url: `${redirector.url}/mcp`,
    headers: {
      'X-Secret': 'value',
      'Mcp-Session-Id': 'forged',
      'Content-Type': 'text/plain'
    }
  }));

  try {
    const tools = await connection.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ['echo.text']);
    const initialize = fake.requests.find(request => request.message?.method === 'initialize');
    assert.equal(initialize.headers['x-secret'], undefined);
    assert.equal(initialize.headers['mcp-session-id'], undefined);
    assert.equal(initialize.headers['content-type'], 'application/json');
  } finally {
    await connection.close();
    await redirector.close();
    await fake.close();
  }
});

test('rejects redirects to blocked hosts', async () => {
  const redirector = await listenHttp((request, response) => {
    response.writeHead(307, { Location: 'http://169.254.169.254/latest/meta-data' });
    response.end();
  });
  const connection = new McpConnection(config({ url: `${redirector.url}/mcp` }));

  try {
    await assert.rejects(connection.listTools(), /redirected to a blocked host/);
  } finally {
    await connection.close();
    await redirector.close();
  }
});

test('validates JSON-RPC responses and enforces response and tool limits', async () => {
  const largeDescription = 'x'.repeat(16 * 1024 * 1024);
  const mcp = await listenHttp(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const message = JSON.parse(raw);
    if (message.id === undefined) {
      response.writeHead(202);
      response.end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    if (message.method === 'initialize') {
      response.end(jsonRpc({
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'limited' },
        capabilities: { tools: {} }
      }, message.id));
      return;
    }
    if (message.method === 'tools/list' && request.headers['x-mode'] === 'mismatch') {
      response.end(jsonRpc({ tools: [] }, message.id + 1));
      return;
    }
    if (message.method === 'tools/list' && request.headers['x-mode'] === 'many') {
      response.end(jsonRpc({
        tools: Array.from({ length: 501 }, (item, index) => ({ name: `tool_${index}` }))
      }, message.id));
      return;
    }
    response.end(jsonRpc({
      tools: [{ name: 'huge', description: largeDescription }]
    }, message.id));
  });

  const connectionFor = mode => new McpConnection(config({
    url: `${mcp.url}/mcp`,
    headers: { 'X-Mode': mode }
  }));

  const mismatch = connectionFor('mismatch');
  try {
    await assert.rejects(mismatch.listTools(), /mismatched id/);
  } finally {
    await mismatch.close();
  }

  const many = connectionFor('many');
  try {
    await assert.rejects(many.listTools(), /more than 500 tools/);
  } finally {
    await many.close();
  }

  const huge = connectionFor('huge');
  try {
    await assert.rejects(huge.listTools(), /too large/);
  } finally {
    await huge.close();
    await mcp.close();
  }
});
