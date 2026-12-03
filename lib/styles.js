import fs from 'node:fs/promises';
import path from 'node:path';

const importPattern = /^\s*@import\s+(?:url\(\s*)?(["'])([^"']+)\1\s*\)?\s*;\s*$/i;

function isInside(root, target) {
  const relative = path.relative(root, target);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function resolveImport(from, spec, root) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(spec) || spec.startsWith('//')) {
    throw new Error(`Remote style imports are not supported: ${spec}`);
  }
  const target = spec.startsWith('/')
    ? path.join(root, spec.slice(1))
    : path.resolve(path.dirname(from), spec);
  if (!isInside(root, target)) throw new Error(`Style import is outside the public directory: ${spec}`);
  return target;
}

async function readStyleFile(file, root, files, stack) {
  const resolved = path.resolve(file);
  if (!isInside(root, resolved)) throw new Error(`Style file is outside the public directory: ${resolved}`);
  if (stack.has(resolved)) throw new Error(`Circular style import: ${resolved}`);
  stack.add(resolved);
  const stats = await fs.stat(resolved);
  files.push({ file: resolved, mtimeMs: stats.mtimeMs, size: stats.size });
  const source = await fs.readFile(resolved, 'utf8');
  const output = [];
  for (const line of source.split('\n')) {
    const match = line.match(importPattern);
    if (!match) {
      output.push(line);
      continue;
    }
    const imported = await readStyleFile(resolveImport(resolved, match[2], root), root, files, stack);
    output.push(imported.endsWith('\n') ? imported.slice(0, -1) : imported);
  }
  stack.delete(resolved);
  return output.join('\n');
}

async function filesUnchanged(files) {
  try {
    const stats = await Promise.all(files.map(entry => fs.stat(entry.file)));
    return stats.every((result, index) => (
      result.mtimeMs === files[index].mtimeMs && result.size === files[index].size
    ));
  } catch {
    return false;
  }
}

export async function inlineStyleImports(entry, publicRoot) {
  const root = path.resolve(publicRoot);
  const files = [];
  const css = await readStyleFile(path.resolve(entry), root, files, new Set());
  return { css, files };
}

export function createBaseStyleReader(publicRoot) {
  const root = path.resolve(publicRoot);
  let cache = null;
  return async function readBaseStyles() {
    if (cache && await filesUnchanged(cache.files)) return cache.css;
    const styles = await inlineStyleImports(path.join(root, 'style.css'), root);
    cache = styles;
    return styles.css;
  };
}
