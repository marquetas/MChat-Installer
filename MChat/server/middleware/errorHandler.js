import { serverLogger } from '../utils/logger.js';

function getRequestMeta(req) {
  return {
    method: req?.method || '',
    url: req?.originalUrl || req?.url || '',
    ip: req?.ip || '',
    userId: req?.user?.id || req?.session?.userId || null
  };
}

export function errorHandler(err, req, res, _next) {
  serverLogger.error(err, { kind: 'request-error', ...getRequestMeta(req) });
  res.status(500).json({ error: 'Internal server error' });
}
