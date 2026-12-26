import { reactive, shallowRef } from 'vue';
import { deepEqual } from './primitives.js';
import { coerceFieldValue, normalizeFieldDescriptors, setValueAtPath, valueAtPath } from './setting-fields.js';

function sortedValue(value) {
  if (Array.isArray(value)) return value.map(sortedValue);
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) sorted[key] = sortedValue(value[key]);
    return sorted;
  }
  return value;
}

export function valuesEqual(left, right) {
  return deepEqual(sortedValue(left), sortedValue(right));
}

function cloneValue(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function pathParts(path) {
  if (Array.isArray(path)) return path.length > 0 ? path.map(part => String(part)) : null;
  if (typeof path !== 'string' || !path) return null;
  return path.split('.');
}

function pathKey(path) {
  const parts = pathParts(path);
  return parts ? JSON.stringify(parts) : '';
}

function hasAtPath(target, parts) {
  let current = target;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') return false;
    if (!Object.prototype.propertyIsEnumerable.call(current, part)) return false;
    current = current[part];
  }
  return true;
}

function deleteAtPath(target, parts) {
  if (!target || typeof target !== 'object') return;
  let current = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const next = current[parts[index]];
    if (!next || typeof next !== 'object') return;
    current = next;
  }
  delete current[parts[parts.length - 1]];
}

export function replaceObjectContents(target, source) {
  for (const key of Object.keys(target)) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) delete target[key];
  }
  for (const [key, value] of Object.entries(source)) {
    const current = target[key];
    if (value && typeof value === 'object' && !Array.isArray(value)
      && current && typeof current === 'object' && !Array.isArray(current)) {
      replaceObjectContents(current, value);
    } else {
      target[key] = cloneValue(value);
    }
  }
}

export function createSettingsController(options = {}) {
  const id = options.id;
  if (typeof id !== 'string' || !id) throw new Error('Settings controller requires an id');
  const descriptors = normalizeFieldDescriptors(options.fields);
  const normalize = typeof options.normalize === 'function' ? options.normalize : value => value;
  const save = typeof options.save === 'function' ? options.save : null;
  const debounceMs = Number.isFinite(options.debounceMs) ? Math.max(0, options.debounceMs) : 300;
  let applyHook = typeof options.onApply === 'function' ? options.onApply : null;
  let errorHook = typeof options.onError === 'function' ? options.onError : null;

  const initial = cloneValue(options.initial && typeof options.initial === 'object' ? options.initial : {});
  const normalizedInitial = normalize(cloneValue(initial));
  const applied = reactive(cloneValue(normalizedInitial));
  // Keep the draft identity stable; consumers hold this reference, so contents are replaced in place.
  const draft = reactive(cloneValue(normalizedInitial));
  const baseline = shallowRef(cloneValue(normalizedInitial));

  let disposed = false;
  let writeChain = Promise.resolve();
  const timers = new Map();

  function fieldFor(path) {
    const key = Array.isArray(path) ? path.join('.') : path;
    return descriptors.find(field => field.path === key) || null;
  }

  function enqueue(task) {
    const run = writeChain.then(task, task);
    writeChain = run.then(() => undefined, () => undefined);
    return run;
  }

  // Runs after every successful persist, including single-path commits; side effects belong here.
  function notifyApply(value, previous) {
    if (!applyHook) return;
    try {
      const result = applyHook(cloneValue(value), cloneValue(previous));
      if (result && typeof result.then === 'function') {
        result.catch(error => {
          if (errorHook) errorHook(error, null);
          else console.error('Settings onApply failed', error);
        });
      }
    } catch (error) {
      if (errorHook) errorHook(error, null);
      else console.error('Settings onApply failed', error);
    }
  }

  async function persist(value) {
    if (!save) return undefined;
    return save(cloneValue(value));
  }

  async function commitPathNow(path) {
    if (disposed) return false;
    const parts = pathParts(path);
    if (!parts) return false;
    const field = fieldFor(path);
    // Build from applied, not draft: a path commit must never persist other staged edits.
    const next = cloneValue(applied);
    if (field) {
      const coerced = coerceFieldValue(field, valueAtPath(draft, path));
      if (coerced === undefined) return false;
      setValueAtPath(next, path, coerced);
    } else if (!hasAtPath(draft, parts) || valueAtPath(draft, path) === undefined) {
      deleteAtPath(next, parts);
    } else {
      setValueAtPath(next, path, cloneValue(valueAtPath(draft, path)));
    }
    const staged = hasAtPath(draft, parts) ? cloneValue(valueAtPath(draft, path)) : undefined;
    const candidate = normalize(next);
    const previous = cloneValue(applied);
    const saved = await persist(candidate);
    const value = saved === undefined ? candidate : saved;
    replaceObjectContents(applied, value);
    baseline.value = cloneValue(value);
    const current = hasAtPath(draft, parts) ? valueAtPath(draft, path) : undefined;
    // Leave a newer edit made during the save staged instead of overwriting it.
    if (valuesEqual(current, staged)) {
      const committed = valueAtPath(value, path);
      if (committed === undefined) deleteAtPath(draft, parts);
      else setValueAtPath(draft, path, cloneValue(committed));
    }
    notifyApply(value, previous);
    return true;
  }

  function commitPath(path) {
    return enqueue(() => commitPathNow(path));
  }

  function cancelScheduled(resolveValue = false) {
    for (const entry of timers.values()) {
      clearTimeout(entry.timer);
      entry.resolve(resolveValue);
    }
    timers.clear();
  }

  const controller = {
    id,
    applied,
    draft,
    fields: descriptors,
    get baseline() {
      return baseline.value;
    },
    get disposed() {
      return disposed;
    },
    value(path) {
      return valueAtPath(draft, path);
    },
    appliedValue(path) {
      return valueAtPath(applied, path);
    },
    setValue(path, raw) {
      if (disposed) return false;
      const field = fieldFor(path);
      let value;
      if (field) {
        value = coerceFieldValue(field, raw);
        if (value === undefined) return false;
      } else if (raw === undefined) {
        const parts = pathParts(path);
        if (!parts || !hasAtPath(draft, parts)) return false;
        deleteAtPath(draft, parts);
        return true;
      } else {
        value = raw;
      }
      if (valuesEqual(valueAtPath(draft, path), value)) return false;
      return setValueAtPath(draft, path, cloneValue(value));
    },
    commitPath,
    async commitValue(path, raw) {
      if (disposed) return false;
      const field = fieldFor(path);
      if (field && coerceFieldValue(field, raw) === undefined) return false;
      controller.setValue(path, raw);
      if (valuesEqual(valueAtPath(draft, path), valueAtPath(applied, path))) return false;
      const committed = await commitPath(path);
      return committed !== false;
    },
    scheduleCommit(path) {
      if (disposed) return Promise.resolve(false);
      const key = pathKey(path);
      let entry = timers.get(key);
      if (entry) {
        clearTimeout(entry.timer);
      } else {
        let resolve;
        let reject;
        const promise = new Promise((resolvePromise, rejectPromise) => {
          resolve = resolvePromise;
          reject = rejectPromise;
        });
        entry = { path, promise, resolve, reject, timer: null };
        promise.catch(() => {});
      }
      // Do not unref this timer: Node 18 and 22 test runners treat an awaited debounce as pending when the event loop empties.
      entry.timer = setTimeout(() => {
        if (timers.get(key) === entry) timers.delete(key);
        commitPath(path).then(
          (value) => entry.resolve(value),
          (error) => {
            if (errorHook) {
              try {
                errorHook(error, path);
              } catch {}
            }
            entry.reject(error);
          }
        );
      }, debounceMs);
      timers.set(key, entry);
      return entry.promise;
    },
    flush(path) {
      const keys = path === undefined ? [...timers.keys()] : [pathKey(path)];
      const pending = [];
      for (const key of keys) {
        const entry = timers.get(key);
        if (!entry) continue;
        timers.delete(key);
        clearTimeout(entry.timer);
        pending.push(commitPath(entry.path).then(
          (value) => {
            entry.resolve(value);
            return value;
          },
          (error) => {
            entry.reject(error);
            throw error;
          }
        ));
      }
      return Promise.all(pending).then(async values => {
        await writeChain;
        return values;
      });
    },
    apply() {
      return enqueue(async () => {
        if (disposed) return false;
        cancelScheduled(false);
        const previous = cloneValue(applied);
        const candidate = normalize(cloneValue(draft));
        const saved = await persist(candidate);
        const value = saved === undefined ? candidate : saved;
        replaceObjectContents(applied, value);
        baseline.value = cloneValue(value);
        replaceObjectContents(draft, value);
        notifyApply(value, previous);
        return true;
      });
    },
    revert() {
      if (disposed) return;
      replaceObjectContents(draft, baseline.value);
    },
    changed(path) {
      return !valuesEqual(valueAtPath(draft, path), valueAtPath(baseline.value, path));
    },
    hasChanges() {
      return !valuesEqual(draft, baseline.value);
    },
    replaceAll(value) {
      if (disposed) return;
      const next = cloneValue(value && typeof value === 'object' ? value : {});
      replaceObjectContents(applied, next);
      replaceObjectContents(draft, next);
      baseline.value = cloneValue(next);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelScheduled(false);
    }
  };

  Object.defineProperty(controller, 'onApply', {
    enumerable: true,
    get: () => applyHook,
    set: handler => {
      applyHook = typeof handler === 'function' ? handler : null;
    }
  });

  Object.defineProperty(controller, 'onError', {
    enumerable: true,
    get: () => errorHook,
    set: handler => {
      errorHook = typeof handler === 'function' ? handler : null;
    }
  });

  return controller;
}
