const activeControllers = new Set();

export function createRequestController(response) {
  const controller = new AbortController();
  activeControllers.add(controller);
  const onClose = () => {
    if (!response.writableEnded) controller.abort();
  };
  response.on('close', onClose);
  return {
    controller,
    release() {
      response.off('close', onClose);
      activeControllers.delete(controller);
    }
  };
}

export function abortActiveRequests() {
  for (const controller of activeControllers) controller.abort();
}
