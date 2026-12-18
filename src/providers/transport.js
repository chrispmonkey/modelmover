// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Moving bytes: streaming a signed link to disk (with progress, size checks and brotli), and a
// streamed multipart/form-data upload of one file (Sketchfab's POST /v3/models).

import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createBrotliDecompress } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { ApiError, sleep } from '../http.js';

export const statusCode = (status) => (status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : status === 429 ? 'RATE_LIMITED' : `HTTP_${status}`);

/**
 * Streams `url` into `filePath` (through `<filePath>.part`, renamed at the end).
 *
 *   expectedBytes:   the decoded size, when known; a shorter file is an error
 *   contentEncoding: what the provider said the stored bytes are ('br' for Lepoly's GLBs). fetch
 *                    decodes a response that says Content-Encoding itself; one that doesn't is
 *                    decoded here. Anything else unknown is refused rather than saved as a model.
 * Resolves with the size written.
 */
export async function downloadToFile(url, filePath, { service = 'download', headers, onProgress = () => {}, signal, expectedBytes = null, contentEncoding = null } = {}) {
  if (contentEncoding && contentEncoding !== 'br') {
    throw new ApiError(service, 0, 'UNKNOWN_ENCODING', `The file is stored as "${contentEncoding}", which this app can't decode.`);
  }
  let response;
  try {
    response = await fetch(url, { headers, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(service, 0, 'NETWORK_ERROR', `The download from ${service} was interrupted: ${error.cause?.code ?? error.message}`);
  }
  if (!response.ok || !response.body) {
    const retryAfter = Number(response.headers.get('retry-after'));
    throw new ApiError(service, response.status, statusCode(response.status), `The download from ${service} failed (${response.status}).`, {
      retryAfter: Number.isFinite(retryAfter) ? retryAfter : undefined,
    });
  }
  const encoded = response.headers.get('content-encoding'); // fetch has already decoded these
  const total = (encoded ? expectedBytes : Number(response.headers.get('content-length')) || expectedBytes) || 0;
  await mkdir(dirname(filePath), { recursive: true });
  const partial = `${filePath}.part`;
  let received = 0;
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      onProgress(received, total);
      callback(null, chunk);
    },
  });
  const stages = [Readable.fromWeb(response.body)];
  if (contentEncoding === 'br' && !encoded) stages.push(createBrotliDecompress());
  try {
    await pipeline(...stages, counter, createWriteStream(partial));
  } catch (error) {
    await rm(partial, { force: true }).catch(() => {});
    if (signal?.aborted) throw error;
    throw new ApiError(service, 0, 'DOWNLOAD_INCOMPLETE', `The download from ${service} ended early: ${error.code ?? error.message}`);
  }
  const { size } = await stat(partial);
  if (expectedBytes && size !== expectedBytes) {
    await rm(partial, { force: true }).catch(() => {});
    throw new ApiError(service, 0, 'DOWNLOAD_INCOMPLETE', `The download from ${service} has ${size} bytes; ${expectedBytes} were expected.`);
  }
  await rename(partial, filePath);
  return size;
}

const escapeQuoted = (value) => String(value).replace(/["\r\n\\]/g, (c) => encodeURIComponent(c));

/**
 * POSTs multipart/form-data with text fields and one file, streamed from disk with progress.
 *   fields: [[name, value]] (repeat a name for an array)
 *   file:   { field, path, name, contentType }
 * Resolves with { status, headers, text }; never throws on an HTTP status (the caller reads it).
 */
export async function postMultipart(url, { fields = [], file, headers = {} }, { onBytes = () => {}, signal } = {}) {
  const boundary = `----modelmover${randomBytes(12).toString('hex')}`;
  let head = '';
  for (const [name, value] of fields) {
    if (value === undefined || value === null) continue;
    head += `--${boundary}\r\nContent-Disposition: form-data; name="${escapeQuoted(name)}"\r\n\r\n${value}\r\n`;
  }
  head += `--${boundary}\r\nContent-Disposition: form-data; name="${escapeQuoted(file.field)}"; filename="${escapeQuoted(file.name)}"\r\nContent-Type: ${file.contentType ?? 'application/octet-stream'}\r\n\r\n`;
  const headBuffer = Buffer.from(head, 'utf8');
  const tailBuffer = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const { size } = await stat(file.path);
  const target = new URL(url);
  const send = target.protocol === 'http:' ? httpRequest : httpsRequest;
  return new Promise((resolve, reject) => {
    const req = send(
      target,
      {
        method: 'POST',
        headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': headBuffer.length + size + tailBuffer.length },
        signal,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    req.on('error', (error) => reject(signal?.aborted ? error : new ApiError(target.host, 0, 'NETWORK_ERROR', `The upload was interrupted: ${error.code ?? error.message}`)));
    req.write(headBuffer);
    const stream = createReadStream(file.path, { highWaterMark: 1 << 20 });
    stream.on('data', (chunk) => onBytes(chunk.length));
    stream.on('error', (error) => req.destroy(error));
    stream.on('end', () => req.end(tailBuffer));
    stream.pipe(req, { end: false });
  });
}

/** Runs `fn` again after network errors and 5xx answers, backing off; anything else is thrown. */
export async function withRetries(fn, { attempts = 3, signal, baseMs = 1000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      const transient = error?.code === 'NETWORK_ERROR' || (error?.status >= 500 && error?.status < 600);
      if (!transient || attempt >= attempts - 1 || signal?.aborted) throw error;
      await sleep(baseMs * 2 ** attempt, signal);
    }
  }
}
