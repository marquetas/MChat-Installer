import { escapeHtml } from '../utils/escape.js';
import { store } from '../store/index.js';
import { pushToast } from '../ui/toast.js';
import { playVoiceEventSound } from '../ui/sound.js';
import { renderIcon } from '../utils/icons.js';
import { loadUserPrefs } from '../utils/userPrefs.js';
import { safeMediaUrl, isGifUrl } from '../utils/media.js';
import { chatViewState } from './chatViewState.js';
import { avatarMarkup } from './avatar.js';
function voiceGridColumns(total = 1) {
  const count = Math.max(1, Number(total) || 1);
  if (count <= 1) return 1;
  if (count === 2) return 2;
  if (count <= 4) return 2;
  return Math.min(4, Math.ceil(Math.sqrt(count)));
}
function getVoiceSpeakingMap() {
  return store.getState().voice?.speakingByUserId || {};
}
function getSpeakingEntry(userId) {
  const key = String(userId || '');
  if (!key) return null;
  const entry = getVoiceSpeakingMap()[key] || null;
  if (!entry || !entry.speaking) return null;
  if (Date.now() - Number(entry.updatedAt || 0) >= 320) return null;
  return entry;
}
function isParticipantSpeaking(userId) {
  return Boolean(getSpeakingEntry(userId));
}
function getUiPrefs() {
  return store.getState().ui?.userPrefs || loadUserPrefs();
}
function resolveVoiceAvatarUrl(participant = {}) {
  const state = store.getState();
  const selfId = String(state.user?.id || '');
  const participantId = String(participant.userId || participant.user_id || '');
  const source = participant.avatarUrl
    || participant.avatar_url
    || participant.photo_url
    || participant.image_url
    || participant.other_avatar
    || (participantId && participantId === selfId ? (state.user?.avatar_url || state.user?.avatarUrl || '') : '')
    || '';
  return safeMediaUrl(source, { allowBlob: true });
}
function renderVoiceAvatar(participant, size = 96, { speaking = false } = {}) {
  const avatarUrl = resolveVoiceAvatarUrl(participant);
  const name = participant?.username || 'Usuario';
  const initials = escapeHtml(String((name || 'Usuario').slice(0, 2)).toUpperCase());
  const cls = ['voice-room-photo-avatar'];
  if (speaking) cls.push('is-speaking');
  if (!avatarUrl) cls.push('voice-room-photo-avatar--fallback');
  const cachedPreview = window.__MB_GIF_AVATAR_CACHE?.get(avatarUrl)?.previewDataUrl || '';
  const staticSrc = cachedPreview || avatarUrl;
  const avatarBody = staticSrc
    ? `<img class="avatar" style="width:${size}px;height:${size}px" src="${escapeHtml(staticSrc)}" alt="${escapeHtml(String(name || 'Avatar'))}">`
    : `<div class="avatar avatar-fallback" style="width:${size}px;height:${size}px">${initials}</div>`;

  return `
    <span class="avatar-shell ${cls.join(' ')}" data-user-id="${escapeHtml(String(participant?.userId || participant?.user_id || ''))}" style="width:${size}px;height:${size}px">
      ${avatarBody}
    </span>
  `;
}
function renderVoiceStateBadges(participant, isSpeaking) {
  const badges = [];
  if (participant?.screenSharing) badges.push(`<span class="voice-state-badge is-screen" title="Compartiendo pantalla">${renderIcon('screen')}</span>`);
  if (participant?.deafened) badges.push(`<span class="voice-state-badge is-deafened" title="Ensordecido">${renderIcon('mic-off')}</span>`);
  else if (participant?.muted) badges.push(`<span class="voice-state-badge is-muted" title="Micrófono silenciado">${renderIcon('mic-off')}</span>`);
  return badges.length ? `<div class="voice-state-badges">${badges.join('')}</div>` : '';
}

export function syncVoiceSpeakingIndicators(root = document, voice = {}) {
  if (!root?.querySelectorAll) return;
  const speakingMap = voice?.speakingByUserId && typeof voice.speakingByUserId === 'object' ? voice.speakingByUserId : {};
  const speakingIds = new Set(Object.entries(speakingMap)
    .filter(([, value]) => value && value.speaking)
    .map(([userId]) => String(userId)));

  for (const node of root.querySelectorAll('[data-user-id]')) {
    const userId = String(node.dataset?.userId || '');
    const speaking = Boolean(userId && speakingIds.has(userId));
    node.classList.toggle('is-speaking', speaking);
    node.querySelector?.('.voice-room-photo-avatar')?.classList?.toggle('is-speaking', speaking);
  }

  for (const node of root.querySelectorAll('.voice-room-participant-pill[data-user-id]')) {
    const userId = String(node.dataset?.userId || '');
    node.classList.toggle('is-speaking', Boolean(userId && speakingIds.has(userId)));
  }

  for (const node of root.querySelectorAll('.voice-room-tile[data-user-id]')) {
    const userId = String(node.dataset?.userId || '');
    node.classList.toggle('is-speaking', Boolean(userId && speakingIds.has(userId)));
  }
}
function renderVoiceParticipantCard(participant, { currentUserId = null, self = false } = {}) {
  if (!participant) return '';
  const prefs = getUiPrefs();
  const voiceState = store.getState().voice || {};
  const isSpeaking = prefs.voice?.activeSpeaker !== false && isParticipantSpeaking(participant.userId);
  const status = String(participant.status || 'offline').toLowerCase();
  const displayName = `${participant.username || 'Usuario'}${participant.tag ? `#${participant.tag}` : ''}`;
  const metaLabel = participant.muted ? 'Silenciado' : participant.deafened ? 'Ensordecido' : participant.screenSharing ? 'Compartiendo pantalla' : (isSpeaking ? 'Hablando' : (status || 'online'));
  const cameraEnabled = Boolean(self ? voiceState.cameraEnabled : participant.cameraEnabled);
  return `
    <article class="voice-room-tile ${self ? 'is-self' : ''} ${cameraEnabled ? 'has-video' : 'has-avatar'}">
      <div class="voice-room-tile-media ${cameraEnabled ? 'is-video' : 'is-avatar'}">
        ${cameraEnabled ? `<video id="${self ? 'voice-local-camera-video' : `voice-participant-video-${escapeHtml(String(participant.userId || ''))}` }" class="voice-local-camera-video voice-participant-video voice-room-video" data-peer-id="${escapeHtml(String(participant.userId || ''))}" data-voice-video-kind="camera" autoplay playsinline muted></video>` : renderVoiceAvatar(participant, 96, { speaking: isSpeaking })}
        ${renderVoiceStateBadges(participant, isSpeaking)}
        <div class="voice-room-tile-overlay">
          <strong>${escapeHtml(displayName)}</strong>
          <span>${escapeHtml(metaLabel)}</span>
        </div>
      </div>
      <div class="voice-room-tile-footer">
        <span class="voice-room-tile-name">${escapeHtml(displayName)}</span>
        <span class="voice-room-tile-state">${escapeHtml(metaLabel)}</span>
      </div>
    </article>
  `;
}
function getVoiceConversationId(route = {}) {
  if (route.view === 'dm') {
    return String(route.dmId || route.dmUserId || store.getState().cache?.dmMeta?.[route.dmUserId]?.id || '');
  }
  return String(route.channelId || '');
}

function buildVoiceRoomRenderKey(route) {
  const state = store.getState();
  const voice = state.voice || {};
  const session = voice.session || null;
  const connectedChannelId = session?.channelId ?? session?.channel_id ?? session?.dmId ?? null;
  const conversationId = getVoiceConversationId(route);
  const participants = (voice?.rosterByChannelId?.[conversationId] || voice?.participants || []).filter(Boolean);
  const remoteScreenParticipant = participants.find(p => String(p.userId || '') !== String(state.user?.id || '') && p?.screenSharing) || null;
  const remoteCameraParticipant = participants.find(p => String(p.userId || '') !== String(state.user?.id || '') && p?.cameraEnabled && !p?.screenSharing) || null;
  const rosterSignature = participants.map(p => `${p.userId || ''}:${p.muted ? 1 : 0}:${p.deafened ? 1 : 0}:${p.screenSharing ? 1 : 0}:${p.cameraEnabled ? 1 : 0}`).join('|');
  const speakingSignature = voice?.speakingByUserId && typeof voice.speakingByUserId === 'object'
    ? Object.entries(voice.speakingByUserId)
        .filter(([, value]) => value && (value.speaking || value.level || value.updatedAt))
        .map(([userId, value]) => `${userId}:${value.speaking ? 1 : 0}:${Math.round(Number(value.level || 0) * 1000)}:${Number(value.updatedAt || 0)}`)
        .sort()
        .join('|')
    : '';
  return [
    route.view,
    route.serverId || '',
    conversationId || '',
    route.dmUserId || '',
    session?.id || '',
    connectedChannelId || '',
    voice?.uiState || '',
    voice?.muted ? 1 : 0,
    voice?.deafened ? 1 : 0,
    voice?.cameraEnabled ? 1 : 0,
    voice?.screenSharing ? 1 : 0,
    remoteScreenParticipant?.userId || '',
    remoteCameraParticipant?.userId || '',
    speakingSignature,
    rosterSignature
  ].join('::');
}

const voiceGifAvatarLoadQueue = window.__MB_VOICE_GIF_AVATAR_QUEUE || (window.__MB_VOICE_GIF_AVATAR_QUEUE = new Map());

function syncVoiceGifAvatars(root = document) {
  if (!root?.querySelectorAll) return;
  const canvases = root.querySelectorAll('[data-gif-avatar]');
  for (const canvas of canvases) {
    const src = String(canvas.dataset?.gifAvatar || '').trim();
    const isActive = Boolean(canvas.dataset?.gifActive === '1');
    if (!src) continue;
    if (!isActive) {
      canvas.style.display = 'none';
      const silentLayer = canvas.previousElementSibling;
      if (silentLayer) silentLayer.hidden = false;
      canvas.removeAttribute('data-gif-loaded');
      continue;
    }
    canvas.style.display = '';
    const silentLayer = canvas.previousElementSibling;
    if (silentLayer) silentLayer.hidden = true;
    if (!canvas.dataset?.gifLoaded) {
      canvas.dataset.gifLoaded = '1';
      window.__MB_INIT_GIF_AVATARS?.(canvas.parentElement || root);
    }
  }
}
export function renderVoiceRoom(route) {
  const { servers, voice, presences, dms } = store.getState();
  const prefs = getUiPrefs();
  const server = servers.find(s => String(s.id || '') === String(route.serverId || ''));
  const dm = route.view === 'dm' ? dms.find(d => String(d.other_id || '') === String(route.dmUserId || '')) : null;
  const dmConversationId = route.view === 'dm' ? getVoiceConversationId(route) : '';
  const channel = route.view === 'server' ? server?.channels?.find(c => String(c.id || '') === String(route.channelId || '')) : null;
  const session = voice?.session;
  const connectedChannelId = session?.channelId ?? session?.channel_id ?? session?.dmId ?? null;
  const isConnected = route.view === 'dm'
    ? String(connectedChannelId || '') === String(dmConversationId || '')
    : String(connectedChannelId || '') === String(route.channelId || '');
  const isJoining = String(voice?.uiState || '') === 'joining';
  const muted = Boolean(voice?.muted);
  const deafened = Boolean(voice?.deafened);
  const screenSharing = Boolean(voice?.screenSharing);
  const screenSharePending = Boolean(voice?.screenSharePending);
  const screenMirrorBlocked = Boolean(voice?.screenPreviewBlocked);
  const screenPreviewCollapsed = Boolean(voice?.screenPreviewCollapsed);
  const presence = presences?.[store.getState().user?.id] || null;
  const participants = (voice?.rosterByChannelId?.[String(route.view === 'dm' ? dmConversationId : route.channelId || '')] || voice?.participants || []).filter(Boolean);
  const previewParticipants = participants.length ? participants : [];
  const selfParticipant = {
    userId: store.getState().user?.id,
    username: store.getState().user?.username,
    avatarUrl: store.getState().user?.avatar_url || store.getState().user?.avatarUrl || '',
    tag: store.getState().user?.tag,
    status: presence?.status || store.getState().user?.status,
    muted,
    deafened,
    screenSharing,
  };
  const remoteParticipants = participants.filter(participant => String(participant.userId || '') !== String(selfParticipant.userId || ''));
  const visibleParticipants = isConnected ? [selfParticipant, ...remoteParticipants] : previewParticipants;
  const localScreenParticipant = screenSharing ? selfParticipant : null;
  const remoteScreenParticipant = remoteParticipants.find(p => p.screenSharing) || null;
  const remoteCameraParticipant = remoteParticipants.find(p => p.cameraEnabled && !p.screenSharing) || null;
  const focusParticipant = localScreenParticipant || remoteScreenParticipant || remoteCameraParticipant;
  const voiceReady = Boolean(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const statusTone = isConnected ? 'is-connected' : isJoining ? 'is-joining' : 'is-disconnected';

  const participantCount = visibleParticipants.length;
  const connectionSummary = isConnected
    ? (screenSharing ? 'Compartiendo pantalla' : (remoteScreenParticipant ? 'Pantalla remota activa' : (voice?.cameraEnabled ? 'Cámara activa' : 'Solo audio')))
    : isJoining
      ? 'Conectando al canal'
      : 'Sin conexión';
  const renderControlDock = () => isConnected ? `
    <section class="voice-room-callbar voice-room-callbar--icon-only voice-room-callbar--autohide voice-room-callflow-dock" role="toolbar" aria-label="Controles de voz">
      <div class="voice-room-control-row voice-room-control-row-call voice-room-control-row-icon-only">
        <button type="button" class="voice-room-control ${muted ? 'is-active is-muted' : ''}" data-action="toggle-mic" aria-label="${muted ? 'Activar micrófono' : 'Silenciar micrófono'}" aria-pressed="${muted ? 'true' : 'false'}" title="${muted ? 'Activar micrófono' : 'Silenciar micrófono'}">${renderIcon(muted ? 'mic-off' : 'mic')}</button>
        <button type="button" class="voice-room-control ${deafened ? 'is-active is-deafened' : ''}" data-action="toggle-audio" aria-label="${deafened ? 'Activar audio' : 'Ensordecer'}" aria-pressed="${deafened ? 'true' : 'false'}" title="${deafened ? 'Activar audio' : 'Ensordecer'}">${renderIcon(deafened ? 'volume-off' : 'volume')}</button>
        <button type="button" class="voice-room-control ${voice?.cameraEnabled ? 'is-active is-camera' : ''}" data-action="toggle-camera" aria-label="${voice?.cameraEnabled ? 'Desactivar cámara' : 'Activar cámara'}" aria-pressed="${voice?.cameraEnabled ? 'true' : 'false'}" title="${voice?.cameraEnabled ? 'Desactivar cámara' : 'Activar cámara'}">${renderIcon('camera')}</button>
        ${prefs.voice?.allowScreenShare === false ? '' : `<button type="button" class="voice-room-control ${screenSharing ? 'is-active is-screen-sharing' : ''}" data-action="toggle-screen" ${screenSharePending ? 'disabled aria-busy="true"' : ''} aria-label="${screenSharing ? 'Dejar de compartir pantalla' : 'Compartir pantalla'}" aria-pressed="${screenSharing ? 'true' : 'false'}" title="${screenSharing ? 'Dejar de compartir pantalla' : 'Compartir pantalla'}">${renderIcon('screen')}</button>`}
        <button type="button" class="voice-room-control voice-room-control-leave" data-action="disconnect-voice" aria-label="Salir de la voz" title="Salir de la voz">${renderIcon('leave')}</button>
      </div>
    </section>
  ` : `
    <section class="voice-room-callbar voice-room-callbar--compact" role="toolbar" aria-label="Unirse a la llamada">
      <div class="voice-room-control-dock voice-room-control-dock-join">
        <button id="voice-join-btn" type="button" class="modal-primary voice-join-btn" ${isJoining ? 'disabled' : ''} aria-label="Unirse a la llamada">${isJoining ? 'Conectando…' : 'Unirse a la llamada'}</button>
      </div>
    </section>
  `;

  const renderCompactTile = participant => `
    <article class="voice-room-tile voice-room-tile-compact ${String(participant.userId || '') === String(selfParticipant.userId || '') ? 'is-self' : ''}" data-user-id="${escapeHtml(String(participant.userId || ''))}" data-user-username="${escapeHtml(participant.username || 'Usuario')}" data-user-avatar="${escapeHtml(participant.avatarUrl || '')}" data-user-status="${escapeHtml(participant.status || 'offline')}" data-user-tag="${escapeHtml(participant.tag || '')}">
      <div class="voice-room-tile-media ${participant.cameraEnabled ? 'is-video' : 'is-avatar'}">
        ${participant.cameraEnabled ? `<video id="voice-participant-video-${escapeHtml(String(participant.userId || ''))}" class="voice-room-video voice-room-video-compact voice-participant-video" data-peer-id="${escapeHtml(String(participant.userId || ''))}" data-voice-video-kind="camera" autoplay playsinline muted></video>` : renderVoiceAvatar(participant, 88, { speaking: isParticipantSpeaking(participant.userId) })}
        ${renderVoiceStateBadges(participant, isParticipantSpeaking(participant.userId))}
        <div class="voice-room-tile-overlay">
          <strong>${escapeHtml(participant.username || 'Usuario')}</strong>
          ${(() => { const statusLabel = participant.muted ? 'Silenciado' : participant.deafened ? 'Ensordecido' : participant.screenSharing ? 'Compartiendo pantalla' : ''; return statusLabel ? `<span>${escapeHtml(statusLabel)}</span>` : ''; })()}
        </div>
      </div>
    </article>
  `;

  const renderParticipantDockItem = participant => `
    <button type="button" class="voice-room-participant-pill ${String(participant.userId || '') === String(selfParticipant.userId || '') ? 'is-self' : ''}" data-user-id="${escapeHtml(String(participant.userId || ''))}" data-user-username="${escapeHtml(participant.username || 'Usuario')}" data-user-avatar="${escapeHtml(participant.avatarUrl || '')}" data-user-status="${escapeHtml(participant.status || 'offline')}" data-user-tag="${escapeHtml(participant.tag || '')}" title="${escapeHtml(participant.username || 'Usuario')}" aria-label="${escapeHtml(participant.username || 'Usuario')}">
      <span class="voice-room-participant-pill-avatar">
        ${renderVoiceAvatar(participant, 40, { speaking: isParticipantSpeaking(participant.userId) })}
      </span>
    </button>
  `;

  const tilesHtml = visibleParticipants.length
    ? visibleParticipants.map(renderCompactTile).join('')
    : '<div class="voice-empty voice-empty-voice">Conéctate para ver los participantes en vivo.</div>';

  const focusParticipantId = focusParticipant ? String(focusParticipant.userId || '') : '';
  const focusSideParticipants = focusParticipantId
    ? visibleParticipants.filter(p => String(p.userId || '') !== focusParticipantId)
    : [];
  if (focusParticipant && focusParticipant.cameraEnabled) {
    focusSideParticipants.unshift({
      ...focusParticipant,
      screenSharing: false,
      cameraEnabled: true,
      status: presence?.status || store.getState().user?.status
    });
  }
  const focusHtml = focusParticipant ? `
    <div class="voice-room-share-layout voice-room-callflow-layout ${screenSharing || remoteScreenParticipant ? 'is-screen-share' : 'is-camera-focus'}">
      <section class="voice-room-share-stage voice-room-share-stage--minimal">
        <div id="voice-screen-stage" class="voice-room-focus-main-surface voice-room-share-surface ${screenPreviewCollapsed ? 'is-collapsed' : ''} ${screenMirrorBlocked && screenSharing ? 'is-mirror-guard' : ''}">
          <video id="voice-screen-share-video" class="voice-room-focus-video" data-voice-video-kind="screen" autoplay playsinline muted style="object-fit:contain;"></video>
          <div class="voice-room-screen-empty" ${screenSharePending && !screenSharing && !remoteScreenParticipant ? 'hidden' : ''}>${remoteScreenParticipant ? 'Compartiendo pantalla…' : (screenSharing ? 'Compartiendo pantalla…' : 'Tu pantalla se mostrará aquí.')}</div>
          ${(screenSharing || remoteScreenParticipant) ? '<div class="voice-room-share-live-badge">Pantalla compartida</div>' : ''}
          <div class="voice-room-callflow-overlay">
            <div class="voice-room-callflow-overlay-left"></div>
            <div class="voice-room-callflow-overlay-center">
              ${renderControlDock()}
            </div>
            <div class="voice-room-callflow-overlay-right">
              ${(screenSharing || remoteScreenParticipant) ? `<button type="button" class="ghost-btn compact-btn voice-room-share-stage-btn voice-room-callflow-expand-btn" data-action="toggle-screen-fullscreen" aria-label="Pantalla completa" title="Pantalla completa">${renderIcon('fullscreen', 'voice-room-share-stage-btn-icon')}</button>` : ''}
            </div>
          </div>
        </div>
      </section>
      <div class="voice-room-participants-dock" aria-label="Participantes">
        ${visibleParticipants.length ? visibleParticipants.map(renderParticipantDockItem).join('') : '<div class="voice-room-participants-empty">Sin participantes visibles.</div>'}
      </div>
    </div>
  ` : '';

  chatViewState.lastVoiceRoomKey = buildVoiceRoomRenderKey(route);
  requestAnimationFrame(() => { const root = document.getElementById('voice-room') || document; syncVoiceGifAvatars(root); syncVoiceSpeakingIndicators(root, store.getState().voice || {}); });
  return `
    <div class="voice-room-shell voice-room-shell-meet voice-room-shell-pulled voice-room-shell-callflow">
      <div class="voice-room-stage voice-room-stage-meet ${focusHtml ? 'is-minimal-call' : ''}">
        ${focusHtml || `
          <div class="voice-room-topline muted">${escapeHtml(server?.name || 'Servidor')} · ${escapeHtml(channel?.name || 'voice')}</div>
          ${voiceReady ? '' : '<div class="voice-room-warning">HTTPS requerido para usar el micrófono.</div>'}
          <div class="voice-room-grid voice-room-grid-meet ${participantCount === 1 ? 'single-user' : ''}" style="--voice-grid-columns:${voiceGridColumns(visibleParticipants.length)}">${tilesHtml}</div>
        `}
      </div>
      ${!focusHtml ? renderControlDock() : ''}
    </div>
  `;
}
export function bindVoiceRoomActions({ voiceManager } = {}) {
  const route = store.getState().route;
  const conversationId = getVoiceConversationId(route);
  if (!conversationId) return;
  if (route.view !== 'server' && route.view !== 'dm') return;
  const voiceRoot = document.getElementById('voice-room');
  if (!voiceRoot) return;

  if (voiceRoot.__mbVoiceDispose) {
    try {
      voiceRoot.__mbVoiceDispose();
    } catch {}
  }
  const joinBtn = document.getElementById('voice-join-btn');
  if (joinBtn) joinBtn.onclick = async () => {
    try {
      if (route.view === 'dm') {
        await voiceManager?.join(conversationId, null, { dmId: conversationId, conversationType: 'dm' });
      } else {
        await voiceManager?.join(route.channelId, route.serverId);
      }
      playVoiceEventSound('join');
      pushToast(route.view === 'dm' ? 'Conectado a la llamada' : 'Conectado al canal de voz', 'success');
      store.setState({ voice: { ...(store.getState().voice || {}), session: voiceManager?.session || null, uiState: 'connected' } });
      refreshVoiceRoomFromStore({ voiceManager });
    } catch (err) {
      pushToast(err.message, 'error');
      store.setState({ voice: { ...(store.getState().voice || {}), uiState: 'idle' } });
    }
  };

  const stage = voiceRoot.querySelector('#voice-screen-stage');
  let idleTimer = 0;
  const markControlsActive = () => {
    if (!stage) return;
    voiceRoot.classList.remove('is-controls-idle');
    stage.classList.remove('is-controls-idle');
    clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      voiceRoot.classList.add('is-controls-idle');
      stage.classList.add('is-controls-idle');
      voiceRoot.__mbVoiceStageIdleTimer = 0;
    }, 1800);
    voiceRoot.__mbVoiceStageIdleTimer = idleTimer;
  };
  voiceRoot.addEventListener('pointermove', markControlsActive, { passive: true });
  voiceRoot.addEventListener('pointerenter', markControlsActive, { passive: true });
  stage?.addEventListener('pointermove', markControlsActive, { passive: true });
  stage?.addEventListener('pointerenter', markControlsActive, { passive: true });
  if (!voiceRoot.classList.contains('is-controls-idle') && !voiceRoot.__mbVoiceStageIdleTimer) {
    markControlsActive();
  }

  if (voiceRoot.__mbVoiceRoomClickHandler) {
    voiceRoot.removeEventListener('click', voiceRoot.__mbVoiceRoomClickHandler);
  }
  voiceRoot.__mbVoiceRoomClickHandler = ev => {
    const btn = ev.target.closest?.('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'toggle-screen-preview') {
      ev.preventDefault();
      ev.stopPropagation();
      const voice = store.getState().voice || {};
      const next = !Boolean(voice.screenPreviewCollapsed);
      store.setState({ voice: { ...voice, screenPreviewCollapsed: next } });
      voiceManager?.scheduleVisibleMediaSync?.();
      requestAnimationFrame(() => {
        const stage = document.getElementById('voice-screen-stage');
        stage?.classList?.toggle('is-collapsed', next);
      });
      return;
    }
    if (action === 'toggle-screen-fullscreen') {
      ev.preventDefault();
      ev.stopPropagation();
      const stage = document.getElementById('voice-screen-stage');
      if (!stage?.requestFullscreen) return;
      (async () => {
        try {
          if (document.fullscreenElement) {
            await document.exitFullscreen();
          } else {
            await stage.requestFullscreen();
          }
        } catch {}
      })();
    }
  };
  voiceRoot.addEventListener('click', voiceRoot.__mbVoiceRoomClickHandler, { passive: false });

  voiceRoot.__mbVoiceRoomContextMenuHandler = ev => {
    const target = ev.target.closest?.('.voice-room-participant-pill[data-user-id], .voice-room-tile[data-user-id]');
    if (!target) return;
    ev.preventDefault();
    ev.stopPropagation();
    const userId = target.dataset.userId;
    if (!userId) return;
    const snapshot = {
      id: userId,
      username: target.dataset.userUsername || 'Usuario',
      avatar_url: target.dataset.userAvatar || '',
      status: target.dataset.userStatus || 'offline',
      tag: target.dataset.userTag || ''
    };
    window.dispatchEvent(new CustomEvent('marblockchat:voice-participant-context', { detail: { user: snapshot, x: ev.clientX, y: ev.clientY } }));
  };
  voiceRoot.addEventListener('contextmenu', voiceRoot.__mbVoiceRoomContextMenuHandler, { capture: true });

  voiceRoot.__mbVoiceDispose = () => {
    clearTimeout(voiceRoot.__mbVoiceStageIdleTimer || 0);
    voiceRoot.__mbVoiceStageIdleTimer = 0;
    voiceRoot.classList.remove('is-controls-idle');
    stage?.classList?.remove('is-controls-idle');
    if (voiceRoot.__mbVoiceRoomClickHandler) {
      voiceRoot.removeEventListener('click', voiceRoot.__mbVoiceRoomClickHandler);
      voiceRoot.__mbVoiceRoomClickHandler = null;
    }
    if (voiceRoot.__mbVoiceRoomContextMenuHandler) {
      voiceRoot.removeEventListener('contextmenu', voiceRoot.__mbVoiceRoomContextMenuHandler, { capture: true });
      voiceRoot.__mbVoiceRoomContextMenuHandler = null;
    }
  };

  // Voice dock actions are delegated globally in app.js to avoid duplicate handlers.
}
export function refreshVoiceRoomFromStore({ voiceManager } = {}) {
  const route = store.getState().route;
  const voiceRoot = document.getElementById('voice-room');
  if (!voiceRoot) return;
  const nextKey = buildVoiceRoomRenderKey(route);
  if (nextKey !== chatViewState.lastVoiceRoomKey) {
    chatViewState.lastVoiceRoomKey = nextKey;
    voiceRoot.innerHTML = renderVoiceRoom(route);
    bindVoiceRoomActions({ voiceManager });
    requestAnimationFrame(() => { window.__MB_INIT_GIF_AVATARS?.(voiceRoot); syncVoiceGifAvatars(voiceRoot); syncVoiceSpeakingIndicators(voiceRoot, store.getState().voice || {}); });
  }
  voiceManager?.scheduleVisibleMediaSync?.();
}

window.__MB_SYNC_VOICE_SPEAKING = (root, voice) => {
  try {
    syncVoiceSpeakingIndicators(root || document, voice || store.getState().voice || {});
  } catch {}
};
