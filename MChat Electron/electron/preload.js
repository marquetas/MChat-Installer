const { contextBridge, ipcRenderer } = require('electron');

function invoke(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

function send(channel, payload) {
  return ipcRenderer.send(channel, payload);
}

contextBridge.exposeInMainWorld('desktopSettings', {
  setStartup: (enabled) => send('set-startup', !!enabled),
  getStartup: () => invoke('get-startup'),

  setMinimizeToTray: (enabled) => send('set-minimize-to-tray', !!enabled),
  getMinimizeToTray: () => invoke('get-minimize-to-tray'),

  setRunInBackground: (enabled) => send('set-run-in-background', !!enabled),
  getRunInBackground: () => invoke('get-run-in-background')
});

contextBridge.exposeInMainWorld('desktopNotifications', {
  notify: (payload) => invoke('desktop-notify', payload || {}),
  setUnreadCount: (count) => invoke('set-unread-count', count),
  clearUnreadCount: () => invoke('clear-unread-count')
});

contextBridge.exposeInMainWorld('mchatDesktop', {
  isDesktop: true,
  version: '0.6.0',
  platform: process.platform,
  getAppInfo: () => invoke('get-app-info'),
  openExternal: (url) => invoke('open-external', url),
  showWindow: () => invoke('show-window'),
  hideWindow: () => invoke('hide-window'),
  getInitialDeepLink: () => invoke('get-initial-deep-link'),
  onDeepLink: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, deepLink) => callback(deepLink);
    ipcRenderer.on('deep-link', handler);
    return () => ipcRenderer.removeListener('deep-link', handler);
  }
});
