import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export async function receiveTempUpload(request, limit) {
  const directory = path.join(os.tmpdir(), `little-tavern-upload-${randomUUID()}`);
  const filePath = path.join(directory, 'upload.bin');
  let handle = null;
  try {
    await fs.mkdir(directory, { recursive: true });
    handle = await fs.open(filePath, 'wx');
    let total = 0;
    let tooLarge = false;
    for await (const chunk of request) {
      total += chunk.length;
      if (tooLarge) continue;
      if (total > limit) {
        tooLarge = true;
        continue;
      }
      await handle.write(chunk);
    }
    await handle.close();
    handle = null;
    if (tooLarge) {
      const error = new Error('Request body too large');
      error.status = 413;
      throw error;
    }
    return {
      path: filePath,
      size: total,
      async cleanup() {
        await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
      }
    };
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
