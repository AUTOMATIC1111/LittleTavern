import { reactive, shallowRef } from 'vue';
import { readExtensionData, writeExtensionData } from './extension-core/storage.js';
import { deleteOptionSource, setOptionSource } from './prompt-options.js';
import { coerceFieldValue, normalizeFieldDescriptors, registerSettingFields, setValueAtPath, valueAtPath } from './setting-fields.js';

export { valueAtPath };

const editors = reactive([]);

function cloneValue(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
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

export async function defineSettings({
  id,
  defaults,
  normalize = value => value,
  save,
  onApply,
  secret,
  fields
} = {}) {
  if (typeof id !== 'string' || !id) throw new Error('Settings definition requires an id');
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) {
    throw new Error('Settings definition requires defaults');
  }
  if (typeof normalize !== 'function') throw new Error('Settings definition normalize must be a function');
  if (save !== undefined && typeof save !== 'function') throw new Error('Settings definition save must be a function');
  if (onApply !== undefined && typeof onApply !== 'function') throw new Error('Settings definition onApply must be a function');
  if (secret !== undefined && (!Array.isArray(secret) || secret.some(path => typeof path !== 'string' || !path.trim()))) {
    throw new Error('Settings definition secret must be an array of paths');
  }

  const descriptors = normalizeFieldDescriptors(fields);
  const fieldByPath = path => descriptors.find(field => field.path === path) || null;

  let stored = {};
  try {
    stored = await readExtensionData(id);
  } catch (error) {
    console.error(`Failed to load settings definition for ${id}`, error);
  }

  const initial = {};
  for (const key of Object.keys(defaults)) {
    initial[key] = Object.prototype.hasOwnProperty.call(stored, key) ? stored[key] : cloneValue(defaults[key]);
  }

  const applied = reactive(normalize(initial));
  const draft = reactive(cloneValue(applied));
  const baseline = shallowRef(cloneValue(applied));
  setOptionSource(id, applied, secret);

  let disposed = false;
  let writeChain = Promise.resolve();

  function enqueue(task) {
    const run = writeChain.then(task, task);
    writeChain = run.then(() => undefined, () => undefined);
    return run;
  }

  async function persist(value) {
    if (save) {
      await save(value, stored);
      return;
    }
    const current = await readExtensionData(id);
    const merged = { ...current, ...value };
    await writeExtensionData(id, merged);
    stored = merged;
  }

  async function commitPath(path) {
    return enqueue(async () => {
      if (disposed) return;
      const field = fieldByPath(path);
      if (!field) return;
      const coerced = coerceFieldValue(field, valueAtPath(draft, path));
      if (coerced === undefined) return;
      const next = cloneValue(applied);
      if (!setValueAtPath(next, path, coerced)) return;
      const value = normalize(next);
      await persist(value);
      replaceContents(applied, value);
      baseline.value = cloneValue(value);
      const committed = valueAtPath(value, path);
      if (!valuesEqual(valueAtPath(draft, path), committed)) setValueAtPath(draft, path, committed);
      if (onApply) onApply(value);
    });
  }

  const controller = {
    id,
    fields: descriptors,
    draft,
    applied,
    value(path) {
      return valueAtPath(draft, path);
    },
    setValue(path, raw) {
      if (disposed) return false;
      const field = fieldByPath(path);
      if (!field) return false;
      const coerced = coerceFieldValue(field, raw);
      if (coerced === undefined) return false;
      if (valuesEqual(valueAtPath(draft, path), coerced)) return false;
      return setValueAtPath(draft, path, coerced);
    },
    commitPath,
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
      return enqueue(async () => {
        if (disposed) return;
        const value = normalize(cloneValue(draft));
        replaceContents(draft, value);
        await persist(value);
        replaceContents(applied, value);
        baseline.value = cloneValue(value);
        if (onApply) onApply(value);
      });
    },
    revert() {
      replaceContents(draft, baseline.value);
    },
    dispose() {}
  };

  const registered = registerSettingsDraft(controller);
  const disposeDraft = registered.dispose;
  let disposeFields = () => {};
  try {
    disposeFields = descriptors.length > 0
      ? registerSettingFields({ extensionId: id, fields: descriptors, settings: registered })
      : () => {};
  } catch (error) {
    deleteOptionSource(id);
    disposeDraft();
    throw error;
  }

  registered.dispose = () => {
    disposed = true;
    disposeFields();
    deleteOptionSource(id);
    disposeDraft();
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
