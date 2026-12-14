import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { DB_PATH } from './config.js';
import { escapeHtml } from './utils/sanitize.js';

const schemaPath = path.resolve('db/schema.sql');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(schemaPath, 'utf8'));

export function nowIso() {
  return new Date().toISOString();
}

export function createId() {
  return uuidv4();
}

function randomTag() {
  return String(Math.floor(Math.random() * 10000)).padStart(4, '0');
}


function ensureVoiceSessionColumns() {
  const cols = db.prepare('PRAGMA table_info(voice_sessions)').all();
  const colNames = new Set(cols.map(col => col.name));
  if (!colNames.has('camera_enabled')) db.exec('ALTER TABLE voice_sessions ADD COLUMN camera_enabled INTEGER NOT NULL DEFAULT 0');
  if (!colNames.has('dm_id')) db.exec('ALTER TABLE voice_sessions ADD COLUMN dm_id TEXT');
  if (!colNames.has('conversation_type')) db.exec("ALTER TABLE voice_sessions ADD COLUMN conversation_type TEXT NOT NULL DEFAULT 'channel' CHECK (conversation_type IN ('channel', 'dm'))");
}

function rebuildMessagesTableWithoutDmForeignKey() {
  const fks = db.prepare('PRAGMA foreign_key_list(messages)').all();
  const needsRebuild = fks.some(fk => fk.from === 'dm_id' && fk.table === 'dms');
  if (!needsRebuild) return;
  const rows = db.prepare('SELECT * FROM messages').all();
  db.pragma('foreign_keys = OFF');
  db.exec('DROP TABLE IF EXISTS messages__new');
  db.exec(`
    CREATE TABLE messages__new (
      id TEXT PRIMARY KEY,
      channel_id TEXT,
      dm_id TEXT,
      sender_id TEXT NOT NULL,
      message_type TEXT NOT NULL DEFAULT 'user' CHECK (message_type IN ('user', 'system')),
      system_event TEXT,
      meta_json TEXT NOT NULL DEFAULT '{}',
      content TEXT NOT NULL DEFAULT '',
      content_html TEXT NOT NULL DEFAULT '',
      embeds_json TEXT NOT NULL DEFAULT '[]',
      mentions_json TEXT NOT NULL DEFAULT '[]',
      mention_everyone INTEGER NOT NULL DEFAULT 0,
      reply_to_id TEXT,
      edited_at TEXT,
      deleted_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE,
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (reply_to_id) REFERENCES messages(id) ON DELETE SET NULL,
      CHECK ((channel_id IS NOT NULL AND dm_id IS NULL) OR (channel_id IS NULL AND dm_id IS NOT NULL))
    )
  `);
  const cols = ['id','channel_id','dm_id','sender_id','message_type','system_event','meta_json','content','content_html','embeds_json','mentions_json','mention_everyone','reply_to_id','edited_at','deleted_at','created_at','updated_at'];
  const insert = db.prepare(`INSERT INTO messages__new (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
  for (const row of rows) insert.run(cols.map(col => row[col]));
  db.exec('DROP TABLE messages');
  db.exec('ALTER TABLE messages__new RENAME TO messages');
  db.exec('CREATE INDEX IF NOT EXISTS idx_messages_channel_created ON messages(channel_id, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_messages_dm_created ON messages(dm_id, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_messages_sender_created ON messages(sender_id, created_at)');
  db.pragma('foreign_keys = ON');
}

function rebuildVoiceSessionsTableWithoutDmForeignKey() {
  const fks = db.prepare('PRAGMA foreign_key_list(voice_sessions)').all();
  const needsRebuild = fks.some(fk => fk.from === 'dm_id');
  if (!needsRebuild) return;
  const rows = db.prepare('SELECT * FROM voice_sessions').all();
  db.pragma('foreign_keys = OFF');
  db.exec('DROP TABLE IF EXISTS voice_sessions__new');
  db.exec(`
    CREATE TABLE voice_sessions__new (
      id TEXT PRIMARY KEY,
      server_id TEXT,
      channel_id TEXT,
      dm_id TEXT,
      conversation_type TEXT NOT NULL DEFAULT 'channel' CHECK (conversation_type IN ('channel', 'dm')),
      user_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'left', 'closed')),
      muted INTEGER NOT NULL DEFAULT 0 CHECK (muted IN (0,1)),
      deafened INTEGER NOT NULL DEFAULT 0 CHECK (deafened IN (0,1)),
      screen_sharing INTEGER NOT NULL DEFAULT 0 CHECK (screen_sharing IN (0,1)),
      camera_enabled INTEGER NOT NULL DEFAULT 0 CHECK (camera_enabled IN (0,1)),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE,
      FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  const cols = ['id','server_id','channel_id','dm_id','conversation_type','user_id','status','muted','deafened','screen_sharing','camera_enabled','created_at','updated_at'];
  const insert = db.prepare(`INSERT INTO voice_sessions__new (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
  for (const row of rows) insert.run(cols.map(col => row[col]));
  db.exec('DROP TABLE voice_sessions');
  db.exec('ALTER TABLE voice_sessions__new RENAME TO voice_sessions');
  db.exec('CREATE INDEX IF NOT EXISTS idx_voice_sessions_channel ON voice_sessions(channel_id, status)');
  db.pragma('foreign_keys = ON');
}

function cleanupLegacyDmGroupTables() {
  db.pragma('foreign_keys = OFF');
  db.exec('DROP TABLE IF EXISTS dm_group_hidden');
  db.exec('DROP TABLE IF EXISTS dm_group_members');
  db.exec('DROP TABLE IF EXISTS dm_groups');
  db.pragma('foreign_keys = ON');
}

function ensureMessageSystemColumns() {
  const cols = db.prepare('PRAGMA table_info(messages)').all();
  const colNames = new Set(cols.map(col => col.name));
  if (!colNames.has('message_type')) db.exec("ALTER TABLE messages ADD COLUMN message_type TEXT NOT NULL DEFAULT 'user' CHECK (message_type IN ('user', 'system'))");
  if (!colNames.has('system_event')) db.exec('ALTER TABLE messages ADD COLUMN system_event TEXT');
  if (!colNames.has('meta_json')) db.exec("ALTER TABLE messages ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'");
}

function ensureUserUsernameIsNotUnique() {
  const schema = String(db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'users'").get()?.sql || '');
  const hasUsernameUnique = /username[^,\n]*UNIQUE/i.test(schema) || /UNIQUE\s*\(\s*username\s*\)/i.test(schema);
  if (!hasUsernameUnique) return;

  const rows = db.prepare('SELECT * FROM users').all();
  db.pragma('foreign_keys = OFF');
  db.exec('DROP TABLE IF EXISTS users__new');
  db.exec(`
    CREATE TABLE users__new (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL COLLATE NOCASE,
      tag TEXT UNIQUE,
      email TEXT UNIQUE COLLATE NOCASE,
      password_hash TEXT,
      avatar_url TEXT,
      status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'away', 'busy', 'offline')),
      bio TEXT NOT NULL DEFAULT '',
      is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const cols = ['id','username','tag','email','password_hash','avatar_url','status','bio','is_system','created_at','updated_at'];
  const insert = db.prepare(`INSERT INTO users__new (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
  for (const row of rows) {
    insert.run(cols.map(col => row[col]));
  }
  db.exec('DROP TABLE users');
  db.exec('ALTER TABLE users__new RENAME TO users');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_username ON users(username COLLATE NOCASE)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_email ON users(email COLLATE NOCASE)');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_tag ON users(tag)');
  db.pragma('foreign_keys = ON');
}

function ensureUserTags() {
  const cols = db.prepare(`PRAGMA table_info(users)`).all();
  const hasTag = cols.some(col => col.name === 'tag');
  if (!hasTag) {
    db.exec('ALTER TABLE users ADD COLUMN tag TEXT');
  }
  const rows = db.prepare('SELECT id, tag FROM users').all();
  const existingTags = new Set(rows.map(r => String(r.tag || '').trim()).filter(Boolean));
  const updateTag = db.prepare('UPDATE users SET tag = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
  for (const row of rows) {
    let tag = String(row.tag || '').trim();
    if (!tag || !/^\d{4}$/.test(tag) || [...rows].filter(r => String(r.tag || '').trim() === tag).length > 1) {
      let next = randomTag();
      while (existingTags.has(next)) next = randomTag();
      existingTags.add(next);
      tag = next;
      updateTag.run(tag, row.id);
    }
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_tag ON users(tag)');
}

export function seed() {
  const count = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (count > 0) return;

  const systemId = '00000000-0000-0000-0000-000000000001';
  db.prepare(`
    INSERT INTO users (id, username, tag, email, password_hash, avatar_url, status, bio, is_system, created_at, updated_at)
    VALUES (?, 'System', '0000', NULL, NULL, NULL, 'online', 'Mensajes automáticos de la plataforma.', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(systemId);

  const serverId = createId();
  db.prepare(`
    INSERT INTO servers (id, owner_id, name, description, icon_url, is_public, created_at, updated_at)
    VALUES (?, ?, ?, ?, NULL, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(serverId, systemId, 'Marblock Dev', 'Servidor inicial de bienvenida');

  const roleId = createId();
  db.prepare(`
    INSERT INTO roles (id, server_id, name, permissions_json, position, created_at, updated_at)
    VALUES (?, ?, 'Admin', ?, 100, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(roleId, serverId, JSON.stringify({ '*': true }));

  const generalId = createId();
  db.prepare(`
    INSERT INTO channels (id, server_id, name, type, position, created_at, updated_at)
    VALUES (?, ?, 'general', 'text', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(generalId, serverId);

  db.prepare(`
    INSERT INTO channels (id, server_id, name, type, position, created_at, updated_at)
    VALUES (?, ?, 'voice', 'voice', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(createId(), serverId);

  db.prepare(`
    INSERT INTO server_members (server_id, user_id, role_id, nickname, joined_at)
    VALUES (?, ?, ?, 'System', CURRENT_TIMESTAMP)
  `).run(serverId, systemId, roleId);

  db.prepare(`
    INSERT INTO invites (id, server_id, code, created_by, max_uses, uses, expires_at, created_at, updated_at)
    VALUES (?, ?, 'WELCOME', ?, 0, 0, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(createId(), serverId, systemId);

  db.prepare(`
    INSERT INTO messages (id, channel_id, dm_id, sender_id, content, content_html, embeds_json, created_at, updated_at)
    VALUES (?, ?, NULL, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(createId(), generalId, systemId,
    'Bienvenido a MarblockChat. Esta es una base real preparada para evolucionar.',
    escapeHtml('Bienvenido a MarblockChat. Esta es una base real preparada para evolucionar.'),
    JSON.stringify([{
      type: 'server_invite',
      title: 'Invitación a servidor',
      server_id: serverId,
      code: 'WELCOME',
      server_name: 'Marblock Dev',
      server_description: 'Servidor inicial de bienvenida',
      member_count: 1
    }])
  );
}

ensureUserUsernameIsNotUnique();
ensureUserTags();
ensureVoiceSessionColumns();
rebuildVoiceSessionsTableWithoutDmForeignKey();
cleanupLegacyDmGroupTables();
rebuildMessagesTableWithoutDmForeignKey();
ensureMessageSystemColumns();
seed();

export { db };
