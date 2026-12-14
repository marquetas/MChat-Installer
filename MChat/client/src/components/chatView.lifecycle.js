import { store } from '../store/index.js';
import { api } from '../services/api.js';
import { pushToast } from '../ui/toast.js';
import { normalizeDmRecord, upsertDmRecord } from '../utils/dm.js';
import { renderHomeDashboard } from './homeDashboard.js';
import { renderFriendRequests } from './friendRequests.js';
import { avatarMarkup } from './avatar.js';
import { renderComposer, attachComposerHandlers, serializeComposerContent, setComposerReplyTarget, clearComposerReplyTarget } from './composer.js';
import { VirtualMessageList } from './messageList.js';
import { renderMarkdown } from '../utils/markdown.js';
import { conversationStore, createOptimisticMessage, sortConversationMessages, dedupeConversationMessages } from '../stores/conversationStore.js';
import { chatViewState } from './chatViewState.js';
import { getConversationDescriptor, getConversationSignature, isConversationRoute } from './chatViewSession.js';
import { renderChatView } from './chatView.render.js';
import { renderVoiceRoom, bindVoiceRoomActions } from './chatView.voice.js';
const HISTORY_PAGE_SIZE = 50;
const MAX_CONVERSATION_HISTORY_CACHE = 48;
const conversationHistoryState = new Map();
const pendingConversationLoads = new Map();

function destroyChatSurface({ clearReplyTarget = false } = {}) {
  chatViewState.currentList?.destroy();
  chatViewState.currentList = null;
  window.__currentMessageList = null;
  chatViewState.detachComposer?.();
  chatViewState.detachComposer = null;
  chatViewState.detachChatStoreWatcher?.();
  chatViewState.detachChatStoreWatcher = null;
  chatViewState.chatRefreshQueued = false;
  chatViewState.chatRefreshOptions = {};
  if (chatViewState.typingTimer) {
    clearTimeout(chatViewState.typingTimer);
    chatViewState.typingTimer = null;
  }
  window.__MB_EMPTY_STATE = null;

  const voiceRoot = document.getElementById('voice-room');
  if (voiceRoot?.__mbVoiceDispose) {
    try {
      voiceRoot.__mbVoiceDispose();
    } catch {}
    voiceRoot.__mbVoiceDispose = null;
  }
  if (clearReplyTarget) {
    clearComposerReplyTarget();
  }
}

function isCurrentMountToken(token) {
  return token === chatViewState.currentMountToken;
}

function syncConversationSignature() {
  chatViewState.lastConversationSignature = getConversationSignature(store.getState());
}

function getConversationHistoryKey(route = {}) {
  const descriptor = getConversationDescriptor(route);
  if (descriptor.kind === 'channelMessages' && descriptor.conversationId) return `channel:${descriptor.conversationId}`;
  if (descriptor.kind === 'dmMessages' && descriptor.conversationId) return `dm:${descriptor.conversationId}`;
  return null;
}
function trimConversationHistoryCache() {
  while (conversationHistoryState.size > MAX_CONVERSATION_HISTORY_CACHE) {
    const oldestKey = conversationHistoryState.keys().next().value;
    if (!oldestKey) break;
    conversationHistoryState.delete(oldestKey);
  }
}

function getConversationHistoryState(route = {}) {
  const key = getConversationHistoryKey(route);
  if (!key) return null;
  if (!conversationHistoryState.has(key)) {
    conversationHistoryState.set(key, { loading: false, hasMore: true });
    trimConversationHistoryCache();
  }
  return conversationHistoryState.get(key);
}
function resetConversationHistoryState(route = {}) {
  const key = getConversationHistoryKey(route);
  if (!key) return;
  const current = conversationHistoryState.get(key) || { loading: false, hasMore: true };
  current.loading = false;
  current.hasMore = true;
  conversationHistoryState.set(key, current);
  trimConversationHistoryCache();
}

function updateDmMetaCache(dmUserId, dm) {
  if (!dmUserId || !dm) return;
  const currentState = store.getState();
  store.setState({
    cache: {
      ...(currentState.cache || {}),
      dmMeta: {
        ...(currentState.cache?.dmMeta || {}),
        [String(dmUserId)]: dm
      }
    }
  });
}

function getConversationLoadKey(route = {}) {
  const descriptor = getConversationDescriptor(route);
  if (!descriptor.kind || !descriptor.conversationId) return null;
  return `${descriptor.kind}:${descriptor.conversationId}`;
}
async function loadInitialConversation(route = {}, mountToken = 0) {
  const descriptor = getConversationDescriptor(route);
  if (!descriptor.kind || !descriptor.conversationId) {
    return { messages: [], dm: null, loaded: false };
  }

  const existingMessages = conversationStore.getConversation(descriptor.kind, descriptor.conversationId) || [];
  if (existingMessages.length) {
    return { messages: existingMessages, dm: null, loaded: true };
  }

  const key = `${descriptor.kind}:${descriptor.conversationId}`;
  if (!pendingConversationLoads.has(key)) {
    const loader = (async () => {
      const payload = descriptor.kind === 'channelMessages'
        ? await api.getChannelMessages(descriptor.conversationId)
        : await api.getDmMessages(descriptor.conversationId);
      return {
        messages: Array.isArray(payload?.messages) ? payload.messages : [],
        dm: payload?.dm || null
      };
    })().finally(() => {
      pendingConversationLoads.delete(key);
    });
    pendingConversationLoads.set(key, loader);
  }

  const result = await pendingConversationLoads.get(key);
  if (!isCurrentMountToken(mountToken)) {
    return { messages: [], dm: null, loaded: true };
  }
  return { ...result, loaded: true };
}

function getOldestLoadedMessage(route = {}) {
  const state = store.getState();
  if (route.view === 'server' && route.channelId) {
    return conversationStore.getConversation('channelMessages', route.channelId)?.[0] || null;
  }
  if (route.view === 'dm' && route.dmUserId) {
    return conversationStore.getConversation('dmMessages', route.dmUserId)?.[0] || null;
  }
  return null;
}
async function loadOlderMessagesForActiveConversation() {
  const state = store.getState();
  const route = state.route || {};
  const historyState = getConversationHistoryState(route);
  const list = getActiveMessageList();
  const key = getConversationHistoryKey(route);
  if (!historyState || !key || historyState.loading || historyState.hasMore === false) return;

  const kind = route.view === 'server' ? 'channelMessages' : route.view === 'dm' ? 'dmMessages' : null;
  const conversationId = route.view === 'server' ? route.channelId : route.view === 'dm' ? route.dmUserId : null;
  if (!kind || !conversationId) return;

  const oldestMessage = getOldestLoadedMessage(route);
  const before = oldestMessage?.created_at || oldestMessage?.client_created_at || null;
  if (!before) {
    historyState.hasMore = false;
    return;
  }

  historyState.loading = true;
  try {
    const data = route.view === 'server'
      ? await api.getChannelMessages(conversationId, before, HISTORY_PAGE_SIZE)
      : await api.getDmMessages(conversationId, before, HISTORY_PAGE_SIZE);

    const incomingMessages = Array.isArray(data?.messages) ? data.messages : [];
    if (!incomingMessages.length) {
      historyState.hasMore = false;
      return;
    }

    const currentMessages = conversationStore.getConversation(kind, conversationId) || [];
    const nextMessages = [...incomingMessages, ...currentMessages];
    conversationStore.replaceConversation(kind, conversationId, nextMessages);

    if (route.view === 'dm' && data?.dm) {
      updateDmMetaCache(route.dmUserId, data.dm);
    }

    if (incomingMessages.length < HISTORY_PAGE_SIZE) {
      historyState.hasMore = false;
    }

  } catch (err) {
    historyState.hasMore = true;
    console.error('[chatView] Failed to load older messages', err);
  } finally {
    historyState.loading = false;
  }
}
function getConversationCache(_state, kind, key) {
  return conversationStore.getConversation(kind, key);
}
function setConversationCache(kind, key, messages) {
  return conversationStore.replaceConversation(kind, key, messages);
}
function upsertConversationMessage(kind, key, message) {
  return conversationStore.upsertConversationMessage(kind, key, message);
}
function removeConversationMessageFromCache(kind, key, identifier) {
  return conversationStore.removeConversationMessage(kind, key, identifier);
}
function clearUnreadForConversation(type, conversationId) {
  const current = store.getState().unread || [];
  const next = current.filter(item => !(item.conversation_type === type && String(item.conversation_id || '') === String(conversationId || '')));
  const patch = {};
  if (type === 'dm') {
    patch.dms = (store.getState().dms || []).map(dm => String(dm.id || '') === String(conversationId || '') ? { ...dm, unread_count: 0 } : dm);
  }
  if (next.length !== current.length) {
    patch.unread = next;
  }
  if (Object.keys(patch).length) {
    store.setState(patch);
  }
}
function getActiveMessageList() {
  return window.__currentMessageList || chatViewState.currentList || null;
}

function setChatLoadingVisible(visible) {
  const loader = document.getElementById('chat-loading-state');
  if (!loader) return;
  loader.hidden = !visible;
  loader.style.display = visible ? '' : 'none';
}
function queueChatRefresh(force = false, options = {}) {
  if (!chatViewState.currentList) return;
  chatViewState.chatRefreshOptions = { ...chatViewState.chatRefreshOptions, ...options };
  if (force) {
    refreshChatFromStore(chatViewState.chatRefreshOptions);
    chatViewState.chatRefreshOptions = {};
    return;
  }
  if (chatViewState.chatRefreshQueued) return;
  chatViewState.chatRefreshQueued = true;
  requestAnimationFrame(() => {
    chatViewState.chatRefreshQueued = false;
    const nextOptions = chatViewState.chatRefreshOptions;
    chatViewState.chatRefreshOptions = {};
    refreshChatFromStore(nextOptions);
  });
}

export function scheduleChatRefresh(options = {}) {
  queueChatRefresh(false, options);
}
function installChatStoreWatcher() {
  chatViewState.detachChatStoreWatcher?.();
  chatViewState.lastConversationSignature = getConversationSignature(store.getState());
  chatViewState.detachChatStoreWatcher = store.on('state:change', ({ state }) => {
    const route = state?.route || {};
    if (chatViewState.isMountingConversation) return;
    if (!isConversationRoute(route)) return;
    const nextSignature = getConversationSignature(state);
    if (chatViewState.suppressNextConversationRefresh) {
      chatViewState.suppressNextConversationRefresh = false;
      chatViewState.lastConversationSignature = nextSignature;
      return;
    }
    if (nextSignature === chatViewState.lastConversationSignature) return;
    chatViewState.lastConversationSignature = nextSignature;
    queueChatRefresh();
  });
}
function getMentionCandidatesForRoute(route) {
  const state = store.getState();
  if (route.view === 'server' && route.serverId) {
    const server = state.servers.find(s => String(s.id || '') === String(route.serverId || ''));
    return (server?.members || [])
      .filter(member => String(member.id || '') !== String(state.user?.id || ''))
      .map(member => ({
        id: member.id,
        username: member.username,
        tag: member.tag,
        avatar_url: member.avatar_url,
        bio: member.bio,
        status: member.status
      }));
  }
  if (route.view === 'dm' && route.dmUserId) {
    const dm = state.dms.find(row => String(row.other_id || '') === String(route.dmUserId || ''));
    return dm ? [{
      id: dm.other_id,
      username: dm.other_username,
      tag: dm.other_tag,
      avatar_url: dm.other_avatar,
      bio: dm.other_bio,
      status: dm.other_status
    }] : [];
  }
  return [];
}
function canUseEveryoneMention(route) {
  if (route.view !== 'server' || !route.serverId) return false;
  const state = store.getState();
  const server = state.servers.find(s => String(s.id || '') === String(route.serverId || ''));
  if (!server) return false;
  const currentUserId = String(state.user?.id || '');
  const member = (server.members || []).find(m => String(m.id || '') === currentUserId);
  const role = String(member?.role_name || '').toLowerCase();
  return String(server.owner_id || '') === currentUserId || role === 'admin' || role === 'ayudante';
}
export async function mountChatPanel({ socket, voiceManager }) {
  let chat = document.getElementById('chat');
  if (!chat) {
    window.__MB_RENDER_CHROME?.();
    chat = document.getElementById('chat');
  }
  if (!chat) return;
  chat.innerHTML = renderChatView();
  const route = store.getState().route;
  const state = store.getState();
  const mountToken = ++chatViewState.currentMountToken;
  chatViewState.isMountingConversation = true;
  chatViewState.currentRouteKey = getConversationDescriptor(route).routeKey;
  const server = route.view === 'server' ? state.servers.find(s => String(s.id || '') === String(route.serverId || '')) : null;
  const channel = route.view === 'server' ? server?.channels?.find(c => String(c.id || '') === String(route.channelId || '')) : null;
  const dm = route.view === 'dm' ? state.dms.find(d => String(d.other_id || '') === String(route.dmUserId || '')) : null;
  const activeDmConversationId = route.view === 'dm'
    ? (route.dmId || state.cache?.dmMeta?.[route.dmUserId]?.id || dm?.id || null)
    : null;

  resetConversationHistoryState(route);

  if (route.view === 'home') {
    destroyChatSurface({ clearReplyTarget: true });
    const homeRoot = document.getElementById('home-dashboard');
    if (homeRoot) homeRoot.innerHTML = renderHomeDashboard();
    chatViewState.isMountingConversation = false;
    return;
  }

  if (route.view === 'friends') {
    destroyChatSurface({ clearReplyTarget: true });
    const friendsRoot = document.getElementById('friends-dashboard');
    if (friendsRoot) friendsRoot.innerHTML = renderFriendRequests();

    // El formulario y las acciones de solicitudes las gestiona el listener global de submit/click.

    const bindAction = (selector, handler) => {
      for (const node of friendsRoot?.querySelectorAll(selector) || []) {
        node.onclick = handler;
      }
    };

    bindAction('[data-action="set-friends-tab"]', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      const tab = ev.currentTarget?.dataset?.tab || 'incoming';
      store.setState({ ui: { ...store.getState().ui, activeFriendsTab: tab } });
      renderChrome();
    });

    chatViewState.isMountingConversation = false;
    return;
  }

  if (route.view === 'server' && channel?.type === 'voice') {
    destroyChatSurface({ clearReplyTarget: true });
    const voiceRoot = document.getElementById('voice-room');
    if (voiceRoot) {
      voiceRoot.innerHTML = renderVoiceRoom(route);
      bindVoiceRoomActions({ voiceManager });
      requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(voiceRoot));
    }
    chatViewState.isMountingConversation = false;
    return;
  }

  destroyChatSurface();
  setChatLoadingVisible(true);

  try {
  const listEl = document.getElementById('chat-messages');
  chatViewState.currentList = new VirtualMessageList(listEl, {
      onReachTop: () => {
        loadOlderMessagesForActiveConversation().catch(() => {});
      }
    });
  window.__currentMessageList = chatViewState.currentList;
  installChatStoreWatcher();

  let messages = [];

  if (route.view === 'server' && route.channelId) {
    window.__MB_EMPTY_STATE = {
      title: `Este es el comienzo del historial de ${channel?.name || 'este canal'}.`,
      subtitle: 'Aún no hay mensajes aquí.',
      avatar: '#'
    };
    messages = conversationStore.getConversation('channelMessages', route.channelId) || [];

    if (!messages.length) {
      let loaded = { messages: [], dm: null };
      try {
        loaded = await loadInitialConversation(route, mountToken);
      } catch (err) {
        pushToast(err.message || 'No se pudieron cargar los mensajes', 'error');
      }
      if (!isCurrentMountToken(mountToken)) {
        return;
      }
      messages = loaded.messages;
      conversationStore.replaceConversation('channelMessages', route.channelId, messages);
    }

  } else if (route.view === 'dm' && route.dmUserId) {
    window.__MB_EMPTY_STATE = {
      title: `¡Aquí empieza tu historia con ${dm?.other_username || 'esta persona'}!`,
      subtitle: 'Escribe el primer mensaje para iniciar la conversación privada.',
      avatarHtml: `${avatarMarkup(dm || { username: dm?.other_username || 'DM' }, 58)}`
    };
    messages = conversationStore.getConversation('dmMessages', route.dmUserId) || [];

    if (!messages.length) {
      let loaded = { messages: [], dm: null };
      try {
        loaded = await loadInitialConversation(route, mountToken);
      } catch (err) {
        pushToast(err.message || 'No se pudieron cargar los mensajes', 'error');
      }
      if (!isCurrentMountToken(mountToken)) {
        return;
      }
      messages = loaded.messages;
      conversationStore.replaceConversation('dmMessages', route.dmUserId, messages);
      if (loaded.dm) {
        updateDmMetaCache(route.dmUserId, loaded.dm);
        clearUnreadForConversation('dm', loaded.dm.id || route.dmId || route.dmUserId);
      }
    }

  }

  if (!isCurrentMountToken(mountToken)) {
    chatViewState.isMountingConversation = false;
    return;
  }

  chatViewState.currentList.setMessages(messages, { stickToBottom: true, preserveScroll: false, forceRender: true });
  setChatLoadingVisible(false);

  if ((route.view === 'server' && channel?.type === 'voice') || (route.view === 'dm' && activeDmConversationId && document.getElementById('voice-room'))) {
    const voiceRoot = document.getElementById('voice-room');
    if (voiceRoot) {
      voiceRoot.innerHTML = renderVoiceRoom(route);
      bindVoiceRoomActions({ voiceManager });
      requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(voiceRoot));
    }
  }

  syncConversationSignature();
  if (!isCurrentMountToken(mountToken)) {
    chatViewState.isMountingConversation = false;
    return;
  }
  chatViewState.detachComposer?.();
  clearComposerReplyTarget();
  const createClientMessageId = () => (window.crypto?.randomUUID ? `cmsg_${window.crypto.randomUUID()}` : `cmsg_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);

  const sendViaSocket = async (eventName, payload) => {
    return await new Promise((resolve, reject) => {
      if (!socket?.connected) return reject(new Error('Socket desconectado'));
      socket.emit(eventName, { ...payload, clientSocketId: socket.id || null }, ack => {
        if (!ack?.ok) return reject(new Error(ack?.error || 'No se pudo enviar'));
        resolve(ack.message);
      });
    });
  };

  const mentionCandidates = getMentionCandidatesForRoute(route);
  const allowEveryoneMention = canUseEveryoneMention(route);

  chatViewState.detachComposer = attachComposerHandlers({
    mentionCandidates,
    allowEveryoneMention,
    onRateLimit: ({ ms, limit } = {}) => {
      pushToast({
        title: 'Límite temporal activado',
        subtitle: `Has enviado ${limit || 10} mensajes seguidos. Espera ${Math.round((ms || 5000) / 1000)} segundos.`
      }, 'error', { force: true });
    },
    onAttach: async (file, reportProgress) => {
      const upload = await api.uploadMessageFile(file, { onProgress: reportProgress });
      return upload.embed;
    },
    onAttachError: err => {
      pushToast(err.message || 'No se pudo adjuntar el archivo', 'error');
    },
    onSend: async (text, { attachment, attachments = [], replyToId } = {}) => {
      const content = serializeComposerContent(text, mentionCandidates);
      const normalizedAttachments = Array.isArray(attachments) ? attachments.filter(Boolean) : [];
      const embeds = normalizedAttachments.length ? normalizedAttachments : (attachment ? [attachment] : []);
      const replyTo = replyToId || null;
      const conversationKey = route.view === 'server' ? route.channelId : route.view === 'dm' ? route.dmUserId : null;
      const conversationKind = route.view === 'server' ? 'channelMessages' : route.view === 'dm' ? 'dmMessages' : null;
      if (!conversationKey || !conversationKind) {
        pushToast('Abre un servidor o un DM para enviar mensajes', 'info');
        return;
      }

      const clientMessageId = createClientMessageId();
      const optimisticMessage = createOptimisticMessage({
        sender: store.getState().user,
        conversationType: route.view === 'server' ? 'channel' : 'dm',
        conversationId: conversationKey,
        content,
        contentHtml: renderMarkdown(content),
        embeds,
        replyToId: replyTo,
        clientMessageId
      });

      upsertConversationMessage(conversationKind, conversationKey, optimisticMessage);
      queueChatRefresh(true, { stickToBottom: true });

      try {
        const message = route.view === 'server' && route.channelId
          ? (socket?.connected
            ? await sendViaSocket('channel:message', { channelId: route.channelId, content, embeds, replyToId: replyTo, clientMessageId })
            : (await api.sendChannelMessage(route.channelId, { content, embeds, replyToId: replyTo, clientMessageId, clientSocketId: window.__MB_SOCKET_ID || null })).message)
          : (socket?.connected
            ? await sendViaSocket('dm:message', { otherUserId: route.dmUserId, content, embeds, replyToId: replyTo, clientMessageId })
            : (await api.sendDmMessage(route.dmUserId, { content, embeds, replyToId: replyTo, clientMessageId, clientSocketId: window.__MB_SOCKET_ID || null })).message);

        upsertConversationMessage(conversationKind, conversationKey, message);
        queueChatRefresh(true, { stickToBottom: true });
      } catch (err) {
        removeConversationMessageFromCache(conversationKind, conversationKey, { clientMessageId });
        queueChatRefresh(true, { stickToBottom: true });
        pushToast(err.message, 'error');
      }
    },
    onTyping: text => {
      if (!socket) return;
      clearTimeout(chatViewState.typingTimer);
      if (!text) return;
      const conversationId = route.view === 'server' ? route.channelId : route.view === 'dm' ? route.dmUserId : null;
      if (!conversationId) return;
      socket.emit('typing:start', { type: route.view === 'server' ? 'channel' : 'dm', conversationId });
      chatViewState.typingTimer = setTimeout(() => {
        socket.emit('typing:stop', { type: route.view === 'server' ? 'channel' : 'dm', conversationId });
      }, 1000);
    }
  });


  if (route.view === 'server' && route.serverId) {
    socket?.emit('server:room:join', { serverId: route.serverId });
  }
  if (route.view === 'server' && route.channelId && channel?.type !== 'voice') {
    socket?.emit('channel:join', { channelId: route.channelId });
    api.readConversation('channel', route.channelId).catch(() => {});
    clearUnreadForConversation('channel', route.channelId);
  }
  if (route.view === 'dm' && route.dmUserId) {
    socket?.emit('dm:join', { otherUserId: route.dmUserId });
    const dmId = store.getState().cache?.dmMeta?.[route.dmUserId]?.id || route.dmId || null;
    if (dmId) api.readConversation('dm', dmId).catch(() => {});
    if (dmId) clearUnreadForConversation('dm', dmId);
  }

  syncConversationSignature();
  chatViewState.isMountingConversation = false;
  } finally {
    chatViewState.isMountingConversation = false;
  }
}

export function refreshChatFromStore(options = {}) {
  const state = store.getState();
  const route = state.route;
  const list = getActiveMessageList();
  if (!list) return;

  const wasAtBottom = Boolean(
    options.forceToBottom ||
    options.stickToBottom === true ||
    list.shouldFollowBottom?.() ||
    list.isNearBottom?.(120)
  );

  if (route.view === 'server' && route.channelId) {
    const server = state.servers.find(s => String(s.id || '') === String(route.serverId || ''));
    const channel = server?.channels?.find(c => String(c.id || '') === String(route.channelId || ''));
    if (channel?.type === 'voice') return;
    list.setMessages(
      sortConversationMessages(dedupeConversationMessages(conversationStore.getConversation('channelMessages', route.channelId) || [])),
      {
        stickToBottom: wasAtBottom
      }
    );
  } else if (route.view === 'dm' && route.dmUserId) {
    list.setMessages(
      sortConversationMessages(dedupeConversationMessages(conversationStore.getConversation('dmMessages', route.dmUserId) || [])),
      {
        stickToBottom: wasAtBottom
      }
    );
  }

  syncConversationSignature();
}
