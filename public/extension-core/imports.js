import { reactive } from 'vue';
import { byDeclaredOrder } from '../primitives.js';

export const importHandlers = reactive([]);
export const characterImportFormats = reactive([]);

export function declareCharacterImportFormats(extensions) {
  const formats = [];
  for (const extension of Array.isArray(extensions) ? extensions : []) {
    if (!extension || extension.enabled !== true || !Array.isArray(extension.characterImports)) continue;
    for (const declaration of extension.characterImports) {
      if (!declaration || typeof declaration.id !== 'string' || !declaration.id) continue;
      formats.push({
        extensionId: String(extension.id ?? ''),
        id: declaration.id,
        extensions: Array.isArray(declaration.extensions) ? declaration.extensions.filter(item => typeof item === 'string') : [],
        mimeTypes: Array.isArray(declaration.mimeTypes) ? declaration.mimeTypes.filter(item => typeof item === 'string') : []
      });
    }
  }
  characterImportFormats.splice(0, characterImportFormats.length, ...formats);
}

function validateImportHandler(handler) {
  if (!handler || typeof handler !== 'object' || Array.isArray(handler)) {
    throw new Error('Import handler must be an object');
  }
  if (typeof handler.id !== 'string' || !handler.id.trim()) {
    throw new Error('Import handler id is required');
  }
  if (typeof handler.handle !== 'function') {
    throw new Error('Import handler handle must be a function');
  }
  if (handler.accept !== undefined && typeof handler.accept !== 'function') {
    throw new Error('Import handler accept must be a function');
  }
  if (handler.inspect !== undefined && typeof handler.inspect !== 'function') {
    throw new Error('Import handler inspect must be a function');
  }
  if (handler.order !== undefined && !Number.isFinite(handler.order)) {
    throw new Error('Import handler order must be a number');
  }
  if (importHandlers.some(existing => existing.id === handler.id)) {
    throw new Error(`Duplicate import handler id: ${handler.id}`);
  }
  return {
    id: handler.id.trim(),
    accept: handler.accept,
    inspect: handler.inspect,
    handle: handler.handle,
    order: Number.isFinite(handler.order) ? handler.order : 0
  };
}

export function registerImportHandler(handler) {
  const entry = validateImportHandler(handler);
  importHandlers.push(entry);

  return () => {
    const index = importHandlers.indexOf(entry);
    if (index !== -1) importHandlers.splice(index, 1);
  };
}

export async function resolveImportHandler(file) {
  const ordered = importHandlers.slice().sort(byDeclaredOrder);

  for (const handler of ordered) {
    try {
      if (handler.accept && !(await handler.accept(file))) continue;
      if (handler.inspect && !(await handler.inspect(file))) continue;
      return handler;
    } catch (error) {
      console.error(`Import handler ${handler.id} could not inspect the file`, error);
    }
  }

  return null;
}
