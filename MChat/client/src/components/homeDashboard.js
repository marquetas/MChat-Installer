import { escapeHtml } from '../utils/escape.js';
import { store } from '../store/index.js';
import { avatarMarkup } from './avatar.js';
import { formatDisplayName, formatSecondaryTag, formatHandle } from '../utils/format.js';

function friendRow(friend) {
  const presence = store.getState().presences?.[friend.id]?.status || friend.status || 'offline';
  const activity = friend.bio || `Estado: ${presence}`;
  return `
    <button type="button" class="home-card home-user-row" data-action="open-dm" data-dm-user-id="${escapeHtml(friend.id)}" data-dm-id="${escapeHtml(friend.dm_id || '')}">
      ${avatarMarkup(friend, 38, { showStatusDot: false })}
      <div class="home-card-meta">
        <div class="identity-line">
          <strong title="${escapeHtml(formatHandle(friend))}">${escapeHtml(formatDisplayName(friend))}</strong>
          ${formatSecondaryTag(friend) ? `<span class="identity-tag">#${escapeHtml(formatSecondaryTag(friend))}</span>` : ''}
        </div>
        <span title="${escapeHtml(activity)}">${escapeHtml(activity)}</span>
      </div>
    </button>
  `;
}

function emptyStateIcon() {
  return `
    <svg class="empty-state-icon-svg" viewBox="0 0 56 56" aria-hidden="true" focusable="false">
      <circle cx="28" cy="28" r="20" fill="none" stroke="currentColor" stroke-width="1.8" opacity=".22" />
      <path d="M19 28h18M28 19v18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity=".32" />
      <circle cx="28" cy="28" r="4" fill="currentColor" opacity=".35" />
    </svg>
  `;
}

export function renderHomeDashboard() {
  const { friends, presences } = store.getState();
  const list = friends?.friends || [];
  const online = list.filter(f => {
    const status = (presences?.[f.id]?.status || f.status || 'offline').toLowerCase();
    return ['online', 'away', 'busy'].includes(status);
  });

  if (!online.length) {
    return `
      <section class="home-section home-section-primary home-section-empty-centered">
        <div class="empty-state empty-state-hero">
          <div class="empty-state-icon empty-state-icon-svg-wrap">${emptyStateIcon()}</div>
          <strong>Tu lista de amigos conectados está vacía.</strong>
          <span>Cuando alguien esté online aparecerá aquí.</span>
        </div>
      </section>
    `;
  }

  return `
    <section class="home-section home-section-primary home-section-online">
      <div class="home-section-head home-section-head-inline">
        <strong>Online (${online.length})</strong>
      </div>
      <div class="home-list home-list-main home-online-list">
        ${online.map(friendRow).join('')}
      </div>
    </section>
  `;
}
