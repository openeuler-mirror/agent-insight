import { inflateRawSync } from 'node:zlib';

export function readTextZip(data: Buffer, limits = { entries: 128, entryBytes: 256 * 1024, totalBytes: 8 * 1024 * 1024 }) {
  const fail = () => { throw new Error('ZIP_CONTENT_INVALID'); };
  const decode = new TextDecoder('utf-8', { fatal: true });
  const eocd = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const end = data.lastIndexOf(eocd);
  if (end < 0 || end + 22 > data.length || end + 22 + data.readUInt16LE(end + 20) !== data.length) return fail();
  if (data.readUInt16LE(end + 4) || data.readUInt16LE(end + 6)) return fail();
  const total = data.readUInt16LE(end + 10);
  let offset = data.readUInt32LE(end + 16);
  if (total < 1 || total > limits.entries * 2 || offset + data.readUInt32LE(end + 12) !== end) return fail();
  const files = new Map<string, string>();
  let expanded = 0;
  for (let index = 0; index < total; index++) {
    if (offset + 46 > end || data.readUInt32LE(offset) !== 0x02014b50) return fail();
    const flags = data.readUInt16LE(offset + 8);
    const method = data.readUInt16LE(offset + 10);
    const compressed = data.readUInt32LE(offset + 20);
    const size = data.readUInt32LE(offset + 24);
    const nameLength = data.readUInt16LE(offset + 28);
    const local = data.readUInt32LE(offset + 42);
    const mode = data.readUInt32LE(offset + 38) >>> 16;
    const startOfDirectoryHeader = offset;
    offset += 46 + nameLength + data.readUInt16LE(offset + 30) + data.readUInt16LE(offset + 32);
    if (offset > end || (flags & 1) || (method !== 0 && method !== 8) || (mode & 0o170000) === 0o120000) return fail();
    const name = decode.decode(data.subarray(startOfDirectoryHeader + 46, startOfDirectoryHeader + 46 + nameLength));
    const path = name.endsWith('/') ? name.slice(0, -1) : name;
    if (path.length > 512 || /[\\:\x00-\x1f\x7f]/.test(path) ||
      path.split('/').some(segment => !segment || segment === '.' || segment === '..')) return fail();
    if (name.endsWith('/')) continue;
    expanded += size;
    if (size > limits.entryBytes || expanded > limits.totalBytes || files.has(path) || files.size >= limits.entries ||
      local + 30 > startOfDirectoryHeader || data.readUInt32LE(local) !== 0x04034b50 || data.readUInt16LE(local + 8) !== method) return fail();
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    if (start + compressed > startOfDirectoryHeader) return fail();
    const raw = data.subarray(start, start + compressed);
    const bytes = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: limits.entryBytes });
    if (bytes.length !== size) return fail();
    files.set(path, decode.decode(bytes));
  }
  if (offset !== end || !files.size) return fail();
  return files;
}
