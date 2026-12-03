import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const includePattern = /^([ \t]*)<!--\s*@include\s+([^\s>]+)\s*-->[ \t]*$/;

function isInside(root, target) {
  const relative = path.relative(root, target);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function resolveInclude(from, spec, root) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(spec) || spec.startsWith('//')) {
    throw new Error(`Remote view includes are not supported: ${spec}`);
  }
  const target = spec.startsWith('/')
    ? path.join(root, spec.slice(1))
    : path.resolve(path.dirname(from), spec);
  if (!isInside(root, target)) throw new Error(`View include is outside the public directory: ${spec}`);
  return target;
}

function indentLines(lines, indent) {
  if (!indent) return lines;
  return lines.map(line => (line ? indent + line : line));
}

async function readViewFile(file, root, files, stack) {
  const resolved = path.resolve(file);
  if (!isInside(root, resolved)) throw new Error(`View file is outside the public directory: ${resolved}`);
  if (stack.has(resolved)) throw new Error(`Circular view include: ${resolved}`);
  stack.add(resolved);
  const stats = await fs.stat(resolved);
  files.push({ file: resolved, mtimeMs: stats.mtimeMs, size: stats.size });
  const source = await fs.readFile(resolved, 'utf8');
  const output = [];
  for (const line of source.split('\n')) {
    const match = line.match(includePattern);
    if (!match) {
      output.push(line);
      continue;
    }
    const included = await readViewFile(resolveInclude(resolved, match[2], root), root, files, stack);
    const lines = included.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    output.push(...indentLines(lines, match[1]));
  }
  stack.delete(resolved);
  return output.join('\n');
}

export async function inlineViewIncludes(entry, publicRoot) {
  const root = path.resolve(publicRoot);
  const files = [];
  const html = await readViewFile(path.resolve(entry), root, files, new Set());
  return { html, files };
}

async function filesUnchanged(files) {
  try {
    for (const entry of files) {
      const stats = await fs.stat(entry.file);
      if (stats.mtimeMs !== entry.mtimeMs || stats.size !== entry.size) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function viewEtag(files) {
  const signature = files
    .map(entry => `${entry.file}:${entry.size.toString(36)}:${Math.floor(entry.mtimeMs).toString(36)}`)
    .join('|');
  return `W/"${createHash('sha1').update(signature).digest('base64url')}"`;
}

export function createIndexReader(publicRoot) {
  const root = path.resolve(publicRoot);
  let cache = null;
  return async function readIndex() {
    if (cache && await filesUnchanged(cache.files)) return cache;
    const view = await inlineViewIncludes(path.join(root, 'index.html'), root);
    cache = { html: view.html, etag: viewEtag(view.files), files: view.files };
    return cache;
  };
}
