import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ensureExtensionAsset, extensionAssetPath, normalizeAssetDeclarations } from '../lib/asset-cache.js';

function declarationFor(bytes, overrides = {}) {
  return {
    url: 'https://example.com/asset.bin',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    prefetch: true,
    ...overrides
  };
}

function responseFor(bytes, url = 'https://example.com/asset.bin') {
  return { ok: true, status: 200, url, body: new Response(bytes).body };
}

async function temporaryCache() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'lt-assets-'));
}

test('downloads an asset once and serves later calls from the cache', async () => {
  const cacheRoot = await temporaryCache();
  const bytes = Buffer.from('hello asset');
  const declaration = declarationFor(bytes);
  let calls = 0;
  const fetch = async () => {
    calls += 1;
    return responseFor(bytes);
  };

  try {
    const file = await ensureExtensionAsset('demo', 'asset.bin', declaration, { cacheRoot, fetch });
    assert.equal(await fs.readFile(file, 'utf8'), 'hello asset');
    assert.equal(file, extensionAssetPath('demo', 'asset.bin', declaration, cacheRoot));

    const again = await ensureExtensionAsset('demo', 'asset.bin', declaration, {
      cacheRoot,
      fetch: async () => {
        calls += 1;
        throw new Error('cache should have been used');
      }
    });
    assert.equal(again, file);
    assert.equal(calls, 1);
  } finally {
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('deduplicates concurrent downloads', async () => {
  const cacheRoot = await temporaryCache();
  const bytes = Buffer.from('shared asset');
  const declaration = declarationFor(bytes);
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const fetch = async () => {
    calls += 1;
    await gate;
    return responseFor(bytes);
  };

  try {
    const first = ensureExtensionAsset('demo', 'shared.bin', declaration, { cacheRoot, fetch });
    const second = ensureExtensionAsset('demo', 'shared.bin', declaration, { cacheRoot, fetch });
    await new Promise(resolve => setTimeout(resolve, 10));
    release();
    const [left, right] = await Promise.all([first, second]);
    assert.equal(left, right);
    assert.equal(calls, 1);
  } finally {
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('serves cached assets but refuses downloads when disabled', async () => {
  const cacheRoot = await temporaryCache();
  const bytes = Buffer.from('offline asset');
  const declaration = declarationFor(bytes);
  const previous = process.env.TAVERN_NO_ASSET_DOWNLOADS;
  try {
    const file = await ensureExtensionAsset('demo', 'asset.bin', declaration, {
      cacheRoot,
      fetch: async () => responseFor(bytes)
    });
    process.env.TAVERN_NO_ASSET_DOWNLOADS = '1';
    assert.equal(await ensureExtensionAsset('demo', 'asset.bin', declaration, { cacheRoot }), file);
    await fs.rm(file, { force: true });
    await assert.rejects(
      ensureExtensionAsset('demo', 'asset.bin', declaration, { cacheRoot }),
      /Asset downloads are disabled/
    );
  } finally {
    if (previous === undefined) delete process.env.TAVERN_NO_ASSET_DOWNLOADS;
    else process.env.TAVERN_NO_ASSET_DOWNLOADS = previous;
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('refuses non-HTTPS asset downloads before fetching', async () => {
  const cacheRoot = await temporaryCache();
  const bytes = Buffer.from('insecure asset');
  const declaration = declarationFor(bytes, { url: 'http://example.com/asset.bin' });
  let calls = 0;
  try {
    await assert.rejects(
      ensureExtensionAsset('demo', 'asset.bin', declaration, {
        cacheRoot,
        fetch: async () => {
          calls += 1;
          return responseFor(bytes);
        }
      }),
      /HTTPS/
    );
    assert.equal(calls, 0);
  } finally {
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('rejects assets whose contents do not match the declaration', async () => {
  const cacheRoot = await temporaryCache();
  const declaration = declarationFor(Buffer.alloc(17, 'a'));

  try {
    await assert.rejects(
      ensureExtensionAsset('demo', 'broken.bin', declaration, {
        cacheRoot,
        fetch: async () => responseFor(Buffer.alloc(17, 'b'))
      }),
      /checksum/
    );
    await assert.rejects(fs.stat(extensionAssetPath('demo', 'broken.bin', declaration, cacheRoot)), { code: 'ENOENT' });
  } finally {
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('rejects downloads larger than the declared size', async () => {
  const cacheRoot = await temporaryCache();
  const bytes = Buffer.from('0123456789');
  const declaration = declarationFor(bytes, { bytes: 5 });

  try {
    await assert.rejects(
      ensureExtensionAsset('demo', 'large.bin', declaration, {
        cacheRoot,
        fetch: async () => responseFor(bytes)
      }),
      /exceeds the declared size/
    );
  } finally {
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('asset downloads use an idle timeout that resets on received data', async () => {
  const cacheRoot = await temporaryCache();
  const bytes = Buffer.from('slow but flowing asset');
  const declaration = declarationFor(bytes);
  const chunks = ['slow ', 'but ', 'flowing ', 'asset'];
  const encoder = new TextEncoder();
  const fetch = async (url, { signal }) => {
    const body = new ReadableStream({
      async start(controller) {
        try {
          for (const chunk of chunks) {
            await new Promise(resolve => setTimeout(resolve, 40));
            if (signal.aborted) throw new DOMException('This operation was aborted', 'AbortError');
            controller.enqueue(encoder.encode(chunk));
          }
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      }
    });
    return { ok: true, status: 200, url, body };
  };
  try {
    const file = await ensureExtensionAsset('demo', 'slow.bin', declaration, {
      cacheRoot,
      idleTimeoutMs: 80,
      fetch
    });
    assert.equal(await fs.readFile(file, 'utf8'), bytes.toString('utf8'));
  } finally {
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('asset downloads abort after an idle timeout with no progress', async () => {
  const cacheRoot = await temporaryCache();
  const bytes = Buffer.from('stalled asset');
  const declaration = declarationFor(bytes);
  const fetch = async (url, { signal }) => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('stall'));
        signal.addEventListener('abort', () => {
          controller.error(new DOMException('This operation was aborted', 'AbortError'));
        });
      }
    });
    return { ok: true, status: 200, url, body };
  };
  try {
    await assert.rejects(
      ensureExtensionAsset('demo', 'stalled.bin', declaration, {
        cacheRoot,
        idleTimeoutMs: 40,
        fetch
      }),
      /download timed out/
    );
  } finally {
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('normalizes only safe HTTPS asset declarations', () => {
  const sha256 = 'a'.repeat(64);
  const assets = normalizeAssetDeclarations({
    good: { url: 'https://example.com/asset.bin', sha256, bytes: 10 },
    plain: { url: 'http://example.com/asset.bin', sha256, bytes: 10 },
    hash: { url: 'https://example.com/asset.bin', sha256: 'nope', bytes: 10 },
    huge: { url: 'https://example.com/asset.bin', sha256, bytes: 64 * 1024 * 1024 + 1 },
    'bad name': { url: 'https://example.com/asset.bin', sha256, bytes: 10 }
  });
  assert.deepEqual(Object.keys(assets), ['good']);
  assert.equal(assets.good.prefetch, true);
});
