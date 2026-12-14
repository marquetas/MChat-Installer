import { store } from '../store/index.js';
import { api } from '../services/api.js';
import { pushToast } from '../ui/toast.js';
import { openModal, closeModal } from '../ui/modal.js';
import { renderIcon } from '../utils/icons.js';
import { formatDisplayName, formatSecondaryTag, formatDmDisplayName } from '../utils/format.js';
import { renderComposer } from './composer.js';
import { renderHomeTabs } from './homeTabs.js';
import { renderFriendRequests } from './friendRequests.js';
import { avatarMarkup } from './avatar.js';
import { safeMediaUrl } from '../utils/media.js';
import { chatViewState } from './chatViewState.js';
function escapeHtml(value) {
  return String(value || '').replace(/[&<>"]/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[s] || s));
}
function getPresenceStatus(userId, fallback = 'offline') {
  return String(store.getState().presences?.[userId]?.status || fallback || 'offline').toLowerCase();
}
function renderStatusDot(status, extraClass = '') {
  const normalized = String(status || 'offline').toLowerCase();
  const colors = {
    online: '#23A559',
    away: '#e6c84f',
    busy: '#ef5d5d',
    offline: '#667'
  };
  const color = colors[normalized] || colors.offline;
  return `<span class="status-dot ${normalized} ${extraClass}" style="background-color:${color}" aria-hidden="true"></span>`;
}
function renderSearchButton() {
  return `
      <button type="button" class="search-trigger search-trigger-top" data-action="open-global-search" aria-label="Buscar">
        <span class="search-trigger-icon" aria-hidden="true">${renderIcon('search', 'search-trigger-icon-svg')}</span>
        <span class="search-trigger-text">Buscar usuarios, mensajes o servidores</span>
      </button>
  `;
}
function channelLabel(route) {
  const { servers } = store.getState();
  const server = servers.find(s => String(s.id || '') === String(route.serverId || ''));
  const channel = server?.channels?.find(c => String(c.id || '') === String(route.channelId || ''));
  if (!channel) return '# canal';
  return channel.type === 'voice' ? `${renderIcon('mic', 'channel-label-icon')} ${escapeHtml(channel.name)}` : `# ${escapeHtml(channel.name)}`;
}
function renderServerHeadbar({ labelHtml, subtitle, showInvite = true }) {
  return `
    <div class="chat-headbar server-headbar">
      <div class="server-headbar-left">
        <div class="server-headbar-meta">
          <div class="chat-title server-headbar-title">
            <h2>${labelHtml}</h2>
            <span class="server-subtitle">${escapeHtml(subtitle)}</span>
            <span id="typing-indicator" class="typing-indicator"></span>
          </div>
          ${showInvite ? '<button type="button" id="create-invite-btn" data-action="open-server-invite" data-server-id="'+escapeHtml(String(store.getState().route.serverId || ''))+'" class="ghost-btn server-invite-btn">Invitar</button>' : ''}
        </div>
      </div>
      <div class="server-headbar-right">
        ${renderSearchButton()}
      </div>
    </div>
  `;
}
export async function openInviteModal(serverId, invite) {
  let state = store.getState();
  const server = state.servers.find(s => String(s.id || '') === String(serverId || ''));
  try {
    const freshFriends = await api.friendsHome();
    store.setState({ friends: freshFriends });
    state = store.getState();
  } catch {}
  const embed = {
    type: 'server_invite',
    title: 'Invitación a servidor',
    server_id: serverId,
    code: invite.invite.code,
    server_name: server?.name || 'Servidor',
    server_description: server?.description || '',
    member_count: server?.members?.length || 0
  };
  const friends = (state.friends?.friends || []).map(friend => ({
    friendId: friend.other_id ?? friend.id,
    username: friend.other_username ?? friend.username,
    tag: friend.other_tag ?? friend.tag,
    avatarUrl: friend.other_avatar ?? friend.avatar_url,
    status: friend.other_status ?? friend.status,
    bio: friend.other_bio ?? friend.bio
  })).filter(friend => friend.friendId);
  openModal({
    title: 'Invitación al servidor',
    content: `
      <div class="invite-modal">
        <div class="invite-modal-code">
          <div class="invite-modal-label muted">Código de invitación</div>
          <div class="invite-code-row">
            <code id="invite-code-value">${escapeHtml(invite.invite.code)}</code>
            <button type="button" class="ghost-btn compact-btn invite-copy-btn" id="copy-invite-btn">Copiar</button>
          </div>
        </div>
        <div class="invite-modal-send">
          <label class="field">
            <span>Enviar por MD</span>
            <select id="invite-dm-target">
              <option value="">Selecciona un amigo</option>
              ${friends.map(friend => `<option value="${escapeHtml(friend.friendId)}">${escapeHtml(friend.username)}${friend.tag ? `#${escapeHtml(friend.tag)}` : ''}</option>`).join('')}
            </select>
          </label>
          <div class="invite-modal-actions">
            <button type="button" class="modal-primary" id="send-invite-dm-btn" ${friends.length ? '' : 'disabled'}>Enviar invitación</button>
          </div>
          <div class="invite-modal-note muted">También puedes copiar el código y compartirlo donde quieras.</div>
          <div class="auth-error" id="invite-modal-error" aria-live="polite"></div>
        </div>
      </div>
    `
  });
  const copyBtn = document.getElementById('copy-invite-btn');
  const sendBtn = document.getElementById('send-invite-dm-btn');
  const target = document.getElementById('invite-dm-target');
  const error = document.getElementById('invite-modal-error');
  copyBtn?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(invite.invite.code);
      pushToast('Código copiado', 'success');
    } catch {
      pushToast('No se pudo copiar el código', 'error');
    }
  });
  sendBtn?.addEventListener('click', async () => {
    error.textContent = '';
    const friendId = target?.value;
    if (!friendId) {
      error.textContent = 'Selecciona un amigo para enviar la invitación.';
      return;
    }
    try {
      await api.sendDmMessage(friendId, {
        content: `Invitación a ${server?.name || 'servidor'}`,
        embeds: [embed],
        clientSocketId: window.__MB_SOCKET_ID || null
      });
      pushToast('Invitación enviada por MD', 'success');
      closeModal();
    } catch (err) {
      error.textContent = err.message;
    }
  });
}
export function renderChatView() {
  const { route, servers, dms } = store.getState();
  if (route.view === 'home') {
    const { friends } = store.getState();
    return `
      <div class="chat-headbar home-headbar">
        <div class="home-headbar-row">
          <div class="home-headbar-left">
            <div class="chat-title">
              <h2>Inicio</h2>
            </div>
          </div>
          <div class="home-headbar-right">
            ${renderHomeTabs({ ...(friends?.counts || {}), friends: friends?.friends?.length || 0 })}
            ${renderSearchButton()}
          </div>
        </div>
      </div>
      <div class="home-dashboard" id="home-dashboard"></div>
    `;
  }

  if (route.view === 'friends') {
    return `
      <div class="chat-headbar home-headbar friends-headbar">
        <div class="home-headbar-row">
          <div class="home-headbar-left">
            <div class="chat-title">
              <h2>Amigos</h2>
              <span class="server-subtitle">Solicitudes entrantes y salientes</span>
            </div>
          </div>
          <div class="home-headbar-right">
            ${renderSearchButton()}
          </div>
        </div>
      </div>
      <div class="home-dashboard" id="friends-dashboard"></div>
    `;
  }

  const server = route.view === 'server' ? servers.find(s => String(s.id || '') === String(route.serverId || '')) : null;
  const channel = route.view === 'server' ? server?.channels?.find(c => String(c.id || '') === String(route.channelId || '')) : null;
  const dm = route.view === 'dm' ? dms.find(d => String(d.other_id || '') === String(route.dmUserId || '')) : null;
  const dmPresence = store.getState().presences?.[route.dmUserId] || null;
  const dmStatus = String(dmPresence?.status || dm?.other_status || dm?.status || 'offline').toLowerCase();
  const labelHtml = route.view === 'server'
    ? channelLabel(route)
    : escapeHtml(formatDmDisplayName(dm || {}));
  const dmDisplayName = route.view === 'dm' ? escapeHtml(formatDisplayName(dm || {})) : '';
  const dmDisplayTag = route.view === 'dm' ? formatSecondaryTag(dm || {}) : '';
  const subtitle = route.view === 'server'
    ? (server?.name || 'Servidor')
    : 'Conversación privada';

  if (route.view === 'server' && channel?.type === 'voice') {
    return `
      ${renderServerHeadbar({ labelHtml, subtitle, showInvite: true })}
      <div class="voice-room-shell" id="voice-room"></div>
    `;
  }

  if (route.view === 'server') {
    return `
      ${renderServerHeadbar({ labelHtml, subtitle, showInvite: true })}
      <div class="chat-body">
        <div class="chat-loading-state" id="chat-loading-state" hidden aria-hidden="true" aria-live="polite">
          <div class="chat-loading-spinner" aria-hidden="true"></div>
          <span>Cargando chat…</span>
        </div>
        <div class="chat-drop-overlay" id="chat-drop-overlay" hidden aria-hidden="true">
          <div class="chat-drop-overlay-card">
            <strong>Suelta los archivos para enviarlos</strong>
            <span>Se adjuntarán directamente al chat.</span>
          </div>
        </div>
        <div class="chat-messages" id="chat-messages"></div>
        ${renderComposer()}
      </div>
    `;
  }

  const dmHeader = route.view === 'dm' && dm ? `
    <div class="chat-title chat-title-dm">
      <div class="chat-title-dm-row">
        ${renderStatusDot(dmStatus, 'chat-peer-status-dot chat-peer-status-dot-leading')}
        <h2 class="chat-title-entity">${dmDisplayName}${dmDisplayTag ? `<span class="chat-title-tag">#${escapeHtml(dmDisplayTag)}</span>` : ''}</h2>
      </div>
      <span class="server-subtitle">Conversación privada</span>
      <span id="typing-indicator" class="typing-indicator"></span>
    </div>
  ` : `
    <div class="chat-title">
      <h2>${escapeHtml(labelHtml)}</h2>
      <span class="server-subtitle">${escapeHtml(subtitle)}</span>
      <span id="typing-indicator" class="typing-indicator"></span>
    </div>
  `;
  return `
    <div class="chat-headbar">
      ${dmHeader}
    </div>
    <div class="chat-body">
      <div class="chat-loading-state" id="chat-loading-state" hidden aria-hidden="true" aria-live="polite">
        <div class="chat-loading-spinner" aria-hidden="true"></div>
        <span>Cargando chat…</span>
      </div>
      <div class="chat-drop-overlay" id="chat-drop-overlay" hidden aria-hidden="true">
        <div class="chat-drop-overlay-card">
          <strong>Suelta los archivos para enviarlos</strong>
          <span>Se adjuntarán directamente al chat.</span>
        </div>
      </div>
      <div class="chat-messages" id="chat-messages"></div>
      ${renderComposer()}
    </div>
  `;
}
