import { reactive } from 'vue';
import { readExtensionData, writeExtensionData } from './extension-core/storage.js';
import { deleteOptionSource, setOptionSource } from './prompt-options.js';
import { normalizeFieldDescriptors, registerSettingFields, setValueAtPath, valueAtPath } from './setting-fields.js';
import { createSettingsController, valuesEqual } from './settings-controller.js';

export { valueAtPath, valuesEqual };

const editors = reactive([]);
let draftRegistrationDepth = 0;

export function suspendSettingsDraftRegistration() {
  draftRegistrationDepth += 1;
  let resumed = false;
  return () => {
    if (resumed) return;
    resumed = true;
    draftRegistrationDepth = Math.max(0, draftRegistrationDepth - 1);
  };
}

export async function defineSettings({
  id,
  defaults = {},
  normalize = value => value,
  save,
  onApply,
  secret,
  fields
} = {}) {
  const suspended = draftRegistrationDepth > 0;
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
  const effectiveDefaults = {};
  for (const [key, value] of Object.entries(defaults)) {
    effectiveDefaults[key] = value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  }
  for (const field of descriptors) {
    if (field.default === undefined) continue;
    setValueAtPath(effectiveDefaults, field.path, JSON.parse(JSON.stringify(field.default)));
  }

  let stored = {};
  try {
    stored = await readExtensionData(id);
  } catch (error) {
    console.error(`Failed to load settings definition for ${id}`, error);
  }

  const initial = {};
  for (const key of Object.keys(effectiveDefaults)) {
    initial[key] = Object.prototype.hasOwnProperty.call(stored, key)
      ? stored[key]
      : (effectiveDefaults[key] === undefined ? undefined : JSON.parse(JSON.stringify(effectiveDefaults[key])));
  }

  const controller = createSettingsController({
    id,
    initial,
    fields: descriptors,
    normalize,
    onApply,
    save: async value => {
      if (save) return save(value, stored);
      const current = await readExtensionData(id);
      const merged = { ...current, ...value };
      await writeExtensionData(id, merged);
      stored = merged;
      return undefined;
    }
  });

  if (suspended) return controller;

  setOptionSource(id, controller.applied, secret);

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
  if (draftRegistrationDepth > 0) {
    return {
      id: editor.id || '',
      hasChanges: () => false,
      changed: () => false,
      apply: async () => {},
      revert: () => {},
      dispose: () => {}
    };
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
