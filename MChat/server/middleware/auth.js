import { db } from '../db.js';
import { parseCookies } from '../utils/cookies.js';
import { SESSION_COOKIE_NAME } from '../config.js';

export function getSessionFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  return cookies[SESSION_COOKIE_NAME] || null;
}

export function authMiddleware(req, res, next) {
  const token = getSessionFromRequest(req);
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  const session = db.prepare(`
    SELECT s.*, u.id AS user_id, u.username, u.tag, u.email, u.avatar_url, u.status, u.bio, u.is_system
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.revoked_at IS NULL AND datetime(s.expires_at) > datetime('now')
  `).get(token);
  if (!session) return res.status(401).json({ error: 'Unauthorized' });
  req.session = session;
  req.user = {
    id: session.user_id,
    username: session.username,
    tag: session.tag,
    email: session.email,
    avatar_url: session.avatar_url,
    status: session.status,
    bio: session.bio,
    is_system: session.is_system
  };
  next();
}

export function optionalAuth(req, _res, next) {
  const token = getSessionFromRequest(req);
  if (!token) return next();
  const session = db.prepare(`
    SELECT s.*, u.id AS user_id, u.username, u.tag, u.email, u.avatar_url, u.status, u.bio, u.is_system
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.revoked_at IS NULL AND datetime(s.expires_at) > datetime('now')
  `).get(token);
  if (session) {
    req.session = session;
    req.user = {
      id: session.user_id,
      username: session.username,
      tag: session.tag,
      email: session.email,
      avatar_url: session.avatar_url,
      status: session.status,
      bio: session.bio,
      is_system: session.is_system
    };
  }
  next();
}
