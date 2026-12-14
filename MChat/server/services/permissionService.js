import {
  canAccessChannel as canAccessChannelBase,
  canUserManageMessages as canUserManageMessagesBase,
  canUserMentionEveryone as canUserMentionEveryoneBase,
  getChannel
} from './serverService.js';
import { canMutateMessage as canMutateMessageRule } from './permissionRules.js';

export function canAccessChannel(userId, channelId) {
  return canAccessChannelBase(userId, channelId);
}

export function canUserManageMessages(serverId, userId) {
  return canUserManageMessagesBase(serverId, userId);
}

export function canUserMentionEveryone(serverId, userId) {
  return canUserMentionEveryoneBase(serverId, userId);
}

export function canMutateMessage(userId, row) {
  if (!row) return false;
  if (String(row.sender_id || '') === String(userId || '')) return true;
  if (row.channel_id && row.channel_server_id) {
    return canUserManageMessages(row.channel_server_id, userId);
  }
  return false;
}

export { getChannel };
