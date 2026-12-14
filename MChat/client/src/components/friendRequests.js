import { escapeHtml } from '../utils/escape.js';
import { store } from '../store/index.js';
import { avatarMarkup } from './avatar.js';
import { renderBadge } from './badge.js';
import { formatDisplayName, formatSecondaryTag, formatHandle } from '../utils/format.js';

function requestCard(req, type) {
  const subtitle = req.message || req.bio || (type === 'incoming' ? 'Solicitud entrante' : 'Solicitud enviada');
  return `
    <div class="request-card compact home-request-row request-row-flat">
      ${avatarMarkup(req, 36, { showStatusDot: false })}
      <div class="request-meta">
        <div class="identity-line">
          <strong title="${escapeHtml(formatHandle(req))}">${escapeHtml(formatDisplayName(req))}</strong>
          ${formatSecondaryTag(req) ? `<span class="identity-tag">#${escapeHtml(formatSecondaryTag(req))}</span>` : ''}
        </div>
        <span title="${escapeHtml(subtitle)}">${escapeHtml(subtitle)}</span>
      </div>
      ${type === 'incoming' ? `<div class="request-actions stack"><button type="button" class="ghost" data-action="accept-request" data-id="${escapeHtml(req.id)}">Aceptar</button><button type="button" class="ghost" data-action="reject-request" data-id="${escapeHtml(req.id)}">Rechazar</button></div>` : '<div class="request-chip muted">Pendiente</div>'}
    </div>
  `;
}

function renderRequestsTab(tab, count, label) {
  const active = tab === store.getState().ui?.activeFriendsTab ? 'active' : '';
  return `
    <button type="button" class="tab-btn friends-tab ${active}" data-action="set-friends-tab" data-tab="${escapeHtml(tab)}" aria-pressed="${active ? 'true' : 'false'}">
      <span>${label}</span>
      ${renderBadge(count, 'neutral', { className: 'tab-count' })}
    </button>
  `;
}

export function renderFriendRequests() {
  const { friends, ui } = store.getState();
  const incoming = friends?.incoming || [];
  const outgoing = friends?.outgoing || [];
  const activeTab = ui?.activeFriendsTab || 'incoming';
  const visibleList = activeTab === 'outgoing' ? outgoing : incoming;
  const emptyCopy = activeTab === 'outgoing' ? 'No has enviado solicitudes.' : 'No tienes solicitudes entrantes.';
  const emptyTitle = activeTab === 'outgoing' ? 'Salientes vacías' : 'Entrantes vacías';

  return `
    <section class="friends-page">
      <div class="friends-panel friends-add-strip">
        <div class="friends-panel-head friends-panel-head-tight">
          <div>
            <h3>Añadir amigo</h3>
            <p class="muted">Escribe su nombre de usuario o su tag completo.</p>
          </div>
        </div>
        <form id="friends-add-form" class="modal-form friends-add-form friends-add-inline friends-add-compact">
          <label class="field friends-add-field">
            <span>Usuario o tag</span>
            <input name="username" placeholder="ejemplo o ejemplo#0000" autocomplete="off" required />
          </label>
          <button type="submit" class="modal-primary friends-add-submit">Enviar solicitud</button>
          <div class="auth-error" id="friends-add-error" aria-live="polite"></div>
        </form>
      </div>

      <div class="friends-panel friends-solicitations-panel">
        <div class="friends-panel-head friends-panel-head-tight">
          <div>
            <h3>Solicitudes</h3>
            <p class="muted">Gestión rápida de solicitudes entrantes y salientes.</p>
          </div>
        </div>
        <div class="friends-tabs friends-tabs-requests" role="tablist" aria-label="Solicitudes de amistad">
          ${renderRequestsTab('incoming', incoming.length, 'Entrantes')}
          ${renderRequestsTab('outgoing', outgoing.length, 'Salientes')}
        </div>
        <div class="friends-request-list">
          ${visibleList.length ? visibleList.map(req => requestCard(req, activeTab === 'outgoing' ? 'outgoing' : 'incoming')).join('') : `
            <div class="empty-state friends-empty-state">
              <div class="empty-state-icon empty-state-icon-svg-wrap">
                <svg class="empty-state-icon-svg" viewBox="0 0 56 56" aria-hidden="true" focusable="false">
                  <circle cx="28" cy="28" r="20" fill="none" stroke="currentColor" stroke-width="1.8" opacity=".22" />
                  <path d="M19 28h18M28 19v18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity=".32" />
                </svg>
              </div>
              <strong>${emptyTitle}</strong>
              <span class="muted">${emptyCopy}</span>
            </div>
          `}
        </div>
      </div>
    </section>
  `;
}
