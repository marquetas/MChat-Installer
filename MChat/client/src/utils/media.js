export function safeMediaUrl(value, { allowBlob = false } = {}) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('/')) return raw;
  if (allowBlob && raw.startsWith('blob:')) return raw;
  try {
    const url = new URL(raw, window.location.origin);
    if (['http:', 'https:'].includes(url.protocol)) return url.toString();
    if (allowBlob && url.protocol === 'blob:') return url.toString();
    return '';
  } catch {
    return '';
  }
}

export function isGifUrl(value) {
  return /\.gif(?:$|[?#])/i.test(String(value || '').trim());
}
