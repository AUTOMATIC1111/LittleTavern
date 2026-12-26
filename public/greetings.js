import { createMessage, createSwipe, createTextSegment } from './message-schema.js';
import { materializeSwipeInline } from './inline-materialize.js';

export function normalizeGreetings(firstMes, alternateGreetings) {
  const greetings = [String(firstMes ?? '')];
  if (Array.isArray(alternateGreetings)) {
    greetings.push(...alternateGreetings.map(greeting => String(greeting)));
  }
  return greetings.filter(greeting => greeting.trim());
}

export function normalizeGreetingSpeaker(speaker, fallback = null) {
  if (speaker && (speaker.id || speaker.name)) {
    return {
      ...(speaker.id ? { id: speaker.id } : {}),
      ...(speaker.name ? { name: speaker.name } : {})
    };
  }
  if (fallback && (fallback.id || fallback.name)) {
    return {
      ...(fallback.id ? { id: fallback.id } : {}),
      ...(fallback.name ? { name: fallback.name } : {})
    };
  }
  return null;
}

export function nextGreetingSwipeId(usedIds, prefix = 'sw_greeting', start = 1) {
  let index = start;
  let id = `${prefix}_${index}`;
  while (usedIds.has(id)) {
    index += 1;
    id = `${prefix}_${index}`;
  }
  usedIds.add(id);
  return id;
}

export function createGreetingSwipe(text, options = {}) {
  const base = options.swipe ? { ...options.swipe } : {};
  const id = options.id || base.id;
  const createdAt = options.createdAt || base.createdAt || new Date().toISOString();
  const speaker = options.speaker || base.speaker;
  const segmentId = options.segmentId || `seg_${id}`;
  const swipe = createSwipe({
    ...base,
    id,
    ...(speaker ? { speaker } : {}),
    createdAt,
    rounds: [{
      segments: [createTextSegment(String(text ?? ''), { id: segmentId })]
    }]
  });
  if (!options.inlineTools) return swipe;
  return materializeSwipeInline(swipe, options.inlineTools).swipe;
}

export function createCanonicalGreetingMessage(characterName, greetings, speaker = null, options = {}) {
  const createdAt = new Date().toISOString();
  const activeSpeaker = normalizeGreetingSpeaker(speaker, { name: characterName }) || { name: characterName };
  const swipes = greetings.map((greeting, index) => createGreetingSwipe(greeting, {
    id: `sw_greeting_${index + 1}`,
    speaker: activeSpeaker,
    createdAt,
    segmentId: `seg_greeting_${index + 1}`,
    inlineTools: options.inlineTools
  }));
  return createMessage({
    id: 'msg_greeting',
    role: 'assistant',
    createdAt,
    activeSwipeId: swipes[0].id,
    swipes
  });
}
