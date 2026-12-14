import { registerPresenceSocket } from './modules/presence.js';
import { registerTypingSocket } from './modules/typing.js';
import { registerChatSocket } from './modules/chat.js';
import { registerDmSocket } from './modules/dms.js';
import { registerServerSocket } from './modules/servers.js';
import { registerVoiceSocket } from './modules/voice.js';
import { registerFriendsSocket } from './modules/friends.js';

export class SocketManager {
  constructor() {
    this.socket = null;
    this.voiceRegistered = false;
    this.store = null;
    this.cleanupFns = [];
    this.boundSessionReady = null;
  }

  connect(store, voiceManager = null) {
    this.store = store || this.store;
    if (!this.socket) {
      this.socket = window.io(window.location.origin, { transports: ['websocket', 'polling'], withCredentials: true });
      this.cleanupFns = [];
      this.cleanupFns.push(registerPresenceSocket(this.socket, store));
      this.cleanupFns.push(registerTypingSocket(this.socket, store));
      this.cleanupFns.push(registerChatSocket(this.socket, store));
      this.cleanupFns.push(registerDmSocket(this.socket, store));
      this.cleanupFns.push(registerServerSocket(this.socket, store));
      this.cleanupFns.push(registerFriendsSocket(this.socket, store));

      this.boundSessionReady = payload => {
        store.setState({ user: payload.user });
      };
      this.socket.on('session:ready', this.boundSessionReady);
      this.cleanupFns.push(() => this.socket?.off?.('session:ready', this.boundSessionReady));
    }

    if (voiceManager && !this.voiceRegistered) {
      this.cleanupFns.push(registerVoiceSocket(this.socket, store, voiceManager));
      this.voiceRegistered = true;
    }

    return this.socket;
  }

  disconnect() {
    for (const fn of this.cleanupFns.splice(0)) {
      try { fn?.(); } catch {}
    }
    try { this.socket?.removeAllListeners?.(); } catch {}
    try { this.socket?.disconnect?.(); } catch {}
    this.socket = null;
    this.voiceRegistered = false;
    this.boundSessionReady = null;
  }

  subscribe(event, handler) {
    this.socket?.on?.(event, handler);
    return () => this.unsubscribe(event, handler);
  }

  unsubscribe(event, handler) {
    this.socket?.off?.(event, handler);
  }
}

const socketManager = new SocketManager();

export function connectSocket(store, voiceManager = null) {
  return socketManager.connect(store, voiceManager);
}

export function getSocket() {
  return socketManager.socket;
}

export default socketManager;
