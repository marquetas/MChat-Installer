function bindNormalized(socket, events, handler) {
  const seen = new Map();
  const wrapped = payload => {
    const key = JSON.stringify(payload || {});
    const now = Date.now();
    const last = seen.get(key) || 0;
    if (now - last < 40) return;
    seen.set(key, now);
    handler(payload);
  };
  events.forEach(event => socket.on(event, wrapped));
  return () => {
    events.forEach(event => socket.off?.(event, wrapped));
    seen.clear();
  };
}

export function registerPresenceSocket(socket, store) {
  return bindNormalized(socket, ['presence.update', 'presence:update'], ({ userId, presence }) => {
    if (!userId) return;
    store.setState({ presences: { ...(store.getState().presences || {}), [userId]: presence } });
  });
}
