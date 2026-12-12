import { createHash } from 'node:crypto';
import { createIncludeReader, inlineIncludes } from './includes.js';

function indentLines(lines, indent) {
  if (!indent) return lines;
  return lines.map(line => (line ? indent + line : line));
}

const viewIncludes = {
  label: 'view',
  unit: 'include',
  pattern: /^([ \t]*)<!--\s*@include\s+([^\s>]+)\s*-->[ \t]*$/,
  transform(text, match) {
    const lines = text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return indentLines(lines, match[1]).join('\n');
  }
};

function viewEtag(files) {
  const signature = files
    .map(entry => `${entry.file}:${entry.size.toString(36)}:${Math.floor(entry.mtimeMs).toString(36)}`)
    .join('|');
  return `W/"${createHash('sha1').update(signature).digest('base64url')}"`;
}

export async function inlineViewIncludes(entry, publicRoot) {
  const result = await inlineIncludes(entry, publicRoot, viewIncludes);
  return { html: result.text, files: result.files };
}

export function createIndexReader(publicRoot) {
  return createIncludeReader({
    ...viewIncludes,
    publicRoot,
    entry: 'index.html',
    finish: result => ({ html: result.text, etag: viewEtag(result.files), files: result.files })
  });
}
