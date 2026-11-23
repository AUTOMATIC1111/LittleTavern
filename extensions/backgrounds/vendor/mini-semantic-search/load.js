// Fetching files: URLs everywhere, and local paths in Node (the Node entry point registers a file reader, so the
// browser build never imports node:fs).
let readFile = null;
/** @internal Used by the Node entry point. */
export function setFileReader(reader) {
    readFile = reader;
}
/** The bundled model: potion-base-8M, all 256 dimensions packed at 2 bits. */
export const DEFAULT_MODEL = new URL('../models/potion-base-8M.bin', import.meta.url);
export async function loadBytes(src) {
    if (src instanceof ArrayBuffer)
        return new Uint8Array(src);
    if (ArrayBuffer.isView(src))
        return new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
    const url = src instanceof URL ? src : null;
    if (readFile && (url ? url.protocol === 'file:' : !/^[a-z][a-z0-9+.-]*:\/\//i.test(src))) {
        return readFile(url ?? src);
    }
    const res = await fetch(src);
    if (!res.ok)
        throw new Error(`${String(src)}: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
}
