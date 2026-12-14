import { avatarMarkup } from './avatar.js';
import { formatTime } from '../utils/format.js';
import { renderMessageEmbed } from './messageEmbeds.js';
import { escapeHtml } from '../utils/escape.js';
import { store } from '../store/index.js';
import { dedupeConversationMessages, getMessageTimestamp, sortConversationMessages, mergeConversationMessage } from '../stores/conversationStore.js';

const GROUP_WINDOW_MS = 15 * 60 * 1000;

function messageSnapshot(message = {}) {
  return [
    String(message?.id || ''),
    String(message?.client_message_id || message?.clientMessageId || message?.temp_id || ''),
    String(message?.updated_at || message?.edited_at || message?.deleted_at || message?.created_at || message?.client_created_at || ''),
    String(message?.deleted_at ? 1 : 0),
    String(message?.pending ? 1 : 0),
    String(Array.isArray(message?.embeds) ? message.embeds.length : 0),
    String(message?.content || ''),
    String(message?.content_html || '')
  ].join('::');
}

function hasSameMessagePrefix(current = [], next = []) {
  if (!Array.isArray(current) || !Array.isArray(next)) return false;
  if (current.length > next.length) return false;
  for (let i = 0; i < current.length; i += 1) {
    if (messageSnapshot(current[i]) !== messageSnapshot(next[i])) return false;
  }
  return true;
}

function getChangedMessageIndices(current = [], next = []) {
  if (!Array.isArray(current) || !Array.isArray(next) || current.length !== next.length) return [];
  const diffs = [];
  for (let i = 0; i < current.length; i += 1) {
    if (messageSnapshot(current[i]) !== messageSnapshot(next[i])) diffs.push(i);
  }
  return diffs;
}

function buildListSignature(messages = []) {
  return sortConversationMessages(dedupeConversationMessages(Array.isArray(messages) ? messages : [])).map(msg => `${msg?.id || ''}:${msg?.client_message_id || msg?.clientMessageId || ''}:${msg?.created_at || msg?.client_created_at || ''}:${Array.isArray(msg?.embeds) ? msg.embeds.length : 0}:${msg?.deleted_at ? 1 : 0}`).join('|');
}

export class VirtualMessageList {
  constructor(container, options = {}) {
    this.container = container;
    this.messages = [];
    this.groups = [];
    this.lastSignature = '';
    this.autoFollowBottom = true;
    this.scrollEventsSuppressedUntil = 0;
    this.renderRaf = 0;
    this.onReachTop = typeof options.onReachTop === 'function' ? options.onReachTop : null;
    this.topThreshold = Number.isFinite(Number(options.topThreshold)) ? Number(options.topThreshold) : 96;
    this.wasNearTop = false;
    this.container.style.overscrollBehavior = this.container.style.overscrollBehavior || 'contain';
    this.container.style.scrollBehavior = 'auto';
    this.container.style.setProperty('scroll-behavior', 'auto', 'important');
    this.container.style.overflowAnchor = 'none';

    this.boundScroll = this.boundScroll.bind(this);
    this.container.addEventListener('scroll', this.boundScroll, { passive: true });
    this.autoFollowBottom = this.isNearBottom(96);
  }

  isNearBottom(threshold = 120) {
    const scrollHeight = this.container.scrollHeight || 0;
    const scrollTop = this.container.scrollTop || 0;
    const clientHeight = this.container.clientHeight || 0;
    const distance = Math.abs(scrollHeight - clientHeight - scrollTop);
    return distance <= threshold;
  }

  isNearTop(threshold = 120) {
    return (this.container.scrollTop || 0) <= threshold;
  }

  shouldFollowBottom() {
    return this.autoFollowBottom || this.isNearBottom(80);
  }

  suppressScrollEvents(ms = 160) {
    this.scrollEventsSuppressedUntil = Math.max(this.scrollEventsSuppressedUntil, Date.now() + ms);
  }

  boundScroll() {
    if (Date.now() < this.scrollEventsSuppressedUntil) return;

    const nearBottom = this.isNearBottom(48);
    const nearTop = this.isNearTop(this.topThreshold);
    this.autoFollowBottom = nearBottom;

    if (nearTop && !this.wasNearTop) {
      this.wasNearTop = true;
      this.onReachTop?.();
      return;
    }

    if (!nearTop) {
      this.wasNearTop = false;
    }
  }

  scrollToBottom(smooth = false) {
    this.autoFollowBottom = true;
    this.suppressScrollEvents(smooth ? 400 : 160);

    if (smooth) {
      this.container.style.scrollBehavior = 'smooth';
      this.container.lastElementChild?.scrollIntoView?.({ block: 'end', behavior: 'smooth' });
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          this.container.style.scrollBehavior = 'auto';
        });
      });
      return;
    }

    this.container.scrollTop = Math.max(0, (this.container.scrollHeight || 0) - (this.container.clientHeight || 0));
  }

  buildGroups(messages) {
    const rows = Array.isArray(messages) ? messages : [];
    const groups = [];
    let current = null;

    for (const msg of rows) {
      const timestamp = getMessageTimestamp(msg);
      const senderId = String(msg?.sender_id || '');
      const canJoinCurrent = Boolean(
        current
        && String(current.sender_id || '') === senderId
        && timestamp
        && current.lastTime
        && (timestamp - current.lastTime) < GROUP_WINDOW_MS
      );

      if (!canJoinCurrent) {
        current = {
          sender_id: msg?.sender_id,
          sender_username: msg?.sender_username,
          sender_avatar: msg?.sender_avatar,
          sender_status: msg?.sender_status,
          messages: [msg],
          firstTime: timestamp,
          lastTime: timestamp
        };
        groups.push(current);
      } else {
        current.messages.push(msg);
        current.lastTime = timestamp;
        current.sender_username = current.sender_username || msg?.sender_username;
        current.sender_avatar = current.sender_avatar || msg?.sender_avatar;
        current.sender_status = current.sender_status || msg?.sender_status;
      }
    }

    return groups;
  }

  renderMessageBlock(msg, { isOwn = false, msgIndex = 0 } = {}) {
    const embeds = Array.isArray(msg?.embeds) ? msg.embeds : [];
    const deleted = Boolean(msg?.deleted_at);
    const replyTargetId = String(msg?.reply_to_id || '');
    const replyTarget = replyTargetId ? this.messages.find(row => String(row?.id || '') === replyTargetId) : null;
    return `
        <div class="message-group-message ${msgIndex > 0 ? 'followup' : 'first'} ${deleted ? 'deleted' : ''} ${replyTarget ? 'is-reply' : ''}" data-message-id="${escapeHtml(msg?.id || '')}" data-client-message-id="${escapeHtml(msg?.client_message_id || msg?.clientMessageId || '')}" data-message-index="${escapeHtml(String(msgIndex))}" data-sender-id="${escapeHtml(msg?.sender_id || '')}" data-own="${String(isOwn ? 'true' : 'false')}">
          ${this.renderReplyBlock(msg)}
          <div class="message-content">${msg?.content_html || ''}</div>
          ${embeds.map(embed => renderMessageEmbed(embed)).join('')}
        </div>
      `;
  }

  renderReplyBlock(message) {
    const replyToId = String(message?.reply_to_id || '');
    if (!replyToId) return '';
    const target = this.messages.find(row => String(row?.id || '') === replyToId) || null;
    if (!target) {
      return `
        <div class="message-replied-banner is-missing" data-reply-target-id="${escapeHtml(replyToId)}">
          <span class="message-replied-line"></span>
          <span class="message-replied-text">
            <strong>Respuesta enviada</strong>
            <span>Mensaje original no disponible</span>
          </span>
        </div>`;
    }
    const author = escapeHtml(target.sender_username || 'Usuario');
    const content = String(target.deleted_at ? 'Mensaje eliminado' : (target.content || target.content_html || '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const snippet = escapeHtml(content || 'Mensaje');
    const embeds = Array.isArray(target.embeds) ? target.embeds : [];
    const attachmentHint = embeds.some(embed => String(embed?.type || '') === 'file_attachment')
      ? '<span class="message-reply-attach">Adjunto</span>'
      : '';
    return `
      <button type="button" class="message-reply-preview" data-reply-target-id="${escapeHtml(replyToId)}" aria-label="Ver mensaje al que se responde">
        <span class="message-reply-line"></span>
        <span class="message-reply-copy">
          <span class="message-reply-label">Respondiendo a</span>
          <strong>${author}</strong>
          <span>${snippet}</span>
        </span>
        ${attachmentHint}
      </button>
    `;
  }

  setMessages(messages, options = {}) {
    const normalizedMessages = sortConversationMessages(dedupeConversationMessages(Array.isArray(messages) ? messages : []));
    const nextSignature = normalizedMessages.map(msg => `${msg?.id || ''}:${msg?.client_message_id || msg?.clientMessageId || ''}:${msg?.created_at || msg?.client_created_at || ''}:${Array.isArray(msg?.embeds) ? msg.embeds.length : 0}:${msg?.deleted_at ? 1 : 0}`).join('|');
    const forceRender = Boolean(options.forceRender);
    const stickToBottom = options.stickToBottom !== false && (options.stickToBottom === true || this.shouldFollowBottom());

    if (!forceRender && nextSignature === this.lastSignature && this.groups.length) {
      if (stickToBottom) this.autoFollowBottom = true;
      return;
    }

    const previousMessages = this.messages;
    const previousGroups = this.groups;
    const previousScrollTop = Math.max(0, Number(options.preserveScrollTop ?? this.container.scrollTop ?? 0) || 0);
    const previousScrollHeight = this.container.scrollHeight || 0;
    const hasPrefix = previousMessages.length > 0 && hasSameMessagePrefix(previousMessages, normalizedMessages);
    const appendOnly = hasPrefix && normalizedMessages.length > previousMessages.length;
    const changedIndices = !appendOnly && previousMessages.length === normalizedMessages.length ? getChangedMessageIndices(previousMessages, normalizedMessages) : [];

    this.messages = normalizedMessages;
    this.groups = this.buildGroups(this.messages);
    this.lastSignature = nextSignature;

    if (appendOnly) {
      const appendedMessages = normalizedMessages.slice(previousMessages.length);
      const anchor = this.container.querySelector('.message-list-bottom-anchor');
      const currentUserId = String(window.__MB_USER_ID || '');
      let targetGroupEl = this.container.querySelector('.message-group:last-of-type');
      let targetGroupMeta = previousGroups[previousGroups.length - 1] || null;

      for (const msg of appendedMessages) {
        const timestamp = getMessageTimestamp(msg);
        const canJoinCurrentGroup = Boolean(
          targetGroupEl
          && targetGroupMeta
          && String(targetGroupMeta.sender_id || '') === String(msg?.sender_id || '')
          && timestamp
          && targetGroupMeta.lastTime
          && (timestamp - targetGroupMeta.lastTime) < GROUP_WINDOW_MS
        );

        if (canJoinCurrentGroup) {
          const stack = targetGroupEl.querySelector('.message-group-stack');
          if (stack) {
            const msgIndex = stack.querySelectorAll('.message-group-message').length;
            stack.insertAdjacentHTML('beforeend', this.renderMessageBlock(msg, { isOwn: String(msg?.sender_id || '') === currentUserId, msgIndex }));
            targetGroupEl.dataset.groupSize = String(Number(targetGroupEl.dataset.groupSize || 1) + 1);
            targetGroupMeta = {
              ...targetGroupMeta,
              lastTime: timestamp,
              messages: [...(targetGroupMeta.messages || []), msg]
            };
            continue;
          }
        }

        const newGroup = {
          sender_id: msg?.sender_id,
          sender_username: msg?.sender_username,
          sender_avatar: msg?.sender_avatar,
          sender_status: msg?.sender_status,
          messages: [msg],
          firstTime: timestamp,
          lastTime: timestamp
        };
        const html = this.renderGroup(newGroup, this.groups.length - 1);
        if (anchor) {
          anchor.insertAdjacentHTML('beforebegin', html);
          targetGroupEl = anchor.previousElementSibling;
          targetGroupMeta = newGroup;
        }
      }

      this.autoFollowBottom = stickToBottom;
      this.wasNearTop = this.isNearTop(this.topThreshold);
      this.suppressScrollEvents(220);
      requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(this.container));
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (!this.container) return;
          if (stickToBottom) {
            this.scrollToBottom(false);
            return;
          }
          this.container.scrollTop = previousScrollTop;
          this.suppressScrollEvents(120);
        });
      });
      return;
    }

    if (changedIndices.length === 1) {
      const index = changedIndices[0];
      const oldMsg = previousMessages[index];
      const nextMsg = normalizedMessages[index];
      const clientId = String(oldMsg?.client_message_id || oldMsg?.clientMessageId || nextMsg?.client_message_id || nextMsg?.clientMessageId || '');
      const messageSelector = clientId ? `[data-client-message-id="${escapeHtml(clientId)}"]` : '';
      const messageNode = (messageSelector && this.container.querySelector(messageSelector)) || (oldMsg?.id ? this.container.querySelector(`[data-message-id="${escapeHtml(String(oldMsg.id))}"]`) : null);
      const messageEl = messageNode?.classList?.contains('message-group-message') ? messageNode : messageNode?.closest?.('.message-group-message');
      if (messageEl) {
        const isOwn = String(nextMsg?.sender_id || '') === String(window.__MB_USER_ID || '');
        messageEl.outerHTML = this.renderMessageBlock(nextMsg, { isOwn, msgIndex: Number(messageEl.dataset.messageIndex || 0) });
        this.autoFollowBottom = stickToBottom;
        this.wasNearTop = this.isNearTop(this.topThreshold);
        this.suppressScrollEvents(180);
        requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(this.container));
        if (stickToBottom) this.scrollToBottom(false);
        return;
      }
    }

    this.container.innerHTML = this.renderMarkup();
    this.autoFollowBottom = stickToBottom;
    this.wasNearTop = this.isNearTop(this.topThreshold);
    this.suppressScrollEvents(220);

    requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(this.container));
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!this.container) return;
        if (stickToBottom) {
          this.scrollToBottom(false);
          return;
        }

        const nextScrollHeight = this.container.scrollHeight || 0;
        const delta = nextScrollHeight - previousScrollHeight;
        const nextTop = Math.max(0, Math.min(previousScrollTop + delta, Math.max(0, nextScrollHeight - (this.container.clientHeight || 0))));
        this.container.scrollTop = nextTop;
        this.suppressScrollEvents(120);
      });
    });
  }

  renderMarkup() {
    if (!this.groups.length) {
      const empty = window.__MB_EMPTY_STATE || {};
      const title = empty.title || 'Bienvenido al canal.';
      const subtitle = empty.subtitle || 'Sé el primero en escribir.';
      const avatar = empty.avatarHtml || `<div class="message-empty-avatar">${empty.avatar || '✦'}</div>`;
      return `
        <div class="message-empty-layout">
          <div class="empty-state message-empty-state message-empty-state-bottom">
            <div class="message-empty-hero">
              ${avatar}
              <div class="message-empty-copy">
                <strong>${title}</strong>
                <span>${subtitle}</span>
              </div>
            </div>
          </div>
        </div>`;
    }

    return `
      <div class="message-list-inner">
        ${this.groups.map((group, index) => this.renderGroup(group, index)).join('')}
        <div class="message-list-bottom-anchor" aria-hidden="true" style="height:1px;"></div>
      </div>
    `;
  }

  renderGroup(group, index = 0) {
    const first = group.messages[0];
    const isOwn = String(first?.sender_id || '') === String(window.__MB_USER_ID || '');
    const currentUserId = String(window.__MB_USER_ID || '');
    const mentionIds = Array.isArray(first?.mentions_json) ? first.mentions_json.map(m => String(m.id || m)) : [];
    const prefs = store.getState().ui?.userPrefs || {};
    const mentioned = prefs.notifications?.highlightMentions !== false && Boolean(first?.mention_everyone || mentionIds.includes(currentUserId));
    const avatar = avatarMarkup(
      { avatar_url: first?.sender_avatar, username: first?.sender_username },
      36,
      { showStatusDot: false }
    );
    const title = escapeHtml(first?.sender_username || 'Usuario');
    const time = (first?.client_created_at || first?.created_at) ? formatTime(first.client_created_at || first.created_at) : '';
    const classes = [
      'message-group',
      isOwn ? 'mine' : 'other',
      group.messages.length > 1 ? 'grouped' : 'single',
      mentioned ? 'mentioned' : ''
    ].filter(Boolean).join(' ');

    const messageBlocks = group.messages.map((msg, msgIndex) => this.renderMessageBlock(msg, { isOwn, msgIndex })).join('');

    return `
      <article class="${classes}" data-own="${isOwn ? 'true' : 'false'}" data-message-group-id="${escapeHtml(first?.id || '')}" data-message-id="${escapeHtml(first?.id || '')}" data-client-message-id="${escapeHtml(first?.client_message_id || first?.clientMessageId || '')}" data-sender-id="${escapeHtml(first?.sender_id || '')}" data-user-id="${escapeHtml(first?.sender_id || '')}" data-user-username="${escapeHtml(first?.sender_username || '')}" data-user-avatar="${escapeHtml(first?.sender_avatar || '')}" data-user-status="${escapeHtml(first?.sender_status || '')}" data-user-tag="" data-group-size="${escapeHtml(String(group.messages.length || 1))}">
        <button type="button" class="message-group-avatar message-user-trigger" data-user-id="${escapeHtml(first?.sender_id || '')}" data-user-username="${escapeHtml(first?.sender_username || '')}" data-user-avatar="${escapeHtml(first?.sender_avatar || '')}" data-user-status="${escapeHtml(first?.sender_status || '')}" aria-label="Abrir perfil de ${title}">
          ${avatar}
        </button>
        <div class="message-group-body">
          <div class="message-group-head">
            <button type="button" class="message-user-trigger message-author-trigger" data-user-id="${escapeHtml(first?.sender_id || '')}" data-user-username="${escapeHtml(first?.sender_username || '')}" data-user-avatar="${escapeHtml(first?.sender_avatar || '')}" data-user-status="${escapeHtml(first?.sender_status || '')}" aria-label="Abrir perfil de ${title}">
              <strong>${title}</strong>
            </button>
            <time>${time}</time>
          </div>
          <div class="message-group-stack">
            ${messageBlocks}
          </div>
        </div>
      </article>
    `;
  }


  patchMessage(message = {}) {
    const nextMessage = message || {};
    const clientId = String(nextMessage?.client_message_id || nextMessage?.clientMessageId || '');
    const messageId = String(nextMessage?.id || '');
    const existingNode = clientId
      ? this.container.querySelector(`[data-client-message-id="${escapeHtml(clientId)}"]`)
      : null;
    const fallbackNode = !existingNode && messageId
      ? this.container.querySelector(`[data-message-id="${escapeHtml(messageId)}"]`)
      : null;
    const messageEl = existingNode?.classList?.contains('message-group-message') ? existingNode : existingNode?.closest?.('.message-group-message') || fallbackNode?.closest?.('.message-group-message') || fallbackNode;
    this.messages = mergeConversationMessage(this.messages, nextMessage);
    this.groups = this.buildGroups(this.messages);
    this.lastSignature = buildListSignature(this.messages);
    if (!messageEl) {
      this.setMessages(this.messages, { forceRender: true, stickToBottom: this.shouldFollowBottom() });
      return true;
    }
    const groupEl = messageEl.closest?.('.message-group');
    const msgIndex = Number(messageEl.dataset.messageIndex || 0);
    const isOwn = String(nextMessage?.sender_id || '') === String(window.__MB_USER_ID || '');
    messageEl.outerHTML = this.renderMessageBlock(nextMessage, { isOwn, msgIndex });
    this.suppressScrollEvents(140);
    requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(this.container));
    if (this.shouldFollowBottom()) this.scrollToBottom(false);
    return Boolean(groupEl);
  }

  removeMessage(identifier = {}) {
    const id = String(identifier?.id || identifier?.messageId || '');
    const clientId = String(identifier?.clientMessageId || identifier?.client_message_id || identifier?.tempId || '');
    const selector = clientId
      ? `[data-client-message-id="${escapeHtml(clientId)}"]`
      : (id ? `[data-message-id="${escapeHtml(id)}"]` : '');
    const messageEl = selector ? this.container.querySelector(selector)?.closest?.('.message-group-message') || this.container.querySelector(selector) : null;
    this.messages = this.messages.filter(message => {
      const rowId = String(message?.id || '');
      const rowClientId = String(message?.client_message_id || message?.clientMessageId || '');
      if (id && rowId === id) return false;
      if (clientId && rowClientId === clientId) return false;
      return true;
    });
    this.groups = this.buildGroups(this.messages);
    this.lastSignature = buildListSignature(this.messages);
    if (!messageEl) {
      this.setMessages(this.messages, { forceRender: true, stickToBottom: this.shouldFollowBottom() });
      return true;
    }
    const groupEl = messageEl.closest?.('.message-group');
    messageEl.remove();
    if (groupEl && !groupEl.querySelector('.message-group-message')) {
      groupEl.remove();
    }
    this.suppressScrollEvents(140);
    requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(this.container));
    if (this.shouldFollowBottom()) this.scrollToBottom(false);
    return true;
  }

  destroy() {
    this.container.removeEventListener('scroll', this.boundScroll);
    if (this.renderRaf) cancelAnimationFrame(this.renderRaf);
  }
}
