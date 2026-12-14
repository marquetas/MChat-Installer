import { createInvite, getServer, joinServer, listChannels, listServerMembers } from '../../services/serverService.js';

export function registerServerSocket(io, socket, bus) {
  const onUnread = payload => {
    socket.emit('unread:update', payload);
  };
  const off1 = bus.subscribe('unread:update', onUnread);
  const off2 = bus.subscribe('server:members:sync', payload => {
    if (!payload?.serverId) return;
    io.to(`server:${payload.serverId}`).emit('server:members:sync', payload);
  });

  socket.on('server:join', ({ serverId }, ack) => {
    try {
      const server = joinServer(socket.user.id, serverId);
      socket.join(`server:${serverId}`);
      ack?.({ ok: true, server, channels: listChannels(serverId), members: listServerMembers(serverId) });
    } catch (err) {
      ack?.({ ok: false, error: err.message });
    }
  });

  socket.on('server:invite:create', ({ serverId, maxUses = 0 }, ack) => {
    try {
      const invite = createInvite(socket.user.id, serverId, { maxUses });
      ack?.({ ok: true, invite });
    } catch (err) {
      ack?.({ ok: false, error: err.message });
    }
  });

  socket.on('server:room:join', ({ serverId }) => {
    if (!getServer(serverId, socket.user.id)) return;
    socket.join(`server:${serverId}`);
  });

  return () => { off1(); off2(); };
}
