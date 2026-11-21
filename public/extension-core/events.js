const listeners = new Map();

export function on(name, handler) {
  if (typeof name !== 'string' || !name) throw new Error('Event name is required');
  if (typeof handler !== 'function') throw new Error('Event handler must be a function');
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(handler);
  return () => off(name, handler);
}

export function off(name, handler) {
  const handlers = listeners.get(name);
  if (!handlers) return;
  handlers.delete(handler);
  if (handlers.size === 0) listeners.delete(name);
}

export function clear() {
  listeners.clear();
}

export function emit(name, payload) {
  const handlers = listeners.get(name);
  if (!handlers) return;
  for (const handler of [...handlers]) {
    try {
      handler(payload);
    } catch (error) {
      console.error(`Extension event handler failed for ${name}`, error);
    }
  }
}

export async function emitAsync(name, payload) {
  const handlers = listeners.get(name);
  if (!handlers) return;
  for (const handler of [...handlers]) {
    try {
      await handler(payload);
    } catch (error) {
      console.error(`Extension event handler failed for ${name}`, error);
    }
  }
}
