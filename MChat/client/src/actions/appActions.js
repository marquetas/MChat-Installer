import { api } from '../services/api.js';
import { store } from '../store/index.js';

function normalizeHomeTab(tab) {
  const allowed = new Set(['all', 'online', 'received', 'sent']);
  if (allowed.has(tab)) return tab;
  if (tab === 'friends') return 'all';
  if (tab === 'pending') return 'received';
  if (tab === 'blocked') return 'all';
  return 'all';
}

export async function bootstrapApp() {
  const data = await api.bootstrap();
  store.setState({
    ready: true,
    user: data.user,
    servers: data.servers,
    dms: data.dms,
    friends: data.friends,
    unread: data.unread,
    presences: indexPresence(data.presences),
    ui: { ...store.getState().ui, activeHomeTab: normalizeHomeTab(data.home?.selectedTab || 'all') }
  });
  return data;
}

export function indexPresence(rows = []) {
  const map = {};
  for (const row of rows) map[row.user_id] = row;
  return map;
}
