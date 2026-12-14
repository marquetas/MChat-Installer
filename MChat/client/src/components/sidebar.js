import { store } from '../store/index.js';
import { renderChannelList } from './channelList.js';
import { renderDmList } from './dmList.js';
import { avatarMarkup } from './avatar.js';
import { renderBadge } from './badge.js';
import { getEffectivePresence } from '../presence/index.js';
import { formatDisplayName, formatSecondaryTag, formatHandle } from '../utils/format.js';
import { renderIcon } from '../utils/icons.js';

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"]/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[s] || s));
}

function voiceStatusLabel(status) {
  return ({ online: 'Online', away: 'Ausente', busy: 'Ocupado', offline: 'Offline' })[String(status || 'offline').toLowerCase()] || 'Offline';
}

function renderVoiceParticipant(participant, currentUserId) {
  const livePresence = getEffectivePresence(participant?.userId, participant?.status || 'offline');
  const status = String(livePresence.status || 'offline').toLowerCase();
  const isSelf = String(participant?.userId || '') === String(currentUserId || '');
  const displayName = formatDisplayName(participant);
  const tag = formatSecondaryTag(participant);
  return `
    <div class="sidebar-voice-participant ${isSelf ? 'is-self' : ''}">
      ${avatarMarkup({ username: participant?.username || 'Usuario', avatar_url: participant?.avatarUrl }, 28, { status, showStatusDot: false })}
      <div class="sidebar-voice-participant-meta">
        <div class="identity-line">
          <strong>${escapeHtml(displayName)}</strong>
          ${tag ? `<span class="identity-tag">#${escapeHtml(tag)}</span>` : ''}
          ${isSelf ? ` ${renderBadge('Tú', 'neutral', { className: 'sidebar-self-badge' })}` : ''}
        </div>
        <span>${participant?.muted ? 'Silenciado' : participant?.deafened ? 'Ensordecido' : (isSelf && livePresence.isInCall ? renderBadge('En voz', 'success', { className: 'sidebar-voice-badge' }) : voiceStatusLabel(status))}</span>
      </div>
    </div>
  `;
}

function renderVoiceSidebarCard() {
  const { voice, servers, user, route } = store.getState();
  if (route.view !== 'server' || !route.serverId) return '';
  const server = servers.find(s => s.id === route.serverId);
  if (!server) return '';
  const session = voice?.session;
  const currentUserId = user?.id;
  const rosterByChannelId = voice?.rosterByChannelId || {};
  const activeVoiceChannels = (server.channels || []).filter(ch => ch.type === 'voice' && Array.isArray(rosterByChannelId[String(ch.id)]) && rosterByChannelId[String(ch.id)].length);
  if (!activeVoiceChannels.length) return '';

  const currentChannelId = session?.channelId ?? session?.channel_id ?? null;
  const currentChannel = server?.channels?.find(c => String(c.id) === String(currentChannelId));
  const blocks = activeVoiceChannels.map(ch => {
    const participants = rosterByChannelId[String(ch.id)] || [];
    const participantList = participants.map(participant => renderVoiceParticipant(participant, currentUserId)).join('');
    return `
      <div class="sidebar-voice-channel-block">
        <div class="sidebar-voice-channel-head">
          <strong>${escapeHtml(ch.name)}</strong>
          <span class="muted">${participants.length} en llamada</span>
        </div>
        <div class="sidebar-voice-participants">${participantList}</div>
      </div>
    `;
  }).join('');

  const isCurrentCall = Boolean(voice?.uiState === 'connected' && session && (session.serverId ?? session.server_id) && (session.channelId ?? session.channel_id) && String(session.serverId ?? session.server_id) === String(route.serverId) && String(session.channelId ?? session.channel_id) === String(route.channelId || currentChannelId || ''));
  return `
    <div class="sidebar-voice-card">
      <div class="sidebar-voice-head">
        <div class="sidebar-voice-pill">
          <span class="sidebar-voice-pill-dot"></span>
          <span>Voz activa</span>
        </div>
      </div>
      <div class="sidebar-voice-channel muted">${escapeHtml(server.name)}${currentChannel ? ` · ${escapeHtml(currentChannel.name)}` : ''}</div>
      <div class="sidebar-voice-participants-head">Personas en llamada</div>
      ${blocks}
    </div>
  `;
}

function renderVoiceDock() {
  const { voice, servers } = store.getState();
  const session = voice?.session;
  const normalizedChannelId = session?.channelId ?? session?.channel_id ?? null;
  if (!session || !normalizedChannelId) return '';
  const server = servers.find(s => String(s.id) === String(session.serverId ?? session.server_id ?? ''));
  const channel = server?.channels?.find(c => String(c.id) === String(normalizedChannelId));
  const uiState = voice?.uiState || 'connected';
  const muted = Boolean(voice?.muted);
  const deafened = Boolean(voice?.deafened);
  const cameraEnabled = Boolean(voice?.cameraEnabled);
  const screenSharing = Boolean(voice?.screenSharing);
  return `
    <div class="sidebar-voice-dock sidebar-voice-dock--compact ${uiState === 'joining' ? 'is-joining' : ''}" role="toolbar" aria-label="Controles rápidos de voz">
      <span class="sidebar-voice-dock-dot ${uiState === 'connected' ? 'is-live' : ''}" title="${uiState === 'joining' ? 'Conectando a voz' : 'Voz conectada'}"></span>
      <div class="sidebar-voice-dock-actions">
        <button type="button" class="voice-room-control sidebar-voice-control ${muted ? 'is-active is-muted' : ''}" data-action="toggle-mic" title="${muted ? 'Activar micrófono' : 'Silenciar micrófono'}" aria-label="${muted ? 'Activar micrófono' : 'Silenciar micrófono'}">${renderIcon(muted ? 'mic-off' : 'mic')}</button>
        <button type="button" class="voice-room-control sidebar-voice-control ${deafened ? 'is-active is-deafened' : ''}" data-action="toggle-audio" title="${deafened ? 'Activar audio' : 'Ensordecer'}" aria-label="${deafened ? 'Activar audio' : 'Ensordecer'}">${renderIcon(deafened ? 'volume-off' : 'volume')}</button>
        <button type="button" class="voice-room-control sidebar-voice-control ${screenSharing ? 'is-active is-screen-sharing' : ''}" data-action="toggle-screen" title="${screenSharing ? 'Dejar de compartir pantalla' : 'Compartir pantalla'}" aria-label="${screenSharing ? 'Dejar de compartir pantalla' : 'Compartir pantalla'}">${renderIcon('screen')}</button>
        <button type="button" class="voice-room-control sidebar-voice-control ${cameraEnabled ? 'is-active is-camera' : ''}" data-action="toggle-camera" title="${cameraEnabled ? 'Desactivar cámara' : 'Activar cámara'}" aria-label="${cameraEnabled ? 'Desactivar cámara' : 'Activar cámara'}">${renderIcon('camera')}</button>
        <button type="button" class="voice-room-control voice-room-control-leave sidebar-voice-leave" data-action="disconnect-voice" title="Desconectar" aria-label="Desconectar">${renderIcon('leave')}</button>
      </div>
    </div>
  `;
}

export function renderSidebar() {
  const { route, user } = store.getState();
  const voiceDock = renderVoiceDock();
  const userPanel = `
    <div class="sidebar-user">
      <div class="sidebar-user-main">
        ${avatarMarkup(user, 34, { status: store.getState().presences?.[user?.id]?.status || user?.status })}
        <div class="user-meta user-meta-inline">
          <button type="button" class="user-name-line user-copy-handle" data-action="copy-user-tag" data-handle="${escapeHtml(formatHandle(user || {}))}" title="Copiar tag">
            <strong>${escapeHtml(user?.username || 'Usuario')}</strong>
            <span>#${escapeHtml(String(user?.tag || '0000'))}</span>
          </button>
        </div>
      </div>
      <div class="user-actions">
        <button type="button" class="icon-only" data-action="open-settings" title="Ajustes" aria-label="Ajustes">${renderIcon('settings')}</button>
      </div>
    </div>
  `;
  if (route.view !== 'server') {
    return `
      <div class="sidebar-head">
        <div>
          <h2>Mensajes Directos</h2>
        </div>
      </div>
      ${renderDmList()}
      <div class="sidebar-footer sidebar-footer-attached sidebar-footer-separated">
        ${voiceDock}
        ${userPanel}
      </div>
    `;
  }
  return `
    <div class="sidebar-head">
      <div>
        <h2>Canales</h2>
      </div>
    </div>
    ${route.view === 'server' ? renderChannelList() : renderDmList()}
    <div class="sidebar-footer sidebar-footer-attached sidebar-footer-separated">
      ${voiceDock}
      ${userPanel}
    </div>
  `;
}
