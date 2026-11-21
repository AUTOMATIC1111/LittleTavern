const queues = new Map();

export function serializeByKey(key, task) {
  const previous = queues.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tracked = run.then(() => undefined, () => undefined).finally(() => {
    if (queues.get(key) === tracked) queues.delete(key);
  });
  queues.set(key, tracked);
  return run;
}
