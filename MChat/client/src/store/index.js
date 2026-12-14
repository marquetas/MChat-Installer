import { createEventBus } from '../utils/eventBus.js';

const state = {
  ready: false,
  user: null,
  servers: [],
  dms: [],
  friends: { friends: [], incoming: [], outgoing: [], counts: { received: 0, sent: 0, online: 0 } },
  unread: [],
  presences: {},
  route: { view: 'home', serverId: null, channelId: null, dmUserId: null, dmId: null },
  ui: { activeHomeTab: 'all', activeFriendsTab: 'incoming', toast: [], contextMenu: null, modal: null, composerFocused: false },
  conversations: { channelMessages: {}, dmMessages: {} },
  cache: { channelMessages: {}, dmMessages: {}, lastScroll: {}, dmMeta: {} },
  voice: {}
};

const bus = createEventBus();
const listeners = new Set();
let batchDepth = 0;
let pendingPrev = null;
let pendingChange = false;

function merge(target, patch) {
  for (const [key, value] of Object.entries(patch || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value) && target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) {
      merge(target[key], value);
    } else {
      target[key] = value;
    }
  }
}

function notify(prev) {
  for (const fn of [...listeners]) fn(state, prev);
  bus.emit('state:change', { state, prev });
}

function commit(patch) {
  if (!patch || typeof patch !== 'object') return;
  if (batchDepth > 0) {
    if (!pendingChange) pendingPrev = structuredClone(state);
    pendingChange = true;
    merge(state, patch);
    return;
  }
  const prev = structuredClone(state);
  merge(state, patch);
  notify(prev);
}

function flushBatch() {
  if (!pendingChange) {
    pendingPrev = null;
    return;
  }
  const prev = pendingPrev || structuredClone(state);
  pendingPrev = null;
  pendingChange = false;
  notify(prev);
}

export const store = {
  getState() {
    return state;
  },
  setState(patch) {
    commit(patch);
  },
  batch(fn) {
    batchDepth += 1;
    try {
      return fn?.();
    } finally {
      batchDepth = Math.max(0, batchDepth - 1);
      if (batchDepth === 0) flushBatch();
    }
  },
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  on(event, fn) { return bus.subscribe(event, fn); },
  off(event, fn) { return bus.unsubscribe(event, fn); },
  emit(event, payload) { return bus.emit(event, payload); }
};
