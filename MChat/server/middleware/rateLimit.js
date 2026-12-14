import { SESSION_COOKIE_NAME } from '../config.js';
import { getUserByToken } from '../services/authService.js';
import { parseCookies } from '../utils/cookies.js';

const buckets = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets.entries()) {
    if (bucket.resetAt < now) buckets.delete(key);
  }
}, 5 * 60_000).unref?.();

export function rateLimit({ limit = 120, windowMs = 60_000 } = {}) {
  return (req, res, next) => {
    const cookies = parseCookies(req.headers.cookie || '');
    const sessionToken = cookies[SESSION_COOKIE_NAME] || null;
    const authedUser = req.user || (sessionToken ? getUserByToken(sessionToken) : null);
    const key = authedUser?.id ? `user:${authedUser.id}` : `ip:${req.ip || 'unknown'}`;
    const now = Date.now();
    const bucket = buckets.get(key) || { count: 0, resetAt: now + windowMs };
    if (now > bucket.resetAt) {
      bucket.count = 0;
      bucket.resetAt = now + windowMs;
    }
    bucket.count += 1;
    buckets.set(key, bucket);
    const remaining = Math.max(0, limit - bucket.count);
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));
    if (bucket.count > limit) {
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ error: 'Rate limit exceeded', retryAfter });
    }
    next();
  };
}
