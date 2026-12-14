import { scheduleChatRefresh } from '../../components/chatView.js';
import { upsertDmRecord } from '../../utils/dm.js';
import { conversationStore, mergeConversationMessages } from '../../stores/conversationStore.js';

function resolveDmPartnerId(state, payload) {
  if (payload?.otherUserId) return String(payload.otherUserId);
  if (payload?.dmId) {
    const dm = (state.dms || []).find(row => String(row.id || '') === String(payload.dmId || ''));
    return dm?.other_id ? String(dm.other_id) : null;
  }
  return null;
}

function mergeDmRecord(state, dmId, otherUserId, extra = {}) {
  const current = state.dms || [];
  const existing = current.find(row => String(row.id || '') === String(dmId || '')) || current.find(row => String(row.other_id || '') === String(otherUserId || '')) || null;
  if (existing) {
    return upsertDmRecord(current, {
      ...existing,
      id: existing.id || dmId,
      other_id: existing.other_id || otherUserId,
      ...extra
    });
  }
  if (!dmId || !otherUserId) return current;
  return upsertDmRecord(current, {
    id: dmId,
    other_id: otherUserId,
    other_username: extra.other_username || 'Usuario',
    other_tag: extra.other_tag || '',
    other_avatar: extra.other_avatar || '',
    other_status: extra.other_status || 'offline',
    other_bio: extra.other_bio || '',
    unread_count: 0,
    last_message: extra.last_message || null,
    last_message_at: extra.last_message_at || null,
    last_sender_id: extra.last_sender_id || null,
    is_friend_dm: 1
  });
}

function clearUnreadForDm(store, dmId) {
  const state = store.getState();
  const unread = (state.unread || []).filter(u => !(u.conversation_type === 'dm' && String(u.conversation_id || '') === String(dmId || '')));
  store.setState({ unread, dms: (state.dms || []).map(dm => String(dm.id || '') === String(dmId || '') ? { ...dm, unread_count: 0 } : dm) });
}

export function registerDmSocket(socket, store) {
  const onJoined = payload => {
    const state = store.getState();
    const dmId = payload?.dmId ? String(payload.dmId) : null;
    const otherUserId = resolveDmPartnerId(state, payload);
    if (dmId && otherUserId) {
      const nextMessages = mergeConversationMessages(conversationStore.getConversation('dmMessages', otherUserId) || [], Array.isArray(payload.messages) ? payload.messages : []);
      const dmRecord = mergeDmRecord(state, dmId, otherUserId, { last_message_at: payload.messages?.at?.(-1)?.created_at || null });
      store.batch(() => {
        conversationStore.replaceConversation('dmMessages', otherUserId, nextMessages);
        store.setState({
          cache: {
            ...(state.cache || {}),
            dmMeta: {
              ...(state.cache?.dmMeta || {}),
              [otherUserId]: { id: dmId, other_id: otherUserId }
            }
          },
          dms: dmRecord
        });
        clearUnreadForDm(store, dmId);
      });
      scheduleChatRefresh();
    }
  };

  const onUnread = payload => {
    const state = store.getState();
    const dmId = String(payload?.dmId || '');
    if (!dmId) return;
    const route = state.route || {};
    const activeDmId = route.dmId || state.cache?.dmMeta?.[route.dmUserId]?.id || (state.dms || []).find(row => String(row.other_id || '') === String(route.dmUserId || ''))?.id || null;
    if (route.view === 'dm' && String(activeDmId || '') === dmId) {
      clearUnreadForDm(store, dmId);
      scheduleChatRefresh();
      return;
    }
    const unread = [...(state.unread || [])];
    const idx = unread.findIndex(u => u.conversation_type === 'dm' && String(u.conversation_id || '') === dmId);
    const next = {
      user_id: state.user?.id,
      conversation_type: 'dm',
      conversation_id: dmId,
      count: payload.count || 1,
      last_message_id: payload.message?.id || null
    };
    if (idx >= 0) unread[idx] = next; else unread.push(next);
    store.setState({ unread });
    scheduleChatRefresh();
  };

  const onHidden = payload => {
    const state = store.getState();
    const dmKey = String(payload.otherUserId || '');
    const nextDms = (state.dms || []).filter(dm => String(dm.id || '') !== String(payload.dmId || ''));
    const nextUnread = (state.unread || []).filter(u => !(u.conversation_type === 'dm' && String(u.conversation_id || '') === String(payload.dmId || '')));
    const nextCache = {
      dmMessages: { ...(state.cache?.dmMessages || {}) },
      dmMeta: { ...(state.cache?.dmMeta || {}) }
    };
    delete nextCache.dmMessages[dmKey];
    delete nextCache.dmMeta[dmKey];
    conversationStore.clearConversation('dmMessages', dmKey);
    store.setState({ dms: nextDms, unread: nextUnread, cache: nextCache });
    scheduleChatRefresh();
  };

  socket.on('dm:joined', onJoined);
  socket.on('dm:unread', onUnread);
  socket.on('dm:hidden', onHidden);

  return () => {
    socket.off?.('dm:joined', onJoined);
    socket.off?.('dm:unread', onUnread);
    socket.off?.('dm:hidden', onHidden);
  };
}
