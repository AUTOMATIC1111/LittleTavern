import { createIncludeReader, inlineIncludes } from './includes.js';

const styleIncludes = {
  label: 'style',
  unit: 'import',
  pattern: /^\s*@import\s+(?:url\(\s*)?(["'])([^"']+)\1\s*\)?\s*;\s*$/i,
  transform: text => (text.endsWith('\n') ? text.slice(0, -1) : text)
};

export async function inlineStyleImports(entry, publicRoot) {
  const result = await inlineIncludes(entry, publicRoot, styleIncludes);
  return { css: result.text, files: result.files };
}

export function createBaseStyleReader(publicRoot) {
  return createIncludeReader({
    ...styleIncludes,
    publicRoot,
    entry: 'style.css'
  });
}
