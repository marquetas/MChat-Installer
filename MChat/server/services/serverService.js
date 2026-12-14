import { db, createId } from '../db.js';
import { sanitizePublicUrl } from '../utils/sanitize.js';

const ROLE_NAMES = {
  user: 'User',
  helper: 'Ayudante',
  admin: 'Admin'
};

function ensureDefaultRoles(serverId) {
  const defaults = [
    { name: ROLE_NAMES.user, permissions: {}, position: 0 },
    { name: ROLE_NAMES.helper, permissions: { create_channels: true, manage_channels: true, manage_messages: true }, position: 50 },
    { name: ROLE_NAMES.admin, permissions: { '*': true }, position: 100 }
  ];
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO roles (id, server_id, name, permissions_json, position, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `);
  for (const role of defaults) {
    stmt.run(createId(), serverId, role.name, JSON.stringify(role.permissions), role.position);
  }
}

function getRole(serverId, userId) {
  if (!serverId || !userId) return null;
  ensureDefaultRoles(serverId);
  return db.prepare(`
    SELECT r.id, r.server_id, r.name, r.permissions_json, r.position
    FROM server_members sm
    LEFT JOIN roles r ON r.id = sm.role_id
    WHERE sm.server_id = ? AND sm.user_id = ?
  `).get(serverId, userId) || null;
}

function getMemberInfo(serverId, userId) {
  const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) || null;
  if (!server) return null;
  const member = db.prepare('SELECT * FROM server_members WHERE server_id = ? AND user_id = ?').get(serverId, userId) || null;
  const role = getRole(serverId, userId);
  return { server, member, role };
}

function canCreateChannels(serverId, userId) {
  const info = getMemberInfo(serverId, userId);
  if (!info) return false;
  if (info.server.owner_id === userId) return true;
  const roleName = String(info.role?.name || '').toLowerCase();
  return roleName === 'admin' || roleName === 'ayudante';
}

function canDeleteServer(serverId, userId) {
  const info = getMemberInfo(serverId, userId);
  if (!info) return false;
  if (info.server.owner_id === userId) return true;
  return String(info.role?.name || '').toLowerCase() === 'admin';
}

function canLeaveServer(serverId, userId) {
  const info = getMemberInfo(serverId, userId);
  if (!info) return false;
  return info.server.owner_id !== userId;
}

function canManageServer(serverId, userId) {
  const info = getMemberInfo(serverId, userId);
  if (!info) return false;
  if (info.server.owner_id === userId) return true;
  return String(info.role?.name || '').toLowerCase() === 'admin';
}

function canManageMessages(serverId, userId) {
  const info = getMemberInfo(serverId, userId);
  if (!info) return false;
  if (info.server.owner_id === userId) return true;
  const roleName = String(info.role?.name || '').toLowerCase();
  return roleName === 'admin' || roleName === 'ayudante';
}

function canDeleteChannels(serverId, userId) {
  const info = getMemberInfo(serverId, userId);
  if (!info) return false;
  if (info.server.owner_id === userId) return true;
  const roleName = String(info.role?.name || '').toLowerCase();
  return roleName === 'admin' || roleName === 'ayudante';
}

function canMentionEveryone(serverId, userId) {
  const info = getMemberInfo(serverId, userId);
  if (!info) return false;
  if (info.server.owner_id === userId) return true;
  const roleName = String(info.role?.name || '').toLowerCase();
  return roleName === 'admin' || roleName === 'ayudante';
}

function ensureServerHasVoiceAndTextChannels(serverId) {
  const existing = db.prepare('SELECT type, COUNT(*) AS count FROM channels WHERE server_id = ? GROUP BY type').all(serverId);
  const hasText = existing.some(row => row.type === 'text');
  const hasVoice = existing.some(row => row.type === 'voice');
  if (!hasText) {
    const nextPosition = db.prepare('SELECT COALESCE(MAX(position), 0) AS maxPos FROM channels WHERE server_id = ?').get(serverId)?.maxPos || 0;
    db.prepare("INSERT INTO channels (id, server_id, name, type, position, created_at, updated_at) VALUES (?, ?, 'general', 'text', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)").run(createId(), serverId, Number(nextPosition));
  }
  if (!hasVoice) {
    const nextPosition = db.prepare('SELECT COALESCE(MAX(position), 0) AS maxPos FROM channels WHERE server_id = ?').get(serverId)?.maxPos || 0;
    db.prepare("INSERT INTO channels (id, server_id, name, type, position, created_at, updated_at) VALUES (?, ?, 'general', 'voice', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)").run(createId(), serverId, Number(nextPosition) + 1);
  }
}

export function getServer(serverId, userId = null) {
  const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId);
  if (!server) return null;
  ensureDefaultRoles(serverId);
  ensureServerHasVoiceAndTextChannels(serverId);
  if (userId) {
    const member = db.prepare('SELECT 1 FROM server_members WHERE server_id = ? AND user_id = ?').get(serverId, userId);
    if (!member && Number(server.is_public) !== 1) return null;
  }
  return server;
}

export function listServers(userId) {
  const rows = db.prepare(`
    SELECT s.id, s.name, s.description, s.icon_url, s.owner_id, s.is_public, s.created_at,
           ms.role_id AS member_role_id,
           r.name AS member_role_name,
           r.permissions_json AS member_permissions_json,
           r.position AS member_role_position
    FROM server_members ms
    JOIN servers s ON s.id = ms.server_id
    LEFT JOIN roles r ON r.id = ms.role_id
    WHERE ms.user_id = ?
    ORDER BY s.name COLLATE NOCASE
  `).all(userId);
  for (const server of rows) {
    ensureDefaultRoles(server.id);
    ensureServerHasVoiceAndTextChannels(server.id);
  }
  return rows;
}

export function listChannels(serverId) {
  ensureDefaultRoles(serverId);
  ensureServerHasVoiceAndTextChannels(serverId);
  return db.prepare('SELECT id, server_id, name, type, position, created_at, updated_at FROM channels WHERE server_id = ? ORDER BY type ASC, position ASC, name COLLATE NOCASE').all(serverId);
}

export function listServerMembers(serverId) {
  ensureDefaultRoles(serverId);
  return db.prepare(`
    SELECT u.id, u.username, u.avatar_url, u.status, u.bio, p.typing_in, p.in_call, p.sharing_screen, sm.nickname, sm.role_id,
           r.name AS role_name, r.position AS role_position
    FROM server_members sm
    JOIN users u ON u.id = sm.user_id
    LEFT JOIN presence p ON p.user_id = u.id
    LEFT JOIN roles r ON r.id = sm.role_id
    WHERE sm.server_id = ?
    ORDER BY COALESCE(r.position, 0) DESC, u.username COLLATE NOCASE
  `).all(serverId);
}

function assignMemberRole(serverId, userId, roleName) {
  ensureDefaultRoles(serverId);
  const role = db.prepare('SELECT id FROM roles WHERE server_id = ? AND name = ?').get(serverId, roleName);
  if (!role) return null;
  db.prepare('UPDATE server_members SET role_id = ? WHERE server_id = ? AND user_id = ?').run(role.id, serverId, userId);
  return role.id;
}

export function createServer(ownerId, { name, description = '', isPublic = true }) {
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2) throw new Error('Server name too short');
  const serverId = createId();
  db.prepare(`
    INSERT INTO servers (id, owner_id, name, description, icon_url, is_public, created_at, updated_at)
    VALUES (?, ?, ?, ?, NULL, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(serverId, ownerId, cleanName, String(description || '').trim().slice(0, 200), isPublic ? 1 : 0);

  ensureDefaultRoles(serverId);
  const adminRole = db.prepare('SELECT id FROM roles WHERE server_id = ? AND name = ?').get(serverId, ROLE_NAMES.admin);
  db.prepare('INSERT INTO server_members (server_id, user_id, role_id, nickname, joined_at) VALUES (?, ?, ?, NULL, CURRENT_TIMESTAMP)').run(serverId, ownerId, adminRole?.id || null);

  const generalTextId = createId();
  const generalVoiceId = createId();
  db.prepare("INSERT INTO channels (id, server_id, name, type, position, created_at, updated_at) VALUES (?, ?, 'general', 'text', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)").run(generalTextId, serverId);
  db.prepare("INSERT INTO channels (id, server_id, name, type, position, created_at, updated_at) VALUES (?, ?, 'general', 'voice', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)").run(generalVoiceId, serverId);

  return getServer(serverId, ownerId);
}

export function createChannel(userId, serverId, { name, type = 'text' }) {
  const server = getServer(serverId, userId);
  if (!server) throw new Error('Server not found');
  if (!canCreateChannels(serverId, userId)) throw new Error('No tienes permiso para crear canales');
  const cleanName = String(name || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_\-áéíóúñü]/gi, '');
  if (cleanName.length < 2) throw new Error('Channel name too short');
  const kind = String(type || 'text').toLowerCase() === 'voice' ? 'voice' : 'text';
  const maxPosition = db.prepare('SELECT COALESCE(MAX(position), 0) AS maxPos FROM channels WHERE server_id = ?').get(serverId)?.maxPos || 0;
  const id = createId();
  db.prepare(`
    INSERT INTO channels (id, server_id, name, type, position, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(id, serverId, cleanName, kind, Number(maxPosition) + 1);
  return db.prepare('SELECT id, server_id, name, type, position, created_at, updated_at FROM channels WHERE id = ?').get(id);
}

export function updateServer(userId, serverId, { name, description = '', is_public = true } = {}) {
  const server = getServer(serverId, userId);
  if (!server) throw new Error('Server not found');
  if (!canManageServer(serverId, userId)) {
    throw new Error('No tienes permiso para editar este servidor');
  }
  const cleanName = String(name || server.name || '').trim();
  if (cleanName.length < 2) throw new Error('Server name too short');
  const cleanDescription = String(description || '').trim().slice(0, 200);
  db.prepare(`
    UPDATE servers
    SET name = ?, description = ?, is_public = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(cleanName, cleanDescription, is_public ? 1 : 0, serverId);
  return getServer(serverId, userId);
}

export function updateChannel(userId, serverId, channelId, { name } = {}) {
  const server = getServer(serverId, userId);
  if (!server) throw new Error('Server not found');
  if (!canCreateChannels(serverId, userId)) throw new Error('No tienes permiso para editar canales');
  const channel = db.prepare('SELECT * FROM channels WHERE id = ? AND server_id = ?').get(channelId, serverId);
  if (!channel) throw new Error('Channel not found');
  const cleanName = String(name || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_\-áéíóúñü]/gi, '');
  if (cleanName.length < 2) throw new Error('Channel name too short');
  db.prepare('UPDATE channels SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(cleanName, channelId);
  return db.prepare('SELECT id, server_id, name, type, position, created_at, updated_at FROM channels WHERE id = ?').get(channelId);
}

export function deleteServer(userId, serverId) {
  const server = getServer(serverId, userId);
  if (!server) throw new Error('Server not found');
  if (!canDeleteServer(serverId, userId)) throw new Error('No tienes permiso para eliminar este servidor');
  db.prepare('DELETE FROM servers WHERE id = ?').run(serverId);
  return true;
}

export function leaveServer(userId, serverId) {
  const info = getMemberInfo(serverId, userId);
  if (!info) throw new Error('Server not found');
  if (!canLeaveServer(serverId, userId)) throw new Error('El propietario debe eliminar o transferir el servidor antes de salir');
  db.prepare('DELETE FROM voice_sessions WHERE server_id = ? AND user_id = ?').run(serverId, userId);
  db.prepare('UPDATE presence SET in_call = 0, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM server_members WHERE server_id = ? AND user_id = ?').run(serverId, userId);
  return true;
}

export function joinServer(userId, serverId) {
  const server = getServer(serverId);
  if (!server) throw new Error('Server not found');
  const existing = db.prepare('SELECT 1 FROM server_members WHERE server_id = ? AND user_id = ?').get(serverId, userId);
  if (existing) return server;
  const userRole = db.prepare('SELECT id FROM roles WHERE server_id = ? AND name = ?').get(serverId, ROLE_NAMES.user);
  db.prepare('INSERT INTO server_members (server_id, user_id, role_id, nickname, joined_at) VALUES (?, ?, ?, NULL, CURRENT_TIMESTAMP)').run(serverId, userId, userRole?.id || null);
  return server;
}

export function createInvite(userId, serverId, { maxUses = 0, expiresAt = null } = {}) {
  const member = db.prepare('SELECT 1 FROM server_members WHERE server_id = ? AND user_id = ?').get(serverId, userId);
  if (!member) throw new Error('Not a member');
  const code = createId().slice(0, 10).toUpperCase();
  const id = createId();
  const normalizedMaxUses = Math.max(0, Math.floor(Number(maxUses) || 0));
  let normalizedExpiresAt = null;
  if (expiresAt) {
    const parsed = new Date(expiresAt);
    if (!Number.isNaN(parsed.getTime())) {
      normalizedExpiresAt = parsed.toISOString();
    }
  }
  db.prepare(`
    INSERT INTO invites (id, server_id, code, created_by, max_uses, uses, expires_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 0, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(id, serverId, code, userId, normalizedMaxUses, normalizedExpiresAt);
  return db.prepare('SELECT * FROM invites WHERE id = ?').get(id);
}

export function joinInvite(userId, code) {
  const invite = db.prepare('SELECT * FROM invites WHERE code = ?').get(String(code || '').trim().toUpperCase());
  if (!invite) throw new Error('Invite not found');
  if (invite.expires_at && new Date(invite.expires_at).getTime() < Date.now()) throw new Error('Invite expired');
  if (invite.max_uses > 0 && invite.uses >= invite.max_uses) throw new Error('Invite exhausted');
  joinServer(userId, invite.server_id);
  db.prepare('UPDATE invites SET uses = uses + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(invite.id);
  return getServer(invite.server_id, userId);
}

export function getInviteCard(inviteCode) {
  return db.prepare(`
    SELECT i.*, s.name AS server_name, s.description AS server_description, s.icon_url AS server_icon_url,
           (SELECT COUNT(*) FROM server_members WHERE server_id = s.id) AS member_count
    FROM invites i
    JOIN servers s ON s.id = i.server_id
    WHERE i.code = ?
  `).get(String(inviteCode || '').trim().toUpperCase()) || null;
}

export function getChannel(channelId) {
  return db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId) || null;
}

export function isServerMember(serverId, userId) {
  return Boolean(db.prepare('SELECT 1 FROM server_members WHERE server_id = ? AND user_id = ?').get(serverId, userId));
}

export function canAccessChannel(userId, channelId) {
  const channel = getChannel(channelId);
  if (!channel) return false;
  return isServerMember(channel.server_id, userId);
}

export function canUserCreateChannel(serverId, userId) {
  return canCreateChannels(serverId, userId);
}

export function canUserDeleteServer(serverId, userId) {
  return canDeleteServer(serverId, userId);
}

export function canUserManageServer(serverId, userId) {
  return canManageServer(serverId, userId);
}

export function canUserLeaveServer(serverId, userId) {
  return canLeaveServer(serverId, userId);
}


export function canUserDeleteChannel(serverId, userId) {
  return canDeleteChannels(serverId, userId);
}

export function canUserManageMessages(serverId, userId) {
  return canManageMessages(serverId, userId);
}

export function canUserMentionEveryone(serverId, userId) {
  return canMentionEveryone(serverId, userId);
}

export function deleteChannel(userId, serverId, channelId) {
  const server = getServer(serverId, userId);
  if (!server) throw new Error('Server not found');
  if (!canDeleteChannels(serverId, userId)) throw new Error('No tienes permiso para eliminar canales');
  const channel = db.prepare('SELECT * FROM channels WHERE id = ? AND server_id = ?').get(channelId, serverId);
  if (!channel) throw new Error('Channel not found');
  db.prepare('DELETE FROM channels WHERE id = ?').run(channelId);
  return true;
}
