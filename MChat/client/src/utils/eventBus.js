export function createEventBus() {
  const listeners = new Map();
  return {
    emit(event, payload) {
      const set = listeners.get(event);
      if (!set) return;
      for (const fn of [...set]) fn(payload);
    },
    subscribe(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => {
        listeners.get(event)?.delete(fn);
      };
    },
    unsubscribe(event, fn) {
      listeners.get(event)?.delete(fn);
    }
  };
}
