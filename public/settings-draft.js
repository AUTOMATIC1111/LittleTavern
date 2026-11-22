import { reactive, shallowRef } from 'vue';
import { readExtensionData, writeExtensionData } from './extension-core/storage.js';
import { deleteOptionSource, setOptionSource } from './prompt-options.js';

const editors = reactive([]);

function cloneValue(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

export function valueAtPath(value, path) {
  if (path === undefined || path === null || path === '') return value;
  const parts = Array.isArray(path) ? path : String(path).split('.');
  let current = value;
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    current = current[part];
  }
  return current;
}

export function valuesEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function replaceContents(target, source) {
  for (const key of Object.keys(target)) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) delete target[key];
  }
  for (const [key, value] of Object.entries(source)) {
    const current = target[key];
    if (value && typeof value === 'object' && !Array.isArray(value)
      && current && typeof current === 'object' && !Array.isArray(current)) {
      replaceContents(current, value);
    } else {
      target[key] = cloneValue(value);
    }
  }
}

export async function openSettingsDraft({
  id,
  defaults,
  normalize = value => value,
  save,
  onApply,
  secret
} = {}) {
  if (typeof id !== 'string' || !id) throw new Error('Settings draft requires an id');
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) {
    throw new Error('Settings draft requires defaults');
  }
  if (typeof normalize !== 'function') throw new Error('Settings draft normalize must be a function');
  if (save !== undefined && typeof save !== 'function') throw new Error('Settings draft save must be a function');
  if (onApply !== undefined && typeof onApply !== 'function') throw new Error('Settings draft onApply must be a function');
  if (secret !== undefined && (!Array.isArray(secret) || secret.some(path => typeof path !== 'string' || !path.trim()))) {
    throw new Error('Settings draft secret must be an array of paths');
  }

  let stored = {};
  try {
    stored = await readExtensionData(id);
  } catch (error) {
    console.error(`Failed to load settings draft for ${id}`, error);
  }

  const initial = {};
  for (const key of Object.keys(defaults)) {
    initial[key] = Object.prototype.hasOwnProperty.call(stored, key) ? stored[key] : cloneValue(defaults[key]);
  }

  const applied = reactive(normalize(initial));
  const draft = reactive(cloneValue(applied));
  const baseline = shallowRef(cloneValue(applied));
  setOptionSource(id, applied, secret);

  const controller = {
    id,
    draft,
    applied,
    hasChanges() {
      return !valuesEqual(draft, baseline.value);
    },
    changed(path) {
      return !valuesEqual(valueAtPath(draft, path), valueAtPath(baseline.value, path));
    },
    reset() {
      baseline.value = cloneValue(applied);
      replaceContents(draft, baseline.value);
    },
    async apply() {
      const value = normalize(cloneValue(draft));
      replaceContents(draft, value);
      if (save) {
        await save(value, stored);
      } else {
        const current = await readExtensionData(id);
        await writeExtensionData(id, { ...current, ...value });
      }
      replaceContents(applied, value);
      baseline.value = cloneValue(value);
      if (onApply) onApply(value);
    },
    revert() {
      replaceContents(draft, baseline.value);
    }
  };

  const registered = registerSettingsDraft(controller);
  const dispose = registered.dispose;
  registered.dispose = () => {
    deleteOptionSource(id);
    dispose();
  };
  return registered;
}

export function registerSettingsDraft(editor) {
  if (!editor
    || typeof editor.hasChanges !== 'function'
    || typeof editor.apply !== 'function'
    || typeof editor.revert !== 'function') {
    throw new Error('Settings draft requires hasChanges, apply, and revert functions');
  }

  const index = editor.id ? editors.findIndex(item => item.id === editor.id) : -1;
  if (index !== -1) editors.splice(index, 1);
  editors.push(editor);

  let disposed = false;
  const dispose = editor.dispose;
  editor.dispose = () => {
    if (disposed) return;
    disposed = true;
    const current = editors.indexOf(editor);
    if (current !== -1) editors.splice(current, 1);
    if (typeof dispose === 'function') dispose.call(editor);
  };
  return editor;
}

export function settingsDraftsHaveChanges() {
  return editors.some(editor => editor.hasChanges());
}

export async function applySettingsDrafts() {
  const errors = [];
  for (const editor of [...editors]) {
    if (!editor.hasChanges()) continue;
    try {
      await editor.apply();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw errors[0];
}

export function revertSettingsDrafts() {
  for (const editor of [...editors]) {
    if (!editor.hasChanges()) continue;
    editor.revert();
  }
}

export function clearSettingsDrafts() {
  while (editors.length > 0) {
    const editor = editors[0];
    if (typeof editor.dispose === 'function') {
      editor.dispose();
      continue;
    }
    editors.splice(0, 1);
  }
}
