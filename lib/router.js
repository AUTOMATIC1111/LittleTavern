import { sendJson } from './http.js';
import { MAX_BODY_BYTES, readJsonOrSend, requireAdmin, requireUser } from './route-helpers.js';

function createNode() {
  return { static: new Map(), param: null, wildcard: null, methods: new Map() };
}

function isParamSegment(segment) {
  return segment.startsWith(':') && segment.length > 1;
}

function isWildcardSegment(segment) {
  return segment.startsWith('*');
}

function routeMethodsFor(methods, method) {
  return methods.get(method) || methods.get('*') || null;
}

function requiredAuthFor(methodMaps) {
  let auth = null;
  for (const methods of methodMaps) {
    if (!methods) continue;
    for (const route of methods.values()) {
      if (route.options.auth === 'admin') return 'admin';
      if (route.options.auth === 'user') auth = 'user';
    }
  }
  return auth;
}

function allowedMethodsFor(methodMaps) {
  const allowed = new Set();
  for (const methods of methodMaps) {
    if (!methods) continue;
    for (const method of methods.keys()) {
      if (method !== '*') allowed.add(method);
    }
  }
  const order = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
  return order.filter(method => allowed.has(method))
    .concat([...allowed].filter(method => !order.includes(method)).sort());
}

export function createRouter(options = {}) {
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const exactRoutes = new Map();
  const root = createNode();

  function add(method, pattern, optionsOrHandler, maybeHandler) {
    const routeOptions = typeof optionsOrHandler === 'function' ? {} : (optionsOrHandler || {});
    const handler = typeof optionsOrHandler === 'function' ? optionsOrHandler : maybeHandler;
    if (typeof pattern !== 'string' || !pattern.startsWith('/')) {
      throw new Error(`Invalid route pattern: ${pattern}`);
    }
    if (typeof handler !== 'function') {
      throw new Error(`Missing handler for ${method} ${pattern}`);
    }
    const route = { method, options: routeOptions, handler };
    const segments = pattern.split('/').slice(1);
    if (pattern !== '/' && segments.some(segment => segment === '')) {
      throw new Error(`Route pattern contains an empty segment: ${pattern}`);
    }
    const parameterNames = new Set();
    for (const segment of segments) {
      let name = '';
      if (isWildcardSegment(segment)) name = segment.slice(1) || 'rest';
      else if (isParamSegment(segment)) name = segment.slice(1);
      if (!name) continue;
      if (parameterNames.has(name)) throw new Error(`Duplicate parameter name: ${name} in ${pattern}`);
      parameterNames.add(name);
    }
    const dynamic = segments.some(segment => isParamSegment(segment) || isWildcardSegment(segment));

    if (!dynamic) {
      let methods = exactRoutes.get(pattern);
      if (!methods) {
        methods = new Map();
        exactRoutes.set(pattern, methods);
      }
      if (methods.has(method)) throw new Error(`Duplicate route: ${method} ${pattern}`);
      methods.set(method, route);
      return;
    }

    let node = root;
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      if (isWildcardSegment(segment)) {
        if (index !== segments.length - 1) throw new Error(`Wildcard must be the last segment: ${pattern}`);
        const name = segment.slice(1) || 'rest';
        if (!node.wildcard) node.wildcard = { name, node: createNode() };
        else if (node.wildcard.name !== name) throw new Error(`Conflicting wildcard name: ${pattern}`);
        node = node.wildcard.node;
        continue;
      }
      if (isParamSegment(segment)) {
        const name = segment.slice(1);
        if (!node.param) node.param = { name, node: createNode() };
        else if (node.param.name !== name) throw new Error(`Conflicting parameter name: ${pattern}`);
        node = node.param.node;
        continue;
      }
      let child = node.static.get(segment);
      if (!child) {
        child = createNode();
        node.static.set(segment, child);
      }
      node = child;
    }
    if (node.methods.has(method)) throw new Error(`Duplicate route: ${method} ${pattern}`);
    node.methods.set(method, route);
  }

  function findStructural(node, segments, index, params) {
    if (index === segments.length) {
      return node.methods.size > 0 ? { node, params } : null;
    }
    const segment = segments[index];
    if (segment === '') return null;
    const staticChild = node.static.get(segment);
    if (staticChild) {
      const result = findStructural(staticChild, segments, index + 1, params);
      if (result) return result;
    }
    if (node.param) {
      return findStructural(node.param.node, segments, index + 1, { ...params, [node.param.name]: segment });
    }
    return null;
  }

  function findWildcard(node, segments, index, params) {
    // Wildcards require at least one remaining segment, and deeper prefixes and static branches beat parameter branches.
    if (index >= segments.length) return null;
    const segment = segments[index];
    if (segment !== '') {
      const staticChild = node.static.get(segment);
      if (staticChild) {
        const result = findWildcard(staticChild, segments, index + 1, params);
        if (result) return result;
      }
      if (node.param) {
        const result = findWildcard(node.param.node, segments, index + 1, { ...params, [node.param.name]: segment });
        if (result) return result;
      }
    }
    if (node.wildcard && node.wildcard.node.methods.size > 0) {
      return {
        node: node.wildcard.node,
        params: { ...params, [node.wildcard.name]: segments.slice(index).join('/') }
      };
    }
    return null;
  }

  function matchTrie(segments) {
    return findStructural(root, segments, 0, {}) || findWildcard(root, segments, 0, {});
  }

  async function dispatchRoute(route, params, pathname, request, response, url) {
    const context = {
      request,
      response,
      params,
      query: url.searchParams,
      pathname,
      body: undefined,
      user: null
    };
    if (route.options.auth === 'user') {
      const user = await requireUser(request, response);
      if (!user) return true;
      context.user = user;
    } else if (route.options.auth === 'admin') {
      const user = await requireAdmin(request, response);
      if (!user) return true;
      context.user = user;
    }
    if (route.options.body) {
      const parsed = await readJsonOrSend(request, response, maxBodyBytes);
      if (!parsed.ok) return true;
      context.body = parsed.body;
    }
    await route.handler(context);
    return true;
  }

  async function methodNotAllowed(request, response, methodMaps) {
    // Wrong-method requests to protected paths still authenticate with the strongest guard before returning 405.
    const auth = requiredAuthFor(methodMaps);
    if (auth === 'admin') {
      const user = await requireAdmin(request, response);
      if (!user) return true;
    } else if (auth === 'user') {
      const user = await requireUser(request, response);
      if (!user) return true;
    }
    const allowed = allowedMethodsFor(methodMaps);
    if (allowed.length > 0) response.setHeader('Allow', allowed.join(', '));
    sendJson(response, 405, { error: 'Method not allowed' });
    return true;
  }

  async function handle(request, response, url) {
    const pathname = url.pathname;
    const segments = pathname.split('/').slice(1);
    const exactMethods = exactRoutes.get(pathname);
    if (exactMethods) {
      const route = routeMethodsFor(exactMethods, request.method);
      if (route) return dispatchRoute(route, {}, pathname, request, response, url);
      if ([...exactMethods.values()].some(item => item.options.exactOnly)) {
        return methodNotAllowed(request, response, [exactMethods]);
      }
      // Fall back only to structural parameter routes, never wildcards, so the API catch-all cannot turn 405s into 404s.
      const structural = findStructural(root, segments, 0, {});
      if (!structural) return methodNotAllowed(request, response, [exactMethods]);
      const fallback = routeMethodsFor(structural.node.methods, request.method);
      if (fallback) return dispatchRoute(fallback, structural.params, pathname, request, response, url);
      return methodNotAllowed(request, response, [exactMethods, structural.node.methods]);
    }
    const matched = matchTrie(segments);
    if (matched) {
      const route = routeMethodsFor(matched.node.methods, request.method);
      if (route) return dispatchRoute(route, matched.params, pathname, request, response, url);
      return methodNotAllowed(request, response, [matched.node.methods]);
    }
    return false;
  }

  function method(methodName) {
    return (pattern, optionsOrHandler, maybeHandler) => add(methodName, pattern, optionsOrHandler, maybeHandler);
  }

  return {
    add,
    get: method('GET'),
    head: method('HEAD'),
    post: method('POST'),
    put: method('PUT'),
    patch: method('PATCH'),
    delete: method('DELETE'),
    all: method('*'),
    handle
  };
}
