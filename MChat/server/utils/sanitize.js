const ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export function escapeHtml(input = '') {
  return String(input).replace(/[&<>"']/g, ch => ESCAPE_MAP[ch]);
}

export function toShortText(input = '', max = 220) {
  const clean = String(input || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function parseJson(text, fallback = null) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function isSafeUrlCandidate(url) {
  return Boolean(url) && typeof url === 'string';
}

export function sanitizePublicUrl(input, { allowRelative = true } = {}) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  if (allowRelative && raw.startsWith('/')) {
    return raw;
  }

  try {
    const parsed = new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
