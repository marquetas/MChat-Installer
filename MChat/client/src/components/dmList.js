import { escapeHtml } from '../utils/escape.js';
import { store } from '../store/index.js';
import { avatarMarkup } from './avatar.js';
import { formatDisplayName, formatSecondaryTag, formatHandle } from '../utils/format.js';
import { unreadBadge } from './unreadBadge.js';

function escapeDmName(dm) {
  const name = String(dm.other_username || dm.username || 'Usuario').trim();
  const tag = String(dm.other_tag || dm.tag || '').trim();
  return tag ? `${name}#${tag}` : name;
}

function getUnreadCountForDm(dm, unread = []) {
  const unreadEntry = unread.find(u => u.conversation_type === 'dm' && String(u.conversation_id || '') === String(dm.id || ''));
  return Number(unreadEntry?.count ?? dm.unread_count ?? 0);
}

function getDmActivityScore(dm, unread = []) {
  const unreadEntry = unread.find(u => u.conversation_type === 'dm' && String(u.conversation_id || '') === String(dm.id || ''));
  const unreadCount = Number(unreadEntry?.count ?? dm.unread_count ?? 0);
  const unreadAt = unreadEntry?.updated_at || dm.last_message_at || dm.updated_at || '';
  return { unreadCount, unreadAt: unreadAt ? new Date(unreadAt).getTime() : 0 };
}

export function renderDmList() {
  const { dms, route, unread } = store.getState();

  const visibleDms = (dms || [])
    .slice()
    .sort((a, b) => {
      const scoreA = getDmActivityScore(a, unread);
      const scoreB = getDmActivityScore(b, unread);
      return scoreB.unreadAt - scoreA.unreadAt;
    });

  if (!visibleDms.length) {
    return '';
  }

  return `
    <div class="dm-list">
      ${visibleDms.map(dm => {
        const otherId = dm.other_id;
        const isActive = route.view === 'dm' && String(route.dmUserId || '') === String(otherId);
        const count = isActive ? 0 : getUnreadCountForDm(dm, unread);
        return `
          <button type="button" class="dm-item ${isActive ? 'active' : ''} ${count > 0 ? 'has-unread' : ''}" data-nav="dm" data-action="open-dm" data-dm-user-id="${escapeHtml(otherId)}" data-dm-id="${escapeHtml(dm.id || '')}" aria-label="Abrir DM con ${escapeHtml(escapeDmName(dm))}">
            <span class="dm-avatar">${avatarMarkup({ avatar_url: dm.other_avatar, username: dm.other_username }, 34, { showStatusDot: false })}</span>
            <span class="dm-meta">
              <span class="identity-line dm-name-line" title="${escapeHtml(formatHandle(dm))}">
                <strong class="dm-name-text">${escapeHtml(formatDisplayName(dm))}</strong>
                ${formatSecondaryTag(dm) ? `<span class="identity-tag dm-tag">#${escapeHtml(formatSecondaryTag(dm))}</span>` : ''}
              </span>
              <span class="dm-preview" title="${escapeHtml(dm.last_message || 'Nuevo mensaje')}">${escapeHtml(dm.last_message || 'Nuevo mensaje')}</span>
            </span>
            ${unreadBadge(count)}
          </button>
        `;
      }).join('')}
    </div>
  `;
}
