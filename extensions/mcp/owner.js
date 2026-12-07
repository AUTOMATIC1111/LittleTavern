import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { normalizeServerList, serverConfigError } from './config.js';

const DEFAULT_FILE = fileURLToPath(new URL('../../mcp.json', import.meta.url));
const cache = { path: '', signature: '', servers: [] };

export function ownerConfigPath() {
  const configured = typeof process.env.MCP_CONFIG === 'string' ? process.env.MCP_CONFIG.trim() : '';
  return configured || DEFAULT_FILE;
}

export async function loadOwnerServers() {
  const file = ownerConfigPath();
  let stats;
  try {
    stats = await fs.stat(file);
  } catch (error) {
    if (error.code === 'ENOENT') {
      cache.path = file;
      cache.signature = '';
      cache.servers = [];
      return [];
    }
    console.error(`Failed to inspect MCP owner configuration at ${file}`, error);
    throw new Error('MCP server configuration could not be read');
  }

  const signature = `${stats.mtimeMs}:${stats.size}`;
  if (cache.path === file && cache.signature === signature) return cache.servers;

  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    console.error(`Failed to read MCP owner configuration at ${file}`, error);
    cache.signature = '';
    cache.servers = [];
    throw new Error('MCP server configuration could not be read');
  }

  const entries = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.servers) ? parsed.servers : []);
  const normalized = normalizeServerList(entries);
  const servers = normalized.filter(server => !serverConfigError(server));
  if (servers.length !== normalized.length) {
    console.error(`Ignored ${normalized.length - servers.length} invalid MCP server entries in ${file}`);
  }
  cache.path = file;
  cache.signature = signature;
  cache.servers = servers;
  return cache.servers;
}

export function publicOwnerServers(servers) {
  return servers.map(server => ({
    id: server.id,
    name: server.name,
    transport: server.transport,
    owner: true
  }));
}
