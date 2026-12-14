import { store } from '../store/index.js';

function toMillis(value) {
  if (!value) return 0;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

export function getMessageClientId(message) {
  return String(message?.client_message_id || message?.clientMessageId || message?.temp_id || '');
}

export function getMessageIdentity(message) {
  return getMessageClientId(message) || String(message?.id || '');
}

export function getMessageTimestamp(message) {
  return toMillis(message?.client_created_at || message?.created_at || message?.pending_at || message?.edited_at || 0);
}

export function getMessageDayKey(message) {
  const ts = getMessageTimestamp(message);
  if (!ts) return '';
  const d = new Date(ts);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function normalizeMessage(message = {}) {
  const next = { ...message };
  const clientId = getMessageClientId(next);
  if (clientId && !next.client_message_id) next.client_message_id = clientId;
  if (clientId && !next.clientMessageId) next.clientMessageId = clientId;
  if (!next.client_created_at && next.pending) {
    next.client_created_at = next.created_at || new Date().toISOString();
  }
  return next;
}

export function sortConversationMessages(messages = []) {
  return [...messages]
    .map((message, index) => ({ message: normalizeMessage(message), index }))
    .sort((a, b) => {
      const at = getMessageTimestamp(a.message);
      const bt = getMessageTimestamp(b.message);
      if (at !== bt) return at - bt;
      const aCreated = String(a.message?.created_at || a.message?.client_created_at || '');
      const bCreated = String(b.message?.created_at || b.message?.client_created_at || '');
      if (aCreated !== bCreated) return aCreated.localeCompare(bCreated);
      return a.index - b.index;
    })
    .map(row => row.message);
}

export function dedupeConversationMessages(messages = []) {
  const seen = new Set();
  const next = [];
  for (const message of messages || []) {
    const normalized = normalizeMessage(message);
    const keys = [String(normalized.id || ''), getMessageClientId(normalized)].filter(Boolean);
    const duplicate = keys.some(key => seen.has(key));
    if (duplicate) continue;
    for (const key of keys) seen.add(key);
    next.push(normalized);
  }
  return next;
}

export function mergeConversationMessage(messages = [], incoming = {}) {
  const nextIncoming = normalizeMessage(incoming);
  const current = Array.isArray(messages) ? messages.map(normalizeMessage) : [];
  const incomingClientId = getMessageClientId(nextIncoming);
  const incomingId = String(nextIncoming.id || '');
  let replacedIndex = -1;

  for (let i = 0; i < current.length; i += 1) {
    const row = current[i];
    const rowClientId = getMessageClientId(row);
    if (incomingId && String(row.id || '') === incomingId) {
      replacedIndex = i;
      break;
    }
    if (incomingClientId && rowClientId && rowClientId === incomingClientId) {
      replacedIndex = i;
      break;
    }
  }

  if (replacedIndex >= 0) {
    const previous = current[replacedIndex];
    if (!nextIncoming.client_created_at && previous?.client_created_at) {
      nextIncoming.client_created_at = previous.client_created_at;
    }
    if (!nextIncoming.pending && previous?.pending) {
      nextIncoming.pending = false;
    }
    current[replacedIndex] = { ...previous, ...nextIncoming };
  } else {
    current.push(nextIncoming);
  }

  return sortConversationMessages(dedupeConversationMessages(current));
}

export function mergeConversationMessages(existing = [], incoming = []) {
  let next = Array.isArray(existing) ? existing.map(normalizeMessage) : [];
  for (const row of Array.isArray(incoming) ? incoming : []) {
    next = mergeConversationMessage(next, row);
  }
  return next;
}

export function removeConversationMessage(messages = [], identifier = {}) {
  const id = String(identifier?.id || identifier?.messageId || '');
  const clientId = String(identifier?.client_message_id || identifier?.clientMessageId || identifier?.tempId || '');
  return (messages || []).filter(message => {
    const row = normalizeMessage(message);
    if (id && String(row.id || '') === id) return false;
    if (clientId && getMessageClientId(row) === clientId) return false;
    return true;
  });
}

export function createOptimisticMessage({
  sender,
  conversationType,
  conversationId,
  content,
  contentHtml,
  embeds = [],
  replyToId = null,
  clientMessageId = null
}) {
  const now = new Date().toISOString();
  const id = clientMessageId || `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return normalizeMessage({
    id,
    client_message_id: id,
    client_created_at: now,
    created_at: now,
    updated_at: now,
    pending: true,
    channel_id: conversationType === 'channel' ? conversationId : null,
    dm_id: conversationType === 'dm' ? conversationId : null,
    sender_id: sender?.id || null,
    sender_username: sender?.username || 'Usuario',
    sender_avatar: sender?.avatar_url || '',
    sender_status: sender?.status || 'online',
    content: content || '',
    content_html: contentHtml || '',
    embeds: Array.isArray(embeds) ? embeds : [],
    reply_to_id: replyToId || null
  });
}

export function normalizeConversationKind(kind) {
  if (kind === 'channel' || kind === 'channelMessages') return 'channelMessages';
  if (kind === 'dm' || kind === 'dmMessages') return 'dmMessages';
  return String(kind || '');
}

function messageSnapshot(message = {}) {
  const normalized = normalizeMessage(message);
  return [
    String(normalized.id || ''),
    getMessageClientId(normalized),
    String(normalized.updated_at || normalized.edited_at || normalized.deleted_at || normalized.created_at || normalized.client_created_at || ''),
    String(normalized.deleted_at ? 1 : 0),
    String(normalized.pending ? 1 : 0),
    String(Array.isArray(normalized.embeds) ? normalized.embeds.length : 0),
    String(normalized.content || ''),
    String(normalized.content_html || '')
  ].join('::');
}

function sameConversationSnapshot(current = [], next = []) {
  if (current === next) return true;
  if (!Array.isArray(current) || !Array.isArray(next)) return false;
  if (current.length !== next.length) return false;
  for (let i = 0; i < current.length; i += 1) {
    if (messageSnapshot(current[i]) !== messageSnapshot(next[i])) return false;
  }
  return true;
}

function getBranch(state, kind) {
  const normalizedKind = normalizeConversationKind(kind);
  const conversations = state.conversations || {};
  const branch = conversations[normalizedKind] || {};
  return { normalizedKind, branch };
}

function buildLegacyCache(state, normalizedKind, branch) {
  const cache = { ...(state.cache || {}) };
  cache[normalizedKind] = branch;
  return cache;
}

function applyConversationBranch(kind, key, messages, { replace = false, remove = false } = {}) {
  const state = store.getState();
  const { normalizedKind, branch } = getBranch(state, kind);
  if (!normalizedKind || !key) return [];

  const normalizedKey = String(key);
  const currentMessages = Array.isArray(branch[normalizedKey]) ? branch[normalizedKey] : [];
  let nextMessages = currentMessages;

  if (remove) {
    nextMessages = removeConversationMessage(currentMessages, messages);
  } else if (replace) {
    nextMessages = sortConversationMessages(dedupeConversationMessages(Array.isArray(messages) ? messages : []));
  } else {
    nextMessages = mergeConversationMessages(currentMessages, Array.isArray(messages) ? messages : [messages]);
  }

  if (sameConversationSnapshot(currentMessages, nextMessages)) {
    return currentMessages;
  }

  const nextBranch = { ...branch, [normalizedKey]: nextMessages };
  const nextConversations = { ...(state.conversations || {}), [normalizedKind]: nextBranch };

  store.setState({
    conversations: nextConversations,
    cache: buildLegacyCache(state, normalizedKind, nextBranch)
  });

  return nextMessages;
}

export const conversationStore = {
  getState: () => store.getState(),
  getConversation(kind, key) {
    const state = store.getState();
    const { normalizedKind, branch } = getBranch(state, kind);
    if (!normalizedKind || !key) return [];
    return Array.isArray(branch[String(key)]) ? branch[String(key)] : [];
  },
  replaceConversation(kind, key, messages) {
    return applyConversationBranch(kind, key, messages, { replace: true });
  },
  setConversationMessages(kind, key, messages) {
    return applyConversationBranch(kind, key, messages, { replace: true });
  },
  upsertConversationMessage(kind, key, message) {
    return applyConversationBranch(kind, key, message, { replace: false });
  },
  upsertConversationMessages(kind, key, messages) {
    return applyConversationBranch(kind, key, messages, { replace: false });
  },
  removeConversationMessage(kind, key, identifier) {
    return applyConversationBranch(kind, key, identifier, { remove: true });
  },
  clearConversation(kind, key) {
    return applyConversationBranch(kind, key, [], { replace: true });
  }
};
