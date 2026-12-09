import { reactive } from 'vue';
import { createPanel } from './panel.js';
import {
  SERVER_ID,
  buildToolEntries,
  formatToolResult,
  normalizeUserServers,
  serverGroupId,
  serverKey
} from './config.js';

const BASE = '/api/extensions/mcp';

export const mcpState = reactive({
  servers: [],
  ownerServers: [],
  ownerError: '',
  status: {}
});

let runtimeApi = null;
const registrations = new Map();
const loads = new Map();
let ready = Promise.resolve();

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function ownerServersFrom(value) {
  const servers = [];
  for (const entry of Array.isArray(value) ? value : []) {
    if (!plainObject(entry)) continue;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!SERVER_ID.test(id) || !name) continue;
    servers.push({
      id,
      name,
      transport: entry.transport === 'stdio' ? 'stdio' : 'http',
      owner: true
    });
  }
  return servers;
}

async function post(path, body, signal) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    });
  } catch (error) {
    throw new Error(`MCP request failed: ${error.message}`);
  }
  let payload = null;
  const type = response.headers.get('content-type') || '';
  if (type.includes('application/json')) payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload?.error || `${response.status} ${response.statusText}`);
  return payload;
}

function closeRequest(server) {
  const body = server.owner ? { ownerId: server.id } : { server };
  return post('/close', body).catch(() => {});
}

function setStatus(server, patch) {
  const key = serverKey(server);
  mcpState.status[key] = {
    ...(mcpState.status[key] || { phase: 'idle', error: '', tools: [] }),
    ...patch
  };
}

function clearRegistrations(key) {
  const disposers = registrations.get(key) || [];
  registrations.delete(key);
  for (const dispose of disposers) {
    try {
      dispose();
    } catch {}
  }
}

function disposeServer(server) {
  const key = serverKey(server);
  loads.set(key, (loads.get(key) || 0) + 1);
  clearRegistrations(key);
}

function registerServerTools(server, tools) {
  if (!runtimeApi) return;
  const registered = runtimeApi.tools.list();
  const usedIds = new Set(registered.map(tool => tool.id));
  const usedNames = new Set(registered.map(tool => tool.name));
  const entries = buildToolEntries(server, tools, usedIds, usedNames);
  const group = {
    id: serverGroupId(server),
    name: server.name,
    description: server.owner ? 'Configured by the server owner.' : server.url,
    summary: `${entries.length} tool${entries.length === 1 ? '' : 's'} from ${server.name}.`,
    individual: true
  };
  const disposers = [];
  try {
    for (const entry of entries) {
      disposers.push(runtimeApi.tools.register({
        id: entry.id,
        name: entry.name,
        hidden: true,
        description: entry.description || `Run ${entry.originalName} on ${server.name}.`,
        summary: entry.summary || `Run ${entry.originalName} on ${server.name}.`,
        pendingLabel: `Calling ${server.name}`,
        parameters: entry.parameters,
        group,
        async execute(args, context) {
          const body = {
            tool: entry.originalName,
            arguments: args && typeof args === 'object' && !Array.isArray(args) ? args : {}
          };
          if (server.owner) body.ownerId = server.id;
          else body.server = server;
          const data = await post('/call', body, context?.signal);
          const formatted = formatToolResult(data);
          return {
            content: formatted.content,
            images: formatted.images,
            error: data?.isError ? 'The MCP tool reported an error' : ''
          };
        }
      }));
    }
  } catch (error) {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {}
    }
    throw error;
  }
  registrations.set(serverKey(server), disposers);
}

async function refreshServerTools(server) {
  const key = serverKey(server);
  const token = (loads.get(key) || 0) + 1;
  loads.set(key, token);
  setStatus(server, { phase: 'loading', error: '', tools: [] });
  let data;
  try {
    data = await post('/tools', server.owner ? { ownerId: server.id } : { server });
  } catch (error) {
    if (loads.get(key) !== token || !runtimeApi) return;
    disposeServer(server);
    setStatus(server, { phase: 'error', error: error.message, tools: [] });
    return;
  }
  if (loads.get(key) !== token || !runtimeApi) return;
  clearRegistrations(key);
  try {
    registerServerTools(server, Array.isArray(data?.tools) ? data.tools : []);
  } catch (error) {
    setStatus(server, { phase: 'error', error: error.message, tools: [] });
    return;
  }
  setStatus(server, {
    phase: 'ready',
    error: '',
    tools: Array.isArray(data?.tools) ? data.tools : [],
    serverName: typeof data?.serverInfo?.name === 'string' ? data.serverInfo.name : '',
    serverVersion: typeof data?.serverInfo?.version === 'string' ? data.serverInfo.version : ''
  });
}

async function loadOwnerList() {
  mcpState.ownerError = '';
  if (!runtimeApi) return;
  let data;
  try {
    data = await post('/servers', {});
  } catch (error) {
    mcpState.ownerError = error.message;
    return;
  }
  if (!runtimeApi) return;
  const next = ownerServersFrom(data?.servers);
  const keys = new Set(next.map(serverKey));
  for (const server of mcpState.ownerServers) {
    if (keys.has(serverKey(server))) continue;
    disposeServer(server);
    delete mcpState.status[serverKey(server)];
  }
  mcpState.ownerServers = next;
}

export function refreshTools() {
  ready = loadOwnerList()
    .then(() => Promise.all([...mcpState.ownerServers, ...mcpState.servers].map(server => refreshServerTools(server))))
    .then(() => undefined);
  return ready;
}

export function toolsReady() {
  return ready;
}

function applyServers(value) {
  if (!runtimeApi) return;
  const servers = normalizeUserServers(value);
  const keys = new Set(servers.map(serverKey));
  for (const server of mcpState.servers) {
    if (keys.has(serverKey(server))) continue;
    disposeServer(server);
    delete mcpState.status[serverKey(server)];
    closeRequest(server);
  }
  mcpState.servers = servers;
}

export async function setup(api, extension) {
  runtimeApi = api;
  mcpState.ownerServers = [];
  mcpState.ownerError = '';

  const settings = await api.settings.define({
    id: extension.id,
    defaults: { servers: [] },
    normalize: value => ({ servers: normalizeUserServers(value?.servers) }),
    secret: ['servers'],
    onApply(value) {
      applyServers(value.servers);
      refreshTools();
    }
  });
  mcpState.servers = normalizeUserServers(settings.applied.servers);

  const disposePanel = api.ui.registerSettingsPanel({
    extension,
    settings,
    component: createPanel({
      settings,
      state: mcpState,
      refreshTools: () => refreshTools(),
      refreshServer: server => refreshServerTools(server)
    }),
    order: 55,
    keywords: 'mcp model context protocol server tools'
  });

  refreshTools();

  return () => {
    disposePanel();
    settings.dispose();
    for (const server of [...mcpState.ownerServers, ...mcpState.servers]) {
      disposeServer(server);
      closeRequest(server);
    }
    runtimeApi = null;
    mcpState.servers = [];
    mcpState.ownerServers = [];
    mcpState.ownerError = '';
    for (const key of Object.keys(mcpState.status)) delete mcpState.status[key];
  };
}
