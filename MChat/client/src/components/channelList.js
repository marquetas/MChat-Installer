import { escapeHtml } from '../utils/escape.js';
import { store } from '../store/index.js';
import { unreadBadge } from './unreadBadge.js';

function channelIcon(type) {
  if (type === 'voice') return '🔊';
  if (type === 'text') return '#';
  return '•';
}

function canCreateChannel(server, userId) {
  if (!server || !userId) return false;
  if (String(server.owner_id || '') === String(userId)) return true;
  const member = (server.members || []).find(m => String(m.id || '') === String(userId));
  const role = String(member?.role_name || '').toLowerCase();
  return role === 'admin' || role === 'ayudante';
}

function renderChannelRow(ch, route, unread) {
  const state = store.getState();
  const connectedVoiceId = state.voice?.session?.channelId || state.voice?.session?.channel_id || null;
  const isActive = route.view === 'server' && String(route.channelId || '') === String(ch.id);
  const isConnected = ch.type === 'voice' && String(connectedVoiceId || '') === String(ch.id);
  const count = ch.type === 'voice' ? 0 : (isActive ? 0 : (unread?.find(u => u.conversation_type === 'channel' && u.conversation_id === ch.id)?.count || 0));
  return `
    <button class="channel-item ${ch.type === 'voice' ? 'voice-channel' : ''} ${isActive ? 'active' : ''} ${isConnected ? 'is-connected' : ''}" data-channel-id="${escapeHtml(ch.id)}" aria-current="${isActive ? 'true' : 'false'}">
      <span class="channel-icon ${ch.type === 'voice' ? 'voice' : ''}">${channelIcon(ch.type)}</span>
      <span class="channel-name" title="${escapeHtml(ch.name)}">${escapeHtml(ch.name)}</span>
      ${isConnected ? '<span class="voice-channel-pill">En voz</span>' : ''}
      ${count ? unreadBadge(count) : ''}
    </button>`;
}

export function renderChannelList() {
  const { servers, route, unread, user } = store.getState();
  const server = servers.find(s => s.id === route.serverId);
  if (!server) return '';
  const channels = server.channels || [];
  const textChannels = channels.filter(ch => ch.type === 'text');
  const voiceChannels = channels.filter(ch => ch.type === 'voice');
  const canCreate = canCreateChannel(server, user?.id);
  return `
    <div class="sidebar-section server-channels">
      <div class="section-head server-section-head">
        <strong class="server-name" title="${escapeHtml(server.name)}">${escapeHtml(server.name)}</strong>
        <div class="section-head-actions">
          ${canCreate ? '<button type="button" class="icon-only channel-create-btn" data-action="create-channel" title="Crear canal">＋</button>' : ''}
        </div>
      </div>
      <div class="channel-groups">
        <div class="channel-group">
          <div class="channel-group-label">CANALES DE TEXTO</div>
          <div class="channel-list channel-list-grouped">
            ${textChannels.length ? textChannels.map(ch => renderChannelRow(ch, route, unread)).join('') : '<div class="channel-empty">Sin canales de texto</div>'}
          </div>
        </div>
        <div class="channel-group">
          <div class="channel-group-label">CANALES DE VOZ</div>
          <div class="channel-list channel-list-grouped">
            ${voiceChannels.length ? voiceChannels.map(ch => renderChannelRow(ch, route, unread)).join('') : '<div class="channel-empty">Sin canales de voz</div>'}
          </div>
        </div>
      </div>
    </div>
  `;
}
