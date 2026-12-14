import { api } from '../services/api.js';

export async function createServer(name, description = '', isPublic = true) {
  return api.createServer({ name, description, isPublic });
}

export async function joinServer(serverId) {
  return api.joinServer(serverId);
}

export async function createInvite(serverId, maxUses = 0) {
  return api.createInvite(serverId, { maxUses });
}

export async function joinInvite(code) {
  return api.joinInvite(code);
}
