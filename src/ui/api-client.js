// src/ui/api-client.js
//
// Thin fetch wrapper for /api/*. Extraction calls are long (one Claude call can
// run a minute or more on a heavy doc), so postJson takes an optional per-call
// timeout and retry policy — see postJsonResilient below for the long-call door.

/** Errors worth a second attempt: the request never landed, or the far side
 *  was momentarily unavailable. A deterministic failure (corrupt .docx, bad
 *  payload) is NOT retried — each retry is a real, billable Claude call. */
function isTransient(err) {
  if (!err) return false;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
  if (err.name === 'TypeError') return true; // fetch network failure
  const msg = String(err.message || '').toLowerCase();
  return (
    err.status === 429 ||
    err.status === 502 ||
    err.status === 503 ||
    err.status === 504 ||
    /overloaded|rate.?limit|timed? ?out|timeout|econnreset|socket hang up|network|temporarily/.test(msg)
  );
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * POST JSON and return the parsed body.
 *
 * @param {string} url
 * @param {object} payload
 * @param {object} [opts]
 * @param {number} [opts.timeoutMs]  — abort the attempt after this long (0 = no timeout)
 * @param {AbortSignal} [opts.signal] — caller's cancel signal (e.g. "Cancel import")
 */
export async function postJson(url, payload, { timeoutMs = 0, signal } = {}) {
  // Compose the caller's cancel signal with our own timeout so either can abort.
  const ac = new AbortController();
  const onAbort = () => ac.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = timeoutMs > 0
    ? setTimeout(() => ac.abort(new DOMException(`Request timed out after ${Math.round(timeoutMs / 1000)}s`, 'TimeoutError')), timeoutMs)
    : null;

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ac.signal,
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const error = new Error(data?.message || data?.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }

  return data;
}

/**
 * postJson with bounded retries for long-running API calls.
 *
 * Retries transient failures only (see isTransient) with linear backoff. A
 * caller-supplied signal aborts immediately and is never retried — cancel
 * means cancel.
 */
export async function postJsonResilient(url, payload, {
  timeoutMs = 0,
  retries = 1,
  backoffMs = 1500,
  signal,
  onRetry,
} = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await postJson(url, payload, { timeoutMs, signal });
    } catch (err) {
      if (signal?.aborted) throw err;          // user cancelled — stop here
      lastErr = err;
      if (attempt === retries || !isTransient(err)) throw err;
      onRetry?.(attempt + 1, err);
      await sleep(backoffMs * (attempt + 1));
    }
  }
  throw lastErr;
}

export async function fileToBase64(file) {
  const arrayBuffer = await file.arrayBuffer();
  let binary = '';
  const bytes = new Uint8Array(arrayBuffer);
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}
