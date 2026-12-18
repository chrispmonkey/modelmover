// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// AWS Signature Version 4, with node:crypto only. Signs requests for S3 and the services that speak
// its API (Cloudflare R2, Backblaze B2, MinIO…). Checked against AWS's published test vectors
// (test/sigv4.test.js).
//
// https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html

import { createHash, createHmac } from 'node:crypto';

export const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
export const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';

export const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data, 'utf8').digest();

/** RFC 3986 encoding, as SigV4 wants it: everything but A-Z a-z 0-9 - _ . ~ is %XX. */
export function uriEncode(value, { keepSlash = false } = {}) {
  const encoded = encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return keepSlash ? encoded.replace(/%2F/g, '/') : encoded;
}

/** "20150830T123600Z" and "20150830" for a Date. */
export function amzDate(date = new Date()) {
  const iso = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return { stamp: iso, day: iso.slice(0, 8) };
}

/** The signing key for a day, region and service. */
export function signingKey(secretAccessKey, day, region, service) {
  return hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), 'aws4_request');
}

/**
 * The canonical request. `path` must already be URI-encoded the way the service expects (S3: each
 * segment once). `query` is a URLSearchParams or [[name, value]] of raw (unencoded) values.
 */
export function canonicalRequest({ method, path, query = [], headers, payloadHash }) {
  const pairs = [...(query instanceof URLSearchParams ? query.entries() : query)].map(([k, v]) => [uriEncode(k), uriEncode(v ?? '')]);
  pairs.sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  const canonicalQuery = pairs.map(([k, v]) => `${k}=${v}`).join('&');
  const names = Object.keys(headers).map((name) => name.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
  const canonicalHeaders = names.map((name) => `${name}:${String(lower[name]).trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  return {
    text: [method.toUpperCase(), path || '/', canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n'),
    signedHeaders,
  };
}

/**
 * Signs a request. Returns the headers to send: the ones given, plus x-amz-date, authorization and,
 * for S3, x-amz-content-sha256 (and x-amz-security-token with temporary credentials).
 *
 *   url:         a URL (its host goes in the signature; its pathname must already be encoded)
 *   headers:     headers to sign and send (host is added)
 *   payloadHash: hex SHA-256 of the body, or UNSIGNED_PAYLOAD
 */
export function sign({ method, url, headers = {}, payloadHash = EMPTY_SHA256, region, service = 's3', credentials, date = new Date() }) {
  const target = url instanceof URL ? url : new URL(url);
  const { stamp, day } = amzDate(date);
  const all = { ...headers, host: target.host, 'x-amz-date': stamp };
  if (service === 's3') all['x-amz-content-sha256'] = payloadHash;
  if (credentials.sessionToken) all['x-amz-security-token'] = credentials.sessionToken;
  const { text, signedHeaders } = canonicalRequest({ method, path: target.pathname, query: target.searchParams, headers: all, payloadHash });
  const scope = `${day}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256Hex(text)].join('\n');
  const signature = createHmac('sha256', signingKey(credentials.secretAccessKey, day, region, service)).update(stringToSign).digest('hex');
  all.authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { headers: all, canonicalRequest: text, stringToSign, signature };
}
