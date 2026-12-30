import { computed, nextTick, reactive, toRaw, watch } from 'vue';
import { appOptions } from '../../public/app-options.js';
import { createDefaultContext } from '../../public/context.js';
import { bindApp } from '../../public/extension-core/services.js';
import { createBrowserEnvironment } from './browser-environment.js';

function harnessMessages(list) {
  return Array.isArray(list) ? list : list;
}

function defineComputed(state, name, definition) {
  const getter = typeof definition === 'function' ? definition : definition.get;
  const setter = typeof definition === 'object' ? definition.set : null;
  const value = setter
    ? computed({
      get: () => getter.call(state),
      set: next => setter.call(state, next)
    })
    : computed(() => getter.call(state));

  Object.defineProperty(state, name, {
    enumerable: true,
    configurable: true,
    get: () => value.value,
    set: setter ? next => { value.value = next; } : undefined
  });
}

function defineMethods(state) {
  for (const [name, method] of Object.entries(appOptions.methods || {})) {
    Object.defineProperty(state, name, {
      enumerable: true,
      configurable: true,
      writable: true,
      value: method.bind(state)
    });
  }
}

function installWatchers(state) {
  const stops = [];
  for (const [name, definition] of Object.entries(appOptions.watch || {})) {
    const handler = typeof definition === 'function' ? definition : definition.handler;
    const settings = typeof definition === 'object' ? definition : {};
    const watchOptions = { deep: settings.deep === true, immediate: settings.immediate === true };
    if (settings.flush) watchOptions.flush = settings.flush;
    stops.push(watch(
      () => state[name],
      (value, previous) => handler.call(state, value, previous),
      watchOptions
    ));
  }
  return stops;
}

export function createAppHarness(options = {}) {
  const environment = options.environment || createBrowserEnvironment(options.environmentOptions || {});
  const state = reactive(appOptions.data.call(null));
  const messageStore = reactive({ value: harnessMessages(state.messages) });
  Object.defineProperty(state, 'messages', {
    enumerable: true,
    configurable: true,
    get() {
      return messageStore.value;
    },
    set(value) {
      messageStore.value = harnessMessages(value);
    }
  });
  state.contextDoc = createDefaultContext();
  defineComputedProperties(state);
  defineMethods(state);

  Object.defineProperties(state, {
    $nextTick: { value: nextTick, configurable: true },
    $refs: { value: {}, writable: true, configurable: true },
    $el: { value: environment.document.createElement('div'), writable: true, configurable: true },
    $forceUpdate: { value: () => {}, configurable: true }
  });

  const stopWatchers = installWatchers(state);
  let disposed = false;

  async function dispose() {
    if (disposed) return;
    disposed = true;
    try {
      await appOptions.beforeUnmount?.call(state);
    } finally {
      for (const stop of stopWatchers) stop();
      if (state.characterLoadTimer) clearTimeout(state.characterLoadTimer);
      if (state.characterTokenTimer) clearTimeout(state.characterTokenTimer);
      for (const toast of state.activeToasts || []) {
        if (toast.timer) clearTimeout(toast.timer);
      }
      bindApp(null);
      environment.restore();
    }
  }

  const harness = {
    app: state,
    raw: toRaw(state),
    env: environment,
    dispose,
    nextTick: () => nextTick(),
    async settle() {
      await nextTick();
      await new Promise(resolve => setTimeout(resolve, 0));
      await nextTick();
    },
    request(method, path) {
      const wanted = String(method).toUpperCase();
      return environment.requests.find(item => item.method === wanted && item.path === path) || null;
    },
    requests(method, path) {
      const wanted = String(method).toUpperCase();
      return environment.requests.filter(item => item.method === wanted && item.path === path);
    }
  };

  if (options.mount !== false) {
    harness.ready = appOptions.mounted.call(state);
  } else {
    harness.ready = Promise.resolve();
  }

  return harness;
}

function defineComputedProperties(state) {
  for (const [name, definition] of Object.entries(appOptions.computed || {})) {
    defineComputed(state, name, definition);
  }
}
