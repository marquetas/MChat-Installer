import { db } from '../../db.js';
import { canAccessChannel } from '../../services/permissionService.js';
import { getUnreadCount, listChannelMessages, markConversationRead, sendChannelMessage } from '../../services/messageService.js';

const MESSAGE_RATE_WINDOW_MS = 5000;
const MESSAGE_RATE_LIMIT = 10;
const messageBuckets = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of messageBuckets.entries()) {
    if (bucket.resetAt < now) messageBuckets.delete(key);
  }
}, 5 * 60_000).unref?.();

function consumeMessageRateLimit(userId) {
  const now = Date.now();
  const key = String(userId || '');
  const bucket = messageBuckets.get(key) || { count: 0, resetAt: now + MESSAGE_RATE_WINDOW_MS };
  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + MESSAGE_RATE_WINDOW_MS;
  }
  bucket.count += 1;
  messageBuckets.set(key, bucket);
  if (bucket.count > MESSAGE_RATE_LIMIT) {
    const retryAfterMs = Math.max(0, bucket.resetAt - now);
    const error = new Error(`Has enviado ${MESSAGE_RATE_LIMIT} mensajes seguidos. Espera ${Math.ceil(retryAfterMs / 1000)} segundos.`);
    error.code = 'MESSAGE_RATE_LIMIT';
    error.retryAfterMs = retryAfterMs;
    throw error;
  }
  return bucket;
}

export function registerChatSocket(io, socket, bus) {
  const emitToChannel = (channelId, event, payload) => {
    if (!channelId) return;
    const operator = io.to(`channel:${channelId}`);
    const clientSocketId = String(payload?.clientSocketId || '');
    const message = payload?.message || payload;
    if (clientSocketId) {
      operator.except(clientSocketId).emit(event, message);
      return;
    }
    operator.emit(event, message);
  };
  const onChannelMessage = payload => {
    emitToChannel(payload?.channelId, 'message.created', payload);
  };
  const onChannelMessageUpdated = payload => {
    if (!payload?.message?.channel_id) return;
    emitToChannel(payload.message.channel_id, 'message.updated', payload);
  };
  const onChannelMessageDeleted = payload => {
    if (!payload?.message?.channel_id) return;
    emitToChannel(payload.message.channel_id, 'message.deleted', payload);
  };
  const off = [
    bus.subscribe('message:channel:new', onChannelMessage),
    bus.subscribe('message:updated', onChannelMessageUpdated),
    bus.subscribe('message:deleted', onChannelMessageDeleted)
  ];

  socket.on('channel:join', ({ channelId }, ack) => {
    try {
      if (!canAccessChannel(socket.user.id, channelId)) throw new Error('Forbidden');
      socket.join(`channel:${channelId}`);
      markConversationRead(socket.user.id, 'channel', channelId);
      socket.emit('channel:joined', { channelId, messages: listChannelMessages(channelId, { userId: socket.user.id }) });
      ack?.({ ok: true });
    } catch (err) {
      ack?.({ ok: false, error: err.message });
    }
  });

  socket.on('channel:message', async (payload, ack) => {
    try {
      if (!canAccessChannel(socket.user.id, payload.channelId)) throw new Error('Forbidden');
      consumeMessageRateLimit(socket.user.id);
      const message = await sendChannelMessage({
        senderId: socket.user.id,
        channelId: payload.channelId,
        content: payload.content,
        replyToId: payload.replyToId,
        embeds: payload.embeds || [],
        clientMessageId: payload.clientMessageId || null
      });
      bus.emit('message:channel:new', { channelId: payload.channelId, message, clientSocketId: socket.id });

      const channel = db.prepare('SELECT server_id FROM channels WHERE id = ?').get(payload.channelId);
      const memberIds = db.prepare('SELECT user_id FROM server_members WHERE server_id = ?').all(channel.server_id).map(r => r.user_id);
      for (const userId of memberIds) {
        if (userId === socket.user.id) continue;
        const count = getUnreadCount(userId, 'channel', payload.channelId);
        io.to(`user:${userId}`).emit('unread:update', {
          userId,
          conversation_type: 'channel',
          conversation_id: payload.channelId,
          count,
          last_message_id: message.id
        });
      }

      ack?.({ ok: true, message });
    } catch (err) {
      ack?.({ ok: false, error: err.message });
    }
  });

  return () => { for (const fn of off) fn?.(); };
}
