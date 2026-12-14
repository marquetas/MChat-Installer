import { api } from '../services/api.js';

export async function refreshFriends() {
  return api.friendsHome();
}

export async function requestFriend(username, message = '') {
  return api.sendFriendRequest({ username, message });
}

export async function acceptRequest(id) {
  return api.acceptFriendRequest(id);
}

export async function rejectRequest(id) {
  return api.rejectFriendRequest(id);
}
