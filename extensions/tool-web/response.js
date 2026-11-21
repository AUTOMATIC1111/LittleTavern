import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

export const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

export class ResponseTooLargeError extends Error {
  constructor(limit) {
    super(`response is larger than ${limit} bytes`);
    this.name = 'ResponseTooLargeError';
    this.code = 'RESPONSE_TOO_LARGE';
    this.limit = limit;
  }
}

function decodeStream(incoming) {
  const encoding = String(incoming.headers?.['content-encoding'] || '').trim().toLowerCase();
  if (encoding === 'gzip' || encoding === 'x-gzip') return incoming.pipe(createGunzip());
  if (encoding === 'deflate') return incoming.pipe(createInflate());
  if (encoding === 'br') return incoming.pipe(createBrotliDecompress());
  return incoming;
}

export function httpResponse(incoming, url) {
  const body = decodeStream(incoming);
  return {
    status: incoming.statusCode || 0,
    url,
    body,
    headers: { get: name => incoming.headers[String(name).toLowerCase()] ?? null },
    cancel() {
      incoming.destroy();
      if (body !== incoming) body.destroy();
    }
  };
}

export async function readResponseText(response, limit = DEFAULT_MAX_RESPONSE_BYTES) {
  const body = response.body;
  if (!body) return '';
  const declared = Number(response.headers?.get?.('content-length'));
  let total = 0;
  let complete = false;
  const decoder = new TextDecoder();
  let text = '';

  try {
    if (Number.isFinite(declared) && declared > limit) throw new ResponseTooLargeError(limit);

    for await (const chunk of body) {
      total += chunk.byteLength ?? chunk.length;
      if (total > limit) throw new ResponseTooLargeError(limit);
      text += decoder.decode(chunk, { stream: true });
    }

    const result = text + decoder.decode();
    complete = true;
    return result;
  } finally {
    if (!complete) {
      if (typeof response.cancel === 'function') response.cancel();
      else if (typeof body.cancel === 'function') await body.cancel().catch(() => {});
      else if (typeof body.destroy === 'function') body.destroy();
    }
  }
}
