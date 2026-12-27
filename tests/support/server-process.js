import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));

export async function spawnServerProcess(options = {}) {
  const storage = options.storage || await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-server-'));
  const createdCache = !options.cache && !options.env?.TAVERN_CACHE;
  const cache = options.cache || options.env?.TAVERN_CACHE || await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-cache-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: projectRoot,
    env: {
      ...process.env,
      TLS_CERT: '',
      TLS_KEY: '',
      SECURE_COOKIES: '',
      HOST: '127.0.0.1',
      PORT: '0',
      TAVERN_STORAGE: storage,
      TAVERN_CACHE: cache,
      TAVERN_NO_ASSET_DOWNLOADS: '1',
      ...(options.env || {})
    },
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const output = { stdout: '', stderr: '' };
  child.stdin?.on('error', () => {});
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { output.stdout += chunk; });
  child.stderr.on('data', chunk => { output.stderr += chunk; });

  const exit = new Promise(resolve => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });

  let settled = false;
  let check = () => {};
  const ready = new Promise((resolve, reject) => {
    check = () => {
      if (settled) return;
      const match = output.stdout.match(/listening on (https?):\/\/.+:(\d+)/);
      if (!match) return;
      settled = true;
      resolve({ port: Number(match[2]), secure: match[1] === 'https' });
    };
    child.on('exit', code => {
      if (settled) return;
      settled = true;
      reject(new Error(`Server exited with ${code}: ${output.stderr || output.stdout}`));
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`Server did not start in time: ${output.stderr || output.stdout}`));
    }, options.timeout || 15000);
    timer.unref();
  });
  child.stdout.on('data', () => check());
  check();
  ready.catch(() => {});

  const server = {
    child,
    storage,
    output,
    exit,
    createdStorage: !options.storage,
    async start() {
      const address = await ready;
      return {
        port: address.port,
        url: `${address.secure ? 'https' : 'http'}://127.0.0.1:${address.port}`
      };
    },
    async stop() {
      if (child.exitCode === null) {
        child.ref();
        child.kill();
        await exit;
      }
      child.stdin?.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      if (server.createdStorage) await fs.rm(storage, { recursive: true, force: true });
      if (createdCache) await fs.rm(cache, { recursive: true, force: true });
    }
  };
  return server;
}

export async function startServer(options = {}) {
  const processHandle = await spawnServerProcess(options);
  try {
    const address = await processHandle.start();
    return { ...processHandle, ...address };
  } catch (error) {
    await processHandle.stop();
    throw error;
  }
}

export function createServerPool(options = {}) {
  let shared = null;
  const killOnExit = () => {
    if (!shared) return;
    shared.then(server => {
      if (server.child.exitCode === null) server.child.kill();
    }).catch(() => {});
  };
  const acquire = async testOptions => {
    if (testOptions.fresh || process.env.TEST_FRESH_SERVER === '1') {
      const server = await startServer(testOptions.serverOptions || options);
      return { server, fresh: true };
    }
    if (!shared) {
      shared = startServer(options).then(server => {
        server.child.unref();
        if (typeof server.child.stdout?.unref === 'function') server.child.stdout.unref();
        if (typeof server.child.stderr?.unref === 'function') server.child.stderr.unref();
        return server;
      });
      process.once('exit', killOnExit);
    }
    return { server: await shared, fresh: false };
  };
  const close = async () => {
    process.off('exit', killOnExit);
    const pending = shared;
    shared = null;
    if (!pending) return;
    const server = await pending.catch(() => null);
    if (server) await server.stop();
  };
  return { acquire, close };
}
