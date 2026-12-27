import { app, BrowserWindow, clipboard, dialog, Menu, screen, shell } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Match Chrome's software rasterization: hardware GPU rasterization samples downscaled avatars with harsher aliasing.
app.disableHardwareAcceleration();
app.setAppUserModelId('com.littletavern.desktop');

const packagingDir = path.dirname(fileURLToPath(import.meta.url));
const defaultPort = 9123;
const defaultHost = '127.0.0.1';
const healthTimeoutMs = 30000;
const shutdownTimeoutMs = 4000;
const minWindowWidth = 800;
const minWindowHeight = 560;
const defaultWindowWidth = 1280;
const defaultWindowHeight = 860;

function findRepoRoot(start) {
  let current = start;
  while (true) {
    if (existsSync(path.join(current, 'server.js'))) return current;
    const parent = path.dirname(current);
    if (parent === current) throw new Error(`Could not find server.js above ${start}`);
    current = parent;
  }
}

const repoRoot = findRepoRoot(packagingDir);
const serverPath = path.join(repoRoot, 'server.js');
const iconPath = path.join(packagingDir, 'icon.ico');
const electronDataDir = path.join(repoRoot, 'cache', 'electron');
mkdirSync(electronDataDir, { recursive: true });
app.setPath('userData', electronDataDir);
app.setPath('sessionData', electronDataDir);

let mainWindow = null;
let serverProcess = null;
let serverOrigin = '';
let serverExited = false;
let quitting = false;
let windowStateTimer = null;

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

function originFor(host, port) {
  const value = connectHostFor(host);
  const formatted = value.includes(':') ? `[${value}]` : value;
  return `http://${formatted}:${port}`;
}

function requiredServedDirs() {
  const dirs = [
    path.resolve(repoRoot, 'public'),
    path.resolve(repoRoot, 'extensions')
  ];
  const configured = typeof process.env.TAVERN_EXTENSION_DIRS === 'string' ? process.env.TAVERN_EXTENSION_DIRS : '';
  for (const entry of configured.split(path.delimiter)) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const resolved = path.resolve(repoRoot, trimmed);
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
    const response = await fetch(`${origin}/api/server/check-dirs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dirs }),
      signal: AbortSignal.timeout(2000)
    });
    if (!response.ok) return 'unreachable';
    const data = await response.json().catch(() => null);
    if (data?.app !== 'little-tavern') return 'unreachable';
    return data.match === true ? 'match' : 'mismatch';
  } catch {
    return 'unreachable';
  }
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitForHealth(origin) {
  const deadline = Date.now() + healthTimeoutMs;
  while (Date.now() < deadline) {
    if (quitting) throw new Error('The app is quitting.');
    if (serverExited) throw new Error('The server exited before becoming ready.');
    try {
      const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {
    }
    await wait(150);
  }
  throw new Error('The server did not become ready in time.');
}

function forwardOutput(stream, target) {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() || '';
    for (const line of lines) {
      if (line) target.write(`[server] ${line}\n`);
    }
  });
  stream.on('end', () => {
    if (pending) target.write(`[server] ${pending}\n`);
  });
}

function startServer(port, host) {
  serverExited = false;
  const desktopExtensionsRoot = path.join(packagingDir, 'extensions');
  const extensionDirs = [process.env.TAVERN_EXTENSION_DIRS, desktopExtensionsRoot].filter(Boolean);
  const child = spawn(process.execPath, [serverPath], {
    cwd: repoRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      PORT: String(port),
      HOST: host,
      TLS_CERT: '',
      TLS_KEY: '',
      TAVERN_SHUTDOWN_STDIN: '1',
      TAVERN_EXTENSION_DIRS: extensionDirs.join(path.delimiter)
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  serverProcess = child;
  child.stdin?.on('error', () => {});
  forwardOutput(child.stdout, process.stdout);
  forwardOutput(child.stderr, process.stderr);
  child.once('error', error => {
    serverExited = true;
    if (serverProcess === child) serverProcess = null;
    console.error('Failed to start server', error);
  });
  child.once('exit', (code, signal) => {
    serverExited = true;
    if (serverProcess === child) serverProcess = null;
    if (quitting) return;
    const detail = signal ? `Server exited (${signal})` : `Server exited with code ${code}`;
    console.error(detail);
    if (!mainWindow) return;
    dialog.showErrorBox('Little Tavern server stopped', `The Little Tavern server stopped unexpectedly.\n\n${detail}`);
    quitting = true;
    app.quit();
  });
  return child;
}

function stopServer() {
  const child = serverProcess;
  serverProcess = null;
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise(resolve => {
    let settled = false;
    let forceTimer = null;
    let fallbackTimer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(forceTimer);
      clearTimeout(fallbackTimer);
      resolve();
    };
    forceTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
      }
      fallbackTimer = setTimeout(finish, 1000);
    }, shutdownTimeoutMs);
    forceTimer.unref();
    child.once('exit', finish);
    child.once('error', finish);
    try {
      if (child.stdin && !child.stdin.destroyed) child.stdin.end('shutdown\n');
      else child.kill('SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
      }
    }
  });
}

function isAppUrl(url) {
  try {
    return new URL(url).origin === serverOrigin;
  } catch {
    return false;
  }
}

function externalLink(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') return url;
  } catch {
  }
  return '';
}

function openExternal(url) {
  const link = externalLink(url);
  if (link) shell.openExternal(link).catch(() => {});
}

function windowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function readWindowState() {
  try {
    const parsed = JSON.parse(readFileSync(windowStatePath(), 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveWindowState(window) {
  if (!window || window.isDestroyed()) return;
  const bounds = window.getNormalBounds();
  const state = {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    isMaximized: window.isMaximized()
  };
  try {
    mkdirSync(app.getPath('userData'), { recursive: true });
    writeFileSync(windowStatePath(), JSON.stringify(state));
  } catch {
  }
}

function scheduleWindowStateSave() {
  clearTimeout(windowStateTimer);
  windowStateTimer = setTimeout(() => {
    windowStateTimer = null;
    saveWindowState(mainWindow);
  }, 300);
}

function displayForState(state) {
  if (
    !state
    || !Number.isFinite(state.x)
    || !Number.isFinite(state.y)
    || !Number.isFinite(state.width)
    || !Number.isFinite(state.height)
  ) {
    return null;
  }
  return screen.getAllDisplays().find(display => {
    const area = display.workArea;
    const overlapWidth = Math.min(state.x + state.width, area.x + area.width) - Math.max(state.x, area.x);
    const titleHeight = Math.min(state.height, 48);
    const titleOverlap = Math.min(state.y + titleHeight, area.y + area.height) - Math.max(state.y, area.y);
    return overlapWidth >= 100 && titleOverlap >= 24;
  }) || null;
}

function clampAxis(value, minimum, maximum) {
  const upper = Math.max(minimum, maximum);
  return Math.min(Math.max(value, minimum), upper);
}

function initialWindowBounds() {
  const saved = readWindowState();
  const display = displayForState(saved);
  const area = (display || screen.getPrimaryDisplay()).workArea;
  const savedWidth = Number.isFinite(saved?.width) ? Math.round(saved.width) : defaultWindowWidth;
  const savedHeight = Number.isFinite(saved?.height) ? Math.round(saved.height) : defaultWindowHeight;
  const width = Math.min(Math.max(minWindowWidth, savedWidth), Math.max(minWindowWidth, area.width));
  const height = Math.min(Math.max(minWindowHeight, savedHeight), Math.max(minWindowHeight, area.height));
  const isMaximized = saved?.isMaximized === true;
  if (display) {
    return {
      x: Math.round(clampAxis(saved.x, area.x, area.x + area.width - width)),
      y: Math.round(clampAxis(saved.y, area.y, area.y + area.height - height)),
      width,
      height,
      isMaximized
    };
  }
  return {
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
    width,
    height,
    isMaximized
  };
}

function buildContextMenu(params, ownerWindow) {
  const items = [];
  const flags = params.editFlags || {};
  const linkUrl = params.linkURL && !isAppUrl(params.linkURL) ? externalLink(params.linkURL) : '';
  if (linkUrl) {
    items.push({ label: 'Open Link in Browser', click: () => openExternal(linkUrl) });
    items.push({ label: 'Copy Link Address', click: () => clipboard.writeText(params.linkURL) });
  }
  const textItems = [];
  if (params.isEditable) {
    textItems.push({ role: 'undo', enabled: Boolean(flags.canUndo) });
    textItems.push({ role: 'redo', enabled: Boolean(flags.canRedo) });
    textItems.push({ type: 'separator' });
    textItems.push({ role: 'cut', enabled: Boolean(flags.canCut) });
    textItems.push({ role: 'copy', enabled: Boolean(flags.canCopy) });
    textItems.push({ role: 'paste', enabled: Boolean(flags.canPaste) });
    textItems.push({ role: 'delete', enabled: Boolean(flags.canDelete) });
    textItems.push({ type: 'separator' });
    textItems.push({ role: 'selectAll', enabled: Boolean(flags.canSelectAll) });
  } else if (params.selectionText) {
    textItems.push({ role: 'copy', enabled: Boolean(flags.canCopy) });
    textItems.push({ role: 'selectAll', enabled: Boolean(flags.canSelectAll) });
  }
  if (textItems.length > 0) {
    if (items.length > 0) items.push({ type: 'separator' });
    items.push(...textItems);
  }
  if (params.srcURL && params.mediaType === 'image') {
    if (items.length > 0) items.push({ type: 'separator' });
    items.push({ label: 'Copy Image', click: () => ownerWindow?.webContents.copyImageAt(params.x, params.y) });
    items.push({ label: 'Save Image As...', click: () => ownerWindow?.webContents.downloadURL(params.srcURL) });
  }
  return items.length > 0 ? Menu.buildFromTemplate(items) : null;
}

function handleShortcut(event, input, contents) {
  if (input.type !== 'keyDown') return;
  const key = input.key;
  const lower = key.toLowerCase();
  const primary = process.platform === 'darwin' ? input.meta : input.control;
  if (key === 'F5' && !input.alt) {
    event.preventDefault();
    if (input.shift) contents?.reloadIgnoringCache();
    else contents?.reload();
    return;
  }
  if (primary && lower === 'r' && !input.alt) {
    event.preventDefault();
    if (input.shift) contents?.reloadIgnoringCache();
    else contents?.reload();
    return;
  }
  if (key === 'F12' || (primary && input.shift && lower === 'i')) {
    event.preventDefault();
    contents?.toggleDevTools();
  }
}

function configureWebContents(contents) {
  if (contents.getType?.() !== 'window') return;
  contents.on('before-input-event', (event, input) => handleShortcut(event, input, contents));
  contents.on('context-menu', (event, params) => {
    const ownerWindow = BrowserWindow.fromWebContents(contents);
    const menu = buildContextMenu(params, ownerWindow);
    if (menu && ownerWindow) menu.popup({ window: ownerWindow });
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          icon: iconPath,
          backgroundColor: '#0f1115',
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
          }
        }
      };
    }
    openExternal(url);
    return { action: 'deny' };
  });
  contents.on('did-create-window', childWindow => {
    childWindow.setMenuBarVisibility?.(false);
    childWindow.setIcon?.(iconPath);
  });
  const guardNavigation = (event, legacyUrl) => {
    const url = event?.url || legacyUrl;
    if (isAppUrl(url)) return;
    event.preventDefault();
    if (event?.isMainFrame !== false) openExternal(url);
  };
  contents.on('will-navigate', guardNavigation);
  contents.on('will-redirect', (event, legacyUrl) => {
    const url = event?.url || legacyUrl;
    if (isAppUrl(url) || event?.isMainFrame === false) return;
    event.preventDefault();
  });
}

function createWindow() {
  const bounds = initialWindowBounds();
  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: minWindowWidth,
    minHeight: minWindowHeight,
    icon: iconPath,
    backgroundColor: '#0f1115',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => {
    if (!mainWindow) return;
    if (bounds.isMaximized) mainWindow.maximize();
    mainWindow.show();
  });
  mainWindow.on('resize', scheduleWindowStateSave);
  mainWindow.on('move', scheduleWindowStateSave);
  mainWindow.on('maximize', scheduleWindowStateSave);
  mainWindow.on('unmaximize', scheduleWindowStateSave);
  mainWindow.on('close', () => {
    clearTimeout(windowStateTimer);
    windowStateTimer = null;
    saveWindowState(mainWindow);
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.loadURL(serverOrigin);
}

async function start() {
  Menu.setApplicationMenu(null);
  loadEnv(repoRoot);
  const port = parseServerPort(process.env.PORT);
  const host = String(process.env.HOST ?? defaultHost).trim() || defaultHost;
  serverOrigin = originFor(host, port);
  app.on('web-contents-created', (event, contents) => configureWebContents(contents));
  if (quitting) return;
  if (!(await portInUse(port, host)) && await portAvailable(port, host)) {
    if (quitting) return;
    startServer(port, host);
    await waitForHealth(serverOrigin);
    if (quitting) return;
    createWindow();
    return;
  }
  if (quitting) return;
  const serverStatus = await checkExistingServer(serverOrigin, requiredServedDirs());
  if (quitting) return;
  if (serverStatus !== 'match') {
    const detail = serverStatus === 'mismatch'
      ? 'Port is in use by a Little Tavern server serving different directories.'
      : 'Port is in use by another application.';
    throw new Error(`Port ${port} is already taken. ${detail}`);
  }
  createWindow();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  app.on('before-quit', event => {
    if (quitting) return;
    quitting = true;
    if (!serverProcess) return;
    event.preventDefault();
    stopServer().finally(() => app.quit());
  });
  app.on('window-all-closed', () => {
    app.quit();
  });
  app.whenReady().then(start).catch(error => {
    if (quitting) return;
    dialog.showErrorBox('Little Tavern failed to start', error instanceof Error ? error.message : String(error));
    app.quit();
  });
}
