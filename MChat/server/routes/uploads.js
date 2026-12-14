import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';
import { authMiddleware } from '../middleware/auth.js';
import { UPLOAD_DIR, MAX_UPLOAD_MB } from '../config.js';
import { db } from '../db.js';

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const DANGEROUS_EXTENSIONS = new Set(['.html', '.htm', '.svg', '.xml', '.xhtml', '.mht', '.mhtml', '.js', '.mjs', '.cjs']);
const DANGEROUS_MIME_PREFIXES = ['text/html', 'application/xhtml+xml', 'image/svg+xml', 'application/javascript', 'text/javascript'];

function isSafeUpload(file) {
  const mimetype = String(file.mimetype || '').toLowerCase();
  const ext = path.extname(String(file.originalname || '')).toLowerCase();
  if (DANGEROUS_EXTENSIONS.has(ext)) return false;
  if (DANGEROUS_MIME_PREFIXES.some(prefix => mimetype.startsWith(prefix))) return false;
  return true;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(String(file.originalname || '')).toLowerCase();
    const safeExt = ext && !DANGEROUS_EXTENSIONS.has(ext) ? ext : '';
    cb(null, `${Date.now()}_${uuidv4()}${safeExt}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, isSafeUpload(file))
});

const avatarUpload = multer({
  storage,
  limits: { fileSize: 12 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const mimetype = String(file.mimetype || '').toLowerCase();
    const allowed = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
    cb(null, allowed.has(mimetype));
  }
});

function buildUploadedFilePayload(file) {
  const url = `/uploads/${path.basename(file.path)}`;
  const embed = {
    type: 'file_attachment',
    file_url: url,
    file_name: file.originalname || path.basename(file.path),
    file_size: file.size || 0,
    mime_type: file.mimetype || 'application/octet-stream'
  };

  return {
    file: {
      url,
      name: embed.file_name,
      size: embed.file_size,
      mime_type: embed.mime_type
    },
    embed
  };
}

export function uploadsRoutes(app) {
  app.post('/api/uploads/message', authMiddleware, upload.single('file'), (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
      res.json(buildUploadedFilePayload(req.file));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/me/avatar', authMiddleware, avatarUpload.single('avatar'), (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
      const avatarUrl = `/uploads/${path.basename(req.file.path)}`;
      db.prepare('UPDATE users SET avatar_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(avatarUrl, req.user.id);
      res.json({ avatarUrl });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}
