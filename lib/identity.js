import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { STORAGE_ROOT } from './paths.js';
import { getUserRecord, toPublicUser } from './users.js';

export const USER_COOKIE = 'tavern_user';
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const SECRET_BYTES = 32;
const SECRET_FILE = path.join(STORAGE_ROOT, 'auth-secret');
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const SESSION_TOKEN = /^[A-Za-z0-9_-]+$/;
const SECURE_COOKIES = process.env.SECURE_COOKIES === '1';

let cachedSecret = null;
let secretLoad = null;

export function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    const value = part.slice(index + 1).trim();
    try {
      cookies[key] = decodeURIComponent(value);
    } catch {
      cookies[key] = value;
    }
  }
  return cookies;
}

function decodeSecret(text) {
  const value = Buffer.from(String(text ?? '').trim(), 'base64');
  if (value.length < SECRET_BYTES) throw new Error('Invalid storage/auth-secret');
  return value;
}

async function readExistingSecret() {
  try {
    return decodeSecret(await fs.readFile(SECRET_FILE, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeSecret() {
  await fs.mkdir(STORAGE_ROOT, { recursive: true });
  const generated = randomBytes(SECRET_BYTES);
  let handle = null;
  try {
    handle = await fs.open(SECRET_FILE, 'wx', 0o600);
    await handle.writeFile(`${generated.toString('base64')}\n`);
    await handle.close();
    handle = null;
    return generated;
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    if (error.code !== 'EEXIST') throw error;
    return decodeSecret(await fs.readFile(SECRET_FILE, 'utf8'));
  }
}

async function loadSecret(create) {
  if (cachedSecret) return cachedSecret;
  if (secretLoad) return secretLoad;
  if (!create) {
    secretLoad = readExistingSecret()
      .then(secret => {
        if (secret) cachedSecret = secret;
        return secret;
      })
      .finally(() => {
        secretLoad = null;
      });
    return secretLoad;
  }
  secretLoad = writeSecret()
    .then(secret => {
      cachedSecret = secret;
      return secret;
    })
    .finally(() => {
      secretLoad = null;
    });
  return secretLoad;
}

function signPayload(secret, payload) {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

function signaturesMatch(expected, actual) {
  const left = Buffer.from(String(expected));
  const right = Buffer.from(String(actual));
  return left.length === right.length && timingSafeEqual(left, right);
}

function sessionVersionOf(user) {
  return Number.isInteger(user?.sessionVersion) && user.sessionVersion >= 0 ? user.sessionVersion : 0;
}

export function isLoopbackHostname(hostname) {
  return LOOPBACK_HOSTNAMES.has(String(hostname ?? '').toLowerCase());
}

export function isLoopbackAddress(address) {
  const value = String(address ?? '').trim().toLowerCase();
  if (value === '::1') return true;
  if (value.startsWith('::ffff:')) return isLoopbackAddress(value.slice(7));
  const parts = value.split('.');
  return parts.length === 4
    && parts[0] === '127'
    && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

export async function resolveUser(request) {
  const cookies = parseCookies(request.headers.cookie);
  const token = cookies[USER_COOKIE];
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [id, expiryText, versionText, signature] = parts;
  if (!id || !/^\d+$/.test(expiryText) || !/^\d+$/.test(versionText) || !SESSION_TOKEN.test(signature)) return null;
  const expires = Number(expiryText);
  if (!Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000)) return null;
  let secret;
  try {
    secret = await loadSecret(false);
  } catch {
    return null;
  }
  if (!secret) return null;
  const payload = `${id}.${expiryText}.${versionText}`;
  if (!signaturesMatch(signPayload(secret, payload), signature)) return null;
  const record = await getUserRecord(id);
  if (!record || String(sessionVersionOf(record)) !== versionText) return null;
  return toPublicUser(record);
}

export function secureCookiesFor(request) {
  return SECURE_COOKIES || request.socket?.encrypted === true;
}

// Cookies are signed userId.expiry.sessionVersion; changing or removing a password bumps sessionVersion to sign out other browsers.
export async function setUserCookie(response, user, secure) {
  const secret = await loadSecret(true);
  const expires = Math.floor(Date.now() / 1000) + COOKIE_MAX_AGE_SECONDS;
  const version = sessionVersionOf(user);
  const payload = `${user.id}.${expires}.${version}`;
  const token = `${payload}.${signPayload(secret, payload)}`;
  const parts = [
    `${USER_COOKIE}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`
  ];
  if (secure) parts.push('Secure');
  response.setHeader('Set-Cookie', parts.join('; '));
}

export function clearUserCookie(response, secure) {
  const parts = [
    `${USER_COOKIE}=`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0'
  ];
  if (secure) parts.push('Secure');
  response.setHeader('Set-Cookie', parts.join('; '));
}
