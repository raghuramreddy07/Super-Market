const API_BASE = (import.meta.env.VITE_API_BASE || '/api').replace(/\/+$/, '');

export function apiUrl(path) {
  return API_BASE + '/' + path.replace(/^\/?(?:api\/)?/, '');
}

export async function apiRequest(path, options = {}) {
  const { method = 'GET', body, headers = {} } = options;

  const config = {
    method,
    credentials: 'include',
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
  };

  if (body !== undefined) {
    config.body = JSON.stringify(body);
  }

  const res = await fetch(apiUrl(path), config);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    const message = data?.error?.message || `Request failed (${res.status})`;
    const err = new Error(message);
    err.status = res.status;
    err.code = data?.error?.code;
    err.details = data?.error?.details;
    if (err.message === 'Validation failed' && err.details) {
      err.message =
        Object.entries(err.details)
          .map(
            ([field, messages]) =>
              field.replace(/([A-Z])/g, ' $1') + ' — ' + [].concat(messages).join(', '),
          )
          .join('. ') || err.message;
    }
    throw err;
  }

  return data;
}
