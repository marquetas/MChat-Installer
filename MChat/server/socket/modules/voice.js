import { joinVoiceSession, leaveVoiceSession, updateVoiceSession, listActiveVoiceParticipants } from '../../services/voiceService.js';
import { upsertPresence, getPresence } from '../../services/presenceService.js';

function normalizeVoiceSession(session) {
  if (!session) return null;
  return {
    id: session.id,
    serverId: session.serverId ?? session.server_id ?? null,
    channelId: session.channelId ?? session.channel_id ?? null,
    userId: session.userId ?? session.user_id ?? null,
    status: session.status,
    muted: Boolean(session.muted),
    deafened: Boolean(session.deafened),
    screenSharing: Boolean(session.screenSharing ?? session.screen_sharing),
    cameraEnabled: Boolean(session.cameraEnabled ?? session.camera_enabled),
    createdAt: session.createdAt ?? session.created_at ?? null,
    updatedAt: session.updatedAt ?? session.updated_at ?? null
  };
}


function voiceRoomKey({ serverId = null, channelId = null } = {}) {
  return `voice:${channelId || serverId || 'global'}`;
}

function buildVoiceSyncPayload({ serverId = null, channelId = null, session = null } = {}) {
  const participants = listActiveVoiceParticipants({ serverId, channelId });
  return {
    serverId,
    channelId,
    session,
    participants
  };
}

function buildVoiceBroadcastPayload({ serverId = null, channelId = null } = {}) {
  const participants = listActiveVoiceParticipants({ serverId, channelId });
  return {
    serverId,
    channelId,
    participants
  };
}

function emitPresenceSync(bus, io, userId, presence) {
  const normalized = presence || getPresence(userId);
  bus.emit('presence:update', { userId, presence: normalized });
  io.to(`user:${userId}`).emit('presence:update', { userId, presence: normalized });
}

function presenceForVoiceJoin(userId) {
  const current = getPresence(userId);
  const nextStatus = String(current?.status || 'online').toLowerCase() === 'offline'
    ? 'online'
    : String(current?.status || 'online').toLowerCase();
  return upsertPresence(userId, {
    status: nextStatus,
    in_call: 1,
    sharing_screen: 0
  });
}

function presenceForVoiceLeave(userId) {
  const current = getPresence(userId);
  const nextStatus = String(current?.status || 'online').toLowerCase();
  return upsertPresence(userId, {
    status: nextStatus === 'offline' ? 'online' : nextStatus,
    in_call: 0,
    sharing_screen: 0
  });
}

export function registerVoiceSocket(io, socket, bus) {
  socket.on('voice:join', ({ serverId = null, channelId = null }, ack) => {
    try {
      const session = normalizeVoiceSession(joinVoiceSession({ userId: socket.user.id, serverId, channelId }));
      const roomKey = voiceRoomKey({ serverId: session.serverId ?? serverId, channelId: session.channelId ?? channelId });
      socket.join(roomKey);
      if (session.serverId) socket.join(`server:${session.serverId}`);
      const presence = presenceForVoiceJoin(socket.user.id);
      emitPresenceSync(bus, io, socket.user.id, presence);
      const payload = buildVoiceSyncPayload({ serverId: session.serverId ?? serverId, channelId: session.channelId ?? channelId, session });
      const broadcast = buildVoiceBroadcastPayload({ serverId: session.serverId ?? serverId, channelId: session.channelId ?? channelId });
      socket.to(roomKey).emit('voice:sync', broadcast);
      if (session.serverId) io.to(`server:${session.serverId}`).emit('voice:sync', { ...broadcast, serverId: session.serverId ?? serverId, channelId: session.channelId ?? channelId });
      bus.emit('voice:joined', { userId: socket.user.id, session, participants: payload.participants, presence });
      ack?.({ ok: true, session, participants: payload.participants });
    } catch (err) {
      ack?.({ ok: false, error: err.message });
    }
  });

  socket.on('voice:leave', ({ channelId }, ack) => {
    try {
      const session = leaveVoiceSession({ userId: socket.user.id, channelId });
      const normalized = normalizeVoiceSession(session);
      const roomKey = voiceRoomKey({ serverId: normalized?.serverId, channelId: normalized?.channelId ?? channelId });
      const presence = presenceForVoiceLeave(socket.user.id);
      emitPresenceSync(bus, io, socket.user.id, presence);
      const payload = buildVoiceBroadcastPayload({ serverId: normalized?.serverId, channelId: normalized?.channelId ?? channelId });
      socket.to(roomKey).emit('voice:sync', payload);
      if (normalized?.serverId) io.to(`server:${normalized.serverId}`).emit('voice:sync', { ...payload, serverId: normalized.serverId, channelId: normalized?.channelId ?? channelId });
      socket.leave(roomKey);
      bus.emit('voice:left', { userId: socket.user.id, channelId, session: normalized, participants: payload.participants, presence });
      ack?.({ ok: true, session: normalized, participants: payload.participants });
    } catch (err) {
      ack?.({ ok: false, error: err.message });
    }
  });

  socket.on('voice:signal', ({ to, signal }, ack) => {
    io.to(`user:${to}`).emit('voice:signal', { from: socket.user.id, signal });
    ack?.({ ok: true });
  });

  socket.on('voice:state', ({ sessionId, muted, deafened, screen_sharing, camera_enabled }) => {
    const session = normalizeVoiceSession(updateVoiceSession(sessionId, { muted, deafened, screen_sharing, camera_enabled }));
    if (!session) return;
    const current = getPresence(socket.user.id);
    const presence = upsertPresence(socket.user.id, {
      status: String(current?.status || 'online').toLowerCase() === 'offline' ? 'online' : String(current?.status || 'online').toLowerCase(),
      in_call: 1,
      sharing_screen: Boolean(screen_sharing),
      camera_enabled: Boolean(camera_enabled)
    });
    emitPresenceSync(bus, io, socket.user.id, presence);
    const payload = buildVoiceBroadcastPayload({ serverId: session.serverId, channelId: session.channelId });
    socket.to(voiceRoomKey(session)).emit('voice:sync', payload);
    if (session.serverId) io.to(`server:${session.serverId}`).emit('voice:sync', { ...payload, serverId: session.serverId, channelId: session.channelId });
    bus.emit('voice:state', { userId: socket.user.id, session, participants: payload.participants });
  });

  return () => {};
}
