import { emit as emitExtensionEvent } from './extension-core/events.js';
import { requireLlmRequestType } from './llm-request-types.js';

function requestFailure(method, path, message, status) {
  const error = new Error(`${method} ${path} failed: ${message}`);
  if (status) error.status = status;
  error.serverMessage = String(message ?? '');
  return error;
}

async function request(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw requestFailure(method, path, error?.message || 'Network request failed');
  }
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    throw requestFailure(method, path, data?.error || response.statusText || 'Request failed', response.status);
  }
  return data;
}

function jsonRequest(path, method, body) {
  return request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

function contentDispositionFilename(header) {
  const value = String(header ?? '');
  if (!value) return '';
  const extended = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(value);
  if (extended) {
    try {
      return decodeURIComponent(extended[1].trim().replace(/^"|"$/g, ''));
    } catch {}
  }
  const plain = /filename\s*=\s*"([^"]*)"/i.exec(value) || /filename\s*=\s*([^;]+)/i.exec(value);
  return plain ? plain[1].trim().replace(/^"|"$/g, '') : '';
}

async function downloadRequest(path) {
  const method = 'GET';
  let response;
  try {
    response = await fetch(path);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw requestFailure(method, path, error?.message || 'Network request failed');
  }
  if (!response.ok) {
    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await response.json().catch(() => null) : null;
    throw requestFailure(method, path, data?.error || response.statusText || 'Request failed', response.status);
  }
  return {
    blob: await response.blob(),
    filename: contentDispositionFilename(response.headers.get('content-disposition') || '')
  };
}

function characterPath(characterId, suffix = '') {
  return `/api/characters/${encodeURIComponent(characterId)}${suffix}`;
}

function collectionPath(base, options = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const suffix = params.toString();
  return suffix ? `${base}?${suffix}` : base;
}

function trashPath(record, suffix = '') {
  return `/api/trash/characters/${encodeURIComponent(record)}${suffix}`;
}

function encodedHeader(value) {
  try {
    return encodeURIComponent(String(value ?? ''));
  } catch {
    return '';
  }
}

export const api = {
  me: () => request('/api/me'),
  users: () => request('/api/users'),
  adminUsers: () => request('/api/admin/users'),
  setUserRole: (userId, role) => jsonRequest(`/api/admin/users/${encodeURIComponent(userId)}/role`, 'PUT', { role }),
  deleteUser: userId => jsonRequest(`/api/admin/users/${encodeURIComponent(userId)}`, 'DELETE'),
  restoreUser: handle => jsonRequest(`/api/admin/deleted-users/${encodeURIComponent(handle)}/restore`, 'POST', {}),
  permanentlyDeleteUser: handle => jsonRequest(`/api/admin/deleted-users/${encodeURIComponent(handle)}`, 'DELETE'),
  setAllowNewProfiles: allowNewProfiles => jsonRequest('/api/admin/settings', 'PUT', { allowNewProfiles }),
  createUser: (name, password, options = {}) => jsonRequest('/api/users', 'POST', {
    name,
    ...(password ? { password } : {}),
    addSeraphina: options.addSeraphina === true,
    addTutorialWisp: options.addTutorialWisp === true
  }),
  selectUser: (userId, password) => jsonRequest('/api/users/select', 'POST', password === undefined ? { userId } : { userId, password }),
  selectUserByName: (username, password) => jsonRequest('/api/users/select', 'POST', password === undefined ? { username } : { username, password }),
  setLoginVisibility: hiddenFromLogin => jsonRequest('/api/me/login-visibility', 'PUT', { hiddenFromLogin }),
  setPassword: password => jsonRequest('/api/me/password', 'PUT', { password }),
  changePassword: (currentPassword, password) => jsonRequest('/api/me/password', 'PUT', { currentPassword, password }),
  removePassword: currentPassword => jsonRequest('/api/me/password', 'DELETE', { currentPassword }),
  logout: () => jsonRequest('/api/users/select', 'DELETE'),
  characters: (options = {}) => request(collectionPath('/api/characters', options)),
  deletedCharacters: (options = {}) => request(collectionPath('/api/trash/characters', options)),
  deletedCharacter: record => request(trashPath(record)),
  restoreCharacter: record => jsonRequest(trashPath(record, '/restore'), 'POST'),
  purgeCharacter: record => jsonRequest(trashPath(record), 'DELETE'),
  characterMeta: characterId => request(characterPath(characterId, '/meta')),
  characterSettings: characterId => request(characterPath(characterId, '/settings')),
  saveCharacterSettings: (characterId, settings) => jsonRequest(characterPath(characterId, '/settings'), 'PUT', { settings }),
  character: characterId => request(characterPath(characterId)),
  characterExport: characterId => request(characterPath(characterId, '/export')),
  characterExportFormat: (characterId, format) => downloadRequest(characterPath(characterId, `/export/${encodeURIComponent(format)}`)),
  characterAssets: characterId => request(characterPath(characterId, '/assets')),
  createCharacter: character => jsonRequest('/api/characters', 'POST', character),
  importCharacter: (file, options = {}) => request('/api/characters/import', {
    method: 'POST',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-Card-Filename': encodedHeader(file.name),
      ...(options.duplicatePolicy ? { 'X-Card-Duplicate-Policy': options.duplicatePolicy } : {})
    },
    body: file
  }),
  updateCharacter: (characterId, character) => jsonRequest(characterPath(characterId), 'PUT', character),
  setCharacterLorebook: (characterId, lorebook) => jsonRequest(characterPath(characterId, '/lorebook'), 'PUT', { lorebook }),
  deleteCharacter: characterId => jsonRequest(characterPath(characterId), 'DELETE'),
  uploadCharacterImage: (characterId, blob, options = {}) => request(characterPath(characterId, '/images'), {
    method: 'POST',
    headers: {
      'Content-Type': blob.type || 'application/octet-stream',
      ...(options.id ? { 'X-Image-Id': options.id } : {})
    },
    body: blob
  }),
  deleteCharacterImage: (characterId, imageId) => jsonRequest(
    characterPath(characterId, `/images/${encodeURIComponent(imageId)}`),
    'DELETE'
  ),
  uploadAvatar: (characterId, file) => request(characterPath(characterId, '/avatar'), {
    method: 'PUT',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file
  }),
  removeAvatar: characterId => request(characterPath(characterId, '/avatar'), { method: 'DELETE' }),
  chats: characterId => request(characterPath(characterId, '/chats')),
  searchChats: (characterId, query) => request(collectionPath(characterPath(characterId, '/chats'), { search: query })),
  createChat: (characterId, payload = {}) => jsonRequest(characterPath(characterId, '/chats'), 'POST', payload),
  chat: (characterId, chatName) => request(characterPath(characterId, `/chats/${encodeURIComponent(chatName)}`)),
  chatDiagnostics: (characterId, chatName, ref, options = {}) => request(characterPath(
    characterId,
    `${options.archived ? '/archived-chats' : '/chats'}/${encodeURIComponent(chatName)}/diagnostics/${encodeURIComponent(ref)}`
  )),
  chatData: (characterId, chatName) => request(characterPath(characterId, `/chats/${encodeURIComponent(chatName)}/data`)),
  saveChatData: (characterId, chatName, data) => jsonRequest(characterPath(characterId, `/chats/${encodeURIComponent(chatName)}/data`), 'PUT', { data }),
  saveImageMetadata: images => jsonRequest('/api/image-metadata', 'POST', { images }),
  saveChat: (characterId, chatName, payload) => jsonRequest(characterPath(characterId, `/chats/${encodeURIComponent(chatName)}`), 'PUT', payload),
  renameChat: (characterId, chatName, name) => jsonRequest(characterPath(characterId, `/chats/${encodeURIComponent(chatName)}`), 'PATCH', { name }),
  deleteChat: (characterId, chatName) => jsonRequest(characterPath(characterId, `/chats/${encodeURIComponent(chatName)}`), 'DELETE'),
  archivedChats: characterId => request(characterPath(characterId, '/archived-chats')),
  searchArchivedChats: (characterId, query) => request(collectionPath(characterPath(characterId, '/archived-chats'), { search: query })),
  archivedChat: (characterId, chatName) => request(characterPath(characterId, `/archived-chats/${encodeURIComponent(chatName)}`)),
  restoreArchivedChat: (characterId, chatName) => jsonRequest(characterPath(characterId, `/archived-chats/${encodeURIComponent(chatName)}/restore`), 'POST', {}),
  deleteArchivedChat: (characterId, chatName) => jsonRequest(characterPath(characterId, `/archived-chats/${encodeURIComponent(chatName)}`), 'DELETE'),
  oldArchivedChats: days => request(collectionPath('/api/archived-chats', { olderThanDays: days })),
  deleteOldArchivedChats: days => jsonRequest(collectionPath('/api/archived-chats', { olderThanDays: days }), 'DELETE'),
  addGroupCharacter: (characterId, chatName, addedId, expectedRevision) => jsonRequest(
    characterPath(characterId, `/chats/${encodeURIComponent(chatName)}/group`),
    'POST',
    { characterId: addedId, expectedRevision }
  ),
  removeGroupCharacter: (characterId, chatName, removeId, expectedRevision) => jsonRequest(
    characterPath(characterId, `/chats/${encodeURIComponent(chatName)}/group/${encodeURIComponent(removeId)}/remove`),
    'POST',
    { expectedRevision }
  ),
  chatDownloadUrl: (characterId, chatName) => characterPath(characterId, `/chats/${encodeURIComponent(chatName)}/download`),
  providers: () => request('/api/providers'),
  visionSupport: (llmRequestType = '') => request(llmRequestType
    ? `/api/vision-support?type=${encodeURIComponent(llmRequestType)}`
    : '/api/vision-support'),
  backends: () => request('/api/backends'),
  saveProvider: (id, provider) => jsonRequest(`/api/providers/${encodeURIComponent(id)}`, 'PUT', provider),
  deleteProvider: id => jsonRequest(`/api/providers/${encodeURIComponent(id)}`, 'DELETE'),
  providerModels: (id, provider) => jsonRequest(`/api/providers/${encodeURIComponent(id)}/models`, 'POST', provider),
  testProvider: (id, provider) => jsonRequest(`/api/providers/${encodeURIComponent(id)}/test`, 'POST', provider),
  countTokens: payload => jsonRequest('/api/token-count', 'POST', payload),
  instructTemplates: () => request('/api/instruct-templates'),
  setActiveInstructTemplate: id => jsonRequest('/api/instruct-templates', 'PUT', { active: id }),
  saveInstructTemplate: (template, originalId = '') => jsonRequest('/api/instruct-templates', 'POST', { template, originalId }),
  deleteInstructTemplate: id => request(`/api/instruct-templates/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  importInstructTemplate: (data, fileName = '') => jsonRequest('/api/instruct-templates/import', 'POST', { data, fileName }),
  previewInstructTemplate: payload => jsonRequest('/api/instruct-templates/preview', 'POST', payload),
  probeProviderTemplate: id => jsonRequest(`/api/providers/${encodeURIComponent(id)}/template`, 'POST', {}),
  imagegenProviders: () => request('/api/imagegen/providers'),
  imagegenConnections: () => request('/api/imagegen/connections'),
  createImagegenConnection: connection => jsonRequest('/api/imagegen/connections', 'POST', connection),
  updateImagegenConnection: (name, connection) => jsonRequest(`/api/imagegen/connections/${encodeURIComponent(name)}`, 'PUT', connection),
  deleteImagegenConnection: name => jsonRequest(`/api/imagegen/connections/${encodeURIComponent(name)}`, 'DELETE'),
  imagegenProfiles: () => request('/api/imagegen/profiles'),
  createImagegenProfile: profile => jsonRequest('/api/imagegen/profiles', 'POST', profile),
  updateImagegenProfile: (name, profile) => jsonRequest(`/api/imagegen/profiles/${encodeURIComponent(name)}`, 'PUT', profile),
  deleteImagegenProfile: name => jsonRequest(`/api/imagegen/profiles/${encodeURIComponent(name)}`, 'DELETE'),
  imagegenGenerate: (payload, options = {}) => request('/api/imagegen/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: options.signal
  }),
  tools: () => request('/api/tools'),
  saveTools: (tools, options = {}) => jsonRequest('/api/tools', 'PUT', {
    tools,
    groups: options.groups || {},
    ...(options.characterId ? { characterId: options.characterId, overrides: options.overrides || {} } : {})
  }),
  llmRequestTypes: () => request('/api/llm-request-types'),
  saveLlmRequestRoute: (id, route) => jsonRequest(`/api/llm-request-types/${encodeURIComponent(id)}`, 'PUT', route),
  deleteLlmRequestRoute: id => jsonRequest(`/api/llm-request-types/${encodeURIComponent(id)}`, 'DELETE'),
  extensions: () => request('/api/extensions'),
  setExtension: (id, enabled) => jsonRequest(`/api/extensions/${encodeURIComponent(id)}`, 'PUT', { enabled }),
  setExtensions: updates => jsonRequest('/api/extensions', 'PUT', { extensions: updates }),
  uiSettings: () => request('/api/ui-settings'),
  saveUiSettings: settings => jsonRequest('/api/ui-settings', 'PUT', settings),
  fontSubsets: () => request('/api/fonts/subsets'),
  resolveFonts: families => jsonRequest('/api/fonts/resolve', 'POST', { families }),
  refreshFonts: () => jsonRequest('/api/fonts/refresh', 'POST', {}),
  clearFontCache: () => jsonRequest('/api/fonts/clear', 'POST', {}),
  contexts: () => request('/api/context'),
  saveContexts: payload => jsonRequest('/api/context', 'PUT', payload)
};

export async function streamGenerate(messages, signal, onEvent, requestOptions = {}) {
  const path = '/api/generate';
  const llmRequestType = requireLlmRequestType(requestOptions.llmRequestType);
  const body = { messages, ...requestOptions, llmRequestType };
  emitExtensionEvent('requestPrepared', {
    messages: body.messages,
    tools: body.tools,
    model: body.model,
    llmRequestType
  });
  let response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw requestFailure('POST', path, error?.message || 'Network request failed');
  }

  if (!response.ok) {
    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await response.json().catch(() => null) : null;
    throw requestFailure('POST', path, data?.error || response.statusText || 'Generation failed', response.status);
  }
  if (!response.body) throw requestFailure('POST', path, 'Generation stream is not available');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        onEvent(JSON.parse(line));
      }
    }

    buffer += decoder.decode();
    const tail = buffer.trim();
    if (tail) onEvent(JSON.parse(tail));
  } finally {
    reader.releaseLock();
  }
}
