import { db, createId } from '../db.js';
import { upsertPresence } from './presenceService.js';

function mapVoiceSession(row) {
  if (!row) return null;
  return {
    id: row.id,
    serverId: row.server_id,
    channelId: row.channel_id,
    userId: row.user_id,
    status: row.status,
    muted: Boolean(row.muted),
    deafened: Boolean(row.deafened),
    screenSharing: Boolean(row.screen_sharing),
    cameraEnabled: Boolean(row.camera_enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function joinVoiceSession({ userId, serverId = null, channelId = null }) {
  db.prepare(`
    UPDATE voice_sessions
    SET status = 'left', updated_at = CURRENT_TIMESTAMP
    WHERE user_id = ? AND status = 'active'
  `).run(userId);
  const id = createId();
  db.prepare(`
    INSERT INTO voice_sessions (id, server_id, channel_id, user_id, status, muted, deafened, screen_sharing, camera_enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'active', 0, 0, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(id, serverId, channelId, userId);
  upsertPresence(userId, { in_call: 1 });
  return mapVoiceSession(db.prepare('SELECT * FROM voice_sessions WHERE id = ?').get(id));
}

export function leaveVoiceSession({ userId, channelId }) {
  const session = db.prepare(`
    SELECT * FROM voice_sessions
    WHERE user_id = ? AND channel_id = ? AND status = 'active'
    ORDER BY created_at DESC
    LIMIT 1
  `).get(userId, channelId);
  if (!session) return null;
  db.prepare(`
    UPDATE voice_sessions
    SET status = 'left', updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(session.id);
  upsertPresence(userId, { in_call: 0 });
  return mapVoiceSession(db.prepare('SELECT * FROM voice_sessions WHERE id = ?').get(session.id));
}


export function getActiveVoiceSessionForUser(userId) {
  const row = db.prepare(`
    SELECT * FROM voice_sessions
    WHERE user_id = ? AND status = 'active'
    ORDER BY created_at DESC
    LIMIT 1
  `).get(userId);
  return mapVoiceSession(row);
}

export function listActiveVoiceParticipants({ serverId = null, channelId = null } = {}) {
  return db.prepare(`
    SELECT
      vs.id AS session_id,
      vs.server_id,
      vs.channel_id,
      vs.user_id,
      vs.status AS session_status,
      vs.muted,
      vs.deafened,
      vs.screen_sharing,
      vs.camera_enabled,
      vs.created_at,
      vs.updated_at,
      u.username,
      u.avatar_url,
      u.tag,
      COALESCE(p.status, u.status, 'offline') AS presence_status
    FROM voice_sessions vs
    JOIN users u ON u.id = vs.user_id
    LEFT JOIN presence p ON p.user_id = u.id
    WHERE vs.status = 'active'
      AND (? IS NULL OR vs.server_id = ?)
      AND (? IS NULL OR vs.channel_id = ?)
    ORDER BY vs.created_at ASC
  `).all(serverId, serverId, channelId, channelId).map(row => ({
    sessionId: row.session_id,
    serverId: row.server_id,
    channelId: row.channel_id,
    userId: row.user_id,
    username: row.username,
    avatarUrl: row.avatar_url,
    tag: row.tag,
    status: String(row.presence_status || 'offline').toLowerCase(),
    muted: Boolean(row.muted),
    deafened: Boolean(row.deafened),
    screenSharing: Boolean(row.screen_sharing),
    cameraEnabled: Boolean(row.camera_enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }));
}

export function updateVoiceSession(sessionId, patch = {}) {
  const current = db.prepare('SELECT * FROM voice_sessions WHERE id = ?').get(sessionId);
  if (!current) return null;
  const muted = patch.muted !== undefined ? Number(!!patch.muted) : current.muted;
  const deafened = patch.deafened !== undefined ? Number(!!patch.deafened) : current.deafened;
  const screenSharing = patch.screen_sharing !== undefined ? Number(!!patch.screen_sharing) : current.screen_sharing;
  const cameraEnabled = patch.camera_enabled !== undefined ? Number(!!patch.camera_enabled) : current.camera_enabled;
  db.prepare('UPDATE voice_sessions SET muted = ?, deafened = ?, screen_sharing = ?, camera_enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(muted, deafened, screenSharing, cameraEnabled, sessionId);
  return mapVoiceSession(db.prepare('SELECT * FROM voice_sessions WHERE id = ?').get(sessionId));
}
