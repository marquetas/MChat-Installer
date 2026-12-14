import { store } from '../store/index.js';
import { avatarMarkup } from './avatar.js';
import { renderBadge } from './badge.js';
import { getEffectivePresence } from '../presence/index.js';
import { formatDisplayName, formatSecondaryTag, formatHandle } from '../utils/format.js';

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"]/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[s] || s));
}

export function renderMemberList() {
  const { route, servers } = store.getState();
  if (route.view === 'home') return '';
  const server = servers.find(s => s.id === route.serverId);
  if (!server || route.view !== 'server') {
    return `
      <div class="members-head">Estado</div>
      <div class="members-list">
        <div class="status-inline">Presencia, llamadas y pantalla compartida se muestran aquí.</div>
      </div>
    `;
  }

  const members = server.members || [];
  return `
    <div class="members-head">Miembros · ${members.length}</div>
    <div class="members-list">
      ${members.map(m => {
        const livePresence = getEffectivePresence(m.id, m.status || 'offline');
        const liveStatus = String(livePresence.status || 'offline').toLowerCase();
        const isInCall = Boolean(livePresence.isInCall);
        return `
        <div class="member-row" data-user-id="${escapeHtml(m.id || '')}" data-user-username="${escapeHtml(m.username || '')}" data-user-tag="${escapeHtml(m.tag || '')}" data-user-avatar="${escapeHtml(m.avatar_url || '')}" data-user-status="${liveStatus}" data-user-bio="${escapeHtml(m.bio || '')}">
          ${avatarMarkup(m, 28, { status: liveStatus, showStatusDot: false })}
          <div class="member-meta">
            <div class="identity-line">
              <strong>${escapeHtml(formatDisplayName(m))}</strong>
              ${formatSecondaryTag(m) ? `<span class="identity-tag">#${escapeHtml(formatSecondaryTag(m))}</span>` : ''}
            </div>
            <span>${isInCall ? renderBadge('En voz', 'success', { className: 'member-badge' }) : escapeHtml(liveStatus)}</span>
          </div>
        </div>
      `; }).join('')}
    </div>
  `;
}
