import { Server } from 'socket.io';
import { parseCookies } from '../utils/cookies.js';
import { SESSION_COOKIE_NAME } from '../config.js';
import { getUserByToken } from '../services/authService.js';
import { upsertPresence, setOffline } from '../services/presenceService.js';
import { getActiveVoiceSessionForUser, listActiveVoiceParticipants, leaveVoiceSession } from '../services/voiceService.js';
import { bus } from '../eventBus.js';
import { registerPresenceSocket } from './modules/presence.js';
import { registerTypingSocket } from './modules/typing.js';
import { registerChatSocket } from './modules/chat.js';
import { registerDmSocket } from './modules/dms.js';
import { registerServerSocket } from './modules/servers.js';
import { registerVoiceSocket } from './modules/voice.js';
import { registerFriendsSocket } from './modules/friends.js';

const activeConnections = new Map();
const voiceDisconnectTimers = new Map();

function clearVoiceDisconnectTimer(userId) {
  const timer = voiceDisconnectTimers.get(String(userId));
  if (timer) {
    clearTimeout(timer);
    voiceDisconnectTimers.delete(String(userId));
  }
}

function scheduleVoiceDisconnectCleanup(userId, io, delayMs = 15000) {
  clearVoiceDisconnectTimer(userId);
  voiceDisconnectTimers.set(String(userId), setTimeout(() => {
    voiceDisconnectTimers.delete(String(userId));
    try {
      const activeVoice = getActiveVoiceSessionForUser(userId);
      if (!activeVoice?.channelId) return;
      const session = leaveVoiceSession({ userId, channelId: activeVoice.channelId });
      if (!session) return;
      const roomKey = `voice:${session.channelId || activeVoice.channelId}`;
      const participants = listActiveVoiceParticipants({ serverId: session.serverId, channelId: session.channelId || activeVoice.channelId });
      io.to(roomKey).emit('voice:sync', {
        serverId: session.serverId,
        channelId: session.channelId || activeVoice.channelId,
        participants
      });
      if (session.serverId) {
        io.to(`server:${session.serverId}`).emit('voice:sync', {
          serverId: session.serverId,
          channelId: session.channelId || activeVoice.channelId,
          participants
        });
      }
      bus.emit('voice:left', {
        userId,
        channelId: session.channelId || activeVoice.channelId,
        session,
        participants
      });
    } catch {}
  }, delayMs));
}

function authFromHandshake(socket) {
  const cookies = parseCookies(socket.request.headers.cookie || '');
  const token = cookies[SESSION_COOKIE_NAME] || socket.handshake.auth?.token || null;
  return token ? getUserByToken(token) : null;
}

export function attachSocket(httpServer) {
  const io = new Server(httpServer, {
    cors: { origin: false, credentials: true }
  });

  io.use((socket, next) => {
    const user = authFromHandshake(socket);
    if (!user) return next(new Error('Unauthorized'));
    socket.user = user;
    next();
  });

  io.on('connection', socket => {
    const userId = socket.user.id;
    clearVoiceDisconnectTimer(userId);
    const nextConnections = (activeConnections.get(userId) || 0) + 1;
    activeConnections.set(userId, nextConnections);
    socket.join(`user:${userId}`);
    const onlinePresence = upsertPresence(userId, { status: socket.user.status || 'online' });
    bus.emit('presence:update', { userId, presence: onlinePresence });

    const activeVoice = getActiveVoiceSessionForUser(userId);
    if (activeVoice?.channelId) {
      const roomKey = `voice:${activeVoice.channelId}`;
      socket.join(roomKey);
      socket.join(`server:${activeVoice.serverId}`);
      socket.emit('voice:hydrate', {
        session: activeVoice,
        participants: listActiveVoiceParticipants({ serverId: activeVoice.serverId, channelId: activeVoice.channelId })
      });
    }

    const cleanup = [];
    cleanup.push(registerPresenceSocket(io, socket, bus));
    cleanup.push(registerTypingSocket(io, socket, bus));
    cleanup.push(registerChatSocket(io, socket, bus));
    cleanup.push(registerDmSocket(io, socket, bus));
    cleanup.push(registerServerSocket(io, socket, bus));
    cleanup.push(registerVoiceSocket(io, socket, bus));
    cleanup.push(registerFriendsSocket(io, socket, bus));

    socket.emit('session:ready', { user: socket.user });

    socket.on('disconnect', () => {
      const remaining = Math.max(0, (activeConnections.get(userId) || 1) - 1);
      if (remaining <= 0) {
        activeConnections.delete(userId);
        const offlinePresence = setOffline(userId);
        bus.emit('presence:update', { userId, presence: offlinePresence });
        scheduleVoiceDisconnectCleanup(userId, io);
      } else {
        activeConnections.set(userId, remaining);
      }
      for (const fn of cleanup) {
        try { fn?.(); } catch {}
      }
    });
  });

  return io;
}
