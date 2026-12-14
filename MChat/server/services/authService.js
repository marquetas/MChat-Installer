import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { db, createId } from '../db.js';
import { SESSION_DAYS, APP_PUBLIC_URL, EMAIL_FROM, RESEND_API_KEY } from '../config.js';
import { upsertPresence } from './presenceService.js';
import { sanitizePublicUrl } from '../utils/sanitize.js';
import { serverLogger } from '../utils/logger.js';

function expiryDate(days = SESSION_DAYS) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

function randomTag() {
  return String(Math.floor(Math.random() * 10000)).padStart(4, '0');
}

function ensureUniqueTag() {
  let tag = randomTag();
  while (db.prepare('SELECT id FROM users WHERE tag = ?').get(tag)) {
    tag = randomTag();
  }
  return tag;
}

function hashResetToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function buildPasswordResetUrl(token) {
  const safeBase = sanitizePublicUrl(APP_PUBLIC_URL) || 'https://marblock.es.eu.org';
  const base = new URL('/reset-password', safeBase);
  base.searchParams.set('token', token);
  return base.toString();
}

export async function sendPasswordResetEmail({ to, username, resetUrl }) {
  if (!RESEND_API_KEY) {
    const err = new Error('Password reset email provider is not configured');
    serverLogger.warn('password reset email provider missing', { to, resetUrl, emailFrom: EMAIL_FROM });
    if ((process.env.NODE_ENV || '').toLowerCase() === 'production') throw err;
    serverLogger.warn('password reset email fallback', { to, resetUrl });
    return { id: 'dev-fallback', to, resetUrl };
  }
  const body = {
    from: EMAIL_FROM,
    to,
    subject: 'Recupera tu contraseña en MarblockChat',
    html: `
      <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0b1116;color:#eef4fa;padding:32px">
        <div style="max-width:560px;margin:0 auto;background:#111826;border:1px solid rgba(255,255,255,.08);border-radius:18px;padding:28px">
          <h1 style="margin:0 0 12px;font-size:24px">Recupera tu contraseña</h1>
          <p style="margin:0 0 16px;color:#b7c2d1;line-height:1.6">Hola${username ? `, ${username}` : ''}. Hemos recibido una solicitud para restablecer tu contraseña en MarblockChat.</p>
          <p style="margin:0 0 22px;color:#b7c2d1;line-height:1.6">Este enlace caduca en 15 minutos y solo puede usarse una vez.</p>
          <p style="margin:0 0 24px"><a href="${resetUrl}" style="display:inline-block;background:#16c964;color:#07110a;text-decoration:none;padding:12px 18px;border-radius:999px;font-weight:700">Restablecer contraseña</a></p>
          <p style="margin:0;color:#8090a3;font-size:12px;line-height:1.5">Si no pediste este cambio, puedes ignorar este correo.</p>
        </div>
      </div>`,
    text: `Hola${username ? `, ${username}` : ''}.

Hemos recibido una solicitud para restablecer tu contraseña en MarblockChat.

Abre este enlace en los próximos 15 minutos:
${resetUrl}

Si no pediste este cambio, ignora este correo.`,
  };
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data?.error?.message || data?.message || `Email send failed: ${res.status}`;
    serverLogger.error(new Error(message), { provider: 'resend', to, status: res.status, response: data });
    throw new Error(message);
  }
  serverLogger.info('password reset email provider response', { provider: 'resend', to, id: data?.id || null });
  return data;
}

function nowPlusMinutes(mins) {
  const d = new Date();
  d.setMinutes(d.getMinutes() + mins);
  return d.toISOString();
}

export function createPasswordResetRequest({ email, ip, userAgent }) {
  const cleanEmail = String(email || '').trim();
  if (!cleanEmail) throw new Error('Email is required');
  const user = db.prepare('SELECT id, username, email FROM users WHERE email = ? COLLATE NOCASE').get(cleanEmail);
  if (!user) return null;
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashResetToken(rawToken);
  const id = createId();
  const expiresAt = nowPlusMinutes(15);
  db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ? AND used_at IS NULL').run(user.id);
  db.prepare(`
    INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, used_at, request_ip, user_agent, created_at, updated_at)
    VALUES (?, ?, ?, ?, NULL, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(id, user.id, tokenHash, expiresAt, ip || null, userAgent || null);
  return { user, token: rawToken, expiresAt, resetUrl: buildPasswordResetUrl(rawToken) };
}

export function consumePasswordResetToken(token, newPassword) {
  const password = String(newPassword || '');
  if (password.length < 6) throw new Error('Password too short');
  const tokenHash = hashResetToken(token);
  const row = db.prepare(`
    SELECT prt.id, prt.user_id, prt.expires_at, prt.used_at, u.email
    FROM password_reset_tokens prt
    JOIN users u ON u.id = prt.user_id
    WHERE prt.token_hash = ?
    LIMIT 1
  `).get(tokenHash);
  if (!row || row.used_at) throw new Error('Invalid or expired reset token');
  if (new Date(row.expires_at).getTime() <= Date.now()) throw new Error('Invalid or expired reset token');
  const hash = bcrypt.hashSync(password, 10);
  const tx = db.transaction(() => {
    db.prepare('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(hash, row.user_id);
    db.prepare('UPDATE password_reset_tokens SET used_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(row.id);
    db.prepare('UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND revoked_at IS NULL').run(row.user_id);
  });
  tx();
  return { ok: true, userId: row.user_id };
}

export function getUserById(userId) {
  return db.prepare('SELECT id, username, tag, email, avatar_url, status, bio, is_system, created_at, updated_at FROM users WHERE id = ?').get(userId) || null;
}

function usernameFromEmail(email, providedUsername = '') {
  const explicit = String(providedUsername || '').trim();
  if (explicit.length >= 3 && explicit.length <= 24) return explicit;
  const localPart = String(email || '').trim().split('@')[0] || '';
  const sanitized = localPart
    .replace(/[^a-zA-Z0-9_\-.]/g, '')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 24);
  if (sanitized.length >= 3) return sanitized;
  return `user${String(Math.floor(Math.random() * 9000) + 1000)}`;
}

export function createUser({ username, email, password }) {
  if (!password || String(password).length < 6) throw new Error('Password too short');

  const cleanEmail = String(email || '').trim();
  if (!cleanEmail) throw new Error('Email is required');
  const cleanUsername = usernameFromEmail(cleanEmail, username);
  const create = db.transaction(() => {
    const existingEmail = db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE').get(cleanEmail);
    if (existingEmail) throw new Error('Email already in use');

    const id = createId();
    const tag = ensureUniqueTag();
    const hash = bcrypt.hashSync(String(password), 10);
    db.prepare(`
      INSERT INTO users (id, username, tag, email, password_hash, avatar_url, status, bio, is_system, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, NULL, 'online', '', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    `).run(id, cleanUsername, tag, cleanEmail, hash);
    return getUserById(id);
  });

  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      return create();
    } catch (error) {
      const message = String(error?.message || '');
      if (isUniqueTagConflict(error)) continue;
      if (message.includes('users.email')) throw new Error('Email already in use');
      throw error;
    }
  }

  throw new Error('No se pudo generar un tag único');
}

export function loginUser({ email, username, password }) {
  const cleanEmail = String(email || username || '').trim();
  if (!cleanEmail) throw new Error('Email is required');
  const user = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(cleanEmail);
  if (!user || !user.password_hash || !bcrypt.compareSync(String(password || ''), user.password_hash)) {
    throw new Error('Correo o contraseña incorrectos');
  }
  return user;
}

export function createSession(userId, meta = {}) {
  const id = createId();
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = expiryDate();
  db.prepare(`
    INSERT INTO sessions (id, user_id, token, created_at, expires_at, revoked_at, ip_address, user_agent)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?, NULL, ?, ?)
  `).run(id, userId, token, expiresAt, meta.ip || null, meta.userAgent || null);
  return { id, token, expiresAt };
}

export function revokeSession(token) {
  db.prepare('UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP WHERE token = ?').run(token);
}

export function updateProfile(userId, patch) {
  const current = getUserById(userId);
  if (!current) throw new Error('User not found');
  const username = patch.username !== undefined ? String(patch.username).trim() : current.username;
  const status = patch.status !== undefined ? String(patch.status) : current.status;
  const bio = patch.bio !== undefined ? String(patch.bio).trim().slice(0, 160) : current.bio;
  const avatarUrl = patch.avatar_url === ''
    ? null
    : patch.avatar_url === null || patch.avatar_url === undefined
      ? current.avatar_url
      : sanitizePublicUrl(patch.avatar_url);

  if (username.length < 3 || username.length > 24) throw new Error('Invalid username');
  if (!['online', 'away', 'busy', 'offline'].includes(status)) throw new Error('Invalid status');
  db.prepare('UPDATE users SET username = ?, status = ?, bio = ?, avatar_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(username, status, bio, avatarUrl, userId);
  upsertPresence(userId, { status });
  return getUserById(userId);
}

export function getUserByToken(token) {
  const row = db.prepare(`
    SELECT u.id, u.username, u.tag, u.email, u.avatar_url, u.status, u.bio, u.is_system
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.revoked_at IS NULL AND datetime(s.expires_at) > datetime('now')
  `).get(token);
  return row || null;
}
