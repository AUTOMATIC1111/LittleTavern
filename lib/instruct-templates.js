import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { writeAtomicFile } from './atomic.js';
import { instructRoot } from './paths.js';
import { serializeByKey } from './serialize.js';
import {
  BUILTIN_INSTRUCT_TEMPLATES,
  extractInstructTemplate,
  normalizeInstructTemplate,
  serializeInstructTemplate
} from '../public/instruct-template.js';
import { isPlainObject } from './objects.js';
import { loadSettings, updateSettings } from './settings.js';

const MAX_TEMPLATES = 128;
const MAX_TEMPLATE_BYTES = 64 * 1024;
const TEMPLATE_FILE = /^[^\\/:*?"<>|\u0000-\u001f]+\.json$/;

function slugify(name) {
  const slug = String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (slug) return slug;
  const digest = createHash('sha1').update(String(name ?? '')).digest('hex').slice(0, 12);
  return `template-${digest}`;
}

function templateId(value) {
  const id = String(value ?? '').trim();
  if (!id || id.length > 100 || id === '.' || id === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(id)) {
    throw new Error('Invalid template id');
  }
  return id;
}

function builtinMap() {
  const map = new Map();
  for (const entry of BUILTIN_INSTRUCT_TEMPLATES) {
    map.set(entry.id, {
      id: entry.id,
      name: entry.template.name,
      builtin: true,
      template: normalizeInstructTemplate(entry.template)
    });
  }
  return map;
}

async function readTemplateFile(file, id) {
  const stats = await fs.stat(file);
  if (stats.size > MAX_TEMPLATE_BYTES) throw new Error(`Template ${id} is too large`);
  const raw = await fs.readFile(file, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Template ${id} contains invalid JSON`);
  }
  return normalizeInstructTemplate(parsed, id);
}

export async function listInstructTemplates(user) {
  const entries = builtinMap();
  let files = [];
  try {
    files = await fs.readdir(instructRoot(user), { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const userEntries = [];
  for (const file of files) {
    if (!file.isFile() || !TEMPLATE_FILE.test(file.name)) continue;
    const id = file.name.slice(0, -5);
    try {
      const template = await readTemplateFile(path.join(instructRoot(user), file.name), id);
      userEntries.push({
        id,
        name: template.name,
        builtin: false,
        template
      });
    } catch (error) {
      console.error(`Failed to read instruct template ${id}`, error);
    }
  }

  userEntries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of userEntries) entries.set(entry.id, entry);
  return [...entries.values()].sort((left, right) => {
    if (left.builtin !== right.builtin) return left.builtin ? 1 : -1;
    return left.name.localeCompare(right.name);
  });
}

export async function loadInstructTemplate(user, id) {
  const key = templateId(id);
  const file = path.join(instructRoot(user), `${key}.json`);
  try {
    const template = await readTemplateFile(file, key);
    return { id: key, name: template.name, builtin: false, template };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const builtin = builtinMap().get(key);
  if (!builtin) throw new Error(`Unknown instruct template: ${key}`);
  return builtin;
}

export async function saveInstructTemplate(user, input, originalId = '') {
  if (!isPlainObject(input)) throw new Error('Template must be an object');
  const template = normalizeInstructTemplate(input);
  const id = originalId ? templateId(originalId) : slugify(template.name);
  const existing = await listInstructTemplates(user);
  const userCount = existing.filter(entry => !entry.builtin).length;
  const isExisting = existing.some(entry => !entry.builtin && entry.id === id);
  if (!isExisting && userCount >= MAX_TEMPLATES) throw new Error(`At most ${MAX_TEMPLATES} templates are supported`);
  const serialized = `${JSON.stringify(serializeInstructTemplate(template), null, 4)}\n`;
  if (Buffer.byteLength(serialized, 'utf8') > MAX_TEMPLATE_BYTES) throw new Error('Template is too large');
  const file = path.join(instructRoot(user), `${id}.json`);
  await serializeByKey(file, async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeAtomicFile(file, serialized);
  });
  return { id, name: template.name, builtin: false, template };
}

export async function deleteInstructTemplate(user, id) {
  const key = templateId(id);
  const file = path.join(instructRoot(user), `${key}.json`);
  try {
    await fs.unlink(file);
  } catch (error) {
    if (error.code === 'ENOENT') {
      if (builtinMap().has(key)) throw new Error('Built-in templates cannot be deleted');
      throw new Error('Unknown instruct template');
    }
    throw error;
  }
  if (await loadActiveInstructTemplateId(user) === key) {
    await saveActiveInstructTemplate(user, '');
  }
}

export async function loadActiveInstructTemplateId(user) {
  const settings = await loadSettings(user);
  const value = settings.activeInstructTemplate;
  return typeof value === 'string' ? value : '';
}

export async function saveActiveInstructTemplate(user, id) {
  const value = id ? templateId(id) : '';
  await updateSettings(user, settings => {
    settings.activeInstructTemplate = value;
  });
  return value;
}

export async function importInstructTemplate(user, data, fileName = '') {
  if (!isPlainObject(data)) throw new Error('Template data must be an object');
  const template = extractInstructTemplate(data, fileName);
  return saveInstructTemplate(user, template);
}

export function exportInstructTemplate(entry) {
  return serializeInstructTemplate(entry.template);
}

export async function readInstructTemplate(user, id) {
  return loadInstructTemplate(user, id);
}
