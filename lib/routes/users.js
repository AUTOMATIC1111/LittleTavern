import { addTutorialWispCard, loadSeraphinaCard, loadTutorialWispAvatar, loadTutorialWispCard } from '../starter-character.js';
import { createUser, deleteDeletedUser, deleteUser, findUserRecordForLogin, getAllowNewProfiles, getUserRecord, listAdminData, listUsers, recordUserLogin, restoreDeletedUser, toPublicUser, updateAllowNewProfiles, updateUserLoginVisibility, updateUserPassword, updateUserRole, validatePassword, verifyDummyPassword, verifyUserPassword } from '../users.js';
import { clearUserCookie, resolveUser, secureCookiesFor, setUserCookie } from '../identity.js';
import { sendJson } from '../http.js';
import { decodePathPart, readJsonOrSend, sendError } from '../route-helpers.js';
import { importCharacterCard } from '../characters.js';

const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_MS = 30_000;
const LOGIN_LOCKOUT_MS = 30_000;
const loginFailures = new Map();

function loginRateKey(request, userId) {
  return `${request.socket?.remoteAddress || ''}:${userId}`;
}

function reserveLoginAttempt(key, now = Date.now()) {
  let entry = loginFailures.get(key);
  if (entry && entry.lockedUntil) {
    if (entry.lockedUntil > now) return entry.lockedUntil - now;
    loginFailures.delete(key);
    entry = null;
  }
  if (entry && now - entry.firstAt > LOGIN_WINDOW_MS) {
    loginFailures.delete(key);
    entry = null;
  }
  if (!entry) entry = { count: 0, firstAt: now, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= LOGIN_MAX_FAILURES) entry.lockedUntil = now + LOGIN_LOCKOUT_MS;
  loginFailures.set(key, entry);
  if (loginFailures.size > 1000) {
    for (const [candidate, value] of loginFailures) {
      if (now - value.firstAt > LOGIN_WINDOW_MS && (!value.lockedUntil || value.lockedUntil <= now)) {
        loginFailures.delete(candidate);
      }
      if (loginFailures.size <= 500) break;
    }
  }
  return 0;
}

function clearLoginFailures(key) {
  loginFailures.delete(key);
}

export function registerUserRoutes(router) {
  router.get('/api/users', async ({ response }) => {
    const [users, allowNewProfiles] = await Promise.all([listUsers(), getAllowNewProfiles()]);
    sendJson(response, 200, {
      users: users.filter(user => !user.hiddenFromLogin),
      hasHiddenProfiles: users.some(user => user.hiddenFromLogin),
      allowNewProfiles
    });
  });

  router.post('/api/users', { body: true }, async ({ request, response, body }) => {
    try {
      const seraphina = body?.addSeraphina === true ? await loadSeraphinaCard() : null;
      const tutorialWispCard = body?.addTutorialWisp === true ? await loadTutorialWispCard() : null;
      const tutorialWispAvatar = tutorialWispCard ? await loadTutorialWispAvatar() : null;
      const user = await createUser(body?.name, { password: body?.password });
      if (seraphina) await importCharacterCard(user, seraphina);
      if (tutorialWispCard) {
        await addTutorialWispCard(user, {
          preloadedCard: tutorialWispCard,
          preloadedAvatar: tutorialWispAvatar,
          updatedAfter: seraphina ? Date.now() : undefined
        });
      }
      await setUserCookie(response, user, secureCookiesFor(request));
      sendJson(response, 201, { user });
    } catch (error) {
      sendError(response, error, 400);
    }
  });

  router.post('/api/users/select', { body: true }, async ({ request, response, body }) => {
    const genericLoginError = 'Incorrect username or password';
    let record = null;
    let fallbackLoginKey = 'unknown';
    if (typeof body?.userId === 'string' && body.userId) {
      record = await getUserRecord(body.userId);
      fallbackLoginKey = `id:${body.userId}`;
    } else {
      const identifier = typeof body?.username === 'string' ? body.username : (typeof body?.name === 'string' ? body.name : '');
      const trimmed = identifier.trim();
      if (trimmed) {
        record = await findUserRecordForLogin(trimmed);
        fallbackLoginKey = `name:${trimmed.toLowerCase()}`;
      }
    }
    const providedPassword = typeof body?.password === 'string' ? body.password : null;
    // Reserve the same rate budget and run dummy scrypt for unknown names so probes cannot bypass timing or lockout.
    if (!record) {
      const key = loginRateKey(request, fallbackLoginKey);
      const remaining = reserveLoginAttempt(key);
      if (remaining > 0) {
        response.setHeader('Retry-After', String(Math.ceil(remaining / 1000)));
        sendJson(response, 429, { error: 'Too many attempts. Try again later.' });
        return;
      }
      if (providedPassword !== null) await verifyDummyPassword(providedPassword);
      sendJson(response, 401, { error: genericLoginError });
      return;
    }
    if (record.password) {
      const key = loginRateKey(request, record.id);
      const remaining = reserveLoginAttempt(key);
      if (remaining > 0) {
        response.setHeader('Retry-After', String(Math.ceil(remaining / 1000)));
        sendJson(response, 429, { error: 'Too many attempts. Try again later.' });
        return;
      }
      const accepted = providedPassword !== null && await verifyUserPassword(record, providedPassword);
      if (!accepted) {
        sendJson(response, 401, { error: genericLoginError });
        return;
      }
      clearLoginFailures(key);
    }
    const updated = await recordUserLogin(record.id) || record;
    await setUserCookie(response, updated, secureCookiesFor(request));
    sendJson(response, 200, { user: toPublicUser(updated) });
  });

  router.delete('/api/users/select', async ({ request, response }) => {
    clearUserCookie(response, secureCookiesFor(request));
    sendJson(response, 200, { ok: true });
  });

  router.get('/api/admin/users', { auth: 'admin' }, async ({ response }) => {
    sendJson(response, 200, await listAdminData());
  });

  router.delete('/api/admin/users/:id', { auth: 'admin' }, async ({ response, user, params }) => {
    const profileId = decodePathPart(params.id, response, 'Invalid profile');
    if (profileId === null) return;
    try {
      const { removed, keptDirectory } = await deleteUser(user.id, profileId);
      sendJson(response, 200, {
        user: toPublicUser(removed),
        deletedUser: keptDirectory ? { handle: removed.handle, name: removed.name } : null
      });
    } catch (error) {
      sendError(response, error, 400);
    }
  });

  router.post('/api/admin/deleted-users/:handle/restore', { auth: 'admin' }, async ({ response, user, params }) => {
    const handle = decodePathPart(params.handle, response, 'Invalid profile');
    if (handle === null) return;
    try {
      const restored = await restoreDeletedUser(user.id, handle);
      sendJson(response, 200, { user: toPublicUser(restored) });
    } catch (error) {
      sendError(response, error, 400);
    }
  });

  router.delete('/api/admin/deleted-users/:handle', { auth: 'admin' }, async ({ response, user, params }) => {
    const handle = decodePathPart(params.handle, response, 'Invalid profile');
    if (handle === null) return;
    try {
      await deleteDeletedUser(user.id, handle);
      sendJson(response, 200, { ok: true, handle });
    } catch (error) {
      sendError(response, error, 400);
    }
  });

  router.put('/api/admin/users/:id/role', { auth: 'admin' }, async ({ request, response, user, params }) => {
    const profileId = decodePathPart(params.id, response, 'Invalid profile');
    if (profileId === null) return;
    const parsed = await readJsonOrSend(request, response);
    if (!parsed.ok) return;
    try {
      const updated = await updateUserRole(user.id, profileId, parsed.body?.role);
      sendJson(response, 200, { user: toPublicUser(updated) });
    } catch (error) {
      sendError(response, error, 400);
    }
  });

  router.put('/api/admin/settings', { auth: 'admin', body: true }, async ({ response, user, body }) => {
    try {
      const allowNewProfiles = await updateAllowNewProfiles(user.id, body?.allowNewProfiles);
      sendJson(response, 200, { allowNewProfiles });
    } catch (error) {
      sendError(response, error, 400);
    }
  });

  router.get('/api/me', async ({ request, response }) => {
    const user = await resolveUser(request);
    if (!user && request.headers.cookie) clearUserCookie(response, secureCookiesFor(request));
    sendJson(response, 200, { user: user || null });
  });

  router.put('/api/me/login-visibility', { auth: 'user', body: true }, async ({ response, user, body }) => {
    const hidden = typeof body?.hiddenFromLogin === 'boolean' ? body.hiddenFromLogin : body?.hidden;
    try {
      const updated = await updateUserLoginVisibility(user.id, hidden);
      sendJson(response, 200, { user: toPublicUser(updated) });
    } catch (error) {
      sendError(response, error, 400);
    }
  });

  router.put('/api/me/password', { auth: 'user', body: true }, async ({ request, response, user, body }) => {
    try {
      validatePassword(body?.password);
      const updated = await updateUserPassword(user.id, body.currentPassword, body.password);
      await setUserCookie(response, updated, secureCookiesFor(request));
      sendJson(response, 200, { user: toPublicUser(updated) });
    } catch (error) {
      sendError(response, error, 400);
    }
  });

  router.delete('/api/me/password', { auth: 'user', body: true }, async ({ request, response, user, body }) => {
    try {
      const updated = await updateUserPassword(user.id, body.currentPassword, null);
      await setUserCookie(response, updated, secureCookiesFor(request));
      sendJson(response, 200, { user: toPublicUser(updated) });
    } catch (error) {
      sendError(response, error, 400);
    }
  });
}
