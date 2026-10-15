// The one place that talks to the server. It adds the header the server
// requires on state-changing admin requests, gives up on a request that never
// answers, turns every failure into a clear message, and sends the person to the
// sign-in page when the session has ended.

export const BASE = (document.querySelector('meta[name="advix-base"]') || {}).content || '';
const TIMEOUT_MS = 40000;   // longer than the 25 seconds a send may wait for the safety engine

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.name = 'ApiError';
    this.status = status || 0;
    this.data = data || null;
  }
}

let leaving = false;
export function goToLogin(expired) {
  if (leaving) return;
  leaving = true;
  window.location.href = `${BASE}/login${expired ? '?reason=expired' : ''}`;
}

async function request(method, path, body, form) {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  const headers = { 'X-ADVIX-Admin': '1' };
  const opts = { method, credentials: 'same-origin', headers };
  if (ctl) opts.signal = ctl.signal;
  if (form) opts.body = form;   // multipart: the browser sets the content type and boundary
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(path, opts);
  } catch (err) {
    throw new ApiError(err && err.name === 'AbortError'
      ? 'The server did not answer in time. Try again.'
      : 'Could not reach the server. Check the connection and try again.', 0);
  } finally {
    if (timer) clearTimeout(timer);
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (res.status === 401) { goToLogin(true); throw new ApiError('Your session ended. Sign in again.', 401, data); }
  if (!res.ok || !data || data.success === false) {
    const msg = (data && data.error) || `The request failed (status ${res.status}).`;
    throw new ApiError(msg, res.status, data);
  }
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body === undefined ? {} : body),
  put: (path, body) => request('PUT', path, body === undefined ? {} : body),
  del: (path) => request('DELETE', path),
  upload: (path, form) => request('POST', path, undefined, form),
};

export const conn = (name, suffix) => `/sessions/${encodeURIComponent(name)}${suffix || ''}`;
export function errorMessage(err) { return err && err.message ? err.message : 'Something went wrong.'; }
