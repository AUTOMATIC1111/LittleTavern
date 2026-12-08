function ssePayload(line) {
  if (!line.startsWith('data:')) return null;
  const value = line.slice(5).trim();
  return value || null;
}

export async function* readSseData(body, onActivity) {
  if (!body) return;

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (typeof onActivity === 'function') onActivity();
      buffer += decoder.decode(value, { stream: true });

      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        const payload = ssePayload(line);
        if (payload !== null) yield payload;
      }
    }

    buffer += decoder.decode();
    const payload = ssePayload(buffer.replace(/\r$/, ''));
    if (payload !== null) yield payload;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
