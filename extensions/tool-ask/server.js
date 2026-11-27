import fs from 'node:fs/promises';

const FONT_PATH = /^\/font\/([a-z0-9][a-z0-9._-]{0,63})$/;

export default async function handle(context) {
  const match = FONT_PATH.exec(context.path || '');
  if (!match) return { status: 404, json: { error: 'Not found' } };
  if (context.method !== 'GET') return { status: 405, json: { error: 'Method not allowed' } };
  const file = await context.asset(match[1]);
  const data = await fs.readFile(file);
  return {
    status: 200,
    body: data,
    headers: {
      'Content-Type': 'font/woff2',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff'
    }
  };
}
