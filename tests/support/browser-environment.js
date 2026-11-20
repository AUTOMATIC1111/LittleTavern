class MemoryStorage {
  constructor() {
    this.values = new Map();
  }

  get length() {
    return this.values.size;
  }

  key(index) {
    return [...this.values.keys()][index] ?? null;
  }

  getItem(key) {
    const value = this.values.get(String(key));
    return value === undefined ? null : value;
  }

  setItem(key, value) {
    this.values.set(String(key), String(value));
  }

  removeItem(key) {
    this.values.delete(String(key));
  }

  clear() {
    this.values.clear();
  }
}

function classList() {
  const values = new Set();
  return {
    add(...names) {
      for (const name of names) values.add(name);
    },
    remove(...names) {
      for (const name of names) values.delete(name);
    },
    toggle(name, force) {
      const enabled = force === undefined ? !values.has(name) : Boolean(force);
      if (enabled) values.add(name);
      else values.delete(name);
      return enabled;
    },
    contains(name) {
      return values.has(name);
    }
  };
}

function createElement(tagName = 'div', documentState = null) {
  const node = {
    tagName: String(tagName).toUpperCase(),
    id: '',
    value: '',
    textContent: '',
    innerHTML: '',
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    offsetHeight: 0,
    offsetParent: {},
    style: {
      setProperty(name, value) {
        this[name] = value;
      },
      removeProperty(name) {
        delete this[name];
      }
    },
    classList: classList(),
    childNodes: [],
    children: [],
    parentNode: null,
    addEventListener() {},
    removeEventListener() {},
    appendChild(child) {
      this.children.push(child);
      this.childNodes.push(child);
      child.parentNode = this;
      if (documentState && child.id) documentState.elementsById.set(child.id, child);
      return child;
    },
    removeChild(child) {
      this.children = this.children.filter(item => item !== child);
      this.childNodes = this.childNodes.filter(item => item !== child);
      return child;
    },
    attachShadow() {
      const root = createElement('shadow-root', documentState);
      root.host = this;
      return root;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
    },
    scrollIntoView() {},
    setSelectionRange() {},
    focus() {},
    click() {},
    setAttribute() {},
    removeAttribute() {},
    closest() {
      return null;
    }
  };
  return node;
}

export function jsonResponse(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...(init.headers || {}) }
  });
}

export function streamResponse(events, init = {}) {
  const lines = (Array.isArray(events) ? events : [events])
    .map(event => (typeof event === 'string' ? event : JSON.stringify(event)))
    .join('\n');
  return new Response(`${lines}\n`, {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/x-ndjson', ...(init.headers || {}) }
  });
}

export function emptyResponse(status = 204) {
  return new Response(null, { status });
}

function matchesMethod(route, method) {
  return route.method === '*' || route.method === method;
}

function matchesPattern(pattern, request) {
  if (typeof pattern === 'string') return pattern === request.path;
  if (pattern instanceof RegExp) return pattern.test(request.path);
  if (typeof pattern === 'function') return Boolean(pattern(request));
  return false;
}

function toResponse(value) {
  if (value instanceof Response) return value;
  if (value === undefined || value === null) return emptyResponse();
  if (typeof value === 'string') return new Response(value, { headers: { 'content-type': 'text/plain' } });
  return jsonResponse(value);
}

export function createBrowserEnvironment(options = {}) {
  const baseUrl = options.baseUrl || 'http://localhost:9123';
  const routes = [];
  const requests = [];
  const listeners = new Map();
  const storage = new MemoryStorage();
  const documentState = { elementsById: new Map() };
  const state = {
    confirmResult: options.confirmResult ?? true,
    promptResult: options.promptResult ?? '',
    reloads: 0
  };

  const documentElement = createElement('html', documentState);
  const head = createElement('head', documentState);
  const body = createElement('body', documentState);

  const document = {
    documentElement,
    head,
    body,
    createElement(tagName) {
      return createElement(tagName, documentState);
    },
    getElementById(id) {
      return documentState.elementsById.get(String(id)) ?? null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
    removeEventListener() {}
  };

  const window = {
    innerWidth: options.innerWidth ?? 1280,
    innerHeight: options.innerHeight ?? 800,
    document,
    location: {
      href: `${baseUrl}/`,
      reload() {
        state.reloads += 1;
      }
    },
    localStorage: storage,
    matchMedia(query) {
      return {
        matches: false,
        media: String(query),
        addEventListener() {},
        removeEventListener() {}
      };
    },
    addEventListener(type, listener) {
      const list = listeners.get(type) || [];
      list.push(listener);
      listeners.set(type, list);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter(item => item !== listener));
    },
    confirm() {
      return state.confirmResult;
    },
    prompt() {
      return state.promptResult;
    }
  };

  function route(method, pattern, handler) {
    routes.push({ method: String(method).toUpperCase(), pattern, handler });
    return environment;
  }

  function findRoute(request) {
    for (let index = routes.length - 1; index >= 0; index -= 1) {
      const candidate = routes[index];
      if (matchesMethod(candidate, request.method) && matchesPattern(candidate.pattern, request)) return candidate;
    }
    return null;
  }

  async function fetch(input, init = {}) {
    const url = typeof input === 'string' ? input : input.url;
    const parsed = new URL(url, baseUrl);
    const method = String(init.method || input?.method || 'GET').toUpperCase();
    const headers = init.headers || input?.headers || {};
    const request = {
      url,
      path: parsed.pathname,
      search: parsed.searchParams,
      method,
      headers,
      body: init.body,
      signal: init.signal || input?.signal || null,
      json: null
    };
    if (typeof init.body === 'string') {
      try {
        request.json = JSON.parse(init.body);
      } catch {}
    }
    requests.push(request);
    const matched = findRoute(request);
    if (!matched) return jsonResponse({ error: `No handler for ${method} ${parsed.pathname}` }, { status: 500 });
    return toResponse(await matched.handler(request, environment));
  }

  const environment = {
    baseUrl,
    window,
    document,
    storage,
    state,
    requests,
    route,
    fetch,
    json: jsonResponse,
    stream: streamResponse,
    empty: emptyResponse,
    reloads() {
      return state.reloads;
    },
    restore() {}
  };

  const globals = [
    ['window', window],
    ['document', document],
    ['localStorage', storage],
    ['fetch', fetch],
    ['requestAnimationFrame', callback => setTimeout(() => callback(Date.now()), 0)],
    ['cancelAnimationFrame', handle => clearTimeout(handle)],
    ['Image', class FakeImage {
      set src(value) {
        this.currentSrc = value;
        setTimeout(() => this.onload?.(), 0);
      }
    }],
    ['FileReader', class FakeFileReader {
      readAsDataURL(blob) {
        Promise.resolve(blob.arrayBuffer())
          .then(buffer => {
            const base64 = Buffer.from(buffer).toString('base64');
            this.result = `data:${blob.type || 'application/octet-stream'};base64,${base64}`;
            this.onload?.();
          })
          .catch(error => {
            this.error = error;
            this.onerror?.(error);
          });
      }
    }]
  ];

  const previous = [];
  const previousCreateObjectUrl = URL.createObjectURL;
  const previousRevokeObjectUrl = URL.revokeObjectURL;

  for (const [name, value] of globals) {
    previous.push([name, Object.prototype.hasOwnProperty.call(globalThis, name), globalThis[name]]);
    globalThis[name] = value;
  }
  if (typeof URL.createObjectURL !== 'function') URL.createObjectURL = () => `blob:${baseUrl}/generated`;
  if (typeof URL.revokeObjectURL !== 'function') URL.revokeObjectURL = () => {};

  environment.restore = () => {
    for (const [name, existed, value] of previous.reverse()) {
      if (existed) globalThis[name] = value;
      else delete globalThis[name];
    }
    URL.createObjectURL = previousCreateObjectUrl;
    URL.revokeObjectURL = previousRevokeObjectUrl;
  };

  return environment;
}
