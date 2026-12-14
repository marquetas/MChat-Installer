import { EventEmitter } from 'node:events';

const emitter = new EventEmitter();
emitter.setMaxListeners(200);

export const bus = {
  emit(event, payload) {
    emitter.emit(event, payload);
  },
  subscribe(event, handler) {
    emitter.on(event, handler);
    return () => emitter.off(event, handler);
  },
  unsubscribe(event, handler) {
    emitter.off(event, handler);
  }
};
