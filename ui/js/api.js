// Talks to ReportShift's server. Every change carries the X-ReportShift header the server requires; the session is
// an HttpOnly cookie that the browser sends by itself. Paths are relative, so the window also works when a reverse
// proxy serves it under a sub-path.
export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let onSignedOut = () => {};
export function whenSignedOut(fn) {
  onSignedOut = fn;
}

export async function request(method, path, body, { signal } = {}) {
  const headers = {};
  if (method !== 'GET') headers['X-ReportShift'] = '1';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`api/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal, credentials: 'same-origin', cache: 'no-store' });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, 'ReportShift is not answering. Check that its container is running, then try again.');
  }
  // A wrong password at sign-in is also a 401; everywhere else it means the session has ended.
  if (res.status === 401 && path !== 'login') {
    onSignedOut();
    throw new ApiError(401, 'Your session has ended. Sign in again.');
  }
  return res;
}

export async function api(method, path, body, opts) {
  const res = await request(method, path, body, opts);
  const json = (res.headers.get('content-type') || '').includes('json') ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, json?.error || `ReportShift answered with an error (${res.status}).`);
  return json;
}
