function parseTimestamp(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  const sqliteLike = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (sqliteLike) {
    const [, datePart, timePart, seconds = '00'] = sqliteLike;
    return new Date(`${datePart}T${timePart}:${seconds}Z`);
  }
  return new Date(raw);
}

export function formatTime(iso) {
  const d = parseTimestamp(iso);
  if (!d || Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit' }).format(d);
}

export function initials(name = '') {
  const cleaned = String(name || '').trim();
  const parts = cleaned.split(/\s+/).filter(Boolean).slice(0, 2);
  const value = parts.map(p => p[0]?.toUpperCase() || '').join('');
  return value || (cleaned ? cleaned[0].toUpperCase() : 'U');
}

export function formatDisplayName(user = {}) {
  const raw = String(user.username || user.other_username || user.name || 'Usuario').trim() || 'Usuario';
  const tag = String(user.tag || user.other_tag || user.discriminator || '').trim();
  if (tag) {
    const suffix = new RegExp(`\s*#${tag}$`);
    return raw.replace(suffix, '').trim() || raw;
  }
  const genericSuffix = raw.match(/^(.*?)(?:\s*#\d{4})$/);
  return genericSuffix?.[1]?.trim() || raw;
}

export function formatSecondaryTag(user = {}) {
  return String(user.tag || user.other_tag || user.discriminator || '').trim();
}

export function formatHandle(user = {}) {
  const username = formatDisplayName(user);
  const tag = formatSecondaryTag(user);
  return tag ? `${username}#${tag}` : username;
}

export function formatDmDisplayName(dm = {}) {
  return formatDisplayName(dm);
}
