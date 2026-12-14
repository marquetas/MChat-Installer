import { store } from '../store/index.js';
import { loadUserPrefs } from '../utils/userPrefs.js';

let lastPlayedAt = 0;
let audioContext = null;
let unlockRegistered = false;

function getPrefs() {
  return store.getState().ui?.userPrefs || loadUserPrefs();
}

function canPlayNotificationSound() {
  const prefs = getPrefs();
  const userStatus = String(store.getState().user?.status || '').trim().toLowerCase();
  return prefs.notifications?.messageSounds !== false && userStatus !== 'busy';
}

function canPlayVoiceSound() {
  const prefs = getPrefs();
  return prefs.notifications?.voiceSounds !== false && prefs.notifications?.messageSounds !== false;
}

function getAudioContext() {
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!audioContext) audioContext = new Ctor();
  if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
  return audioContext;
}

export function unlockNotificationAudio() {
  return Boolean(getAudioContext());
}

export function primeNotificationAudio() {
  return unlockNotificationAudio();
}

function registerUnlockListeners() {
  if (unlockRegistered || typeof window === 'undefined') return;
  unlockRegistered = true;
  const unlock = () => { unlockNotificationAudio(); };
  window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
  window.addEventListener('keydown', unlock, { capture: true, passive: true });
  window.addEventListener('touchstart', unlock, { capture: true, passive: true });
}

registerUnlockListeners();

function playTone(ctx, { frequency, startAt, duration, type = 'sine', gainValue, detune = 0 }) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.value = frequency;
  osc.detune.value = detune;
  gain.gain.value = 0.0001;
  osc.connect(gain);
  gain.connect(ctx.destination);
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(Math.max(gainValue, 0.0001), startAt + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
  osc.start(startAt);
  osc.stop(startAt + duration + 0.02);
  osc.onended = () => {
    try { osc.disconnect(); gain.disconnect(); } catch {}
  };
}

function playPattern(ctx, steps = []) {
  const start = ctx.currentTime + 0.01;
  for (const step of steps) {
    playTone(ctx, { startAt: start + (step.offset || 0), ...step });
  }
}

export function playNotificationSound() {
  if (!canPlayNotificationSound()) return false;
  const now = Date.now();
  if (now - lastPlayedAt < 700) return false;
  lastPlayedAt = now;
  const ctx = getAudioContext();
  if (!ctx) return false;
  playPattern(ctx, [
    { frequency: 932, offset: 0, duration: 0.12, type: 'square', gainValue: 0.95, detune: -4 },
    { frequency: 1175, offset: 0.07, duration: 0.16, type: 'triangle', gainValue: 0.88, detune: 6 },
    { frequency: 1568, offset: 0.12, duration: 0.18, type: 'sine', gainValue: 0.72, detune: 0 }
  ]);
  return true;
}

export function playVoiceEventSound(kind = '') {
  if (!canPlayVoiceSound()) return false;
  const ctx = getAudioContext();
  if (!ctx) return false;

  const patterns = {
    join: [
      { frequency: 784, offset: 0, duration: 0.10, type: 'triangle', gainValue: 0.82 },
      { frequency: 988, offset: 0.08, duration: 0.14, type: 'triangle', gainValue: 0.85 }
    ],
    leave: [
      { frequency: 988, offset: 0, duration: 0.10, type: 'triangle', gainValue: 0.86 },
      { frequency: 659, offset: 0.08, duration: 0.14, type: 'triangle', gainValue: 0.55 }
    ],
    mute: [
      { frequency: 523, offset: 0, duration: 0.08, type: 'square', gainValue: 0.84 },
      { frequency: 392, offset: 0.07, duration: 0.12, type: 'square', gainValue: 0.52 }
    ],
    unmute: [
      { frequency: 392, offset: 0, duration: 0.08, type: 'triangle', gainValue: 0.78 },
      { frequency: 659, offset: 0.07, duration: 0.12, type: 'triangle', gainValue: 0.78 }
    ],
    deafen: [
      { frequency: 330, offset: 0, duration: 0.08, type: 'square', gainValue: 0.82 },
      { frequency: 220, offset: 0.06, duration: 0.14, type: 'square', gainValue: 0.72 }
    ],
    undeafen: [
      { frequency: 220, offset: 0, duration: 0.08, type: 'triangle', gainValue: 0.72 },
      { frequency: 440, offset: 0.06, duration: 0.14, type: 'triangle', gainValue: 0.72 }
    ]
  };

  const pattern = patterns[String(kind || '').toLowerCase()] || patterns.join;
  playPattern(ctx, pattern);
  return true;
}
