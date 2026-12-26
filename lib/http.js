import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';

const COMPRESSION_THRESHOLD = 1024;

export async function readBody(request, limit) {
  const chunks = [];
  let total = 0;
  let tooLarge = false;
  for await (const chunk of request) {
    if (tooLarge) continue;
    total += chunk.length;
    if (total > limit) {
      // Keep draining an oversized body; responding early leaves the keep-alive connection unusable for the next request.
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(chunk);
  }
  if (tooLarge) {
    const error = new Error('Request body too large');
    error.status = 413;
    throw error;
  }
  return Buffer.concat(chunks);
}

export async function readJson(request, limit) {
  const body = await readBody(request, limit);
  if (body.length === 0) return {};
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    const error = new Error('Invalid JSON body');
    error.status = 400;
    throw error;
  }
}

function acceptedEncoding(request) {
  const header = request?.headers?.['accept-encoding'];
  if (typeof header !== 'string' || !header) return '';
  let brotli = 0;
  let gzipQuality = 0;
  for (const part of header.split(',')) {
    const [name, ...parameters] = part.trim().toLowerCase().split(';');
    let quality = 1;
    for (const parameter of parameters) {
      const [key, value] = parameter.trim().split('=');
      if (key === 'q') {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) quality = parsed;
      }
    }
    if (quality <= 0) continue;
    if (name === 'br') brotli = quality;
    else if (name === 'gzip') gzipQuality = quality;
  }
  if (brotli > 0) return 'br';
  if (gzipQuality > 0) return 'gzip';
  return '';
}

function compressBody(buffer, encoding) {
  return new Promise((resolve, reject) => {
    if (encoding === 'br') {
      brotliCompress(buffer, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 }
      }, (error, result) => (error ? reject(error) : resolve(result)));
      return;
    }
    gzip(buffer, { level: 6 }, (error, result) => (error ? reject(error) : resolve(result)));
  });
}

function isCompressibleType(contentType) {
  if (!contentType) return false;
  const type = String(contentType).split(';')[0].trim().toLowerCase();
  return type.startsWith('text/')
    || type === 'application/json'
    || type === 'application/javascript'
    || type === 'application/xml'
    || type === 'image/svg+xml';
}

function mergeVary(value, token) {
  if (!value) return token;
  const parts = String(value).split(',').map(part => part.trim()).filter(Boolean);
  return parts.some(part => part.toLowerCase() === token.toLowerCase()) ? value : `${value}, ${token}`;
}

function canCompress(response, body, contentType) {
  if (!body || body.length < COMPRESSION_THRESHOLD) return false;
  if (response.req?.method === 'HEAD') return false;
  if (!isCompressibleType(contentType)) return false;
  return Boolean(acceptedEncoding(response.req));
}

function varyHeaders(headers, contentType, body) {
  if (headers.Vary) return { Vary: mergeVary(headers.Vary, 'Accept-Encoding') };
  if (body && body.length >= COMPRESSION_THRESHOLD && isCompressibleType(contentType)) {
    return { Vary: 'Accept-Encoding' };
  }
  return {};
}

function writeCompressed(response, status, body, headers, encoding) {
  compressBody(body, encoding).then(compressed => {
    if (response.headersSent || response.destroyed || response.writableEnded) return;
    response.writeHead(status, {
      ...headers,
      ...varyHeaders(headers, headers['Content-Type'], body),
      'Content-Encoding': encoding,
      'Content-Length': compressed.length
    });
    response.end(compressed);
  }).catch(() => {
    if (response.headersSent || response.destroyed || response.writableEnded) return;
    response.writeHead(status, {
      ...headers,
      ...varyHeaders(headers, headers['Content-Type'], body),
      'Content-Length': body.length
    });
    response.end(body);
  });
}

export function sendJson(response, status, payload) {
  if (response.headersSent || response.destroyed || response.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload));
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  };
  writeBody(response, status, body, headers);
}

export function sendBuffer(response, status, body, headers = {}) {
  if (response.headersSent || response.destroyed || response.writableEnded) return;
  writeBody(response, status, body, headers);
}

function writeBody(response, status, body, headers) {
  if (canCompress(response, body, headers['Content-Type'])) {
    writeCompressed(response, status, body, headers, acceptedEncoding(response.req));
    return;
  }
  response.writeHead(status, {
    ...headers,
    ...varyHeaders(headers, headers['Content-Type'], body),
    'Content-Length': body.length
  });
  response.end(response.req?.method === 'HEAD' ? undefined : body);
}
