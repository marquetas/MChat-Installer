import { storage } from '../utils/storage.js';

const ROUTE_KEY = 'marblockchat.route';

export function createRouter(onRouteChange) {
  function parse() {
    const path = String(window.location?.pathname || '/').replace(/^\/+/, '');
    const segments = path.split('/').filter(Boolean);
    if (segments[0] === 'server' && segments[1] && segments[2] === 'channel' && segments[3]) {
      return { view: 'server', serverId: segments[1], channelId: segments[3] };
    }
    if (segments[0] === 'dm' && segments[1]) {
      return { view: 'dm', dmUserId: segments[1] };
    }
    if (segments[0] === 'friends') return { view: 'friends' };
    if (segments[0] === 'home' || segments.length === 0) return { view: 'home' };
    return storage.get(ROUTE_KEY, { view: 'home' }) || { view: 'home' };
  }

  function persist(route) {
    storage.set(ROUTE_KEY, route);
  }

  function navigate(route, replace = false) {
    const next = {
      view: 'home',
      serverId: null,
      channelId: null,
      dmUserId: null,
      dmId: null,
      ...route
    };
    if (next.view !== 'server') {
      next.serverId = null;
      next.channelId = null;
    }
    if (next.view !== 'dm') {
      next.dmUserId = null;
      next.dmId = null;
    }
    let path = '/home';
    if (next.view === 'server') path = `/server/${next.serverId}/channel/${next.channelId}`;
    if (next.view === 'dm') path = `/dm/${next.dmUserId}`;
    if (next.view === 'friends') path = '/friends';
    if (next.view === 'home') path = '/home';
    persist(next);
    if (replace) history.replaceState(next, '', path);
    else history.pushState(next, '', path);
    onRouteChange(next);
  }

  window.addEventListener('popstate', () => onRouteChange(parse()));

  return { parse, navigate, persist };
}
