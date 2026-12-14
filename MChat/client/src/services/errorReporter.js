function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return 'null';
  }
}

function normalizeError(error) {
  if (error instanceof Error) {
    return {
      name: error.name || 'Error',
      message: error.message || 'Unknown error',
      stack: error.stack || ''
    };
  }
  if (typeof error === 'string') {
    return {
      name: 'Error',
      message: error,
      stack: ''
    };
  }
  return {
    name: 'Error',
    message: String(error ?? 'Unknown error'),
    stack: ''
  };
}

async function sendErrorPayload(payload) {
  const body = safeJson(payload);
  const endpoint = '/api/logs/client-error';
  if (navigator.sendBeacon) {
    try {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon(endpoint, blob)) return true;
    } catch {
      // fall through to fetch
    }
  }
  try {
    await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
      credentials: 'include'
    });
    return true;
  } catch {
    return false;
  }
}

export async function reportClientError(error, context = 'client', extra = {}) {
  const normalized = normalizeError(error);
  const payload = {
    error: normalized,
    context,
    extra,
    route: window.location?.pathname || '',
    url: window.location?.href || '',
    userAgent: navigator.userAgent || '',
    userId: window.__MB_USER_ID || null
  };
  try {
    await sendErrorPayload(payload);
  } catch {
    // never block the UI on logging
  }
}

export function installClientErrorHandlers() {
  if (window.__MB_ERROR_HANDLERS_INSTALLED) return;
  window.__MB_ERROR_HANDLERS_INSTALLED = true;

  window.addEventListener('error', event => {
    const error = event.error || new Error(event.message || 'Unknown client error');
    reportClientError(error, 'window.error', {
      filename: event.filename || '',
      lineno: event.lineno || 0,
      colno: event.colno || 0
    });
  });

  window.addEventListener('unhandledrejection', event => {
    reportClientError(event.reason || new Error('Unhandled rejection'), 'window.unhandledrejection');
  });
}
