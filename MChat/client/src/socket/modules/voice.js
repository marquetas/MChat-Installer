import { playVoiceEventSound } from '../../ui/sound.js';
function normalizeParticipant(participant) {
  if (!participant) return null;
  return {
    sessionId: participant.sessionId ?? participant.session_id ?? null,
    serverId: participant.serverId ?? participant.server_id ?? null,
    channelId: participant.channelId ?? participant.channel_id ?? null,
    userId: participant.userId ?? participant.user_id ?? null,
    username: participant.username || 'Usuario',
    avatarUrl: participant.avatarUrl ?? participant.avatar_url ?? '',
    tag: participant.tag || '',
    status: String(participant.status || 'offline').toLowerCase(),
    muted: Boolean(participant.muted),
    deafened: Boolean(participant.deafened),
    screenSharing: Boolean(participant.screenSharing ?? participant.screen_sharing),
    cameraEnabled: Boolean(participant.cameraEnabled ?? participant.camera_enabled)
  };
}

const rosterSnapshots = new Map();

function applyVoiceSync(store, voiceManager, payload = {}) {
  const current = store.getState().voice || {};
  const next = { ...current };
  const rosterByChannelId = { ...(current.rosterByChannelId || {}) };
  const participants = Array.isArray(payload.participants) ? payload.participants.map(normalizeParticipant).filter(Boolean) : [];
  const channelKey = payload.channelId !== undefined ? String(payload.channelId || '') : '';
  const previousRoster = channelKey ? (rosterSnapshots.get(channelKey) || []) : [];

  if (payload.session) {
    next.session = payload.session;
    if (voiceManager) voiceManager.session = payload.session;
  }
  if (Array.isArray(payload.participants) && payload.channelId !== undefined) {
    rosterByChannelId[channelKey] = participants;
    if (!payload.session || String(payload.session.channelId ?? payload.session.channel_id ?? '') === String(payload.channelId || '')) {
      next.participants = rosterByChannelId[channelKey] || [];
    }
  }
  if (payload.serverId !== undefined) next.serverId = payload.serverId;
  if (payload.channelId !== undefined) next.channelId = payload.channelId;
  next.rosterByChannelId = rosterByChannelId;

  store.setState({ voice: next });

  if (channelKey) {
    const previousIds = new Set(previousRoster.map(participant => String(participant?.userId || '')));
    const nextIds = new Set(participants.map(participant => String(participant?.userId || '')));
    if (rosterSnapshots.has(channelKey)) {
      const joined = participants.some(participant => !previousIds.has(String(participant?.userId || '')));
      const left = previousRoster.some(participant => !nextIds.has(String(participant?.userId || '')));
      if (joined) playVoiceEventSound('join');
      if (left) playVoiceEventSound('leave');
    }
    rosterSnapshots.set(channelKey, participants);
  }

  if (voiceManager) {
    voiceManager.syncParticipants(participants, payload.session || next.session).catch(() => {});
    voiceManager.scheduleVisibleMediaSync?.();
  }
}

export function registerVoiceSocket(socket, store, voiceManager) {
  const onHydrate = payload => {
    applyVoiceSync(store, voiceManager, payload);
  };

  const onSync = payload => {
    applyVoiceSync(store, voiceManager, payload);
  };

  const onSignal = payload => {
    voiceManager?.handleSignal(payload.from, payload.signal).catch(() => {});
  };

  socket.on('voice:hydrate', onHydrate);
  socket.on('voice:sync', onSync);
  socket.on('voice:signal', onSignal);

  return () => {
    socket.off?.('voice:hydrate', onHydrate);
    socket.off?.('voice:sync', onSync);
    socket.off?.('voice:signal', onSignal);
  };
}
