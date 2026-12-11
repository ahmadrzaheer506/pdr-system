// Thin fetch wrapper - cookie-based auth, JSON in/out, friendly errors.
const BASE = '/api';

export function readCookie(name) {
  if (typeof document === 'undefined' || !document.cookie) return '';
  const prefix = `${name}=`;
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) return decodeURIComponent(trimmed.slice(prefix.length));
  }
  return '';
}

async function request(method, path, body, options) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && method !== 'HEAD') {
    const csrf = readCookie('pdr_csrf');
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    credentials: 'include',
    body: body ? JSON.stringify(body) : undefined,
    signal: options?.signal,
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const api = {
  get: (path, options) => request('GET', path, undefined, options),
  post: (path, body, options) => request('POST', path, body || {}, options),
  put: (path, body, options) => request('PUT', path, body || {}, options),
  del: (path, options) => request('DELETE', path, undefined, options),
  /**
   * POST that answers as JSON lines. onEvent sees each line as it arrives; the promise
   * resolves with the final "done" event.
   */
  stream: async (path, body, options) => {
    const headers = { 'Content-Type': 'application/json' };
    const csrf = readCookie('pdr_csrf');
    if (csrf) headers['X-CSRF-Token'] = csrf;
    const res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify(body || {}),
      signal: options?.signal,
    });
    if (!res.ok || !res.body) {
      let data = null;
      try { data = await res.json(); } catch { /* empty body */ }
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let done = null;
    const take = (line) => {
      if (!line.trim()) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === 'done') done = event;
      options?.onEvent?.(event);
    };
    for (;;) {
      const { value, done: finished } = await reader.read();
      if (finished) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      lines.forEach(take);
    }
    take(buffer);
    if (!done) throw new Error('The connection closed before the answer finished. Press retry.');
    return done;
  },
  /**
   * Multipart upload (customer attachments). Does not set Content-Type so the
   * browser can attach the multipart boundary; still sends the CSRF header.
   */
  upload: async (path, formData) => {
    const headers = {};
    const csrf = readCookie('pdr_csrf');
    if (csrf) headers['X-CSRF-Token'] = csrf;
    const res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: formData,
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty body */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  },
  /**
   * Fetch a same-origin authenticated file and trigger a browser download.
   */
  download: async (path, filename) => {
    const res = await fetch(`${BASE}${path}`, { method: 'GET', credentials: 'include' });
    if (!res.ok) {
      let data = null;
      try { data = await res.json(); } catch { /* empty body */ }
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || path.split('/').pop() || 'download';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};

export function money(n) {
  return `£${Number(n || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function fmtDate(d, opts) {
  if (!d) return '-';
  return new Date(d).toLocaleDateString('en-GB', opts || { day: 'numeric', month: 'short', year: 'numeric' });
}
export function fmtDateTime(d) {
  if (!d) return '-';
  return new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
export function fmtTimeAgo(d) {
  if (!d) return '-';
  const diff = (Date.now() - new Date(d).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`;
  return fmtDate(d);
}
