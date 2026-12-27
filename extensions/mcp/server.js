import { McpConnection } from './protocol.js';
import { normalizeServerConfig, serverConfigError } from './config.js';
import { loadOwnerServers, publicOwnerServers } from './owner.js';

const MAX_BODY_BYTES = 256 * 1024;
const MAX_TOOL_DESCRIPTION_CHARS = 4000;
const MAX_TOOL_SCHEMA_BYTES = 64 * 1024;
const MAX_TOOL_ANNOTATIONS_BYTES = 16 * 1024;
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const connections = new Map();

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function userKey(user) {
  return user?.handle || user?.id || 'default';
}

function cacheKey(user, target) {
  return `${userKey(user)}:${target.cacheId}`;
}

function configDigest(target) {
  return JSON.stringify(target.server);
}

function forget(user, target) {
  const key = cacheKey(user, target);
  const entry = connections.get(key);
  if (!entry || entry.digest !== configDigest(target)) return;
  connections.delete(key);
  clearTimeout(entry.timer);
  entry.connection.close().catch(() => {});
}

function schedule(key, entry) {
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    if (connections.get(key) !== entry) return;
    connections.delete(key);
    entry.connection.close().catch(() => {});
  }, IDLE_TIMEOUT_MS);
  entry.timer.unref?.();
}

function connectionFor(user, target) {
  const key = cacheKey(user, target);
  const digest = configDigest(target);
  const existing = connections.get(key);
  if (existing) {
    if (existing.digest === digest && !existing.connection.closed) {
      schedule(key, existing);
      return existing.connection;
    }
    connections.delete(key);
    clearTimeout(existing.timer);
    existing.connection.close().catch(() => {});
  }
  const entry = { digest, connection: new McpConnection(target.server), timer: null };
  connections.set(key, entry);
  schedule(key, entry);
  return entry.connection;
}

function touchConnection(user, target) {
  const key = cacheKey(user, target);
  const entry = connections.get(key);
  if (entry?.digest === configDigest(target)) schedule(key, entry);
}

async function resolveTarget(body) {
  const ownerId = typeof body?.ownerId === 'string' ? body.ownerId.trim() : '';
  if (ownerId) {
    const servers = await loadOwnerServers();
    const server = servers.find(item => item.id === ownerId);
    if (!server) throw httpError(404, 'Unknown server owner MCP server');
    return { server, cacheId: `owner:${server.id}` };
  }

  const server = normalizeServerConfig(body?.server);
  if (server.transport === 'stdio') {
    throw httpError(403, 'Command servers are configured by the server owner in mcp.json');
  }
  const problem = serverConfigError(server);
  if (problem) throw httpError(400, problem);
  return { server, cacheId: `user:${server.id}` };
}

function boundedJson(value, maxBytes) {
  try {
    return JSON.stringify(value).length <= maxBytes ? value : null;
  } catch {
    return null;
  }
}

function publicTools(tools) {
  return tools.map(tool => {
    const entry = { name: typeof tool?.name === 'string' ? tool.name : '' };
    if (typeof tool?.description === 'string') {
      entry.description = tool.description.slice(0, MAX_TOOL_DESCRIPTION_CHARS);
    }
    if (tool?.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)) {
      const schema = boundedJson(tool.inputSchema, MAX_TOOL_SCHEMA_BYTES);
      if (schema) entry.inputSchema = schema;
    }
    if (tool?.annotations && typeof tool.annotations === 'object' && !Array.isArray(tool.annotations)) {
      const annotations = boundedJson(tool.annotations, MAX_TOOL_ANNOTATIONS_BYTES);
      if (annotations) entry.annotations = annotations;
    }
    return entry;
  }).filter(tool => tool.name);
}

function connectionError(user, target, error) {
  forget(user, target);
  if (error?.status) return error;
  return httpError(502, error?.message || 'MCP server request failed');
}

export default async function handle(context) {
  if (context.method !== 'POST') throw httpError(405, 'Method not allowed');

  const path = context.path.replace(/\/+$/, '') || '/';

  if (path === '/servers') {
    const servers = await loadOwnerServers();
    return { json: { servers: publicOwnerServers(servers) } };
  }

  if (path === '/tools') {
    const body = await context.readJson(MAX_BODY_BYTES);
    const target = await resolveTarget(body);
    const connection = connectionFor(context.user, target);
    try {
      const tools = await connection.listTools();
      touchConnection(context.user, target);
      return {
        json: {
          server: { id: target.server.id, name: target.server.name },
          serverInfo: connection.serverInfo,
          protocolVersion: connection.protocolVersion,
          tools: publicTools(tools)
        }
      };
    } catch (error) {
      throw connectionError(context.user, target, error);
    }
  }

  if (path === '/call') {
    const body = await context.readJson(MAX_BODY_BYTES);
    const target = await resolveTarget(body);
    const tool = typeof body?.tool === 'string' ? body.tool.trim() : '';
    if (!tool) throw httpError(400, 'tool is required');
    if (tool.length > 200) throw httpError(400, 'tool is too long');
    const args = body?.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments)
      ? body.arguments
      : {};
    const connection = connectionFor(context.user, target);
    try {
      const result = await connection.callTool(tool, args);
      touchConnection(context.user, target);
      return {
        json: {
          content: Array.isArray(result?.content) ? result.content : [],
          structuredContent: result?.structuredContent,
          isError: result?.isError === true
        }
      };
    } catch (error) {
      throw connectionError(context.user, target, error);
    }
  }

  if (path === '/close') {
    const body = await context.readJson(MAX_BODY_BYTES);
    const target = await resolveTarget(body);
    const key = cacheKey(context.user, target);
    const entry = connections.get(key);
    if (entry) {
      connections.delete(key);
      clearTimeout(entry.timer);
      await entry.connection.close().catch(() => {});
    }
    return { json: { closed: true } };
  }

  return null;
}
