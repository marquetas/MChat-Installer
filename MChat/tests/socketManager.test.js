import test from 'node:test';
import assert from 'node:assert/strict';

function createFakeSocket() {
  const listeners = new Map();
  return {
    listeners,
    connected: true,
    on(event, handler) {
      const arr = listeners.get(event) || [];
      arr.push(handler);
      listeners.set(event, arr);
    },
    off(event, handler) {
      const arr = listeners.get(event) || [];
      listeners.set(event, arr.filter(fn => fn !== handler));
    },
    removeAllListeners() {
      listeners.clear();
    },
    disconnectCalled: 0,
    disconnect() {
      this.disconnectCalled += 1;
      this.connected = false;
    }
  };
}

test('socket manager disconnect cleans listeners and allows reconnect', async () => {
  const sockets = [];
  const fakeSocket = createFakeSocket();
  globalThis.window = {
    location: { origin: 'https://example.com' },
    io: () => {
      const socket = sockets.length === 0 ? fakeSocket : createFakeSocket();
      sockets.push(socket);
      return socket;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    AudioContext: undefined,
    webkitAudioContext: undefined
  };
  globalThis.document = {
    hidden: true,
    hasFocus: () => false,
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  const moduleUrl = new URL('../client/src/socket/index.js', import.meta.url);
  moduleUrl.searchParams.set('voiceTest', String(Date.now()));
  const mod = await import(moduleUrl.href);
  const store = { setState() {}, getState() { return { ui: {}, user: {} }; } };

  const socket1 = mod.connectSocket(store);
  assert.equal(socket1, fakeSocket);
  assert.ok(fakeSocket.listeners.size > 0);

  mod.default.disconnect();
  assert.equal(fakeSocket.disconnectCalled, 1);
  assert.equal(fakeSocket.listeners.size, 0);

  const socket2 = mod.connectSocket(store);
  assert.notEqual(socket2, fakeSocket);
  assert.equal(sockets.length, 2);
});


test('socket manager registers voice listeners only once', async () => {
  const sockets = [];
  const fakeSocket = createFakeSocket();
  globalThis.window = {
    location: { origin: 'https://example.com' },
    io: () => {
      const socket = sockets.length === 0 ? fakeSocket : createFakeSocket();
      sockets.push(socket);
      return socket;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    AudioContext: undefined,
    webkitAudioContext: undefined
  };
  globalThis.document = {
    hidden: true,
    hasFocus: () => false,
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  const moduleUrl = new URL('../client/src/socket/index.js', import.meta.url);
  moduleUrl.searchParams.set('voiceTest', String(Date.now()));
  const mod = await import(moduleUrl.href);
  const store = { setState() {}, getState() { return { ui: {}, user: {} }; } };
  const voiceManager = {
    syncParticipants: async () => {},
    scheduleVisibleMediaSync: () => {},
    handleSignal: async () => {}
  };

  try {
    mod.connectSocket(store, voiceManager);
    mod.connectSocket(store, voiceManager);

    assert.equal(fakeSocket.listeners.get('voice:hydrate')?.length || 0, 1);
    assert.equal(fakeSocket.listeners.get('voice:sync')?.length || 0, 1);
    assert.equal(fakeSocket.listeners.get('voice:signal')?.length || 0, 1);
  } finally {
    mod.default.disconnect();
  }
});
