import { getFriendHome, listDms } from '../../services/friendService.js';

export function registerFriendsSocket(io, socket, bus) {
  const emitSync = payload => {
    const userIds = [payload.toUserId, payload.fromUserId].filter(Boolean);
    for (const userId of userIds) {
      io.to(`user:${userId}`).emit('friend:sync', {
        userId,
        type: payload.type || 'updated',
        friends: getFriendHome(userId)
      });
      io.to(`user:${userId}`).emit('friend:refresh', {
        userId,
        requestId: payload.requestId,
        type: payload.type || 'updated'
      });
      if (payload.type === 'accepted' || payload.type === 'removed') {
        io.to(`user:${userId}`).emit('dm:sync', {
          userId,
          dms: listDms(userId)
        });
      }
    }
  };

  const offCreated = bus.subscribe('friend:request:created', payload => emitSync({ ...payload, type: 'created' }));
  const offAccepted = bus.subscribe('friend:request:accepted', payload => emitSync({ ...payload, type: 'accepted' }));
  const offRejected = bus.subscribe('friend:request:rejected', payload => emitSync({ ...payload, type: 'rejected' }));
  const offRemoved = bus.subscribe('friend:removed', payload => emitSync({ ...payload, type: 'removed' }));

  return () => {
    offCreated();
    offAccepted();
    offRejected();
    offRemoved();
  };
}
