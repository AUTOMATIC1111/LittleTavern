import { findUser } from './users.js';

export const USER_COOKIE = 'tavern_user';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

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

export async function resolveUser(request) {
  const cookies = parseCookies(request.headers.cookie);
  const id = cookies[USER_COOKIE];
  if (!id) return null;
  return findUser(id);
}

export function setUserCookie(response, userId, secure) {
  const parts = [
    `${USER_COOKIE}=${encodeURIComponent(userId)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${COOKIE_MAX_AGE}`
  ];
  if (secure) parts.push('Secure');
  response.setHeader('Set-Cookie', parts.join('; '));
}

export function clearUserCookie(response) {
  response.setHeader('Set-Cookie', `${USER_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}
