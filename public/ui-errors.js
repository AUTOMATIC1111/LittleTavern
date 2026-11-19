function messageOf(error) {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return 'Unknown error';
}

export function installUiErrorHandlers(options = {}) {
  const { app = null, notify = null, target = globalThis.window, logger = console } = options;

  const report = (title, error, detail) => {
    logger.error(title, detail || '', error);
    try {
      notify?.(`${title}: ${messageOf(error)}`);
    } catch (notifyError) {
      logger.error('Failed to report UI error', notifyError);
    }
  };

  const onVueError = (error, instance, info) => report('UI error', error, info);
  const onError = event => report('UI error', event?.error || event?.message || 'Unknown error');
  const onRejection = event => report('Unhandled error', event?.reason || 'Unknown error');

  if (app?.config) app.config.errorHandler = onVueError;
  target?.addEventListener?.('error', onError);
  target?.addEventListener?.('unhandledrejection', onRejection);

  return () => {
    if (app?.config?.errorHandler === onVueError) app.config.errorHandler = undefined;
    target?.removeEventListener?.('error', onError);
    target?.removeEventListener?.('unhandledrejection', onRejection);
  };
}
