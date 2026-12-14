import { store } from '../store/index.js';
import { renderBadge } from './badge.js';

function unreadBadgesEnabled() {
  const prefs = store.getState().ui?.userPrefs || {};
  return prefs.notifications?.unreadBadges !== false;
}

export function unreadBadge(count = 0) {
  if (!count || !unreadBadgesEnabled()) return '';
  return renderBadge(count > 99 ? '99+' : count, 'neutral', { className: 'unread-badge' });
}
