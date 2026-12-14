import { authMiddleware } from '../middleware/auth.js';
import { bus } from '../eventBus.js';
import { createPasswordResetRequest, consumePasswordResetToken, createSession, createUser, getUserById, loginUser, revokeSession, sendPasswordResetEmail, updateProfile } from '../services/authService.js';
import { serializeCookie } from '../utils/cookies.js';
import { SESSION_COOKIE_NAME, SESSION_DAYS } from '../config.js';
import { serverLogger } from '../utils/logger.js';

export function authRoutes(app) {
  app.post('/api/auth/register', (req, res) => {
    try {
      const user = createUser(req.body);
      const session = createSession(user.id, { ip: req.ip, userAgent: req.headers['user-agent'] });
      res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE_NAME, session.token, { maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000 }));
      res.json({ user });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const user = loginUser(req.body);
      const session = createSession(user.id, { ip: req.ip, userAgent: req.headers['user-agent'] });
      res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE_NAME, session.token, { maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000 }));
      res.json({ user: getUserById(user.id) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/auth/password-reset/request', async (req, res) => {
    const email = String(req.body?.email || '').trim();
    serverLogger.info('password reset request received', {
      emailDomain: email.includes('@') ? email.split('@').pop() : null,
      hasEmail: Boolean(email),
      ip: req.ip
    });
    try {
      const result = createPasswordResetRequest({
        email,
        ip: req.ip,
        userAgent: req.headers['user-agent']
      });
      if (result) {
        serverLogger.info('password reset email send attempt', {
          to: result.user.email,
          resetUrl: result.resetUrl
        });
        await sendPasswordResetEmail({
          to: result.user.email,
          username: result.user.username,
          resetUrl: result.resetUrl
        });
        serverLogger.info('password reset email sent', {
          to: result.user.email,
          provider: 'resend'
        });
      } else {
        serverLogger.info('password reset request ignored: user not found', {
          emailDomain: email.includes('@') ? email.split('@').pop() : null
        });
      }
      res.json({ ok: true });
    } catch (err) {
      serverLogger.error(err, {
        route: 'POST /api/auth/password-reset/request',
        emailDomain: email.includes('@') ? email.split('@').pop() : null
      });
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/auth/password-reset/confirm', (req, res) => {
    try {
      const result = consumePasswordResetToken(req.body?.token, req.body?.password);
      res.json({ ok: true, userId: result.userId });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/auth/logout', authMiddleware, (req, res) => {
    try {
      revokeSession(req.session.token);
      res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE_NAME, '', { maxAge: 0 }));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/auth/me', authMiddleware, (req, res) => {
    res.json({ user: req.user });
  });

  app.put('/api/me/profile', authMiddleware, (req, res) => {
    try {
      const user = updateProfile(req.user.id, req.body || {});
      bus.emit('presence:update', { userId: req.user.id, presence: { status: user.status, typing_in: null, in_call: 0, sharing_screen: 0 } });
      res.json({ user });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}
