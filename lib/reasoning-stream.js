function heldBackLength(text, marker) {
  const max = Math.min(text.length, marker.length - 1);
  for (let length = max; length > 0; length -= 1) {
    if (text.endsWith(marker.slice(0, length))) return length;
  }
  return 0;
}

export function createReasoningSplitter(options = {}) {
  const startMarker = typeof options.start === 'string' ? options.start : '';
  const endMarker = typeof options.end === 'string' ? options.end : '';
  const active = startMarker.length > 0 || endMarker.length > 0;
  let inReasoning = active && (options.startInReasoning === true || startMarker.length === 0);
  let buffer = '';

  const emit = (events, text) => {
    if (!text) return;
    events.push({ type: inReasoning ? 'reasoning' : 'delta', text });
  };

  const push = chunk => {
    const events = [];
    if (!active) {
      if (chunk) events.push({ type: 'delta', text: chunk });
      return events;
    }

    buffer += chunk;
    while (buffer) {
      const marker = inReasoning ? endMarker : startMarker;
      if (!marker) {
        emit(events, buffer);
        buffer = '';
        break;
      }
      const index = buffer.indexOf(marker);
      if (index >= 0) {
        emit(events, buffer.slice(0, index));
        buffer = buffer.slice(index + marker.length);
        inReasoning = !inReasoning;
        continue;
      }
      const hold = heldBackLength(buffer, marker);
      const emitLength = buffer.length - hold;
      if (emitLength > 0) {
        emit(events, buffer.slice(0, emitLength));
        buffer = buffer.slice(emitLength);
      }
      break;
    }
    return events;
  };

  const flush = () => {
    const events = [];
    if (buffer) {
      emit(events, buffer);
      buffer = '';
    }
    return events;
  };

  return { push, flush };
}

export async function* splitReasoningEvents(events, splitter) {
  let flushed = false;
  for await (const event of events) {
    if (event?.type === 'delta' && typeof event.text === 'string') {
      for (const output of splitter.push(event.text)) yield output;
      continue;
    }
    if (event?.type === 'done') {
      if (!flushed) {
        for (const output of splitter.flush()) yield output;
        flushed = true;
      }
      yield event;
      continue;
    }
    yield event;
  }
  if (!flushed) {
    for (const output of splitter.flush()) yield output;
  }
}
