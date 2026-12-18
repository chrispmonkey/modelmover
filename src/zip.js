// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// A small ZIP reader and writer, enough to move 3D models around: read stored and deflated entries
// (zip64 included) from a file on disk, and write a stored archive of a few files. No dependencies.
//
// Writing stores without compressing: model archives are mostly already-compressed images and
// binary buffers, and a stored zip is read by everything that reads zips.

import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, normalize, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 of a buffer, continuing from `crc` (pass the previous result to stream). */
export function crc32(buffer, crc = 0) {
  let c = ~crc >>> 0;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

export class ZipError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ZipError';
    this.code = 'BAD_ARCHIVE';
  }
}

async function readAt(handle, position, length) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/**
 * The entries of a zip file, from its central directory.
 * Resolves with [{ name, method, compressedSize, size, crc, offset, isDirectory, encrypted }].
 */
export async function listZip(zipPath) {
  const handle = await open(zipPath, 'r');
  try {
    const { size: fileSize } = await handle.stat();
    const tailLength = Math.min(fileSize, 22 + 65535 + 20);
    const tail = await readAt(handle, fileSize - tailLength, tailLength);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError('not a zip (no end of central directory)');
    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (cdOffset === 0xffffffff || count === 0xffff || cdSize === 0xffffffff) {
      // Zip64: the locator sits just before the end record.
      const locator = eocd - 20;
      if (locator < 0 || tail.readUInt32LE(locator) !== 0x07064b50) throw new ZipError('zip64 locator missing');
      const recordOffset = Number(tail.readBigUInt64LE(locator + 8));
      const record = await readAt(handle, recordOffset, 56);
      if (record.readUInt32LE(0) !== 0x06064b50) throw new ZipError('zip64 end record missing');
      count = Number(record.readBigUInt64LE(32));
      cdSize = Number(record.readBigUInt64LE(40));
      cdOffset = Number(record.readBigUInt64LE(48));
    }
    const cd = await readAt(handle, cdOffset, cdSize);
    const entries = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new ZipError('central directory is damaged');
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      let compressedSize = cd.readUInt32LE(p + 20);
      let size = cd.readUInt32LE(p + 24);
      const nameLength = cd.readUInt16LE(p + 28);
      const extraLength = cd.readUInt16LE(p + 30);
      const commentLength = cd.readUInt16LE(p + 32);
      let offset = cd.readUInt32LE(p + 42);
      const name = cd.subarray(p + 46, p + 46 + nameLength).toString(flags & 0x800 ? 'utf8' : 'latin1');
      const extra = cd.subarray(p + 46 + nameLength, p + 46 + nameLength + extraLength);
      for (let e = 0; e + 4 <= extra.length; ) {
        const id = extra.readUInt16LE(e);
        const length = extra.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (size === 0xffffffff) (size = Number(extra.readBigUInt64LE(q))), (q += 8);
          if (compressedSize === 0xffffffff) (compressedSize = Number(extra.readBigUInt64LE(q))), (q += 8);
          if (offset === 0xffffffff) offset = Number(extra.readBigUInt64LE(q));
        }
        e += 4 + length;
      }
      entries.push({ name, method, compressedSize, size, crc, offset, isDirectory: name.endsWith('/'), encrypted: Boolean(flags & 1) });
      p += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
  } finally {
    await handle.close();
  }
}

/** The path an entry may be written to under `root`, or null if it would land outside (zip slip). */
export function safeEntryPath(root, name) {
  const cleaned = name.replace(/\\/g, '/');
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned)) return null;
  const target = normalize(join(root, cleaned));
  return target.startsWith(normalize(root) + sep) ? target : null;
}

/**
 * Extracts a zip into `destDir`. Skips directories, macOS resource forks and anything that would
 * escape `destDir`. Resolves with [{ name, path, size }] of the files written.
 */
export async function extractZip(zipPath, destDir, { filter = () => true } = {}) {
  const entries = await listZip(zipPath);
  const written = [];
  const handle = await open(zipPath, 'r');
  try {
    for (const entry of entries) {
      if (entry.isDirectory || entry.name.startsWith('__MACOSX/') || /(^|\/)\.DS_Store$/.test(entry.name) || !filter(entry)) continue;
      if (entry.encrypted) throw new ZipError(`${entry.name} is encrypted`);
      if (entry.method !== 0 && entry.method !== 8) throw new ZipError(`${entry.name} uses compression ${entry.method}`);
      const target = safeEntryPath(destDir, entry.name);
      if (!target) continue;
      const local = await readAt(handle, entry.offset, 30);
      if (local.readUInt32LE(0) !== 0x04034b50) throw new ZipError(`${entry.name}: local header missing`);
      const start = entry.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      await mkdir(dirname(target), { recursive: true });
      let crc = 0;
      let size = 0;
      const check = new Transform({
        transform(chunk, _encoding, callback) {
          crc = crc32(chunk, crc);
          size += chunk.length;
          callback(null, chunk);
        },
      });
      if (!entry.compressedSize) {
        await writeFile(target, Buffer.alloc(0));
      } else {
        const source = createReadStream(zipPath, { start, end: start + entry.compressedSize - 1 });
        const stages = entry.method === 8 ? [source, createInflateRaw(), check, createWriteStream(target)] : [source, check, createWriteStream(target)];
        await pipeline(...stages);
      }
      if (size !== entry.size || crc !== entry.crc) throw new ZipError(`${entry.name} is damaged (size or checksum differs)`);
      written.push({ name: entry.name, path: target, size });
    }
  } finally {
    await handle.close();
  }
  return written;
}

function dosDateTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

/**
 * Writes a stored (uncompressed) zip of `files` ([{ path, name }], name being the path inside the
 * archive) to `outPath`, atomically. Refuses archives past 4 GiB or 65535 entries (no zip64 writing).
 */
export async function writeZip(outPath, files, { onBytes = () => {} } = {}) {
  await mkdir(dirname(outPath), { recursive: true });
  const partial = `${outPath}.part`;
  const handle = await open(partial, 'w');
  const central = [];
  let offset = 0;
  const { time, day } = dosDateTime(new Date());
  try {
    if (files.length > 0xffff) throw new ZipError('too many files for a zip without zip64');
    for (const file of files) {
      const { size } = await stat(file.path);
      let crc = 0;
      for await (const chunk of createReadStream(file.path)) crc = crc32(chunk, crc);
      const name = Buffer.from(file.name.replace(/\\/g, '/'), 'utf8');
      if (offset + 30 + name.length + size > 0xffffffff) throw new ZipError('the archive would pass 4 GiB');
      const header = Buffer.alloc(30);
      header.writeUInt32LE(0x04034b50, 0);
      header.writeUInt16LE(20, 4);
      header.writeUInt16LE(0x800, 6); // utf-8 names
      header.writeUInt16LE(0, 8); // stored
      header.writeUInt16LE(time, 10);
      header.writeUInt16LE(day, 12);
      header.writeUInt32LE(crc, 14);
      header.writeUInt32LE(size, 18);
      header.writeUInt32LE(size, 22);
      header.writeUInt16LE(name.length, 26);
      header.writeUInt16LE(0, 28);
      await handle.write(header);
      await handle.write(name);
      for await (const chunk of createReadStream(file.path)) {
        await handle.write(chunk);
        onBytes(chunk.length);
      }
      central.push({ name, crc, size, offset, time, day });
      offset += 30 + name.length + size;
    }
    const cdStart = offset;
    for (const entry of central) {
      const record = Buffer.alloc(46);
      record.writeUInt32LE(0x02014b50, 0);
      record.writeUInt16LE(20, 4);
      record.writeUInt16LE(20, 6);
      record.writeUInt16LE(0x800, 8);
      record.writeUInt16LE(0, 10);
      record.writeUInt16LE(entry.time, 12);
      record.writeUInt16LE(entry.day, 14);
      record.writeUInt32LE(entry.crc, 16);
      record.writeUInt32LE(entry.size, 20);
      record.writeUInt32LE(entry.size, 24);
      record.writeUInt16LE(entry.name.length, 28);
      record.writeUInt32LE(entry.offset, 42);
      await handle.write(record);
      await handle.write(entry.name);
      offset += 46 + entry.name.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(central.length, 8);
    end.writeUInt16LE(central.length, 10);
    end.writeUInt32LE(offset - cdStart, 12);
    end.writeUInt32LE(cdStart, 16);
    await handle.write(end);
    await handle.close();
    await rename(partial, outPath);
    return { path: outPath, sizeBytes: offset + 22 };
  } catch (error) {
    await handle.close().catch(() => {});
    await rm(partial, { force: true }).catch(() => {});
    throw error;
  }
}
