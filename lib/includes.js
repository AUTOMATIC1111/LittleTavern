import fs from 'node:fs/promises';
import path from 'node:path';

function isInside(root, target) {
  const relative = path.relative(root, target);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function resolveInclude(from, spec, root, options) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(spec) || spec.startsWith('//')) {
    throw new Error(`Remote ${options.label} ${options.unit}s are not supported: ${spec}`);
  }
  const target = spec.startsWith('/')
    ? path.join(root, spec.slice(1))
    : path.resolve(path.dirname(from), spec);
  if (!isInside(root, target)) {
    throw new Error(`${capitalize(options.label)} ${options.unit} is outside the public directory: ${spec}`);
  }
  return target;
}

async function readIncludeFile(file, root, files, stack, options) {
  const resolved = path.resolve(file);
  if (!isInside(root, resolved)) {
    throw new Error(`${capitalize(options.label)} file is outside the public directory: ${resolved}`);
  }
  if (stack.has(resolved)) throw new Error(`Circular ${options.label} ${options.unit}: ${resolved}`);
  stack.add(resolved);
  const stats = await fs.stat(resolved);
  files.push({ file: resolved, mtimeMs: stats.mtimeMs, size: stats.size });
  const source = await fs.readFile(resolved, 'utf8');
  const output = [];
  for (const line of source.split('\n')) {
    const match = line.match(options.pattern);
    if (!match) {
      output.push(line);
      continue;
    }
    const included = await readIncludeFile(resolveInclude(resolved, match[2], root, options), root, files, stack, options);
    output.push(options.transform ? options.transform(included, match) : included);
  }
  stack.delete(resolved);
  return output.join('\n');
}

export async function inlineIncludes(entry, publicRoot, options) {
  const root = path.resolve(publicRoot);
  const files = [];
  const text = await readIncludeFile(path.resolve(entry), root, files, new Set(), options);
  return { text, files };
}

async function filesUnchanged(files) {
  try {
    const stats = await Promise.all(files.map(entry => fs.stat(entry.file)));
    return stats.every((stat, index) => {
      const entry = files[index];
      return stat.mtimeMs === entry.mtimeMs && stat.size === entry.size;
    });
  } catch {
    return false;
  }
}

export function createIncludeReader(options) {
  const root = path.resolve(options.publicRoot);
  const entry = path.join(root, options.entry);
  let cache = null;
  return async function read() {
    if (cache && await filesUnchanged(cache.files)) return cache.value;
    const result = await inlineIncludes(entry, root, options);
    cache = {
      value: options.finish ? options.finish(result) : result.text,
      files: result.files
    };
    return cache.value;
  };
}
