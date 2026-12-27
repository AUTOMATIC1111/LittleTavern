import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(appRoot, 'server.js');
const nodePath = path.join(appRoot, 'node.exe');
const defaultPort = 9123;
const defaultHost = '127.0.0.1';
const healthTimeoutMs = 30000;
const shutdownTimeoutMs = 4000;

function loadEnvFile(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (process.env[key] !== undefined) continue;
    let value = line.slice(separator + 1).trim();
    if (
      value.length >= 2
      && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
  return true;
}

function loadEnv(root) {
  if (loadEnvFile(path.join(root, 'env'))) return;
  loadEnvFile(path.join(root, 'env.default'));
}

function parseServerPort(value) {
  const port = Number(value === undefined || value === '' ? defaultPort : value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT value: ${value}`);
  }
  return port;
}

function connectHostFor(host) {
  const value = String(host || '').trim().replace(/^\[|\]$/g, '');
  if (!value || value === '0.0.0.0') return '127.0.0.1';
  if (value === '::') return '::1';
  return value;
}

function tlsEnabled() {
  const cert = String(process.env.TLS_CERT ?? '').trim();
  const key = String(process.env.TLS_KEY ?? '').trim();
  if (cert && key) return true;
  if (cert || key) throw new Error('TLS_CERT and TLS_KEY must both be set to enable HTTPS.');
  return false;
}

function originFor(host, port) {
  const value = connectHostFor(host);
  const formatted = value.includes(':') ? `[${value}]` : value;
  return `${tlsEnabled() ? 'https' : 'http'}://${formatted}:${port}`;
}

function isLoopbackHost(hostname) {
  const value = String(hostname || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!value) return false;
  if (value.startsWith('::ffff:')) return isLoopbackHost(value.slice(7));
  if (value === 'localhost' || value === '::1') return true;
  const parts = value.split('.');
  return parts.length === 4
    && parts[0] === '127'
    && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function requestJson(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const transport = parsed.protocol === 'https:' ? https : http;
    const body = options.body;
    const headers = { ...(options.headers || {}) };
    if (body !== undefined) headers['Content-Length'] = Buffer.byteLength(body);
    const requestOptions = {
      method: options.method || 'GET',
      headers,
      agent: false,
      signal: AbortSignal.timeout(options.timeout || 2000)
    };
    if (parsed.protocol === 'https:' && isLoopbackHost(parsed.hostname)) requestOptions.rejectUnauthorized = false;
    const request = transport.request(parsed, requestOptions, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('aborted', () => reject(new Error('Response aborted')));
      response.on('end', () => {
        let data = null;
        try {
          data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
        }
        resolve({
          ok: response.statusCode >= 200 && response.statusCode < 300,
          status: response.statusCode,
          data
        });
      });
    });
    request.on('error', reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

function requiredServedDirs() {
  const dirs = [
    path.resolve(appRoot, 'public'),
    path.resolve(appRoot, 'extensions')
  ];
  const configured = typeof process.env.TAVERN_EXTENSION_DIRS === 'string' ? process.env.TAVERN_EXTENSION_DIRS : '';
  for (const entry of configured.split(path.delimiter)) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const resolved = path.resolve(appRoot, trimmed);
    if (!dirs.includes(resolved)) dirs.push(resolved);
  }
  return dirs;
}

function portInUse(port, host) {
  return new Promise(resolve => {
    const socket = net.connect({ host: connectHostFor(host), port });
    const finish = inUse => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(500);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function portAvailable(port, host) {
  return new Promise(resolve => {
    const probe = net.createServer();
    const listenHost = String(host || defaultHost).trim().replace(/^\[|\]$/g, '') || defaultHost;
    probe.once('error', () => resolve(false));
    probe.listen(port, listenHost, () => {
      probe.close(error => resolve(!error));
    });
  });
}

async function checkExistingServer(origin, dirs) {
  try {
    const response = await requestJson(`${origin}/api/server/check-dirs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dirs }),
      timeout: 2000
    });
    if (!response.ok) return 'unreachable';
    const data = response.data;
    if (data?.app !== 'little-tavern') return 'unreachable';
    return data.match === true ? 'match' : 'mismatch';
  } catch {
    return 'unreachable';
  }
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitForHealth(origin, state) {
  const deadline = Date.now() + healthTimeoutMs;
  while (Date.now() < deadline) {
    if (state.exited) throw new Error(state.detail || 'The server exited before becoming ready.');
    try {
      const response = await requestJson(`${origin}/api/health`, { timeout: 1000 });
      if (response.ok) return;
    } catch {
    }
    await wait(150);
  }
  throw new Error('The server did not become ready in time.');
}

function openBrowser(url) {
  if (process.env.TAVERN_NO_BROWSER === '1') return;
  let command;
  let args;
  if (process.platform === 'win32') {
    command = 'rundll32.exe';
    args = ['url.dll,FileProtocolHandler', url];
  } else if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else {
    command = 'xdg-open';
    args = [url];
  }
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', () => {});
    child.unref();
  } catch {
  }
}

function startServer(port, host, origin) {
  return new Promise((resolve, reject) => {
    if (!existsSync(nodePath)) {
      reject(new Error(`Missing bundled Node runtime: ${nodePath}`));
      return;
    }
    const child = spawn(nodePath, [serverPath], {
      cwd: appRoot,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: host,
        TAVERN_SHUTDOWN_STDIN: '1'
      },
      stdio: ['pipe', 'inherit', 'inherit']
    });
    const state = { exited: false, detail: '' };
    let stopping = false;
    let ready = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      try {
        if (child.stdin && !child.stdin.destroyed) child.stdin.end('shutdown\n');
        else child.kill();
      } catch {
        try {
          child.kill();
        } catch {
        }
      }
      const force = setTimeout(() => {
        try {
          child.kill();
        } catch {
        }
      }, shutdownTimeoutMs);
      force.unref();
    };
    const onSignal = () => stop();
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    child.stdin?.on('error', () => {});
    child.once('error', error => {
      state.exited = true;
      state.detail = error.message;
      if (!ready) {
        process.removeListener('SIGINT', onSignal);
        process.removeListener('SIGTERM', onSignal);
        reject(error);
      }
    });
    child.once('exit', (code, signal) => {
      state.exited = true;
      state.detail = signal ? `Server exited (${signal})` : `Server exited with code ${code}`;
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
      if (!ready) {
        reject(new Error(state.detail));
        return;
      }
      if (!stopping && code) process.exitCode = code;
      resolve();
    });
    waitForHealth(origin, state).then(() => {
      if (state.exited) return;
      ready = true;
      openBrowser(origin);
    }).catch(error => {
      stop();
      if (!ready) reject(error);
    });
  });
}

async function main() {
  loadEnv(appRoot);
  const port = parseServerPort(process.env.PORT);
  const host = String(process.env.HOST ?? defaultHost).trim() || defaultHost;
  const origin = originFor(host, port);
  if (!(await portInUse(port, host)) && await portAvailable(port, host)) {
    await startServer(port, host, origin);
    return;
  }
  const serverStatus = await checkExistingServer(origin, requiredServedDirs());
  if (serverStatus === 'match') {
    openBrowser(origin);
    return;
  }
  const detail = serverStatus === 'mismatch'
    ? 'Port is in use by a Little Tavern server serving different directories.'
    : 'Port is in use by another application.';
  throw new Error(`Port ${port} is already taken. ${detail}`);
}

main().catch(error => {
  console.error(`Little Tavern failed to start: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
