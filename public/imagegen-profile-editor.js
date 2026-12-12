import { computed, reactive, shallowRef } from 'vue';
import { api as httpApi } from './http.js';
import { refreshImagegenStatus } from './extension-core/imagegen-status.js';
import { clone, defaultFor, fieldDefaults, hasOwn, uniqueName } from './imagegen-helpers.js';
import { deepEqual } from './primitives.js';
import { extensionPinId } from './quick-settings.js';
import { coerceFieldValue, registerSettingFields, setValueAtPath, valueAtPath } from './setting-fields.js';

export const IMAGEGEN_PROFILE_PIN_OWNER = 'imagegen-profiles';

function initialEditorState() {
  return {
    providers: [],
    connections: [],
    profiles: [],
    selectedName: '',
    originalName: '',
    draftName: '',
    draft: null,
    loaded: false,
    loading: true,
    saving: false,
    deleting: false,
    error: ''
  };
}

export const imagegenProfileEditor = reactive(initialEditorState());

const baseline = shallowRef(null);
let loadPromise = null;
let writeChain = Promise.resolve();
let disposeFields = () => {};
const commitTimers = new Map();

function providerMap() {
  return new Map(imagegenProfileEditor.providers.map(provider => [provider.id, provider]));
}

function connectionMap() {
  return new Map(imagegenProfileEditor.connections.map(connection => [connection.name, connection]));
}

export const imagegenProfileAvailableConnections = computed(() => (
  imagegenProfileEditor.connections.filter(connection => connection.available !== false)
));

export const imagegenProfileCurrentConnection = computed(() => (
  imagegenProfileEditor.draft ? connectionMap().get(imagegenProfileEditor.draft.connection) || null : null
));

export const imagegenProfileCurrentProvider = computed(() => {
  const connection = imagegenProfileCurrentConnection.value;
  if (!connection) return null;
  return providerMap().get(connection.provider) || null;
});

export const imagegenProfileParameterGroups = computed(() => {
  const groups = [];
  const byName = new Map();
  for (const field of imagegenProfileCurrentProvider.value?.parameters || []) {
    const name = field.group || 'Parameters';
    if (!byName.has(name)) {
      const group = { name, fields: [] };
      byName.set(name, group);
      groups.push(group);
    }
    byName.get(name).fields.push(field);
  }
  return groups;
});

export const imagegenProfileHasResolution = computed(() => (
  Boolean(imagegenProfileCurrentProvider.value?.resolution)
));

export function imagegenProfilePinId(path) {
  return extensionPinId(IMAGEGEN_PROFILE_PIN_OWNER, path);
}

function draftFor(connection, source) {
  const provider = providerMap().get(connection.provider);
  const params = fieldDefaults(provider?.parameters || []);
  if (source) {
    for (const field of provider?.parameters || []) {
      if (hasOwn(source.params, field.name)) params[field.name] = clone(source.params[field.name]);
    }
  }
  return {
    connection: connection.name,
    promptPrefix: source && typeof source.promptPrefix === 'string' ? source.promptPrefix : '',
    promptSuffix: source && typeof source.promptSuffix === 'string' ? source.promptSuffix : '',
    lockAspectRatio: source?.lockAspectRatio === true,
    params
  };
}

function snapshot() {
  return { draftName: imagegenProfileEditor.draftName, draft: imagegenProfileEditor.draft };
}

export function resetImagegenProfileBaseline() {
  baseline.value = clone(snapshot());
}

export function imagegenProfileHasChanges() {
  return Boolean(baseline.value) && !deepEqual(snapshot(), baseline.value);
}

export function imagegenProfileChanged(path) {
  if (!baseline.value) return false;
  return !deepEqual(valueAtPath(snapshot(), path), valueAtPath(baseline.value, path));
}

function paramsPayload(provider, params) {
  const result = {};
  for (const field of provider?.parameters || []) {
    let value = params?.[field.name];
    if (field.type === 'number' || field.type === 'integer') {
      if (value === '' || value === null || value === undefined) {
        value = field.nullable ? null : defaultFor(field);
      } else {
        value = Number(value);
      }
    } else if (field.type === 'boolean') {
      value = value === true;
    } else if (field.type === 'enum') {
      const option = (field.options || []).find(item => (
        Object.is(item.value, value) || String(item.value) === String(value)
      ));
      value = option ? option.value : defaultFor(field);
    } else {
      value = String(value ?? '');
    }
    result[field.name] = value;
  }
  return result;
}

function parameterFieldDescriptor(parameter) {
  const field = {
    path: `params.${parameter.name}`,
    label: parameter.label,
    description: parameter.description || '',
    type: parameter.type === 'integer' ? 'number' : parameter.type
  };
  if (parameter.type === 'integer') field.integer = true;
  if (Number.isFinite(parameter.min)) field.min = parameter.min;
  if (Number.isFinite(parameter.max)) field.max = parameter.max;
  if (Number.isFinite(parameter.step)) field.step = parameter.step;
  if (parameter.unit) field.unit = parameter.unit;
  if (parameter.placeholder) field.placeholder = parameter.placeholder;
  if (parameter.type === 'enum') {
    field.options = (parameter.options || []).map(option => ({ id: option.value, label: option.label }));
  }
  if ((parameter.type === 'number' || parameter.type === 'integer') && parameter.nullable) {
    field.emptyAs = null;
  }
  return field;
}

function profileFieldDescriptors() {
  const provider = imagegenProfileCurrentProvider.value;
  if (!provider) return [];
  const profileName = imagegenProfileEditor.originalName;
  const note = profileName ? `Applies to the "${profileName}" profile.` : '';
  function describe(text) {
    return [String(text || '').trim(), note].filter(Boolean).join(' ');
  }
  const fields = [
    {
      path: 'promptPrefix',
      label: 'Prompt prefix',
      type: 'textarea',
      rows: 3,
      description: describe('Added before the generated image prompt.')
    },
    {
      path: 'promptSuffix',
      label: 'Prompt suffix',
      type: 'textarea',
      rows: 3,
      description: describe('Added after the generated image prompt.')
    }
  ];
  if (provider.resolution) {
    fields.push({
      path: 'lockAspectRatio',
      label: 'Lock aspect ratio',
      type: 'boolean',
      description: describe('Ignore aspect ratio overrides and always use the profile resolution.')
    });
  }
  for (const parameter of provider.parameters || []) {
    const field = parameterFieldDescriptor(parameter);
    field.description = describe(field.description);
    fields.push(field);
  }
  return fields;
}

function registerProfileFields() {
  disposeFields();
  disposeFields = () => {};
  if (!imagegenProfileEditor.originalName) return;
  try {
    disposeFields = registerSettingFields({
      extensionId: IMAGEGEN_PROFILE_PIN_OWNER,
      fields: profileFieldDescriptors(),
      settings: imagegenProfileSettings
    });
  } catch (error) {
    imagegenProfileEditor.error = error.message;
  }
}

export const imagegenProfileSettings = {
  get draft() {
    return imagegenProfileEditor.draft;
  },
  value(path) {
    return valueAtPath(imagegenProfileEditor.draft, path);
  },
  setValue(path, raw) {
    const draft = imagegenProfileEditor.draft;
    if (!draft) return false;
    const field = profileFieldDescriptors().find(item => item.path === path);
    if (!field) return false;
    const coerced = coerceFieldValue(field, raw);
    if (coerced === undefined) return false;
    if (deepEqual(valueAtPath(draft, path), coerced)) return false;
    return setValueAtPath(draft, path, coerced);
  },
  changed(path) {
    return imagegenProfileChanged(['draft', ...path.split('.')]);
  },
  commitPath(path) {
    return enqueue(() => commitPathNow(path));
  },
  scheduleCommit(path) {
    let entry = commitTimers.get(path);
    if (entry) {
      clearTimeout(entry.timer);
    } else {
      let resolve;
      let reject;
      const promise = new Promise((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      entry = { promise, resolve, reject, timer: null };
      commitTimers.set(path, entry);
    }
    entry.timer = setTimeout(() => {
      commitTimers.delete(path);
      imagegenProfileSettings.commitPath(path).then(entry.resolve, entry.reject);
    }, 300);
    if (typeof entry.timer.unref === 'function') entry.timer.unref();
    return entry.promise;
  }
};

export function selectImagegenProfile(name) {
  const profile = imagegenProfileEditor.profiles.find(item => item.name === name);
  if (!profile) return false;
  const connection = connectionMap().get(profile.connection);
  if (!connection || connection.available === false || !providerMap().has(connection.provider)) {
    imagegenProfileEditor.error = 'The connection for this profile is not available.';
    return false;
  }
  imagegenProfileEditor.originalName = name;
  imagegenProfileEditor.selectedName = name;
  imagegenProfileEditor.draftName = name;
  imagegenProfileEditor.draft = draftFor(connection, profile);
  imagegenProfileEditor.error = '';
  resetImagegenProfileBaseline();
  registerProfileFields();
  return true;
}

export function startNewImagegenProfile() {
  const connection = imagegenProfileAvailableConnections.value[0];
  if (!connection) return false;
  imagegenProfileEditor.originalName = '';
  imagegenProfileEditor.selectedName = '';
  imagegenProfileEditor.draftName = uniqueName('New profile', imagegenProfileEditor.profiles.map(profile => profile.name));
  imagegenProfileEditor.draft = draftFor(connection, null);
  imagegenProfileEditor.error = '';
  resetImagegenProfileBaseline();
  registerProfileFields();
  return true;
}

export function changeImagegenProfileConnection(name) {
  const connection = connectionMap().get(name);
  if (!connection || !imagegenProfileEditor.draft) return false;
  imagegenProfileEditor.draft = draftFor(connection, null);
  imagegenProfileEditor.error = '';
  registerProfileFields();
  return true;
}

export function revertImagegenProfile() {
  if (!baseline.value) return;
  const value = clone(baseline.value);
  imagegenProfileEditor.draftName = value.draftName;
  imagegenProfileEditor.draft = value.draft;
  registerProfileFields();
}

async function reloadProfiles() {
  const data = await httpApi.imagegenProfiles();
  imagegenProfileEditor.profiles = Array.isArray(data?.profiles) ? data.profiles : [];
}

async function fetchProfileLists() {
  const [providersData, connectionsData, profilesData] = await Promise.all([
    httpApi.imagegenProviders(),
    httpApi.imagegenConnections(),
    httpApi.imagegenProfiles()
  ]);
  imagegenProfileEditor.providers = Array.isArray(providersData?.providers) ? providersData.providers : [];
  imagegenProfileEditor.connections = Array.isArray(connectionsData?.connections) ? connectionsData.connections : [];
  imagegenProfileEditor.profiles = Array.isArray(profilesData?.profiles) ? profilesData.profiles : [];
}

export async function refreshImagegenProfiles() {
  await fetchProfileLists();
  const state = imagegenProfileEditor;
  state.loaded = true;
  state.error = '';
  if (!state.originalName) return state;
  const profile = state.profiles.find(item => item.name === state.originalName);
  if (!profile) {
    if (state.profiles.length > 0) selectImagegenProfile(state.profiles[0].name);
    else startNewImagegenProfile();
    return state;
  }
  const connection = connectionMap().get(profile.connection);
  if (!connection) return state;
  if (!imagegenProfileHasChanges()) {
    selectImagegenProfile(profile.name);
    return state;
  }
  baseline.value = clone({ draftName: profile.name, draft: draftFor(connection, profile) });
  registerProfileFields();
  return state;
}

function replaceProfile(name, profile) {
  const index = imagegenProfileEditor.profiles.findIndex(item => item.name === name);
  if (index === -1) imagegenProfileEditor.profiles.push(profile);
  else imagegenProfileEditor.profiles.splice(index, 1, profile);
}

function enqueue(task) {
  const run = writeChain.then(task, task);
  writeChain = run.then(() => undefined, () => undefined);
  return run;
}

async function commitPathNow(path) {
  const draft = imagegenProfileEditor.draft;
  const name = imagegenProfileEditor.originalName;
  if (!draft || !name) return false;
  const value = valueAtPath(draft, path);
  let payload;
  if (path === 'promptPrefix' || path === 'promptSuffix') {
    payload = { [path]: String(value ?? '') };
  } else if (path === 'lockAspectRatio') {
    payload = { lockAspectRatio: value === true };
  } else if (path.startsWith('params.')) {
    payload = { params: { [path.slice('params.'.length)]: value } };
  } else {
    return false;
  }
  try {
    const data = await httpApi.updateImagegenProfile(name, payload);
    const saved = data?.profile;
    if (!saved) return false;
    replaceProfile(name, saved);
    const savedValue = clone(valueAtPath(saved, path));
    if (baseline.value?.draft) {
      const refreshed = clone(baseline.value);
      setValueAtPath(refreshed.draft, path, savedValue);
      baseline.value = refreshed;
    }
    if (!deepEqual(valueAtPath(draft, path), savedValue)) setValueAtPath(draft, path, savedValue);
    refreshImagegenStatus({ force: true }).catch(() => {});
    return true;
  } catch (error) {
    imagegenProfileEditor.error = error.message;
    throw error;
  }
}

export function commitImagegenProfilePath(path) {
  return enqueue(() => commitPathNow(path));
}

export async function applyImagegenProfile() {
  return enqueue(async () => {
    const state = imagegenProfileEditor;
    if (state.saving || !state.draft) return false;
    const name = state.draftName.trim();
    if (!name) {
      state.error = 'Profile name is required';
      throw new Error('Profile name is required');
    }
    state.saving = true;
    state.error = '';
    try {
      const payload = {
        name,
        connection: state.draft.connection,
        promptPrefix: state.draft.promptPrefix,
        promptSuffix: state.draft.promptSuffix,
        lockAspectRatio: state.draft.lockAspectRatio === true,
        params: paramsPayload(imagegenProfileCurrentProvider.value, state.draft.params)
      };
      const data = state.originalName
        ? await httpApi.updateImagegenProfile(state.originalName, payload)
        : await httpApi.createImagegenProfile(payload);
      await reloadProfiles();
      refreshImagegenStatus({ force: true }).catch(() => {});
      if (data?.profile?.name) selectImagegenProfile(data.profile.name);
      return true;
    } catch (error) {
      state.error = error.message;
      throw error;
    } finally {
      state.saving = false;
    }
  });
}

export async function deleteImagegenProfile() {
  return enqueue(async () => {
    const state = imagegenProfileEditor;
    if (!state.originalName || state.deleting) return false;
    state.deleting = true;
    state.error = '';
    try {
      await httpApi.deleteImagegenProfile(state.originalName);
      await reloadProfiles();
      refreshImagegenStatus({ force: true }).catch(() => {});
      if (state.profiles.length > 0) selectImagegenProfile(state.profiles[0].name);
      else startNewImagegenProfile();
      return true;
    } catch (error) {
      state.error = error.message;
      return false;
    } finally {
      state.deleting = false;
    }
  });
}

export async function ensureImagegenProfiles() {
  if (imagegenProfileEditor.loaded) return imagegenProfileEditor;
  if (loadPromise) return loadPromise;
  imagegenProfileEditor.loading = true;
  imagegenProfileEditor.error = '';
  loadPromise = (async () => {
    try {
      await fetchProfileLists();
      imagegenProfileEditor.loaded = true;
      return imagegenProfileEditor;
    } catch (error) {
      imagegenProfileEditor.error = error.message;
      throw error;
    } finally {
      imagegenProfileEditor.loading = false;
      loadPromise = null;
    }
  })();
  return loadPromise;
}

export function resetImagegenProfileEditor() {
  disposeFields();
  disposeFields = () => {};
  for (const entry of commitTimers.values()) {
    clearTimeout(entry.timer);
    entry.resolve(false);
  }
  commitTimers.clear();
  writeChain = Promise.resolve();
  loadPromise = null;
  baseline.value = null;
  Object.assign(imagegenProfileEditor, initialEditorState());
}
