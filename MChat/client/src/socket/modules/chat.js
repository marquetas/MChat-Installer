import { pushToast } from '../../ui/toast.js';
import { playNotificationSound } from '../../ui/sound.js';
import { conversationStore } from '../../stores/conversationStore.js';
import { chatViewState } from '../../components/chatViewState.js';

const handledMessageKeys = new Map();
const HANDLED_MESSAGE_TTL_MS = 5000;

function cleanupHandledMessageKeys(now = Date.now()) {
  for (const [key, ts] of [...handledMessageKeys.entries()]) {
    if (now - ts > HANDLED_MESSAGE_TTL_MS) handledMessageKeys.delete(key);
  }
}

function getMessageEventKey(message = {}) {
  return String(message?.id || message?.client_message_id || message?.clientMessageId || `${message?.sender_id || ''}:${message?.dm_id || ''}:${message?.channel_id || ''}:${message?.created_at || ''}:${message?.content || ''}`);
}


function isDesktopAvailable() {
  return Boolean(window.mchatDesktop?.isDesktop && window.desktopNotifications?.notify);
}

function isWindowFocused() {
  try {
    return !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus());
  } catch {
    return false;
  }
}

function resolveChannelContext(state, message) {
  return (state.servers || [])
    .flatMap(server => (server.channels || []).map(ch => ({ server, ch })))
    .find(item => String(item.ch.id || '') === String(message.channel_id || '')) || null;
}

function resolveConversationContext(message, state) {
  const senderName = String(message?.sender_username || '').trim() || 'Nuevo mensaje';
  const body = String(message?.content || '').trim() || 'Nuevo mensaje';
  const messageId = String(message?.id || '');

  if (message?.channel_id) {
    const channel = resolveChannelContext(state, message);
    const serverName = channel?.server?.name || 'Servidor';
    const channelName = channel?.ch?.name || 'canal';
    const route = {
      view: 'server',
      serverId: channel?.server?.id || null,
      channelId: String(message.channel_id || '')
    };
    return {
      type: 'channel',
      title: `${serverName} · #${channelName}`,
      body,
      messageId,
      senderName,
      channelId: String(message.channel_id || ''),
      dmId: null,
      serverName,
      channelName,
      route,
      desktop: {
        type: 'channel',
        title: `${serverName} · #${channelName}`,
        body,
        messageId,
        senderName,
        channelId: String(message.channel_id || ''),
        dmId: null,
        serverName,
        channelName,
        silent: true
      },
      toast: {
        type: 'channel',
        title: `${serverName} · #${channelName}`,
        subtitle: body,
        messageId,
        senderName,
        channelId: String(message.channel_id || ''),
        dmId: null,
        serverName,
        channelName,
        route
      }
    };
  }

  if (message?.dm_id) {
    const dm = (state.dms || []).find(row => String(row.id || '') === String(message.dm_id || '')) || null;
    const partnerId = resolveDmKeyForMessage(state, message) || dm?.other_id || null;
    const route = {
      view: 'dm',
      dmUserId: partnerId,
      dmId: String(message.dm_id || '')
    };
    return {
      type: 'dm',
      title: `DM · ${senderName}`,
      body,
      messageId,
      senderName,
      channelId: null,
      dmId: String(message.dm_id || ''),
      serverName: null,
      channelName: null,
      route,
      desktop: {
        type: 'dm',
        title: `DM · ${senderName}`,
        body,
        messageId,
        senderName,
        channelId: null,
        dmId: String(message.dm_id || ''),
        serverName: null,
        channelName: null,
        silent: true
      },
      toast: {
        type: 'dm',
        title: `DM · ${senderName}`,
        subtitle: body,
        messageId,
        senderName,
        channelId: null,
        dmId: String(message.dm_id || ''),
        serverName: null,
        channelName: null,
        route
      }
    };
  }

  return null;
}

function isConversationActive(message, state) {
  if (message.channel_id && state.route?.view === 'server' && String(state.route.channelId || '') === String(message.channel_id || '')) return true;
  if (message.dm_id && state.route?.view === 'dm' && String(state.route.dmId || state.cache?.dmMeta?.[state.route.dmUserId]?.id || '') === String(message.dm_id || '')) return true;
  return false;
}

export function notifyIncomingMessage(message, state) {
  if (message.sender_id && String(message.sender_id) === String(state.user?.id || '')) return null;
  if (isConversationActive(message, state)) return null;

  const context = resolveConversationContext(message, state);
  if (!context) return null;

  if (isDesktopAvailable()) {
    try {
      window.desktopNotifications.notify(context.desktop);
    } catch {}
  }

  if (shouldShowToast(message, state)) {
    pushToast(context.toast, 'info', { route: context.route, replaceExisting: true, duration: 2600 });
  }

  return context;
}

function shouldPlayIncomingSound(message, state) {
  if (message.sender_id && String(message.sender_id) === String(state.user?.id || '')) return false;
  if (state.route?.view === 'server' && String(state.route.channelId || '') === String(message.channel_id || '')) return false;
  if (state.route?.view === 'dm' && String(state.route.dmId || state.cache?.dmMeta?.[state.route.dmUserId]?.id || '') === String(message.dm_id || '')) return false;
  return true;
}

const shownToastKeys = new Map();
const TOAST_TTL_MS = 4000;
const MAX_CACHE = 100;

function shouldShowToast(message, state) {
  if (isWindowFocused()) {
    const isActiveConversation = (message.channel_id && state.route?.view === 'server' && String(state.route.channelId || '') === String(message.channel_id || ''))
      || (message.dm_id && state.route?.view === 'dm' && String(state.route.dmId || state.cache?.dmMeta?.[state.route.dmUserId]?.id || '') === String(message.dm_id || ''));
    if (isActiveConversation) return false;
    if (!document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus())) return false;
  }
  return true;
}

function rememberToast(key) {
  const now = Date.now();
  shownToastKeys.set(key, now);
  for (const [k, ts] of [...shownToastKeys.entries()]) {
    if (now - ts > TOAST_TTL_MS) shownToastKeys.delete(k);
  }
  while (shownToastKeys.size > MAX_CACHE) {
    const oldest = shownToastKeys.keys().next().value;
    if (!oldest) break;
    shownToastKeys.delete(oldest);
  }
}

function resolveDmKeyForMessage(state, message) {
  const route = state.route || {};
  const dm = (state.dms || []).find(row => String(row.id || '') === String(message.dm_id || '')) || null;
  const dmMeta = message.dm_id ? Object.entries(state.cache?.dmMeta || {}).find(([, meta]) => String(meta?.id || '') === String(message.dm_id || ''))?.[0] : null;
  const senderId = String(message.sender_id || '');
  const selfId = String(state.user?.id || '');

  if (dm?.other_id) return String(dm.other_id);
  if (dmMeta) return String(dmMeta);
  if (route.view === 'dm' && route.dmUserId) {
    if (!selfId || senderId !== selfId || String(route.dmUserId) === senderId) return String(route.dmUserId);
  }
  if (senderId && senderId !== selfId) return senderId;
  return null;
}

function updateCachedMessage(store, message) {

  if (message.channel_id) {
    conversationStore.upsertConversationMessage('channelMessages', message.channel_id, message);
  }
  if (message.dm_id) {
    const state = store.getState();
    const partnerId = resolveDmKeyForMessage(state, message);
    if (partnerId) {
      conversationStore.upsertConversationMessage('dmMessages', partnerId, message);
    }
  }
}

function removeCachedMessage(store, message) {
  if (message.channel_id) {
    conversationStore.removeConversationMessage('channelMessages', message.channel_id, { id: message.id, clientMessageId: message.client_message_id });
  }
  if (message.dm_id) {
    const state = store.getState();
    const partnerId = resolveDmKeyForMessage(state, message);
    if (partnerId) {
      conversationStore.removeConversationMessage('dmMessages', partnerId, { id: message.id, clientMessageId: message.client_message_id });
    }
  }
}

function buildToastPayload(message, state) {
  if (message.channel_id) {
    const channel = state.servers?.flatMap(server => (server.channels || []).map(ch => ({ server, ch }))).find(item => String(item.ch.id || '') === String(message.channel_id || ''));
    const serverName = channel?.server?.name || 'Servidor';
    const channelName = channel?.ch?.name || 'canal';
    return {
      title: message.sender_username || 'Nuevo mensaje',
      subtitle: `${serverName} · #${channelName}`,
      route: { view: 'server', serverId: channel?.server?.id || null, channelId: message.channel_id }
    };
  }
  if (message.dm_id) {
    const dm = (state.dms || []).find(row => String(row.id || '') === String(message.dm_id || ''));
    const partnerId = resolveDmKeyForMessage(state, message) || dm?.other_id || null;
    const partnerLabel = dm ? `${dm.other_username || 'DM'}${dm.other_tag ? `#${dm.other_tag}` : ''}` : 'Mensaje directo';
    return {
      title: message.sender_username || partnerLabel,
      subtitle: partnerLabel,
      route: { view: 'dm', dmUserId: partnerId, dmId: message.dm_id }
    };
  }
  return { title: message.sender_username || 'Mensaje nuevo', subtitle: String(message.content || '').slice(0, 120) };
}

export function registerChatSocket(socket, store) {

  const onCreated = message => {
    const state = store.getState();
    const key = getMessageEventKey(message);
    const isOwn = String(state.user?.id || '') === String(message?.sender_id || '');

    if (handledMessageKeys.has(key)) {
      return;
    }
    handledMessageKeys.set(key, Date.now());
    cleanupHandledMessageKeys();

    store.batch(() => {
      if (message.channel_id) {
        conversationStore.upsertConversationMessage('channelMessages', message.channel_id, message);
      }

      if (message.dm_id) {
        const partnerId = resolveDmKeyForMessage(state, message);
        if (partnerId) {
          conversationStore.upsertConversationMessage('dmMessages', partnerId, message);
        }
        const dms = [...(state.dms || [])];
        const idx = dms.findIndex(row => String(row.id || '') === String(message.dm_id || ''));
        if (idx >= 0) {
          dms[idx] = { ...dms[idx], last_message: message.content, last_message_at: message.created_at, last_sender_id: message.sender_id };
          dms.sort((a, b) => String(b.last_message_at || '').localeCompare(String(a.last_message_at || '')));
          store.setState({ dms });
        }
      }
    });

    const notification = isOwn ? null : notifyIncomingMessage(message, state);
    if (!isOwn && shouldPlayIncomingSound(message, state)) {
      playNotificationSound();
    }
  };

  const shouldSuppressRefresh = message => {

    const route = store.getState().route || {};
    const currentChannel = route.view === 'server' && String(route.channelId || '') === String(message?.channel_id || '');
    const currentDm = route.view === 'dm' && String(route.dmId || store.getState().cache?.dmMeta?.[route.dmUserId]?.id || '') === String(message?.dm_id || '');
    return Boolean(chatViewState.currentList && (currentChannel || currentDm));
  };

  const onUpdated = message => {
    if (shouldSuppressRefresh(message)) chatViewState.suppressNextConversationRefresh = true;
    updateCachedMessage(store, message);
    if (chatViewState.currentList) chatViewState.currentList.patchMessage?.(message);
  };

  const onDeleted = message => {
    if (shouldSuppressRefresh(message)) chatViewState.suppressNextConversationRefresh = true;
    removeCachedMessage(store, message);
    if (chatViewState.currentList) chatViewState.currentList.removeMessage?.({ id: message?.id, clientMessageId: message?.client_message_id });
  };

  socket.on('message.created', onCreated);
  socket.on('message.updated', onUpdated);
  socket.on('message.deleted', onDeleted);

  return () => {
    socket.off?.('message.created', onCreated);
    socket.off?.('message.updated', onUpdated);
    socket.off?.('message.deleted', onDeleted);
  };
}
