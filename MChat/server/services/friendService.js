import { db, createId } from '../db.js';
import { bus } from '../eventBus.js';
import { getUserById } from './authService.js';

function normalizePair(a, b) {
  return String(a) < String(b) ? [a, b] : [b, a];
}

function findUserByHandle(handle) {
  const raw = String(handle || '').trim();
  if (!raw) return null;
  const byId = db.prepare('SELECT id, username, tag FROM users WHERE id = ?').get(raw);
  if (byId) return byId;

  const handleMatch = raw.match(/^(.+?)#(\d{4})$/);
  if (handleMatch) {
    const [, username, tag] = handleMatch;
    const exactHandle = db.prepare('SELECT id, username, tag FROM users WHERE username = ? COLLATE NOCASE AND tag = ?').get(username.trim(), tag.trim());
    if (exactHandle) return exactHandle;
  }

  const byUsername = db.prepare('SELECT id, username, tag FROM users WHERE username = ? COLLATE NOCASE').get(raw);
  if (byUsername) return byUsername;

  return null;
}

export function getFriendHome(userId) {
  const friends = db.prepare(`
    SELECT u.id, u.username, u.tag, u.avatar_url, u.status, u.bio,
           p.typing_in, p.in_call, p.sharing_screen, p.last_seen_at,
           COALESCE(un.count, 0) AS unread_count
    FROM friends f
    JOIN users u ON u.id = f.friend_id
    LEFT JOIN presence p ON p.user_id = u.id
    LEFT JOIN unread un ON un.user_id = ? AND un.conversation_type = 'dm' AND un.conversation_id = (
      SELECT d.id FROM dms d
      WHERE d.user_low_id = CASE WHEN ? < f.friend_id THEN ? ELSE f.friend_id END
        AND d.user_high_id = CASE WHEN ? < f.friend_id THEN f.friend_id ELSE ? END
      LIMIT 1
    )
    WHERE f.user_id = ?
    ORDER BY u.username COLLATE NOCASE
  `).all(userId, userId, userId, userId, userId, userId);

  const incoming = db.prepare(`
    SELECT fr.id, fr.from_user_id, u.username, u.tag, u.avatar_url, u.status, fr.message, fr.created_at
    FROM friend_requests fr
    JOIN users u ON u.id = fr.from_user_id
    WHERE fr.to_user_id = ? AND fr.status = 'pending'
    ORDER BY fr.created_at DESC
  `).all(userId);

  const outgoing = db.prepare(`
    SELECT fr.id, fr.to_user_id, u.username, u.tag, u.avatar_url, u.status, fr.message, fr.created_at
    FROM friend_requests fr
    JOIN users u ON u.id = fr.to_user_id
    WHERE fr.from_user_id = ? AND fr.status = 'pending'
    ORDER BY fr.created_at DESC
  `).all(userId);

  return {
    friends,
    incoming,
    outgoing,
    counts: {
      received: incoming.length,
      sent: outgoing.length,
      online: friends.filter(f => ['online', 'away', 'busy'].includes(f.status)).length
    }
  };
}

export function sendFriendRequest(fromUserId, targetUsername, message = '') {
  const target = findUserByHandle(targetUsername);
  if (!target) throw new Error('User not found');
  if (target.id === fromUserId) throw new Error('Cannot add yourself');
  const alreadyFriends = db.prepare('SELECT 1 FROM friends WHERE user_id = ? AND friend_id = ?').get(fromUserId, target.id);
  if (alreadyFriends) throw new Error('Already friends');

  const pending = db.prepare('SELECT id, from_user_id, to_user_id, status FROM friend_requests WHERE from_user_id = ? AND to_user_id = ? AND status = ?').get(fromUserId, target.id, 'pending');
  if (pending) return { id: pending.id, from_user_id: pending.from_user_id, to_user_id: pending.to_user_id, status: pending.status };

  const reversePending = db.prepare('SELECT id FROM friend_requests WHERE from_user_id = ? AND to_user_id = ? AND status = ?').get(target.id, fromUserId, 'pending');
  if (reversePending) throw new Error('That user already sent you a request');

  const id = createId();
  const result = db.prepare(`
    INSERT OR IGNORE INTO friend_requests (id, from_user_id, to_user_id, status, message, created_at, updated_at)
    VALUES (?, ?, ?, 'pending', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(id, fromUserId, target.id, String(message || '').slice(0, 160));

  const request = db.prepare('SELECT id, from_user_id, to_user_id, status FROM friend_requests WHERE from_user_id = ? AND to_user_id = ? AND status = ?').get(fromUserId, target.id, 'pending');
  if (!request) throw new Error('Could not create friend request');
  if (result.changes > 0) {
    bus.emit('friend:request:created', { requestId: request.id, fromUserId, toUserId: target.id });
  }
  return request;
}

function isUniqueFriendRequestConstraintError(err) {
  return String(err?.message || '').includes('UNIQUE constraint failed: friend_requests.from_user_id, friend_requests.to_user_id, friend_requests.status');
}

function finalizeAcceptedFriendRequest(request, requestId) {
  db.prepare('INSERT OR IGNORE INTO friends (user_id, friend_id, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)').run(request.from_user_id, request.to_user_id);
  db.prepare('INSERT OR IGNORE INTO friends (user_id, friend_id, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)').run(request.to_user_id, request.from_user_id);
  const dm = createDmIfMissing(request.from_user_id, request.to_user_id);
  bus.emit('friend:request:accepted', { requestId, fromUserId: request.from_user_id, toUserId: request.to_user_id, dmId: dm.id });

  const a = getUserById(request.from_user_id);
  const b = getUserById(request.to_user_id);
  return { friendA: a, friendB: b, dm };
}

const acceptFriendRequestTx = db.transaction((userId, requestId) => {
  let request = db.prepare('SELECT * FROM friend_requests WHERE id = ? AND to_user_id = ?').get(requestId, userId);
  if (!request) throw new Error('Request not found');

  if (request.status === 'accepted') {
    return finalizeAcceptedFriendRequest(request, requestId);
  }
  if (request.status !== 'pending') {
    throw new Error('Request not found');
  }

  // Remove any stale rows for the same direction first so the request can be
  // promoted safely to the accepted state even if older duplicates exist.
  db.prepare('DELETE FROM friend_requests WHERE from_user_id = ? AND to_user_id = ? AND id != ?').run(
    request.from_user_id,
    request.to_user_id,
    requestId
  );

  try {
    const updated = db.prepare('UPDATE friend_requests SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?').run('accepted', requestId, 'pending');
    if (!updated.changes) {
      request = db.prepare('SELECT * FROM friend_requests WHERE id = ? AND to_user_id = ?').get(requestId, userId);
      if (!request || request.status !== 'accepted') {
        throw new Error('Request not found');
      }
    }
  } catch (err) {
    if (!isUniqueFriendRequestConstraintError(err)) throw err;
    db.prepare('DELETE FROM friend_requests WHERE from_user_id = ? AND to_user_id = ? AND id != ?').run(
      request.from_user_id,
      request.to_user_id,
      requestId
    );
    db.prepare('UPDATE friend_requests SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run('accepted', requestId);
    request = db.prepare('SELECT * FROM friend_requests WHERE id = ? AND to_user_id = ?').get(requestId, userId) || request;
  }

  return finalizeAcceptedFriendRequest(request, requestId);
});

export function acceptFriendRequest(userId, requestId) {
  return acceptFriendRequestTx(userId, requestId);
}

export function rejectFriendRequest(userId, requestId) {
  const request = db.prepare('SELECT * FROM friend_requests WHERE id = ? AND to_user_id = ? AND status = ?').get(requestId, userId, 'pending');
  if (!request) throw new Error('Request not found');
  db.prepare('UPDATE friend_requests SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run('rejected', requestId);
  bus.emit('friend:request:rejected', { requestId, fromUserId: request.from_user_id, toUserId: request.to_user_id });
  return { id: requestId };
}

export function removeFriend(userId, targetHandle) {
  const target = findUserByHandle(targetHandle);
  if (!target) throw new Error('User not found');
  if (target.id === userId) throw new Error('Cannot remove yourself');
  const existing = db.prepare('SELECT 1 FROM friends WHERE user_id = ? AND friend_id = ?').get(userId, target.id);
  if (!existing) throw new Error('Not friends');

  db.prepare('DELETE FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').run(userId, target.id, target.id, userId);
  db.prepare(`
    DELETE FROM friend_requests
    WHERE ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?))
      AND status = 'pending'
  `).run(userId, target.id, target.id, userId);

  bus.emit('friend:removed', { fromUserId: userId, toUserId: target.id });
  return { id: target.id };
}

export function createDmIfMissing(userA, userB) {
  const [low, high] = normalizePair(userA, userB);
  const existing = db.prepare('SELECT * FROM dms WHERE user_low_id = ? AND user_high_id = ?').get(low, high);
  if (existing) return existing;
  const id = createId();
  db.prepare('INSERT INTO dms (id, user_low_id, user_high_id, created_at, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)').run(id, low, high);
  return db.prepare('SELECT * FROM dms WHERE id = ?').get(id);
}

export function getDmBetween(userA, userB) {
  const [low, high] = normalizePair(userA, userB);
  return db.prepare('SELECT * FROM dms WHERE user_low_id = ? AND user_high_id = ?').get(low, high) || createDmIfMissing(userA, userB);
}

export function listDms(userId) {
  const directDms = db.prepare(`
    SELECT d.id, d.user_low_id, d.user_high_id, d.created_at, d.updated_at,
      u.id AS other_id, u.username AS other_username, u.tag AS other_tag, u.avatar_url AS other_avatar, u.status AS other_status, u.bio AS other_bio,
      COALESCE(un.count, 0) AS unread_count,
      m.content AS last_message,
      m.created_at AS last_message_at,
      m.sender_id AS last_sender_id,
      CASE WHEN EXISTS(
        SELECT 1 FROM friends f
        WHERE f.user_id = ? AND f.friend_id = u.id
      ) THEN 1 ELSE 0 END AS is_friend_dm,
      'dm' AS dm_type,
      2 AS member_count
    FROM dms d
    JOIN users u ON u.id = CASE WHEN d.user_low_id = ? THEN d.user_high_id ELSE d.user_low_id END
    LEFT JOIN messages m ON m.id = (
      SELECT id FROM messages WHERE dm_id = d.id ORDER BY created_at DESC, rowid DESC LIMIT 1
    )
    LEFT JOIN unread un ON un.user_id = ? AND un.conversation_type = 'dm' AND un.conversation_id = d.id
    WHERE (d.user_low_id = ? OR d.user_high_id = ?)
      AND NOT EXISTS (
        SELECT 1 FROM dm_hidden h
        WHERE h.user_id = ? AND h.dm_id = d.id
      )
      AND (
        m.id IS NOT NULL
        OR COALESCE(un.count, 0) > 0
        OR EXISTS(
          SELECT 1 FROM friends f
          WHERE f.user_id = ? AND f.friend_id = u.id
        )
      )
  `).all(userId, userId, userId, userId, userId, userId, userId);

  return directDms.sort((a, b) => {
    const aTime = new Date(a.last_message_at || a.updated_at || a.created_at || 0).getTime();
    const bTime = new Date(b.last_message_at || b.updated_at || b.created_at || 0).getTime();
    return bTime - aTime;
  });
}

export function hideDmForUser(userId, dmId) {
  db.prepare('INSERT OR REPLACE INTO dm_hidden (user_id, dm_id, hidden_at) VALUES (?, ?, CURRENT_TIMESTAMP)').run(userId, dmId);
  return true;
}

export function unhideDmForUser(userId, dmId) {
  db.prepare('DELETE FROM dm_hidden WHERE user_id = ? AND dm_id = ?').run(userId, dmId);
  return true;
}

function buildDmRecordForUser(userId, dm, otherUser) {
  if (!dm || !otherUser) return null;
  const otherId = String(otherUser.id || '') === String(userId || '')
    ? (String(dm.user_low_id || '') === String(userId || '') ? dm.user_high_id : dm.user_low_id)
    : otherUser.id;
  return {
    id: dm.id,
    user_low_id: dm.user_low_id,
    user_high_id: dm.user_high_id,
    created_at: dm.created_at,
    updated_at: dm.updated_at,
    other_id: otherId,
    other_username: otherUser.username || '',
    other_tag: otherUser.tag || '',
    other_avatar: otherUser.avatar_url || '',
    other_status: otherUser.status || 'offline',
    other_bio: otherUser.bio || '',
    unread_count: 0,
    is_friend_dm: 1,
    dm_type: 'dm',
    member_count: 2
  };
}


export function getDmConversationByIdentifier(userId, identifier) {
  const raw = String(identifier || '').trim();
  if (!raw) throw new Error('Conversation not found');

  const directDmById = db.prepare(`
    SELECT *
    FROM dms
    WHERE id = ? AND (user_low_id = ? OR user_high_id = ?)
  `).get(raw, userId, userId);
  if (directDmById) {
    const otherId = String(directDmById.user_low_id) === String(userId) ? directDmById.user_high_id : directDmById.user_low_id;
    const otherUser = getUserById(otherId);
    if (!otherUser) throw new Error('Conversation not found');
    return {
      kind: 'dm',
      conversationId: directDmById.id,
      record: buildDmRecordForUser(userId, directDmById, otherUser)
    };
  }

  const otherUser = getUserById(raw);
  if (!otherUser) throw new Error('Conversation not found');
  const dm = getDmBetween(userId, raw);
  return {
    kind: 'dm',
    conversationId: dm.id,
    record: buildDmRecordForUser(userId, dm, otherUser)
  };
}

export function getDmCandidates(userId) {
  return db.prepare(`
    SELECT u.id, u.username, u.tag, u.avatar_url, u.status, u.bio
    FROM friends f
    JOIN users u ON u.id = f.friend_id
    WHERE f.user_id = ?
    ORDER BY u.username COLLATE NOCASE
  `).all(userId);
}
