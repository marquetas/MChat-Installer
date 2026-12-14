const EVENT_ALIASES = {
  'typing:start': 'typing:start',
  'typing.start': 'typing:start',
  'typing:stop': 'typing:stop',
  'typing.stop': 'typing:stop'
};

function bindNormalized(socket, eventName, handler) {
  const seen = new Map();
  const wrapped = payload => {
    const key = JSON.stringify(payload || {});
    const now = Date.now();
    const last = seen.get(key) || 0;
    if (now - last < 40) return;
    seen.set(key, now);
    handler(payload);
  };
  const events = Object.entries(EVENT_ALIASES).filter(([, canonical]) => canonical === eventName).map(([event]) => event);
  events.forEach(event => socket.on(event, wrapped));
  return () => {
    events.forEach(event => socket.off?.(event, wrapped));
    seen.clear();
  };
}

export function registerTypingSocket(socket, store) {
  const stopStart = bindNormalized(socket, 'typing:start', payload => store.emit('typing:start', payload));
  const stopStop = bindNormalized(socket, 'typing:stop', payload => store.emit('typing:stop', payload));
  return () => {
    stopStart();
    stopStop();
  };
}
