import { store } from '../store/index.js';

function normalizePresenceStatus(status) {
  const value = String(status || '').trim().toLowerCase();
  if (!value) return 'offline';
  if (value === 'connected' || value === 'available') return 'online';
  if (value === 'idle') return 'away';
  if (value === 'dnd' || value === 'do_not_disturb') return 'busy';
  if (value === 'invisible' || value === 'hidden') return 'offline';
  return value;
}

export function getUserPresence(userId) {
  return store.getState().presences?.[userId] || { status: 'offline' };
}

export function getEffectivePresence(userId, fallbackStatus = 'offline') {
  const state = store.getState();
  const presence = state.presences?.[userId] || {};
  const voice = state.voice || {};
  const session = voice.session || null;
  const isCurrentUser = String(state.user?.id || '') === String(userId || '');
  const rosterIds = new Set();
  for (const participants of Object.values(voice.rosterByChannelId || {})) {
    for (const participant of participants || []) {
      const id = participant?.userId ?? participant?.user_id ?? null;
      if (id !== null && id !== undefined) rosterIds.add(String(id));
    }
  }
  for (const participant of voice.participants || []) {
    const id = participant?.userId ?? participant?.user_id ?? null;
    if (id !== null && id !== undefined) rosterIds.add(String(id));
  }
  const isInCall = Boolean(Number(presence.in_call || 0)) || rosterIds.has(String(userId || '')) || (isCurrentUser && Boolean(session));
  const rawStatus = String(presence.status || fallbackStatus || 'offline').toLowerCase();
  const status = isInCall && rawStatus === 'offline' ? 'online' : rawStatus;
  return {
    ...presence,
    status: normalizePresenceStatus(status),
    isInCall
  };
}

export function statusLabel(status) {
  return ({ online: 'Online', away: 'Ausente', busy: 'Ocupado', offline: 'Offline' })[status] || 'Offline';
}
