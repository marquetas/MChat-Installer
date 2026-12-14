import { store } from '../store/index.js';
import { avatarMarkup } from './avatar.js';
import { unreadBadge } from './unreadBadge.js';
import { safeMediaUrl } from '../utils/media.js';
import { formatHandle } from '../utils/format.js';

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"]/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[s] || s));
}

function renderDmShortcuts() {
  const { dms, unread, route, presences } = store.getState();
  const items = (dms || [])
    .filter(dm => dm && dm.other_id)
    .map(dm => {
      const otherId = dm.other_id;
      const isActive = route.view === 'dm' && String(route.dmUserId || '') === String(otherId);
      const unreadEntry = unread?.find(u => u.conversation_type === 'dm' && String(u.conversation_id || '') === String(dm.id || ''));
      const count = isActive ? 0 : Number((unreadEntry && unreadEntry.count) ?? dm.unread_count ?? 0);
      if (!count) return '';
      const title = `${formatHandle({ username: dm.other_username, tag: dm.other_tag })}${count ? ` · ${count} sin leer` : ''}`;
      return `
        <button
          type="button"
          class="rail-dm-shortcut ${isActive ? 'active' : ''}"
          data-nav="dm"
          data-action="open-dm"
          data-dm-user-id="${escapeHtml(otherId)}"
          data-dm-id="${escapeHtml(dm.id || '')}"
          title="${escapeHtml(title)}"
          aria-label="${escapeHtml(title)}"
        >
          <span class="rail-dm-shortcut-avatar">${avatarMarkup({ avatar_url: dm.other_avatar, username: dm.other_username }, 34)}</span>
          ${unreadBadge(count)}
        </button>
      `;
    }).filter(Boolean).join('');

  return items ? `<div class="rail-dm-shortcuts">${items}</div>` : '';
}

export function renderServerRail() {
  const { servers, route } = store.getState();
  return `
    <div class="rail-top">
      <button type="button" class="rail-home ${route.view === 'home' ? 'active' : ''}" data-nav="home" title="Inicio" aria-label="Inicio de MChat">
        <img class="rail-home-logo" src="/assets/logo.svg" alt="MChat" draggable="false">
      </button>
      ${renderDmShortcuts()}
    </div>
    <div class="server-list">
      ${servers.map(server => `
        <button type="button" class="server-pill ${route.view === 'server' && route.serverId === server.id ? 'active' : ''}" data-nav="server" data-server-id="${escapeHtml(server.id)}" data-channel-id="${escapeHtml(server.channels?.find(c => c.type === 'text')?.id || '')}" title="${escapeHtml(server.name)}">
          ${safeMediaUrl(server.icon_url, { allowBlob: true }) ? `<img src="${escapeHtml(safeMediaUrl(server.icon_url, { allowBlob: true }))}" alt="">` : escapeHtml(server.name.slice(0, 1).toUpperCase())}
        </button>
      `).join('')}
    </div>
    <div class="rail-divider"></div>
    <div class="rail-actions">
      <button type="button" class="rail-action" data-action="open-server-menu" title="Crear o unirse a un servidor">＋</button>
      <button type="button" class="rail-action" data-action="open-global-search" title="Buscar">🧭</button>
    </div>
  `;
}
