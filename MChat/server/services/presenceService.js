import { db } from '../db.js';

export function upsertPresence(userId, patch = {}) {
  const current = db.prepare('SELECT * FROM presence WHERE user_id = ?').get(userId);
  const status = patch.status || current?.status || 'online';
  const typingIn = patch.typing_in !== undefined ? patch.typing_in : current?.typing_in || null;
  const inCall = patch.in_call !== undefined ? Number(!!patch.in_call) : Number(current?.in_call || 0);
  const sharingScreen = patch.sharing_screen !== undefined ? Number(!!patch.sharing_screen) : Number(current?.sharing_screen || 0);

  db.prepare(`
    INSERT INTO presence (user_id, status, typing_in, in_call, sharing_screen, last_seen_at, updated_at)
    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id) DO UPDATE SET
      status = excluded.status,
      typing_in = excluded.typing_in,
      in_call = excluded.in_call,
      sharing_screen = excluded.sharing_screen,
      last_seen_at = CURRENT_TIMESTAMP,
      updated_at = CURRENT_TIMESTAMP
  `).run(userId, status, typingIn, inCall, sharingScreen);

  return getPresence(userId);
}

export function getPresence(userId) {
  return db.prepare('SELECT * FROM presence WHERE user_id = ?').get(userId) || {
    user_id: userId,
    status: 'offline',
    typing_in: null,
    in_call: 0,
    sharing_screen: 0,
    last_seen_at: null,
    updated_at: null
  };
}

export function setOffline(userId) {
  return upsertPresence(userId, { status: 'offline', typing_in: null, in_call: 0, sharing_screen: 0 });
}
