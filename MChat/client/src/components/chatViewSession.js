import { store } from '../store/index.js';
import { conversationStore } from '../stores/conversationStore.js';

function normalizeSegment(value) {
  return String(value ?? '').trim();
}

export function getConversationDescriptor(route = {}) {
  if (route.view === 'server' && route.channelId) {
    const conversationId = normalizeSegment(route.channelId);
    return {
      routeKey: `server:${normalizeSegment(route.serverId)}:channel:${conversationId}`,
      kind: 'channelMessages',
      conversationId
    };
  }

  if (route.view === 'dm' && route.dmUserId) {
    const conversationId = normalizeSegment(route.dmUserId);
    return {
      routeKey: `dm:${conversationId}:id:${normalizeSegment(route.dmId)}`,
      kind: 'dmMessages',
      conversationId
    };
  }

  return {
    routeKey: normalizeSegment(route.view || 'home'),
    kind: null,
    conversationId: null
  };
}

export function isConversationRoute(route = {}) {
  return Boolean(getConversationDescriptor(route).kind);
}

export function getConversationMessages(route = {}, state = store.getState()) {
  const descriptor = getConversationDescriptor(route);
  if (!descriptor.kind || !descriptor.conversationId) return [];
  return conversationStore.getConversation(descriptor.kind, descriptor.conversationId) || [];
}

export function getConversationSignature(state = store.getState()) {
  const route = state?.route || {};
  const descriptor = getConversationDescriptor(route);
  const prefs = state?.ui?.userPrefs || {};
  const highlightMentions = prefs?.notifications?.highlightMentions !== false ? 1 : 0;

  if (!descriptor.kind || !descriptor.conversationId) {
    return [
      descriptor.routeKey,
      String(highlightMentions)
    ].join('::');
  }

  const messages = getConversationMessages(route, state);
  const fingerprint = messages.map(message => [
    String(message?.id || ''),
    String(message?.client_message_id || message?.clientMessageId || ''),
    String(message?.sender_id || ''),
    String(Array.isArray(message?.embeds) ? message.embeds.length : 0),
    String(message?.deleted_at ? 1 : 0),
    String(message?.pending ? 1 : 0)
  ].join(':')).join('|');

  return [
    descriptor.routeKey,
    String(highlightMentions),
    String(messages.length),
    fingerprint
  ].join('::');
}
