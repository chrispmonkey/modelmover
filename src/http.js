// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Shared HTTP helpers: one error shape for both services, and a retry policy that
// waits out short rate limits and transient failures but never a long quota.

export class ApiError extends Error {
  constructor(service, status, code, message, { details, requestId, retryAfter } = {}) {
    super(message);
    this.name = 'ApiError';
    this.service = service;
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
    this.retryAfter = retryAfter;
  }

  toJSON() {
    return {
      service: this.service,
      status: this.status,
      code: this.code,
      message: this.message,
      requestId: this.requestId,
      details: this.details,
    };
  }
}

export const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

const RETRYABLE_NETWORK = new Set(['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']);

function isNetworkError(error) {
  const code = error?.cause?.code ?? error?.code;
  return error?.name === 'TypeError' || RETRYABLE_NETWORK.has(code);
}

/**
 * fetch with a retry policy.
 * - 429 with retry-after <= 60s: wait and retry (a per-minute limit). Longer: give up (a daily quota).
 * - 429 with no retry-after (Sketchfab's download links): back off 10 s, 20 s, 40 s.
 * - 5xx and network errors: retry with backoff.
 * - parseError(response, body) turns a failed response into an ApiError.
 */
export async function fetchWithRetry(service, url, init, { parseError, attempts = 4, signal } = {}) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let response;
    try {
      response = await fetch(url, { ...init, signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = new ApiError(service, 0, 'NETWORK_ERROR', `Could not reach ${service}: ${error.cause?.code ?? error.message}`);
      if (isNetworkError(error) && attempt < attempts - 1) {
        await sleep(1000 * 2 ** attempt, signal);
        continue;
      }
      throw lastError;
    }
    if (response.ok) return response;

    const text = await response.text();
    let body;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { raw: text.slice(0, 300) };
    }
    const error = parseError(response, body);
    const retryAfter = Number(response.headers.get('retry-after'));
    error.retryAfter = Number.isFinite(retryAfter) ? retryAfter : undefined;

    const unsaid = response.status === 429 && !response.headers.get('retry-after');
    if (unsaid && attempt < attempts - 1) {
      await sleep(10_000 * 2 ** attempt, signal);
      continue;
    }
    const shortWait = response.status === 429 && Number.isFinite(retryAfter) && retryAfter <= 60;
    const conflictInUse = response.status === 409 && error.code === 'IDEMPOTENCY_KEY_IN_USE';
    if ((shortWait || conflictInUse) && attempt < attempts - 1) {
      await sleep(Math.max(1, retryAfter || 1) * 1000, signal);
      continue;
    }
    if (response.status >= 500 && attempt < attempts - 1) {
      await sleep(1000 * 2 ** attempt, signal);
      continue;
    }
    throw error;
  }
  throw lastError;
}
