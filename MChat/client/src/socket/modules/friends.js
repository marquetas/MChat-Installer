import { api } from '../../services/api.js';

export function registerFriendsSocket(socket, store) {
  const refresh = async () => {
    try {
      const data = await api.friendsHome();
      store.setState({ friends: data });
    } catch {
      // ignore transient refresh failures
    }
  };

  const applySync = payload => {
    if (payload?.friends) {
      store.setState({ friends: payload.friends });
      return;
    }
    refresh();
  };

  const onDmSync = payload => {
    if (payload?.dms) {
      store.setState({ dms: payload.dms });
      return;
    }
    refresh();
  };

  socket.on('friend:sync', applySync);
  socket.on('friend:refresh', refresh);
  socket.on('dm:sync', onDmSync);
  socket.on('session:ready', refresh);

  return () => {
    socket.off?.('friend:sync', applySync);
    socket.off?.('friend:refresh', refresh);
    socket.off?.('dm:sync', onDmSync);
    socket.off?.('session:ready', refresh);
  };
}
