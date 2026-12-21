import { sessionReadinessError } from './session-lock.js';

export function assertChatOpen(app) {
  const error = sessionReadinessError(app, { allowArchived: true, allowBusy: true });
  if (error) throw new Error(error.message);
}

export function assertChatWritable(app) {
  const error = sessionReadinessError(app, { writable: true });
  if (error) throw new Error(error.message);
}
