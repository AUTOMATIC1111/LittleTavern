import fs from 'node:fs/promises';

function bufferSource(buffer) {
  return {
    path: null,
    size: buffer.length,
    async read(offset, length) {
      if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(length) || length <= 0) return Buffer.alloc(0);
      const start = Math.min(offset, buffer.length);
      const end = Math.min(start + length, buffer.length);
      if (end <= start) return Buffer.alloc(0);
      return buffer.subarray(start, end);
    },
    async readAll() {
      return buffer;
    }
  };
}

function fileSource(filePath, size) {
  let all = null;
  return {
    path: filePath,
    size,
    async read(offset, length) {
      if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(length) || length <= 0) return Buffer.alloc(0);
      let handle;
      try {
        handle = await fs.open(filePath, 'r');
        const target = Buffer.alloc(length);
        const { bytesRead } = await handle.read(target, 0, length, offset);
        return target.subarray(0, bytesRead);
      } finally {
        if (handle) await handle.close().catch(() => {});
      }
    },
    async readAll() {
      if (!all) {
        all = fs.readFile(filePath).catch(error => {
          all = null;
          throw error;
        });
      }
      return all;
    }
  };
}

export async function createCharacterImportSource(input) {
  if (typeof input?.path === 'string' && input.path) {
    const stats = await fs.stat(input.path);
    if (!stats.isFile()) throw new Error('Invalid upload file');
    return fileSource(input.path, stats.size);
  }
  const buffer = Buffer.isBuffer(input?.data) ? input.data : Buffer.from(input?.data ?? []);
  return bufferSource(buffer);
}
