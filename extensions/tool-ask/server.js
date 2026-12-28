import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STYLES_DIRECTORY = fileURLToPath(new URL('./styles', import.meta.url));
const STYLE_ID = /^[a-z0-9][a-z0-9-]*$/;
const CLASS_NAME = /^[a-z][a-z0-9-]*$/;
const CLASSES_COMMENT = /\/\*\s*@ask-classes\s+([^*]*?)\s*\*\//;
const BASE_COMMENT = /\/\*\s*@ask-base\b/;

let cachedSignature = '';
let cachedIndex = null;

function parseClasses(css) {
  const match = css.match(CLASSES_COMMENT);
  if (!match) return [];
  const classes = [];
  for (const value of match[1].split(/[,\s]+/)) {
    if (!value || !CLASS_NAME.test(value) || classes.includes(value)) continue;
    classes.push(value);
  }
  return classes;
}

async function computeSignature(files) {
  const parts = [];
  for (const name of files) {
    const stats = await fs.stat(path.join(STYLES_DIRECTORY, name));
    parts.push(`${name}:${stats.mtimeMs}:${stats.size}`);
  }
  return parts.join('|');
}

export async function buildStyleIndex() {
  const entries = await fs.readdir(STYLES_DIRECTORY, { withFileTypes: true });
  const files = entries
    .filter(entry => entry.isFile() && entry.name.endsWith('.css'))
    .map(entry => entry.name)
    .sort();
  const signature = await computeSignature(files);
  if (cachedIndex && signature === cachedSignature) return cachedIndex;

  const contents = await Promise.all(files.map(async name => ({
    name,
    css: await fs.readFile(path.join(STYLES_DIRECTORY, name), 'utf8')
  })));
  const available = new Set(files);
  const styles = [];

  for (const { name, css } of contents) {
    if (BASE_COMMENT.test(css)) continue;
    const id = name.slice(0, -'.css'.length);
    if (!STYLE_ID.test(id)) continue;
    const classes = parseClasses(css);
    const sheets = [];
    for (const className of classes) {
      const groupFile = `${className}.css`;
      if (available.has(groupFile)) sheets.push(`styles/${groupFile}`);
    }
    sheets.push(`styles/${name}`);
    styles.push({ id, classes, sheets });
  }

  cachedSignature = signature;
  cachedIndex = { styles };
  return cachedIndex;
}

export default async function handle(context) {
  const { method, path: routePath } = context;
  if (method === 'GET' && (routePath === '/styles' || routePath === '/styles/')) {
    return { json: await buildStyleIndex() };
  }
  return null;
}
