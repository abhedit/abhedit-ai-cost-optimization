export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error ?? 'Request failed');
    this.status = status;
    this.body = body;
  }
}

export async function api(path, { method = 'GET', body, csv } = {}) {
  const headers = {};
  if (method !== 'GET') headers['X-Requested-With'] = 'abhedit';
  if (csv !== undefined) headers['Content-Type'] = 'text/csv';
  else if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(path, { method, headers, credentials: 'same-origin', body: csv ?? (body === undefined ? undefined : JSON.stringify(body)) });
  } catch {
    throw new ApiError(0, { error: 'Could not reach ABHEDIT. Check your connection and try again.' });
  }
  const data = (response.headers.get('content-type') ?? '').includes('json') ? await response.json() : await response.text();
  if (!response.ok) throw new ApiError(response.status, typeof data === 'object' ? data : { error: 'Request failed' });
  return data;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

export function safeNext(value) {
  return typeof value === 'string' && /^\/(?![/\\])/.test(value) ? value : '/app.html';
}
