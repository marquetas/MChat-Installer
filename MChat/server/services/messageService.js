import { db, createId, nowIso } from '../db.js';
import { escapeHtml, parseJson } from '../utils/sanitize.js';
import { getDmBetween, getDmConversationByIdentifier, unhideDmForUser } from './friendService.js';
import { canAccessChannel, canUserMentionEveryone, canMutateMessage, getChannel } from './permissionService.js';
import { buildLinkPreviewEmbed } from './linkPreview.js';

const MAX_MESSAGE_LENGTH = 4000;

function renderMarkdown(input, mentionMap = new Map()) {
  const text = String(input || '');
  let html = escapeHtml(text);

  html = html.replace(/&lt;@([A-Za-z0-9_-]+)&gt;/g, (_, id) => {
    const label = mentionMap.get(String(id)) || String(id);
    return `<span class="mention mention-user" data-user-id="${escapeHtml(String(id))}">@${escapeHtml(label)}</span>`;
  });

  html = html.replace(/(^|\s)@everyone\b/g, (_, lead) => `${lead}<span class="mention mention-everyone">@everyone</span>`);
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  html = html.replace(/(^|\s)(https?:\/\/[^\s<]+)/g, (_, a, url) => `${a}<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(url)}</a>`);
  html = html.replace(/\n/g, '<br>');
  return html;
}

function getMessageContext(messageId) {
  return db.prepare(`
    SELECT m.*, c.server_id AS channel_server_id, c.type AS channel_type
    FROM messages m
    LEFT JOIN channels c ON c.id = m.channel_id
    WHERE m.id = ?
  `).get(messageId) || null;
}

function clampLimit(value, fallback = 60, max = 200) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.max(1, Math.floor(n)));
}

function ensureReplyTargetMatchesConversation(replyToId, { channelId = null, dmId = null } = {}) {
  if (!replyToId) return;
  const row = getMessageContext(replyToId);
  if (!row) throw new Error('Mensaje de respuesta no encontrado');
  if (channelId && String(row.channel_id || '') !== String(channelId || '')) {
    throw new Error('No puedes responder a un mensaje de otro canal');
  }
  if (dmId && String(row.dm_id || '') !== String(dmId || '')) {
    throw new Error('No puedes responder a un mensaje de otra conversación');
  }
}


function resolveMentionRows(ids = []) {
  const unique = [...new Set(ids.map(id => String(id || '').trim()).filter(Boolean))];
  if (!unique.length) return [];
  const placeholders = unique.map(() => '?').join(',');
  return db.prepare(`SELECT id, username, tag FROM users WHERE id IN (${placeholders})`).all(...unique);
}

function buildMentionMetadata(content) {
  const raw = String(content || '');
  const ids = [...new Set((raw.match(/<@([A-Za-z0-9_-]+)>/g) || []).map(token => token.replace(/^<@|>$/g, '')))];
  const mentionRows = resolveMentionRows(ids);
  const mentions = mentionRows.map(row => ({
    id: row.id,
    username: row.username,
    tag: row.tag,
    label: row.tag ? `${row.username}#${row.tag}` : row.username
  }));
  const mentionMap = new Map(mentions.map(m => [String(m.id), m.label]));
  const mentionEveryone = /(^|\s)@everyone\b/i.test(raw);
  const content_html = renderMarkdown(raw, mentionMap);
  return { mentions_json: JSON.stringify(mentions), mention_everyone: mentionEveryone ? 1 : 0, content_html };
}

const ALLOWED_EMBED_TYPES = new Set(['image', 'file_attachment', 'link_preview', 'server_invite']);

function sanitizeClientEmbeds(embeds = []) {
  return (Array.isArray(embeds) ? embeds : [])
    .filter(embed => embed && ALLOWED_EMBED_TYPES.has(String(embed.type || '')))
    .slice(0, 10)
    .map(embed => ({ ...embed }));
}

async function enrichEmbeds(content, embeds = []) {
  const next = sanitizeClientEmbeds(embeds);
  if (!next.some(embed => String(embed?.type || '') === 'link_preview')) {
    const preview = await buildLinkPreviewEmbed(content);
    if (preview) next.push(preview);
  }
  return next.slice(0, 10);
}

function normalizeMessage(row) {
  return {
    id: row.id,
    channel_id: row.channel_id,
    dm_id: row.dm_id,
    sender_id: row.sender_id,
    sender_username: row.sender_username,
    sender_avatar: row.sender_avatar,
    sender_status: row.sender_status,
    content: row.content,
    content_html: row.content_html || renderMarkdown(row.content),
    embeds: parseJson(row.embeds_json, []),
    mentions_json: parseJson(row.mentions_json, []),
    mention_everyone: Boolean(row.mention_everyone),
    reply_to_id: row.reply_to_id,
    created_at: row.created_at,
    edited_at: row.edited_at,
    deleted_at: row.deleted_at
  };
}

function attachClientMessageId(message, clientMessageId = null) {
  if (!message) return message;
  if (!clientMessageId) return message;
  return { ...message, client_message_id: String(clientMessageId), clientMessageId: String(clientMessageId) };
}

function upsertUnread(userId, type, conversationId, messageId) {
  const now = nowIso();
  db.prepare(`
    INSERT INTO unread (user_id, conversation_type, conversation_id, last_message_id, count, updated_at)
    VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(user_id, conversation_type, conversation_id) DO UPDATE SET
      last_message_id = excluded.last_message_id,
      count = count + 1,
      updated_at = excluded.updated_at
  `).run(userId, type, conversationId, messageId, now);
}

function markUnread(senderId, type, conversationId, targetUserIds, messageId) {
  for (const userId of targetUserIds) {
    if (userId === senderId) continue;
    upsertUnread(userId, type, conversationId, messageId);
  }
}

export function listChannelMessages(channelId, { before = null, limit = 60, userId = null } = {}) {
  if (userId && !canAccessChannel(userId, channelId)) {
    throw new Error('Forbidden');
  }
  const sql = before ? `
    SELECT m.*, u.username AS sender_username, u.avatar_url AS sender_avatar, u.status AS sender_status
    FROM messages m
    JOIN users u ON u.id = m.sender_id
    WHERE m.channel_id = ? AND m.created_at < ?
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT ?
  ` : `
    SELECT m.*, u.username AS sender_username, u.avatar_url AS sender_avatar, u.status AS sender_status
    FROM messages m
    JOIN users u ON u.id = m.sender_id
    WHERE m.channel_id = ?
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT ?
  `;
  const rows = before ? db.prepare(sql).all(channelId, before, clampLimit(limit)) : db.prepare(sql).all(channelId, clampLimit(limit));
  return rows.reverse().map(normalizeMessage);
}

export function listDmMessages(dmId, { before = null, limit = 60 } = {}) {
  const sql = before ? `
    SELECT m.*, u.username AS sender_username, u.avatar_url AS sender_avatar, u.status AS sender_status
    FROM messages m
    JOIN users u ON u.id = m.sender_id
    WHERE m.dm_id = ? AND m.created_at < ?
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT ?
  ` : `
    SELECT m.*, u.username AS sender_username, u.avatar_url AS sender_avatar, u.status AS sender_status
    FROM messages m
    JOIN users u ON u.id = m.sender_id
    WHERE m.dm_id = ?
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT ?
  `;
  const rows = before ? db.prepare(sql).all(dmId, before, clampLimit(limit)) : db.prepare(sql).all(dmId, clampLimit(limit));
  return rows.reverse().map(normalizeMessage);
}

export function getMessageById(messageId) {
  const row = db.prepare(`
    SELECT m.*, u.username AS sender_username, u.avatar_url AS sender_avatar, u.status AS sender_status
    FROM messages m
    JOIN users u ON u.id = m.sender_id
    WHERE m.id = ?
  `).get(messageId);
  return row ? normalizeMessage(row) : null;
}

export function updateMessage({ userId, messageId, content }) {
  const row = getMessageContext(messageId);
  if (!row) throw new Error('Message not found');
  if (!canMutateMessage(userId, row)) throw new Error('No tienes permiso para editar este mensaje');
  if (row.deleted_at) throw new Error('No se puede editar un mensaje eliminado');
  const cleanContent = String(content || '').trim();
  if (cleanContent.length > MAX_MESSAGE_LENGTH) throw new Error('El mensaje es demasiado largo');
  if (!cleanContent) throw new Error('El mensaje no puede estar vacío');
  const meta = buildMentionMetadata(cleanContent);
  db.prepare(`
    UPDATE messages
    SET content = ?, content_html = ?, mentions_json = ?, mention_everyone = ?, edited_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(cleanContent, meta.content_html, meta.mentions_json, meta.mention_everyone, messageId);
  return getMessageById(messageId);
}

export function deleteMessage({ userId, messageId }) {
  const row = getMessageContext(messageId);
  if (!row) throw new Error('Message not found');
  if (!canMutateMessage(userId, row)) throw new Error('No tienes permiso para eliminar este mensaje');
  db.prepare(`
    UPDATE messages
    SET content = '',
        content_html = '<em>Mensaje eliminado</em>',
        embeds_json = '[]',
        mentions_json = '[]',
        mention_everyone = 0,
        deleted_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(messageId);
  return getMessageById(messageId);
}

export async function sendChannelMessage({ senderId, channelId, content, replyToId = null, embeds = [], clientMessageId = null }) {
  const channel = getChannel(channelId);
  if (!channel) throw new Error('Channel not found');
  if (!canAccessChannel(senderId, channelId)) throw new Error('No tienes acceso a este canal');
  const serverMembers = db.prepare('SELECT user_id FROM server_members WHERE server_id = ?').all(channel.server_id).map(r => r.user_id);
  const cleanContent = String(content || '').trim();
  if (cleanContent.length > MAX_MESSAGE_LENGTH) throw new Error('El mensaje es demasiado largo');
  ensureReplyTargetMatchesConversation(replyToId, { channelId });
  const normalizedEmbeds = await enrichEmbeds(cleanContent, embeds);
  const meta = buildMentionMetadata(cleanContent);
  if (meta.mention_everyone && !canUserMentionEveryone(channel.server_id, senderId)) {
    throw new Error('No tienes permiso para usar @everyone');
  }
  if (!cleanContent && normalizedEmbeds.length === 0) {
    throw new Error('El mensaje no puede estar vacío');
  }
  const messageId = createId();

  const createdAt = nowIso();
  db.prepare(`
    INSERT INTO messages (id, channel_id, dm_id, sender_id, content, content_html, embeds_json, mentions_json, mention_everyone, reply_to_id, created_at, updated_at)
    VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(messageId, channelId, senderId, cleanContent, meta.content_html, JSON.stringify(normalizedEmbeds || []), meta.mentions_json, meta.mention_everyone, replyToId, createdAt, createdAt);

  markUnread(senderId, 'channel', channelId, serverMembers, messageId);
  return attachClientMessageId(getMessageById(messageId), clientMessageId);
}

export async function sendDmMessage({ senderId, otherUserId = null, conversationId = null, content, replyToId = null, embeds = [], clientMessageId = null }) {
  const convo = conversationId
    ? getDmConversationByIdentifier(senderId, conversationId)
    : (otherUserId ? getDmConversationByIdentifier(senderId, otherUserId) : null);
  if (!convo) throw new Error('Conversation not found');

  const targetConversationId = convo.conversationId;
  const messageId = createId();
  const cleanContent = String(content || '').trim();
  if (cleanContent.length > MAX_MESSAGE_LENGTH) throw new Error('El mensaje es demasiado largo');
  ensureReplyTargetMatchesConversation(replyToId, { dmId: targetConversationId });
  const normalizedEmbeds = await enrichEmbeds(cleanContent, embeds);
  const meta = buildMentionMetadata(cleanContent);
  if (!cleanContent && normalizedEmbeds.length === 0) {
    throw new Error('El mensaje no puede estar vacío');
  }

  const createdAt = nowIso();
  db.prepare(`
    INSERT INTO messages (id, channel_id, dm_id, sender_id, content, content_html, embeds_json, mentions_json, mention_everyone, reply_to_id, created_at, updated_at)
    VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
  `).run(messageId, targetConversationId, senderId, cleanContent, meta.content_html, JSON.stringify(normalizedEmbeds || []), JSON.stringify(meta.mentions || []), replyToId, createdAt, createdAt);

  const directOtherId = String(convo.record?.other_id || otherUserId || '').trim();
  if (directOtherId) {
    markUnread(senderId, 'dm', targetConversationId, [directOtherId], messageId);
    unhideDmForUser(senderId, targetConversationId);
    unhideDmForUser(directOtherId, targetConversationId);
  }

  return attachClientMessageId(getMessageById(messageId), clientMessageId);
}

export function markConversationRead(userId, conversationType, conversationId) {
  const now = nowIso();
  db.prepare(`
    INSERT INTO unread (user_id, conversation_type, conversation_id, last_message_id, count, updated_at, read_at)
    VALUES (?, ?, ?, NULL, 0, ?, ?)
    ON CONFLICT(user_id, conversation_type, conversation_id) DO UPDATE SET
      count = 0,
      read_at = excluded.read_at,
      updated_at = excluded.updated_at
  `).run(userId, conversationType, conversationId, now, now);
  return true;
}

export function getUnread(userId) {
  return db.prepare('SELECT user_id, conversation_type, conversation_id, last_message_id, count, updated_at, read_at FROM unread WHERE user_id = ? AND count > 0').all(userId);
}

export function getUnreadCount(userId, conversationType, conversationId) {
  const row = db.prepare('SELECT count FROM unread WHERE user_id = ? AND conversation_type = ? AND conversation_id = ?').get(userId, conversationType, conversationId);
  return row ? row.count : 0;
}

export function buildInviteEmbed(invite) {
  return [{
    type: 'server_invite',
    title: 'Invitación a servidor',
    server_id: invite.server_id,
    code: invite.code,
    server_name: invite.server_name,
    server_description: invite.server_description,
    member_count: invite.member_count
  }];
}
