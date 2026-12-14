import { storage } from './storage.js';

const PREFS_KEY = 'marblockchat.userPrefs.v1';

const DEFAULT_PREFS = {
  voice: {
    autoConnect: true,
    activeSpeaker: true,
    allowScreenShare: true,
    audioInputDeviceId: '',
    audioOutputDeviceId: ''
  },
  notifications: {
    dmToasts: true,
    unreadBadges: true,
    highlightMentions: true,
    messageSounds: true
  },
  keybinds: {
    mute: 'Ctrl+Shift+M',
    deafen: 'Ctrl+Shift+D',
    screen: 'Ctrl+Shift+S',
    disconnect: 'Escape'
  }
};

function merge(target, source) {
  const out = Array.isArray(target) ? [...target] : { ...target };
  for (const [key, value] of Object.entries(source || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
      out[key] = merge(out[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function normalizePrefs(prefs = {}) {
  return merge(DEFAULT_PREFS, prefs || {});
}

export function loadUserPrefs() {
  return normalizePrefs(storage.get(PREFS_KEY, {}));
}

export function saveUserPrefs(prefs) {
  const next = normalizePrefs(prefs);
  storage.set(PREFS_KEY, next);
  return next;
}

export function patchUserPrefs(patch) {
  return saveUserPrefs(merge(loadUserPrefs(), patch || {}));
}

export function defaultUserPrefs() {
  return normalizePrefs({});
}
