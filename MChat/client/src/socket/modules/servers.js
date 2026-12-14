function resolveActiveDmId(state, route) {
  if (route?.dmId) return String(route.dmId);
  if (!route?.dmUserId) return null;
  const dm = (state.dms || []).find(row => String(row.other_id || '') === String(route.dmUserId || ''));
  return dm?.id ? String(dm.id) : null;
}

export function registerServerSocket(socket, store) {
  const unreadUpdate = payload => {
    const state = store.getState();
    const route = state.route || {};
    const conversationId = String(payload.conversation_id || '');
    const isDm = payload.conversation_type === 'dm';
    const active = isDm
      ? route.view === 'dm' && String(resolveActiveDmId(state, route) || '') === conversationId
      : route.view === 'server' && String(route.channelId || '') === conversationId;

    if (active) {
      store.batch(() => {
        const patch = {
          unread: (state.unread || []).filter(u => !(u.conversation_type === payload.conversation_type && String(u.conversation_id || '') === conversationId))
        };
        if (isDm) {
          patch.dms = (state.dms || []).map(dm => String(dm.id || '') === conversationId ? { ...dm, unread_count: 0 } : dm);
        }
        store.setState(patch);
      });
      return;
    }

    const unread = [...(state.unread || [])];
    const idx = unread.findIndex(u => u.conversation_type === payload.conversation_type && String(u.conversation_id || '') === conversationId);
    const next = {
      user_id: payload.userId,
      conversation_type: payload.conversation_type,
      conversation_id: payload.conversation_id,
      count: payload.count || 0,
      last_message_id: payload.last_message_id || null
    };
    if (idx >= 0) unread[idx] = next;
    else unread.push(next);
    store.setState({ unread });
  };

  const membersSync = payload => {
    const serverId = String(payload?.serverId || '');
    if (!serverId) return;
    const state = store.getState();
    const servers = (state.servers || []).map(server => String(server.id || '') === serverId ? { ...server, members: Array.isArray(payload.members) ? payload.members : (server.members || []) } : server);
    store.setState({ servers });
  };

  socket.on('unread:update', unreadUpdate);
  socket.on('server:members:sync', membersSync);

  return () => {
    socket.off?.('unread:update', unreadUpdate);
    socket.off?.('server:members:sync', membersSync);
  };
}
