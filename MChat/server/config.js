import fs from 'node:fs';
import path from 'node:path';

const envPath = path.resolve('.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const idx = trimmed.indexOf('=');
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export const PORT = Number(process.env.PORT || 3000);
export const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);
export const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_NAME || 'mb_session';
export const DB_PATH = path.resolve(process.env.DB_PATH || './db/marblockchat.sqlite');
export const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || './uploads');
export const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || 1024);
export const TURN_STUN = process.env.TURN_STUN || 'stun:stun.l.google.com:19302';
export const TURN_URL = process.env.TURN_URL || '';
export const TURN_USERNAME = process.env.TURN_USERNAME || '';
export const TURN_CREDENTIAL = process.env.TURN_CREDENTIAL || '';
export const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-secret-change-me';
export const APP_PUBLIC_URL = process.env.APP_PUBLIC_URL || 'https://marblock.es.eu.org';
export const EMAIL_FROM = process.env.EMAIL_FROM || 'MarblockChat <no-reply@marblock.es.eu.org>';
export const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
export const LOG_DIR = path.resolve(process.env.LOG_DIR || './logs');
export const SERVER_LOG_FILE = path.resolve(process.env.SERVER_LOG_FILE || path.join(LOG_DIR, 'mchat-server.log'));
