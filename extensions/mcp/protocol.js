import { execFile, spawn } from 'node:child_process';
import { isBlockedHost } from './config.js';

export const PROTOCOL_VERSION = '2025-06-18';
const CLIENT_INFO = { name: 'LittleTavern', version: '1.0.0' };
const DEFAULT_TIMEOUT_MS = 180000;
const MAX_TOOL_PAGES = 50;
const MAX_TOOLS = 500;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MANAGED_HEADERS = [
  'accept',
  'connection',
  'content-length',
  'content-type',
  'host',
  'mcp-protocol-version',
  'mcp-session-id',
  'transfer-encoding',
  'upgrade'
];

function responseTooLargeError() {
  return new Error(`MCP server response is too large (limit ${MAX_RESPONSE_BYTES} bytes)`);
}

async function readResponseText(response, limit = MAX_RESPONSE_BYTES) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = '';
  let complete = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw responseTooLargeError();
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    complete = true;
    return text;
  } finally {
    if (!complete) {
      try {
        await reader.cancel();
      } catch {}
    }
  }
}

function rpcError(error) {
  const message = typeof error?.message === 'string' && error.message ? error.message : 'MCP request failed';
  const result = new Error(message);
  if (error?.code !== undefined) result.code = error.code;
  if (error?.data !== undefined) result.data = error.data;
  return result;
}

function parseSseEvent(source) {
  const lines = String(source).split('\n');
  const data = [];
  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    if (!line.startsWith('data:')) continue;
    data.push(line.slice(5).replace(/^ /, ''));
  }
  if (data.length === 0) return null;
  try {
    const message = JSON.parse(data.join('\n'));
    return message && typeof message === 'object' && !Array.isArray(message) ? message : null;
  } catch {
    return null;
  }
}

async function readSseResult(response, id, signal) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let total = 0;
  try {
    while (true) {
      if (signal?.aborted) throw signal.reason || new Error('MCP request was aborted');
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) throw responseTooLargeError();
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let index;
      while ((index = buffer.indexOf('\n\n')) !== -1) {
        const event = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const message = parseSseEvent(event);
        if (message && message.id === id) return message;
      }
    }
    const message = parseSseEvent(buffer);
    if (message && message.id === id) return message;
  } finally {
    try {
      await reader.cancel();
    } catch {}
  }
  throw new Error('MCP server closed the stream without answering the request');
}

function validateResponseMessage(message, id) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    throw new Error('MCP server returned an invalid response');
  }
  if (message.jsonrpc !== '2.0') throw new Error('MCP server returned an invalid JSON-RPC response');
  if (message.id !== id) throw new Error('MCP server returned a response with a mismatched id');
  return message;
}

class HttpTransport {
  constructor(config) {
    this.url = config.url;
    this.headers = config.headers || {};
    this.sessionId = '';
    this.protocolVersion = '';
    this.nextId = 0;
  }

  requestHeaders(includeCustom = true) {
    const headers = new Headers(includeCustom ? this.headers : undefined);
    for (const name of MANAGED_HEADERS) headers.delete(name);
    headers.set('Content-Type', 'application/json');
    headers.set('Accept', 'application/json, text/event-stream');
    if (this.sessionId) headers.set('Mcp-Session-Id', this.sessionId);
    if (this.protocolVersion) headers.set('MCP-Protocol-Version', this.protocolVersion);
    return headers;
  }

  async fetchWithRedirects(payload, signal, timeoutMs) {
    let url = this.url;
    let currentOrigin = new URL(url).origin;
    let includeCustom = true;
    for (let hop = 0; ; hop += 1) {
      let response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: this.requestHeaders(includeCustom),
          body: JSON.stringify(payload),
          signal,
          redirect: 'manual'
        });
      } catch (error) {
        if (error?.name === 'TimeoutError') {
          throw new Error(`MCP server did not respond within ${Math.round(timeoutMs / 1000)} seconds`);
        }
        throw new Error(`Could not reach MCP server at ${url}: ${error.message}`);
      }
      if (!REDIRECT_STATUSES.has(response.status)) return response;
      const location = response.headers.get('location') || '';
      try {
        await response.body?.cancel();
      } catch {}
      if (!location) throw new Error(`MCP server responded with ${response.status} without a redirect location`);
      let next;
      try {
        next = new URL(location, url);
      } catch {
        throw new Error('MCP server redirected to an invalid URL');
      }
      if (hop >= MAX_REDIRECTS) throw new Error('MCP server redirected too many times');
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        throw new Error('MCP server redirected to an unsupported protocol');
      }
      if (next.username || next.password) throw new Error('MCP server redirected to a URL with credentials');
      if (isBlockedHost(next.hostname)) throw new Error('MCP server redirected to a blocked host');
      const currentProtocol = new URL(url).protocol;
      if (currentProtocol === 'https:' && next.protocol === 'http:') {
        throw new Error('MCP server redirected from HTTPS to HTTP');
      }
      if (next.origin !== currentOrigin) {
        this.sessionId = '';
        includeCustom = false;
        currentOrigin = next.origin;
      }
      url = next.toString();
    }
  }

  async post(payload, id, timeoutMs) {
    const signal = AbortSignal.timeout(timeoutMs);
    const response = await this.fetchWithRedirects(payload, signal, timeoutMs);
    const session = response.headers.get('mcp-session-id');
    if (session) this.sessionId = session;

    if (!response.ok) {
      const text = await readResponseText(response, 64 * 1024).catch(() => '');
      throw new Error(`MCP server responded with ${response.status}${text ? `: ${text.slice(0, 500)}` : ''}`);
    }
    if (id === null) {
      try {
        await response.body?.cancel();
      } catch {}
      return null;
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    try {
      if (contentType.includes('text/event-stream')) return await readSseResult(response, id, signal);
      const text = await readResponseText(response);
      try {
        return JSON.parse(text);
      } catch {
        throw new Error('MCP server returned invalid JSON');
      }
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new Error(`MCP server did not respond within ${Math.round(timeoutMs / 1000)} seconds`);
      }
      throw error;
    }
  }

  async request(method, params, timeoutMs = DEFAULT_TIMEOUT_MS) {
    const id = ++this.nextId;
    const message = await this.post({ jsonrpc: '2.0', id, method, params }, id, timeoutMs);
    if (!message) throw new Error('MCP server returned an empty response');
    validateResponseMessage(message, id);
    if (message.error) throw rpcError(message.error);
    return message.result ?? {};
  }

  async notify(method, params) {
    await this.post({ jsonrpc: '2.0', method, params }, null, 30000);
  }

  async close() {
    if (!this.sessionId) return;
    const session = this.sessionId;
    this.sessionId = '';
    try {
      const headers = this.requestHeaders();
      headers.delete('Content-Type');
      headers.delete('Accept');
      headers.set('Mcp-Session-Id', session);
      const response = await fetch(this.url, {
        method: 'DELETE',
        headers,
        signal: AbortSignal.timeout(5000),
        redirect: 'manual'
      });
      try {
        await response.body?.cancel();
      } catch {}
    } catch {}
  }
}

class StdioTransport {
  constructor(config) {
    this.command = config.command;
    this.env = config.env || {};
    this.child = null;
    this.nextId = 0;
    this.pending = new Map();
    this.buffer = '';
    this.stderr = '';
    this.closed = false;
  }

  start() {
    if (this.closed) throw new Error('MCP server connection is closed');
    if (this.child) return;
    this.child = spawn(this.command, [], {
      shell: true,
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: { ...process.env, ...this.env },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.child.stdin.on('error', () => {});
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', chunk => this.receive(chunk));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', chunk => {
      this.stderr = (this.stderr + chunk).slice(-4000);
    });
    this.child.on('error', error => {
      if (this.closed) return;
      this.closed = true;
      this.child = null;
      this.failAll(`Could not start MCP server: ${error.message}`);
    });
    this.child.on('exit', (code, signal) => {
      if (this.closed) return;
      this.closed = true;
      this.child = null;
      const state = code !== null ? `code ${code}` : (signal || 'no code');
      const detail = this.stderr.trim()
        ? `: ${this.stderr.trim().split('\n').slice(-3).join(' ')}`
        : '';
      this.failAll(`MCP server exited with ${state}${detail}`);
    });
  }

  receive(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '').trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.stderr = (this.stderr + line).slice(-4000);
        continue;
      }
      this.handleMessage(message);
    }
  }

  handleMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(rpcError(message.error));
      else pending.resolve(message.result ?? {});
      return;
    }
    if (typeof message.method === 'string' && message.id !== undefined) {
      if (message.method === 'ping') {
        this.write({ jsonrpc: '2.0', id: message.id, result: {} });
      } else {
        this.write({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: `Method not supported: ${message.method}` }
        });
      }
    }
  }

  write(payload) {
    if (this.closed || !this.child || this.child.killed) throw new Error('MCP server is not running');
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  async request(method, params, timeoutMs = DEFAULT_TIMEOUT_MS) {
    this.start();
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP server did not respond within ${Math.round(timeoutMs / 1000)} seconds`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async notify(method, params) {
    this.start();
    this.write({ jsonrpc: '2.0', method, params });
  }

  failAll(message) {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error(message));
    }
    this.pending.clear();
  }

  async close() {
    this.closed = true;
    this.failAll('MCP server connection closed');
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.stdin.end();
    } catch {}
    if (process.platform === 'win32' && child.pid) {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
      return;
    }
    const pid = child.pid;
    const kill = signal => {
      try {
        if (pid) process.kill(-pid, signal);
        else child.kill(signal);
      } catch {
        try {
          child.kill(signal);
        } catch {}
      }
    };
    kill('SIGTERM');
    const timer = setTimeout(() => kill('SIGKILL'), 2000);
    timer.unref?.();
  }
}

export class McpConnection {
  constructor(config) {
    this.config = config;
    this.transport = config.transport === 'stdio' ? new StdioTransport(config) : new HttpTransport(config);
    this.initialized = false;
    this.initializing = null;
    this.serverInfo = null;
    this.protocolVersion = PROTOCOL_VERSION;
  }

  get closed() {
    return this.transport.closed === true;
  }

  timeoutMs() {
    const seconds = Number(this.config.timeout);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_TIMEOUT_MS;
  }

  async startInitialize() {
    try {
      const result = await this.transport.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO
      }, Math.min(this.timeoutMs(), 60000));
      this.serverInfo = result?.serverInfo && typeof result.serverInfo === 'object' ? result.serverInfo : null;
      if (typeof result?.protocolVersion === 'string' && result.protocolVersion) {
        this.protocolVersion = result.protocolVersion;
      }
      if (this.transport instanceof HttpTransport) this.transport.protocolVersion = this.protocolVersion;
      await this.transport.notify('notifications/initialized');
      this.initialized = true;
      return this.serverInfo;
    } finally {
      this.initializing = null;
    }
  }

  async initialize() {
    if (this.initialized) return this.serverInfo;
    if (!this.initializing) this.initializing = this.startInitialize();
    return this.initializing;
  }

  async listTools() {
    await this.initialize();
    const tools = [];
    let cursor = '';
    for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
      const result = await this.transport.request('tools/list', cursor ? { cursor } : {}, this.timeoutMs());
      if (Array.isArray(result?.tools)) {
        if (tools.length + result.tools.length > MAX_TOOLS) {
          throw new Error(`MCP server returned more than ${MAX_TOOLS} tools`);
        }
        tools.push(...result.tools);
      }
      const next = typeof result?.nextCursor === 'string' ? result.nextCursor : '';
      if (!next || next === cursor) break;
      cursor = next;
    }
    return tools;
  }

  async callTool(name, args) {
    await this.initialize();
    return this.transport.request('tools/call', {
      name,
      arguments: args && typeof args === 'object' && !Array.isArray(args) ? args : {}
    }, this.timeoutMs());
  }

  async close() {
    await this.transport.close();
  }
}
