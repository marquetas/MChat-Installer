import { normalizeErrorPayload, serverLogger } from '../utils/logger.js';

function clampText(value, maxLength) {
  return String(value ?? '').slice(0, maxLength);
}

export function logsRoutes(app) {
  app.post('/api/logs/client-error', (req, res) => {
    try {
      const payload = req.body || {};
      const error = normalizeErrorPayload(payload.error || payload.message || payload);
      const meta = {
        kind: 'client-error',
        userId: clampText(payload.userId, 80) || null,
        url: clampText(payload.url, 500),
        route: clampText(payload.route, 200),
        context: clampText(payload.context, 200),
        userAgent: clampText(payload.userAgent || req.headers['user-agent'] || '', 500),
        extra: payload.extra && typeof payload.extra === 'object' ? JSON.stringify(payload.extra).slice(0, 2000) : ''
      };
      serverLogger.error(`${error.name}: ${error.message}`, meta);
      if (error.stack) {
        serverLogger.info(error.stack, { kind: 'client-error-stack', userId: meta.userId || null });
      }
      res.json({ ok: true });
    } catch (err) {
      serverLogger.error(err, { kind: 'client-error-handler-failed' });
      res.status(400).json({ error: 'Invalid log payload' });
    }
  });
}
