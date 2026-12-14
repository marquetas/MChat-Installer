import { api } from '../services/api.js';

export async function loadChannel(channelId) {
  const data = await api.getChannelMessages(channelId);
  return data.messages;
}

export async function loadDm(otherUserId) {
  const data = await api.getDmMessages(otherUserId);
  return data.messages;
}

export async function markRead(type, id) {
  await api.readConversation(type, id);
}
