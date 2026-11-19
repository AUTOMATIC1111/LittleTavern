import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomicFile } from './atomic.js';
import { settingsPath } from './settings.js';
import { CONTEXT_FORMAT, createDefaultContext, normalizeContextDocument, serializeContextTemplate } from '../public/context.js';

export const CONTEXTS_FORMAT = 'littletavern.contexts';
export const CONTEXTS_VERSION = 1;
export const MAX_CONTEXTS = 64;
export const MAX_CONTEXT_NAME = 64;

export function contextPath(user) {
  const settings = settingsPath(user);
  return path.join(path.dirname(settings), 'context.json');
}

function contextName(value) {
  if (typeof value !== 'string') throw new Error('Context name is required');
  const name = value.trim();
  if (!name) throw new Error('Context name is required');
  if (name.length > MAX_CONTEXT_NAME) throw new Error(`Context name must be at most ${MAX_CONTEXT_NAME} characters`);
  return name;
}

function defaultContextEntry() {
  return { name: 'default', context: createDefaultContext() };
}

function readStoredInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { contexts: [], active: '' };
  if (raw.format === CONTEXT_FORMAT) {
    return { contexts: [{ name: 'default', context: raw }], active: 'default' };
  }
  return {
    contexts: raw.contexts && typeof raw.contexts === 'object' && !Array.isArray(raw.contexts) ? raw.contexts : [],
    active: typeof raw.active === 'string' ? raw.active : ''
  };
}

function normalizeContexts(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Contexts must be an object');
  }
  const source = input.contexts;
  let entries;

  if (Array.isArray(source)) {
    entries = source.map(entry => ({ name: entry?.name, context: entry?.context }));
  } else if (source && typeof source === 'object') {
    entries = Object.entries(source).map(([name, context]) => ({ name, context }));
  } else {
    throw new Error('Contexts must be an array');
  }

  if (entries.length > MAX_CONTEXTS) throw new Error(`At most ${MAX_CONTEXTS} context builders are supported`);

  const seen = new Set();
  const normalized = [];
  for (const entry of entries) {
    const name = contextName(entry.name);
    const key = name.toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate context name: ${name}`);
    seen.add(key);
    normalized.push({
      name,
      context: entry.context == null ? createDefaultContext() : normalizeContextDocument(entry.context)
    });
  }

  if (normalized.length === 0) normalized.push(defaultContextEntry());

  const requested = typeof input.active === 'string' ? input.active.trim() : '';
  const active = normalized.some(entry => entry.name === requested) ? requested : normalized[0].name;
  return { entries: normalized, active };
}

function storedDocument(entries, active) {
  const contexts = {};
  for (const entry of entries) contexts[entry.name] = serializeContextTemplate(entry.context);
  return {
    format: CONTEXTS_FORMAT,
    application: 'LittleTavern',
    version: CONTEXTS_VERSION,
    active,
    contexts
  };
}

export async function loadContexts(user) {
  let raw = null;
  try {
    raw = JSON.parse(await fs.readFile(contextPath(user), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  const input = readStoredInput(raw);
  const { entries, active } = normalizeContexts(input);
  return { contexts: entries, active };
}

export async function saveContexts(user, input) {
  const { entries, active } = normalizeContexts(input);
  await writeAtomicFile(contextPath(user), `${JSON.stringify(storedDocument(entries, active), null, 2)}\n`);
  return { contexts: entries, active };
}

export async function loadContext(user) {
  const { contexts, active } = await loadContexts(user);
  return (contexts.find(entry => entry.name === active) || contexts[0]).context;
}

export async function saveContext(user, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Context must be an object');
  }
  const normalized = normalizeContextDocument(input);
  const { contexts, active } = await loadContexts(user);
  const index = contexts.findIndex(entry => entry.name === active);
  if (index === -1) contexts[0] = { name: contexts[0].name, context: normalized };
  else contexts[index] = { name: contexts[index].name, context: normalized };
  await saveContexts(user, { contexts, active });
  return normalized;
}
