import fs from 'node:fs';
import path from 'node:path';
import { LOG_DIR, SERVER_LOG_FILE } from '../config.js';

function safeString(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatMeta(meta = {}) {
  const entries = Object.entries(meta)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => {
      if (value === null) return `${key}=null`;
      if (typeof value === 'object') return `${key}=${safeString(value)}`;
      return `${key}=${safeString(value)}`;
    });
  return entries.length ? ` ${entries.join(' ')}` : '';
}

function formatError(error) {
  if (!error) return 'Unknown error';
  if (error instanceof Error) {
    return `${error.name}: ${error.message}${error.stack ? `\n${error.stack}` : ''}`;
  }
  return safeString(error);
}

export function createFileLogger(logPath = path.resolve(SERVER_LOG_FILE)) {
  const dir = path.dirname(logPath);
  fs.mkdirSync(dir, { recursive: true });

  const write = (level, message, meta = {}) => {
    const timestamp = new Date().toISOString();
    const line = `[${timestamp}] [${String(level).toUpperCase()}] ${safeString(message)}${formatMeta(meta)}\n`;
    try {
      fs.appendFileSync(logPath, line, 'utf8');
    } catch {
      // best effort only
    }
    return line;
  };

  return {
    log(level, message, meta = {}) {
      return write(level, message, meta);
    },
    info(message, meta = {}) {
      return write('info', message, meta);
    },
    warn(message, meta = {}) {
      return write('warn', message, meta);
    },
    error(error, meta = {}) {
      const entry = typeof error === 'string' ? error : formatError(error);
      return write('error', entry, meta);
    },
    path: logPath
  };
}

export function normalizeErrorPayload(error) {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack || ''
    };
  }
  if (typeof error === 'string') {
    return {
      name: 'Error',
      message: error,
      stack: ''
    };
  }
  return {
    name: 'Error',
    message: safeString(error),
    stack: ''
  };
}

export const serverLogger = createFileLogger();
