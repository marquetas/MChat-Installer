import { db } from '../../db.js';
import { getDmConversationByIdentifier, listDms } from '../../services/friendService.js';
import { getUnreadCount, listDmMessages, markConversationRead, sendDmMessage } from '../../services/messageService.js';

export function registerDmSocket(io, socket, bus) {
  const emitToDm = (dmId, event, payload) => {
    if (!dmId) return;
    const operator = io.to(`dm:${dmId}`);
    const clientSocketId = String(payload?.clientSocketId || '');
    if (clientSocketId) {
      operator.except(clientSocketId).emit(event, payload.message || payload);
      return;
    }
    operator.emit(event, payload.message || payload);
  };
  const onDmMessage = payload => {
    emitToDm(payload?.dmId, 'message.created', payload);
  };
  const onDmMessageUpdated = payload => {
    if (!payload?.message?.dm_id) return;
    emitToDm(payload.message.dm_id, 'message.updated', payload);
  };
  const onDmMessageDeleted = payload => {
    if (!payload?.message?.dm_id) return;
    emitToDm(payload.message.dm_id, 'message.deleted', payload);
  };
  const onDmHidden = payload => {
    if (!payload?.userId || !payload?.dmId) return;
    io.to(`user:${payload.userId}`).emit('dm:hidden', payload);
  };
  const off = [
    bus.subscribe('message:dm:new', onDmMessage),
    bus.subscribe('message:updated', onDmMessageUpdated),
    bus.subscribe('message:deleted', onDmMessageDeleted),
    bus.subscribe('dm:hidden', onDmHidden)
  ];

  socket.on('dm:join', ({ otherUserId, conversationId }, ack) => {
    try {
      const convo = getDmConversationByIdentifier(socket.user.id, conversationId || otherUserId);
      socket.join(`dm:${convo.conversationId}`);
      markConversationRead(socket.user.id, 'dm', convo.conversationId);
      socket.emit('dm:joined', { dmId: convo.conversationId, messages: listDmMessages(convo.conversationId), otherUserId, conversationId: convo.conversationId, kind: convo.kind });
      ack?.({ ok: true, dmId: convo.conversationId });
    } catch (err) {
      ack?.({ ok: false, error: err.message });
    }
  });

  socket.on('dm:message', async (payload, ack) => {
    try {
      const convo = getDmConversationByIdentifier(socket.user.id, payload.conversationId || payload.otherUserId);
      const message = await sendDmMessage({
        senderId: socket.user.id,
        conversationId: convo.conversationId,
        otherUserId: payload.otherUserId,
        content: payload.content,
        replyToId: payload.replyToId,
        embeds: payload.embeds || [],
        clientMessageId: payload.clientMessageId || null
      });
      bus.emit('message:dm:new', { dmId: convo.conversationId, otherUserId: payload.otherUserId || convo.conversationId, message, clientSocketId: socket.id });

      const recipientIds = [convo.record?.other_id || payload.otherUserId].filter(Boolean);
      for (const recipientId of recipientIds) {
        const count = getUnreadCount(recipientId, 'dm', convo.conversationId);
        io.to(`user:${recipientId}`).emit('unread:update', {
          userId: recipientId,
          conversation_type: 'dm',
          conversation_id: convo.conversationId,
          count,
          last_message_id: message.id
        });
      }

      for (const userId of [socket.user.id, ...recipientIds]) {
        io.to(`user:${userId}`).emit('dm:sync', {
          userId,
          dms: listDms(userId)
        });
      }

      ack?.({ ok: true, message });
    } catch (err) {
      ack?.({ ok: false, error: err.message });
    }
  });

  return () => { for (const fn of off) fn?.(); };
}
