export const SERVER_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const DEFAULT_TIMEOUT = 180;
const MAX_TIMEOUT = 600;
const MIN_TIMEOUT = 5;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  '[fd00:ec2::254]',
  'fd00:ec2::254'
]);
const MAX_RESULT_TEXT = 200000;
const MAX_RESULT_IMAGES = 8;
const MAX_RESULT_IMAGE_CHARS = 8 * 1024 * 1024;

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function cleanText(value, max = 4000) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function slugify(value, fallback = 'server') {
  const slug = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug || fallback;
}

export function uniqueServerId(value, used) {
  const base = SERVER_ID.test(value) ? value : slugify(value, 'server');
  let id = base;
  let suffix = 2;
  while (used.has(id)) {
    const tail = `-${suffix}`;
    id = `${base.slice(0, 32 - tail.length)}${tail}`;
    suffix += 1;
  }
  return id;
}

function clampTimeout(value) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return DEFAULT_TIMEOUT;
  return Math.min(MAX_TIMEOUT, Math.max(MIN_TIMEOUT, number));
}

function normalizeMap(value, keyPattern) {
  if (!plainObject(value)) return {};
  const map = {};
  let count = 0;
  for (const [name, raw] of Object.entries(value)) {
    if (count >= 64) break;
    const key = cleanText(name, 200);
    const text = typeof raw === 'string' ? raw.trim().slice(0, 4000) : '';
    if (!key || !keyPattern.test(key)) continue;
    if (text.includes('\n') || text.includes('\r')) continue;
    map[key] = text;
    count += 1;
  }
  return map;
}

export function normalizeServerConfig(value) {
  const entry = plainObject(value) ? value : {};
  const transport = entry.transport === 'stdio' || entry.transport === 'http'
    ? entry.transport
    : (entry.command ? 'stdio' : 'http');
  const name = cleanText(entry.name, 80) || 'MCP server';
  const id = SERVER_ID.test(cleanText(entry.id, 32)) ? cleanText(entry.id, 32) : slugify(name, 'server');
  const timeout = clampTimeout(entry.timeout);
  if (transport === 'stdio') {
    return {
      id,
      name,
      transport,
      command: cleanText(entry.command, 2000),
      env: normalizeMap(entry.env, ENV_NAME),
      timeout
    };
  }
  return {
    id,
    name,
    transport,
    url: cleanText(entry.url, 2000),
    headers: normalizeMap(entry.headers, HEADER_NAME),
    timeout
  };
}

export function normalizeServerList(value) {
  const used = new Set();
  const servers = [];
  for (const entry of Array.isArray(value) ? value : []) {
    const server = normalizeServerConfig(entry);
    server.id = uniqueServerId(server.id, used);
    used.add(server.id);
    servers.push(server);
  }
  return servers;
}

export function normalizeUserServers(value) {
  return normalizeServerList(value).filter(server => server.transport === 'http');
}

export function serverScope(server) {
  return server?.owner === true ? 'owner' : 'user';
}

export function serverGroupId(server) {
  return `mcp-${serverScope(server)}-${server.id}`;
}

export function serverKey(server) {
  return `${serverScope(server)}:${server?.id ?? ''}`;
}

export function isBlockedHost(hostname) {
  const normalized = String(hostname ?? '').trim().toLowerCase().replace(/\.$/, '');
  return BLOCKED_HOSTS.has(normalized);
}

export function isPlainHttpUrl(value) {
  return /^http:\/\//i.test(String(value ?? '').trim());
}

export function serverConfigError(config) {
  if (config.transport === 'stdio') {
    if (!config.command) return 'Command is required.';
    return '';
  }
  if (!config.url) return 'URL is required.';
  let url;
  try {
    url = new URL(config.url);
  } catch {
    return 'URL is not valid.';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'URL must start with http:// or https://.';
  if (url.username || url.password) return 'URL must not contain credentials; use headers instead.';
  if (isBlockedHost(url.hostname)) return 'URL host is not allowed.';
  return '';
}

export function parseFieldLines(text) {
  const result = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.search(/[:=]/);
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (key) result[key] = value;
  }
  return result;
}

export function formatHeaderLines(headers) {
  return Object.entries(normalizeMap(headers, HEADER_NAME)).map(([name, value]) => `${name}: ${value}`).join('\n');
}

function toolParameters(schema) {
  if (!plainObject(schema)) return { type: 'object', properties: {} };
  let copy;
  try {
    copy = JSON.parse(JSON.stringify(schema));
  } catch {
    return { type: 'object', properties: {} };
  }
  if (!plainObject(copy)) return { type: 'object', properties: {} };
  if (copy.type !== 'object') copy.type = 'object';
  if (!plainObject(copy.properties)) copy.properties = {};
  if (copy.required !== undefined && !Array.isArray(copy.required)) delete copy.required;
  return copy;
}

function sanitizeToolName(value) {
  const name = String(value ?? '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return name || 'tool';
}

function uniqueToolName(rawName, serverId, used) {
  // Prefix is unconditional: extension setups run concurrently and a bare tool name can collide with built-ins.
  const base = sanitizeToolName(rawName);
  const prefix = sanitizeToolName(serverId).replace(/-/g, '_');
  let candidate = `${prefix}_${base}`.slice(0, 64);
  let suffix = 2;
  while (used.has(candidate)) {
    const tail = `_${suffix}`;
    candidate = `${prefix}_${base}`.slice(0, 64 - tail.length) + tail;
    suffix += 1;
  }
  return candidate;
}

function uniqueToolId(server, name, used) {
  const base = `mcp-${serverScope(server)}-${server.id}-${name}`.toLowerCase().slice(0, 64);
  let id = base;
  let suffix = 2;
  while (used.has(id)) {
    const tail = `-${suffix}`;
    id = `${base.slice(0, 64 - tail.length)}${tail}`;
    suffix += 1;
  }
  return id;
}

export function buildToolEntries(server, tools, usedIds = new Set(), usedNames = new Set()) {
  const entries = [];
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (!plainObject(tool)) continue;
    const originalName = cleanText(tool.name, 200);
    if (!originalName) continue;
    const name = uniqueToolName(originalName, server.id, usedNames);
    usedNames.add(name);
    const id = uniqueToolId(server, sanitizeToolName(originalName), usedIds);
    usedIds.add(id);
    const description = cleanText(tool.description, 4000);
    entries.push({
      id,
      name,
      originalName,
      description,
      summary: description,
      parameters: toolParameters(tool.inputSchema)
    });
  }
  return entries;
}

function resourceText(resource) {
  if (typeof resource.text === 'string') return resource.text;
  const uri = cleanText(resource.uri, 2000);
  if (!uri) return '';
  const mime = cleanText(resource.mimeType, 200);
  const suffix = mime ? ` (${mime})` : '';
  const data = typeof resource.blob === 'string' && resource.blob ? ', inline data' : '';
  return `[resource: ${uri}${suffix}${data}]`;
}

export function formatToolResult(result) {
  const parts = [];
  const images = [];
  let textLength = 0;
  let truncated = false;
  const addText = value => {
    if (!value) return;
    if (textLength >= MAX_RESULT_TEXT) {
      truncated = true;
      return;
    }
    const remaining = MAX_RESULT_TEXT - textLength;
    if (value.length > remaining) {
      parts.push(value.slice(0, remaining));
      textLength += remaining;
      truncated = true;
      return;
    }
    parts.push(value);
    textLength += value.length;
  };
  const content = Array.isArray(result?.content) ? result.content : [];
  if (typeof result?.content === 'string') addText(result.content);
  for (const block of content) {
    if (typeof block === 'string') {
      addText(block);
      continue;
    }
    if (!plainObject(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      addText(block.text);
    } else if (block.type === 'image' && typeof block.data === 'string' && block.data) {
      const mime = cleanText(block.mimeType, 200) || 'image/png';
      if (images.length >= MAX_RESULT_IMAGES) {
        addText('[image omitted: too many images]');
      } else if (block.data.length > MAX_RESULT_IMAGE_CHARS) {
        addText('[image omitted: too large]');
      } else {
        images.push({ base64: block.data, mime });
        addText(`[image: ${mime}]`);
      }
    } else if (block.type === 'audio') {
      addText(`[audio${block.mimeType ? `: ${block.mimeType}` : ''}]`);
    } else if (block.type === 'resource' && plainObject(block.resource)) {
      const text = resourceText(block.resource);
      if (text) addText(text);
    } else {
      addText(JSON.stringify(block));
    }
  }
  if (parts.length === 0 && result?.structuredContent !== undefined) {
    addText(typeof result.structuredContent === 'string'
      ? result.structuredContent
      : JSON.stringify(result.structuredContent, null, 2));
  }
  const text = parts.join('\n\n').trim();
  return {
    content: `${text || 'The tool returned no content.'}${truncated ? '\n\n[result truncated]' : ''}`,
    images
  };
}
