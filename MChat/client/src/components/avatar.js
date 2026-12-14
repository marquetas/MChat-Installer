import { escapeHtml } from '../utils/escape.js';
import { initials } from '../utils/format.js';
import { safeMediaUrl, isGifUrl } from '../utils/media.js';

const STATUS_COLORS = {
  online: 'var(--success)',
  away: 'var(--warning)',
  busy: 'var(--error)',
  offline: 'var(--muted-strong)'
};

function normalizePresenceStatus(status) {
  const value = String(status || '').trim().toLowerCase();
  if (!value) return 'offline';
  if (value === 'connected' || value === 'available') return 'online';
  if (value === 'idle') return 'away';
  if (value === 'dnd' || value === 'do_not_disturb') return 'busy';
  if (value === 'invisible' || value === 'hidden') return 'offline';
  return value in STATUS_COLORS ? value : 'offline';
}

export function avatarMarkup(user, size = 32, opts = {}) {
  const src = safeMediaUrl(user?.avatar_url || user?.avatarUrl || '', { allowBlob: true });
  const normalizedStatus = normalizePresenceStatus(opts.status || user?.status || user?.presence?.status || '');
  const showDot = opts.showStatusDot ?? true;
  const fallbackName = user?.username || user?.name || user?.tag || 'U';
  const color = STATUS_COLORS[normalizedStatus] || STATUS_COLORS.offline;
  const extraClass = opts.className ? ` ${opts.className}` : '';
  const dot = showDot
    ? `<span class="avatar-status ${normalizedStatus}" style="background-color:${color};"></span>`
    : '';
  const avatarMarkupInner = src
    ? (isGifUrl(src)
      ? `
        <img class="avatar avatar-static-fallback" style="width:${size}px;height:${size}px" src="${escapeHtml(src)}" alt="${escapeHtml(String(user?.username || user?.name || 'Avatar'))}" aria-hidden="true">
        <canvas class="avatar avatar-gif" style="width:${size}px;height:${size}px" data-gif-avatar="${escapeHtml(src)}" data-gif-loops="2" aria-label="Avatar animado"></canvas>`
      : `<img class="avatar" style="width:${size}px;height:${size}px" src="${escapeHtml(src)}" alt="${escapeHtml(String(user?.username || user?.name || 'Avatar'))}">`)
    : `<div class="avatar avatar-fallback" style="width:${size}px;height:${size}px">${escapeHtml(initials(fallbackName))}</div>`;
  return `
    <span class="avatar-shell${extraClass}" style="width:${size}px;height:${size}px">
      ${avatarMarkupInner}
      ${dot}
    </span>
  `;
}
