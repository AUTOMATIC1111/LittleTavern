import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomicFile } from './atomic.js';
import { settingsPath } from './settings.js';
import { normalizeContextDocument, serializeContextTemplate } from '../public/context.js';

export function contextPath(user) {
  const settings = settingsPath(user);
  return path.join(path.dirname(settings), 'context.json');
}

export async function loadContext(user) {
  try {
    const raw = await fs.readFile(contextPath(user), 'utf8');
    return normalizeContextDocument(JSON.parse(raw));
  } catch (error) {
    if (error.code === 'ENOENT') return normalizeContextDocument(null);
    if (error instanceof SyntaxError) return normalizeContextDocument(null);
    throw error;
  }
}

export async function saveContext(user, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Context must be an object');
  }
  const normalized = normalizeContextDocument(input);
  const template = serializeContextTemplate(normalized);
  await writeAtomicFile(contextPath(user), `${JSON.stringify(template, null, 2)}\n`);
  return normalized;
}
