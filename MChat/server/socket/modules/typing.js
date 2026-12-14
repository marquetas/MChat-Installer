import { upsertPresence } from '../../services/presenceService.js';
import { db } from '../../db.js';

export function registerTypingSocket(_io, socket, bus) {
  let typingTimer = null;

  const findExistingDm = (userA, userB) => {
    const low = String(userA) < String(userB) ? userA : userB;
    const high = String(userA) < String(userB) ? userB : userA;
    return db.prepare('SELECT id FROM dms WHERE user_low_id = ? AND user_high_id = ?').get(low, high) || null;
  };

  const emitTyping = (conversationType, kind, conversationId) => {
    const payload = {
      userId: socket.user.id,
      username: socket.user.username,
      tag: socket.user.tag,
      type: kind,
      conversationId
    };

    try {
      if (conversationType === 'dm') {
        const dm = findExistingDm(socket.user.id, conversationId);
        if (!dm?.id) return;
        socket.to(`dm:${dm.id}`).emit(`typing.${kind}`, payload);
        return;
      }

      if (!conversationId) return;
      socket.to(`channel:${conversationId}`).emit(`typing.${kind}`, payload);
    } catch (error) {
      if (error?.code !== 'SQLITE_CONSTRAINT_FOREIGNKEY') throw error;
    }
  };

  socket.on('typing:start', ({ type, conversationId }) => {
    try {
      upsertPresence(socket.user.id, { typing_in: conversationId });
    } catch (error) {
      if (error?.code !== 'SQLITE_CONSTRAINT_FOREIGNKEY') throw error;
    }

    emitTyping(type === 'dm' ? 'dm' : 'channel', 'start', conversationId);
    if (typingTimer) clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      try {
        upsertPresence(socket.user.id, { typing_in: null });
      } catch {}
      emitTyping(type === 'dm' ? 'dm' : 'channel', 'stop', conversationId);
    }, 3500);
  });

  socket.on('typing:stop', ({ type, conversationId }) => {
    if (typingTimer) clearTimeout(typingTimer);
    try {
      upsertPresence(socket.user.id, { typing_in: null });
    } catch {}
    emitTyping(type === 'dm' ? 'dm' : 'channel', 'stop', conversationId);
  });

  return () => typingTimer && clearTimeout(typingTimer);
}
