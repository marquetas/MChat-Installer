import { upsertPresence } from '../../services/presenceService.js';

export function registerPresenceSocket(io, socket, bus) {
  const onPresence = payload => {
    io.to(`user:${payload.userId}`).emit('presence.update', payload);
  };
  const off = bus.subscribe('presence:update', onPresence);

  socket.on('presence:update', payload => {
    const presence = upsertPresence(socket.user.id, payload || {});
    bus.emit('presence:update', { userId: socket.user.id, presence });
  });

  return () => off();
}
