import { cloneJson } from './primitives.js';
import { isCanonicalMessage } from './message-schema.js';
import { projectMessageEditorBlocks, projectSwipeRenderParts, resolveSwipe } from './message-projections.js';
import { roundReasoningSegments, roundTextStream } from './round-text.js';

export { isCanonicalMessage, projectMessageEditorBlocks };
export { messageDisplayText } from './round-text.js';
export { messageIsHidden } from './message-state-keys.js';

export function activeSwipeOf(message) {
  if (!isCanonicalMessage(message)) return null;
  return resolveSwipe(message);
}

export function activeSwipeIndex(message) {
  if (!isCanonicalMessage(message)) return 0;
  const index = message.swipes.findIndex(swipe => swipe.id === message.activeSwipeId);
  return index < 0 ? 0 : index;
}

export function messageRoleOf(message) {
  return typeof message?.role === 'string' ? message.role : '';
}

export function messageIsUser(message) {
  return messageRoleOf(message) === 'user';
}

export function messageIsSystem(message) {
  return messageRoleOf(message) === 'system';
}

export function messageIsAssistant(message) {
  return messageRoleOf(message) === 'assistant';
}

export function swipeRawText(swipe) {
  let text = '';
  for (const round of Array.isArray(swipe?.rounds) ? swipe.rounds : []) {
    text += roundTextStream(round).source;
  }
  return text;
}

export function swipeReasoningText(swipe) {
  const segments = [];
  for (const round of Array.isArray(swipe?.rounds) ? swipe.rounds : []) {
    segments.push(...roundReasoningSegments(round));
  }
  return segments.join('\n\n');
}

export function messageReasoningText(message) {
  if (!isCanonicalMessage(message)) return '';
  return swipeReasoningText(activeSwipeOf(message));
}

export function messageSpeakerOf(message) {
  if (!isCanonicalMessage(message)) return null;
  const swipe = activeSwipeOf(message);
  if (swipe?.speaker && (swipe.speaker.id || swipe.speaker.name)) return cloneJson(swipe.speaker);
  if (message.name) return { name: message.name };
  return null;
}

export function messageRawText(message) {
  if (!isCanonicalMessage(message)) return '';
  return swipeRawText(activeSwipeOf(message));
}

export function messageRenderParts(message) {
  if (!isCanonicalMessage(message)) return null;
  const swipe = activeSwipeOf(message);
  if (!swipe) return [];
  return projectSwipeRenderParts(swipe);
}

export function messageToolParts(message) {
  return (messageRenderParts(message) || []).filter(part => part?.type === 'tool');
}

export function swipeGenerationChain(message) {
  const swipes = Array.isArray(message?.swipes) ? message.swipes : [];
  const byId = new Map(swipes.map(swipe => [swipe.id, swipe]));
  const chain = [];
  const seen = new Set();
  let swipe = activeSwipeOf(message);
  while (swipe && !seen.has(swipe.id)) {
    seen.add(swipe.id);
    if (swipe.generation && typeof swipe.generation === 'object' && !Array.isArray(swipe.generation)) {
      chain.push(swipe.generation);
    }
    swipe = swipe.parent?.swipeId ? byId.get(swipe.parent.swipeId) : null;
  }
  return chain;
}

export function messageDate(message) {
  if (!isCanonicalMessage(message)) return '';
  const swipe = activeSwipeOf(message);
  return swipe?.finishedAt || swipe?.createdAt || message.createdAt || '';
}

export function messageExtensionValue(message, extensionId) {
  if (!isCanonicalMessage(message)) return undefined;
  if (message.extensions && Object.prototype.hasOwnProperty.call(message.extensions, extensionId)) {
    return message.extensions[extensionId];
  }
  return undefined;
}

export function swipeExtensionValue(message, extensionId) {
  if (!isCanonicalMessage(message)) return undefined;
  const swipe = activeSwipeOf(message);
  return swipe?.extensions?.[extensionId];
}

export function messageGenerationOf(message) {
  if (!isCanonicalMessage(message)) return null;
  const swipe = activeSwipeOf(message);
  return swipe?.generation && typeof swipe.generation === 'object' ? swipe.generation : null;
}
