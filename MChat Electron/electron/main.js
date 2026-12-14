const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  shell,
  nativeImage,
  ipcMain,
  Notification,
  session,
  desktopCapturer
} = require('electron');

const path = require('path');
const fs = require('fs');
const Store = require('electron-store').default;

const APP_NAME = 'MChat';
const APP_ID = 'com.mchat.desktop';
const APP_URL = 'https://marblock.es.eu.org';
const PROTOCOL = 'mchat';
const APP_VERSION = '1.0.1';

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
  app.commandLine.appendSwitch('wm-window-animations-enabled');
}

app.setName(APP_NAME);

const store = new Store({
  defaults: {
    bounds: { width: 1280, height: 720 },
    startWithWindows: false,
    minimizeToTray: true,
    runInBackground: true,
    firstRunShown: false,
    unreadCount: 0
  }
});

let win = null;
let tray = null;
let splash = null;
let logDir = null;
let logFile = null;
let offlineRetryTimer = null;
let pendingDeepLinks = [];
let startupCompleted = false;
let activeNotification = null;
let notificationBurstTimer = null;
let pendingNotificationPayload = null;
let notificationQueue = [];
let notificationShowing = false;
let notificationDrainTimer = null;
let lastSocketNotification = { signature: '', timestamp: 0 };

function ensureLogging() {
  if (logFile) return;
  try {
    logDir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    logFile = path.join(logDir, 'mchat-desktop.log');
  } catch (err) {
    console.error('Could not initialize log directory:', err);
  }
}

function log(level, message, meta = null) {
  const line = `${new Date().toISOString()} [${level}] ${message}` + (meta ? ` ${JSON.stringify(meta)}` : '') + '\n';
  try {
    ensureLogging();
    if (logFile) fs.appendFileSync(logFile, line, 'utf8');
  } catch (err) {
    console.error('Logging failed:', err);
  }
}

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return '"[unserializable]"';
  }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cleanText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isLikelyIdentifier(value) {
  const text = cleanText(value);
  if (!text) return true;
  if (/^[0-9a-f]{8,}$/i.test(text)) return true;
  if (/^[0-9a-f]{8,}(?:-[0-9a-f]{4,}){2,}$/i.test(text)) return true;
  if (/^\d{6,}$/.test(text)) return true;
  if (/^[a-z0-9]{16,}$/i.test(text) && !/[aeiouáéíóúü]/i.test(text)) return true;
  return false;
}

function looksReadable(value) {
  const text = cleanText(value);
  if (!text) return false;
  if (isLikelyIdentifier(text)) return false;
  if (/^[\W_]+$/.test(text)) return false;
  return /[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/.test(text);
}

function uniquePush(list, value) {
  const text = cleanText(value);
  if (!text) return;
  if (list.some((item) => item.toLowerCase() === text.toLowerCase())) return;
  list.push(text);
}

function pickReadableString(value, depth = 0, seen = new Set()) {
  if (value == null || depth > 4) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    const text = cleanText(value);
    return looksReadable(text) ? text : '';
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = pickReadableString(item, depth + 1, seen);
      if (found) return found;
    }
    return '';
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return '';
    seen.add(value);
    const preferredKeys = [
      'message', 'text', 'content', 'body', 'preview', 'caption', 'description',
      'snippet', 'excerpt', 'title', 'subject', 'html', 'plainText'
    ];
    for (const key of preferredKeys) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        const found = pickReadableString(value[key], depth + 1, seen);
        if (found) return found;
      }
    }
    for (const key of Object.keys(value)) {
      if (/^(id|_id|uuid|guid|messageId|eventId|userId|senderId|chatId|roomId|conversationId)$/i.test(key)) continue;
      const found = pickReadableString(value[key], depth + 1, seen);
      if (found) return found;
    }
  }
  return '';
}

function pickReadableName(value) {
  if (!value || typeof value !== 'object') return '';
  const candidates = [
    value.displayName,
    value.nickname,
    value.nick,
    value.fullName,
    value.name,
    value.username,
    value.handle,
    value.profileName
  ];
  for (const candidate of candidates) {
    const text = cleanText(candidate);
    if (looksReadable(text)) return text;
  }
  return '';
}

let recentNotificationFingerprints = [];

function rememberNotificationFingerprint(fingerprint) {
  const now = Date.now();
  recentNotificationFingerprints = recentNotificationFingerprints.filter((item) => (now - item.timestamp) < 3000);
  const duplicate = recentNotificationFingerprints.some((item) => item.fingerprint === fingerprint);
  if (duplicate) return true;
  recentNotificationFingerprints.push({ fingerprint, timestamp: now });
  if (recentNotificationFingerprints.length > 50) {
    recentNotificationFingerprints = recentNotificationFingerprints.slice(-50);
  }
  return false;
}

function htmlPage(title, body, extraScript = '') {
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; }
  html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    font-family: Segoe UI, system-ui, -apple-system, Arial, sans-serif;
    background: linear-gradient(180deg, #111827, #0b1020);
    color: #fff;
  }
  body {
    display: grid;
    place-items: center;
  }
  .card {
    width: min(92vw, 560px);
    box-sizing: border-box;
    border: 1px solid rgba(255,255,255,.12);
    background: rgba(17,24,39,.82);
    border-radius: 20px;
    box-shadow: 0 16px 50px rgba(0,0,0,.35);
    padding: 28px;
    text-align: center;
    backdrop-filter: blur(10px);
  }
  h1 { margin: 0 0 8px; font-size: 28px; }
  p { margin: 8px 0; line-height: 1.5; opacity: .92; }
  .muted { opacity: .7; font-size: 13px; }
  .btn {
    margin-top: 18px;
    border: 0;
    border-radius: 12px;
    padding: 12px 18px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    background: #2563eb;
    color: white;
  }
  .btn.secondary { background: rgba(255,255,255,.12); }
  .row { display:flex; gap: 10px; justify-content:center; flex-wrap:wrap; }
  code {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 8px;
    background: rgba(255,255,255,.08);
  }
</style>
</head>
<body>
  <div class="card">
    ${body}
  </div>
  <script>
    ${extraScript}
  </script>
</body>
</html>`)}`
}

function splashHtml() {
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MChat</title>
<style>
  :root { color-scheme: dark; }
  html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    font-family: Segoe UI, system-ui, -apple-system, Arial, sans-serif;
    background: linear-gradient(180deg, #111827, #0b1020);
    color: #fff;
  }
  body {
    display: grid;
    place-items: center;
  }
  .wrap {
    text-align: center;
    padding: 20px 24px;
  }
  h1 {
    margin: 0;
    font-size: 28px;
    letter-spacing: .2px;
    font-weight: 700;
  }
  p {
    margin: 10px 0 0;
    font-size: 14px;
    opacity: .82;
  }
</style>
</head>
<body>
  <div class="wrap">
    <h1>MChat</h1>
    <p>Cargando...</p>
  </div>
</body>
</html>`)}`;
}

function offlineHtml(reason = '') {
  const safeReason = reason ? `<p class="muted">Detalle: <code>${escapeHtml(reason)}</code></p>` : '';
  return htmlPage(
    'Sin conexión - MChat',
    `<h1>Sin conexión</h1>
     <p>No se pudo conectar con MChat.</p>
     ${safeReason}
     <div class="row">
       <button class="btn" onclick="location.href='${APP_URL}'">Reintentar ahora</button>
       <button class="btn secondary" onclick="location.href='${APP_URL}'">Abrir MChat</button>
     </div>
     <p class="muted">Reintentando automáticamente en unos segundos...</p>`,
    `setTimeout(() => { try { location.href = '${APP_URL}'; } catch (e) {} }, 5000);`
  );
}

function getIconPath() {
  const ico = path.join(__dirname, 'assets', 'logo.ico');
  const png = path.join(__dirname, 'assets', 'logo.png');
  return fs.existsSync(ico) ? ico : png;
}

function getTrayImage() {
  const iconPath = getIconPath();
  try {
    return nativeImage.createFromPath(iconPath);
  } catch {
    return nativeImage.createEmpty();
  }
}

function isAllowedOrigin(origin) {
  if (!origin) return false;
  try {
    return new URL(origin).origin === ALLOWED_ORIGIN;
  } catch {
    return origin === ALLOWED_ORIGIN;
  }
}

function pickDisplaySource(sources) {
  if (!Array.isArray(sources) || sources.length === 0) return null;
  return sources.find((source) => String(source.id || '').startsWith('screen:')) || sources[0] || null;
}

function setupMediaPermissions() {
  const ses = session.defaultSession;

  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => {
    const origin = requestingOrigin || details?.securityOrigin || details?.requestingUrl || '';
    if (!isAllowedOrigin(origin)) return false;
    return permission === 'media' || permission === 'display-capture';
  });

  ses.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const origin = details?.securityOrigin || details?.requestingOrigin || details?.requestingUrl || '';
    const allowed = isAllowedOrigin(origin) && (permission === 'media' || permission === 'display-capture');
    callback(allowed);
  });

  ses.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const source = pickDisplaySource(sources);
      if (!source) {
        callback({});
        return;
      }
      callback({ video: source });
    } catch (error) {
      log('warn', 'display media request failed', { error: String(error) });
      callback({});
    }
  });

  log('info', 'media permissions configured', { origin: ALLOWED_ORIGIN });
}


function applyWindowIcon(targetWindow = win) {
  if (!targetWindow || targetWindow.isDestroyed()) return;
  try {
    const iconPath = getIconPath();
    targetWindow.setIcon(iconPath);
  } catch (err) {
    log('warn', 'applyWindowIcon failed', { error: String(err) });
  }
}

app.on('browser-window-created', (_event, createdWindow) => {
  try {
    if (createdWindow && !createdWindow.isDestroyed()) {
      createdWindow.setIcon(getIconPath());
    }
  } catch (err) {
    log('warn', 'browser-window-created icon failed', { error: String(err) });
  }
});

function showSplash() {
  splash = new BrowserWindow({
    width: 420,
    height: 240,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: true,
    useContentSize: true,
    icon: getIconPath(),
    backgroundColor: '#111827',
    webPreferences: {
      contextIsolation: true
    }
  });

  applyWindowIcon(splash);

  splash.on('closed', () => {
    splash = null;
  });

  splash.loadURL(splashHtml());
}

function closeSplash() {
  if (splash && !splash.isDestroyed()) {
    try {
      splash.destroy();
    } catch (err) {
      log('warn', 'splash destroy failed', { error: String(err) });
    }
  }
  splash = null;
}

function finishStartup(reason = '') {
  if (startupCompleted) return;
  startupCompleted = true;
  log('info', 'startup finished', { reason });
  closeSplash();
  if (win && !win.isDestroyed()) {
    try {
      applyWindowIcon(win);
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      win.focus();
    } catch (err) {
      log('warn', 'finishStartup window focus failed', { error: String(err) });
    }
  }
}

function applyUnreadBadge(count) {
  const unread = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;

  try {
    app.setBadgeCount(unread);
  } catch (err) {
    log('warn', 'app.setBadgeCount failed', { error: String(err) });
  }

  if (win && !win.isDestroyed()) {
    try {
      win.setTitle(unread > 0 ? `${APP_NAME} (${unread})` : APP_NAME);
    } catch {}
  }

  if (win && !win.isDestroyed() && process.platform === 'win32') {
    try {
      if (unread > 0) {
        const display = unread > 99 ? '99+' : String(unread);
        const fontSize = display.length >= 3 ? 18 : display.length === 2 ? 22 : 24;
        const svg = `
          <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">
            <circle cx="32" cy="32" r="32" fill="#ef4444"/>
            <text x="32" y="41" text-anchor="middle"
              font-family="Segoe UI, Arial, sans-serif"
              font-size="${fontSize}" font-weight="700" fill="white">${display}</text>
          </svg>`;
        const overlay = nativeImage.createFromDataURL(
          'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
        );
        win.setOverlayIcon(overlay, `${unread} mensajes sin leer`);
      } else {
        win.setOverlayIcon(nativeImage.createEmpty(), '');
      }
    } catch (err) {
      log('warn', 'setOverlayIcon failed', { error: String(err) });
    }
  }

  if (tray) {
    try {
      tray.setToolTip(unread > 0 ? `${APP_NAME} (${unread})` : APP_NAME);
    } catch {}
  }

  store.set('unreadCount', unread);
}

function queueDeepLink(rawLink) {
  if (!rawLink) return;
  pendingDeepLinks.push(rawLink);
  log('info', 'deep-link queued', { rawLink });
  if (win && !win.isDestroyed() && win.webContents && !win.webContents.isLoading()) {
    win.webContents.send('deep-link', rawLink);
  }
}

function extractDeepLink(argv = []) {
  for (const arg of argv) {
    if (typeof arg !== 'string') continue;
    if (arg.startsWith(`${PROTOCOL}://`)) return arg;
  }
  return null;
}

function loadApp() {
  if (!win || win.isDestroyed()) return;
  log('info', 'loading app url', { url: APP_URL });
  win.loadURL(APP_URL);
}

function showOffline(reason = '') {
  if (!win || win.isDestroyed()) return;
  log('warn', 'showing offline page', { reason });
  if (offlineRetryTimer) {
    clearTimeout(offlineRetryTimer);
    offlineRetryTimer = null;
  }
  win.loadURL(offlineHtml(reason));
  win.show();
  finishStartup('offline');
}

function scheduleOfflineRetry() {
  if (offlineRetryTimer) clearTimeout(offlineRetryTimer);
  offlineRetryTimer = setTimeout(() => {
    offlineRetryTimer = null;
    if (win && !win.isDestroyed()) {
      loadApp();
    }
  }, 5000);
}

function refreshTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    {
      label: 'Abrir MChat',
      click: () => {
        if (win && !win.isDestroyed()) {
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Iniciar con Windows',
      type: 'checkbox',
      checked: store.get('startWithWindows', false),
      click: (item) => {
        const value = !!item.checked;
        store.set('startWithWindows', value);
        app.setLoginItemSettings({ openAtLogin: value });
      }
    },
    {
      label: 'Minimizar a la bandeja',
      type: 'checkbox',
      checked: store.get('minimizeToTray', true),
      click: (item) => {
        store.set('minimizeToTray', !!item.checked);
      }
    },
    {
      label: 'Ejecutar en segundo plano',
      type: 'checkbox',
      checked: store.get('runInBackground', true),
      click: (item) => {
        store.set('runInBackground', !!item.checked);
      }
    },
    { type: 'separator' },
    {
      label: 'Abrir web',
      click: () => shell.openExternal(APP_URL)
    },
    { type: 'separator' },
    {
      label: 'Salir',
      click: () => {
        app.isQuiting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
}

function createWindow() {
  const bounds = store.get('bounds');

  win = new BrowserWindow({
    ...bounds,
    title: APP_NAME,
    icon: getIconPath(),
    backgroundColor: '#111827',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true
    }
  });

  win.setMenuBarVisibility(false);
  applyWindowIcon(win);

  win.on('ready-to-show', () => {
    applyWindowIcon(win);
    finishStartup('ready-to-show');
  });

  win.webContents.on('dom-ready', () => {
    log('info', 'dom-ready', { url: win.webContents.getURL() });
    finishStartup('dom-ready');
  });

  win.webContents.on('did-finish-load', () => {
    const currentUrl = win.webContents.getURL();
    log('info', 'did-finish-load', { currentUrl });
    applyWindowIcon(win);
    finishStartup('did-finish-load');

    if (pendingDeepLinks.length > 0) {
      for (const deepLink of pendingDeepLinks) {
        win.webContents.send('deep-link', deepLink);
      }
      pendingDeepLinks = [];
    }
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    const currentUrl = win.webContents.getURL();
    log('error', 'did-fail-load', { errorCode, errorDescription, validatedURL, currentUrl });
    if (!currentUrl.startsWith('data:text/html')) {
      showOffline(`${errorDescription} (${errorCode})`);
      scheduleOfflineRetry();
    }
  });

  win.webContents.on('did-stop-loading', () => {
    log('info', 'did-stop-loading', { url: win.webContents.getURL() });
    applyWindowIcon(win);
    finishStartup('did-stop-loading');
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    log('error', 'render-process-gone', details);
    showOffline('El proceso de renderizado se detuvo.');
    scheduleOfflineRetry();
  });

  win.on('resize', () => {
    if (!win.isDestroyed()) store.set('bounds', win.getBounds());
  });

  win.on('move', () => {
    if (!win.isDestroyed()) store.set('bounds', win.getBounds());
  });

  win.on('close', (e) => {
    if (app.isQuiting) return;

    const minimizeToTray = store.get('minimizeToTray', true);
    const runInBackground = store.get('runInBackground', true);

    if (minimizeToTray && runInBackground) {
      e.preventDefault();
      win.hide();
      return;
    }

    app.isQuiting = true;
  });

  win.on('show', () => {
    applyWindowIcon(win);
  });

  win.webContents.on('page-title-updated', () => {
    applyWindowIcon(win);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  loadApp();

  setTimeout(() => {
    if (!startupCompleted && win && !win.isDestroyed()) {
      finishStartup('startup-timeout');
    }
  }, 10000);
}

function parseAndHandleDeepLink(rawLink) {
  if (!rawLink) return;
  queueDeepLink(rawLink);
}

function registerProtocol() {
  try {
    if (process.platform === 'win32') {
      app.setAsDefaultProtocolClient(PROTOCOL);
    }
  } catch (err) {
    log('warn', 'setAsDefaultProtocolClient failed', { error: String(err) });
  }
}


function collectReadableLeafStrings(value, depth = 0, seen = new Set()) {
  if (value == null || depth > 4) return [];

  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    const text = cleanText(value);
    return looksReadable(text) ? [text] : [];
  }

  if (Array.isArray(value)) {
    const results = [];
    for (const item of value) {
      results.push(...collectReadableLeafStrings(item, depth + 1, seen));
    }
    return results;
  }

  if (typeof value === 'object') {
    if (seen.has(value)) return [];
    seen.add(value);
    const results = [];
    for (const key of Object.keys(value)) {
      results.push(...collectReadableLeafStrings(value[key], depth + 1, seen));
    }
    return results;
  }

  return [];
}

function normalizeNotificationPayload(payload = {}) {
  const data = payload && typeof payload === 'object' ? payload : {};

  const senderCandidates = [
    data.senderName,
    data.authorName,
    data.userName,
    data.fromName,
    data.displayName,
    data.sender?.displayName,
    data.sender?.nickname,
    data.sender?.name,
    data.author?.displayName,
    data.author?.nickname,
    data.author?.name,
    data.user?.displayName,
    data.user?.nickname,
    data.user?.name,
    data.from?.displayName,
    data.from?.nickname,
    data.from?.name
  ];

  let title = 'Nuevo mensaje';
  for (const candidate of senderCandidates) {
    const text = cleanText(candidate);
    if (looksReadable(text)) {
      title = text;
      break;
    }
  }

  const bodyCandidates = [
    data.message,
    data.text,
    data.content,
    data.body,
    data.preview,
    data.caption,
    data.description,
    data.snippet,
    data.excerpt,
    data.message?.content,
    data.message?.text,
    data.message?.body,
    data.message?.preview,
    data.message?.caption,
    data.message?.description,
    data.message?.snippet,
    data.message?.excerpt,
    data.payload?.message,
    data.payload?.text,
    data.payload?.content,
    data.payload?.body,
    data.payload?.preview,
    data.payload?.caption,
    data.payload?.description,
    data.payload?.snippet,
    data.payload?.excerpt
  ];

  let body = '';
  for (const candidate of bodyCandidates) {
    const text = cleanText(candidate);
    if (looksReadable(text)) {
      body = text;
      break;
    }
  }

  if (!body) {
    const messageLeaves = collectReadableLeafStrings(data.message);
    const payloadLeaves = collectReadableLeafStrings(data.payload);
    const otherLeaves = collectReadableLeafStrings(data).filter((item) => item !== title);
    const combined = [...messageLeaves, ...payloadLeaves, ...otherLeaves].filter(Boolean).filter((item) => item !== title);

    if (combined.length > 0) {
      body = combined[0];
      if (body === title && combined.length > 1) {
        body = combined[1];
      }
    }
  }

  if (!body) {
    body = 'Tienes un nuevo mensaje';
  }

  if (body.length > 220) {
    body = `${body.slice(0, 217)}...`;
  }

  return { title, body };
}

function buildNotificationFingerprint(payload, normalized) {
  const stableId = cleanText(
    payload?.messageId ??
    payload?.message_id ??
    payload?.id ??
    payload?._id ??
    payload?.eventId ??
    payload?.event_id ??
    payload?.uuid ??
    payload?.guid ??
    payload?.uid ??
    payload?.mid ??
    payload?.message?.id ??
    payload?.message?.messageId ??
    payload?.payload?.messageId ??
    payload?.payload?.id
  );

  if (stableId) {
    return `id:${stableId.toLowerCase()}`;
  }

  const sender = cleanText(
    payload?.senderName ??
    payload?.authorName ??
    payload?.userName ??
    payload?.fromName ??
    payload?.displayName ??
    payload?.sender?.displayName ??
    payload?.sender?.nickname ??
    payload?.sender?.name ??
    payload?.author?.displayName ??
    payload?.author?.nickname ??
    payload?.author?.name
  );

  const body = cleanText(normalized?.body || '');
  return `fb:${sender.toLowerCase()}|${body.toLowerCase()}`;
}

function enqueueNotification(payload = {}) {
  const normalized = normalizeNotificationPayload(payload);
  const title = looksReadable(normalized.title) ? cleanText(normalized.title) : APP_NAME;
  const body = looksReadable(normalized.body) ? cleanText(normalized.body) : '';

  const fingerprint = buildNotificationFingerprint(payload, normalized);
  if (rememberNotificationFingerprint(fingerprint)) {
    log('info', 'notification suppressed as duplicate', { title, body, fingerprint });
    return { ok: true, suppressed: true };
  }

  if (!Notification.isSupported()) {
    log('warn', 'notifications are not supported on this platform');
    return { ok: false, reason: 'unsupported' };
  }

  const item = {
    title: title || APP_NAME,
    body: body || '',
    fingerprint
  };

  notificationQueue.push(item);
  pumpNotificationQueue();
  return { ok: true };
}

function clearActiveNotification() {
  if (!activeNotification) return;
  try {
    activeNotification.removeAllListeners?.();
    activeNotification.close?.();
  } catch (err) {
    log('debug', 'previous notification close failed', { error: String(err) });
  }
  activeNotification = null;
}

function pumpNotificationQueue() {
  if (notificationShowing) return;
  if (notificationDrainTimer) return;
  if (!notificationQueue.length) return;

  notificationDrainTimer = setTimeout(() => {
    notificationDrainTimer = null;
    if (notificationShowing) return;
    const next = notificationQueue.shift();
    if (!next) return;

    notificationShowing = true;
    clearActiveNotification();

    const notification = new Notification({
      title: next.title || APP_NAME,
      body: next.body || '',
      silent: true,
      icon: nativeImage.createFromPath(getIconPath())
    });

    activeNotification = notification;

    let fallbackTimer = setTimeout(() => {
      fallbackTimer = null;
      if (activeNotification === notification) {
        activeNotification = null;
      }
      notificationShowing = false;
      pumpNotificationQueue();
    }, 2400);

    notification.on('click', () => {
      if (win && !win.isDestroyed()) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
    });

    notification.on('close', () => {
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (activeNotification === notification) activeNotification = null;
      notificationShowing = false;
      setTimeout(() => pumpNotificationQueue(), 500);
    });

    notification.show();
    log('info', 'notification shown', { title: next.title, body: next.body, fingerprint: next.fingerprint });
  }, 650);
}

function createNotification(payload = {}) {
  return enqueueNotification(payload);
}

function isRelevantSocketEvent(eventName) {
  const name = String(eventName || '').toLowerCase();
  if (!name) return false;

  const allow = [
    'message',
    'newmessage',
    'new_message',
    'chatmessage',
    'chat_message',
    'dm',
    'pm',
    'notify',
    'notification',
    'receive',
    'inbox'
  ];

  const block = [
    'typing',
    'presence',
    'online',
    'offline',
    'connect',
    'disconnect',
    'reconnect',
    'pong',
    'ping',
    'read',
    'seen',
    'delivery',
    'delivered',
    'ack',
    'status',
    'room',
    'rooms',
    'join',
    'leave',
    'joinroom',
    'leaveroom',
    'heartbeat'
  ];

  if (block.some((token) => name.includes(token))) return false;
  return allow.some((token) => name.includes(token));
}

function maybeNotifyFromSocketEvent(eventName, eventData) {
  if (!isRelevantSocketEvent(eventName)) return;

  const normalized = normalizeNotificationPayload(eventData);
  if (!looksReadable(normalized.title) && !looksReadable(normalized.body)) {
    log('debug', 'socket event ignored due to unreadable payload', { eventName });
    return;
  }

  log('info', 'socket event detected', {
    eventName,
    title: normalized.title,
    body: normalized.body,
    server: normalized.server,
    channel: normalized.channel,
    sender: normalized.sender,
    isDm: normalized.isDm
  });

  enqueueNotification(eventData);
}

function setupSocketIoBridge() {
  if (!win || win.isDestroyed()) return;

  try {
    const dbg = win.webContents.debugger;
    if (!dbg.isAttached()) {
      dbg.attach('1.3');
    }

    dbg.removeAllListeners('message');

    dbg.on('message', (_event, method, params) => {
      if (method === 'Network.webSocketFrameReceived' && params?.response?.payloadData) {
        const payload = String(params.response.payloadData);
        if (!payload.startsWith('42')) return;
        try {
          const parsed = JSON.parse(payload.slice(2));
          if (Array.isArray(parsed) && parsed.length > 0) {
            const [eventName, eventData] = parsed;
            maybeNotifyFromSocketEvent(eventName, eventData);
          }
        } catch (err) {
          log('debug', 'socket payload parse failed', { error: String(err), payload: payload.slice(0, 120) });
        }
      }
    });

    dbg.sendCommand('Network.enable');
    log('info', 'socket.io debugger bridge enabled');
  } catch (err) {
    log('warn', 'socket.io debugger bridge unavailable', { error: String(err) });
  }
}


/* -----------------------------
   IPC
----------------------------- */

ipcMain.on('set-startup', (_, enabled) => {
  const value = !!enabled;
  app.setLoginItemSettings({ openAtLogin: value });
  store.set('startWithWindows', value);
  refreshTrayMenu();
  log('info', 'set-startup', { value });
});

ipcMain.handle('get-startup', () => store.get('startWithWindows', false));

ipcMain.on('set-minimize-to-tray', (_, enabled) => {
  const value = !!enabled;
  store.set('minimizeToTray', value);
  refreshTrayMenu();
  log('info', 'set-minimize-to-tray', { value });
});

ipcMain.handle('get-minimize-to-tray', () => store.get('minimizeToTray', true));

ipcMain.on('set-run-in-background', (_, enabled) => {
  const value = !!enabled;
  store.set('runInBackground', value);
  refreshTrayMenu();
  log('info', 'set-run-in-background', { value });
});

ipcMain.handle('get-run-in-background', () => store.get('runInBackground', true));

ipcMain.handle('get-app-info', () => ({
  isDesktop: true,
  version: APP_VERSION,
  platform: process.platform,
  appName: APP_NAME
}));

ipcMain.handle('desktop-notify', (_event, payload) => createNotification(payload));

ipcMain.handle('set-unread-count', (_event, count) => {
  applyUnreadBadge(Number(count));
  return { ok: true };
});

ipcMain.handle('clear-unread-count', () => {
  applyUnreadBadge(0);
  return { ok: true };
});

ipcMain.handle('open-external', (_event, url) => {
  if (typeof url !== 'string' || !url.trim()) return { ok: false, reason: 'invalid-url' };
  shell.openExternal(url);
  return { ok: true };
});

ipcMain.handle('show-window', () => {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  return { ok: true };
});

ipcMain.handle('hide-window', () => {
  if (win && !win.isDestroyed()) win.hide();
  return { ok: true };
});

ipcMain.handle('get-initial-deep-link', () => {
  const first = pendingDeepLinks.shift() || null;
  return first;
});

/* -----------------------------
   SINGLE INSTANCE / URL HANDLING
----------------------------- */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const link = extractDeepLink(argv);
    if (link) parseAndHandleDeepLink(link);

    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
}

app.on('open-url', (event, url) => {
  event.preventDefault();
  parseAndHandleDeepLink(url);
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
});

/* -----------------------------
   APP LIFE-CYCLE
----------------------------- */

app.whenReady().then(async () => {
  ensureLogging();
  log('info', 'app ready', {
    version: APP_VERSION,
    platform: process.platform
  });

  registerProtocol();
  setupMediaPermissions();

  app.setLoginItemSettings({
    openAtLogin: store.get('startWithWindows', false)
  });

  if (!store.get('firstRunShown', false)) {
    store.set('firstRunShown', true);
    log('info', 'first run recorded');
  }

  showSplash();
  createWindow();
  applyWindowIcon(win);
  setupSocketIoBridge();

  tray = new Tray(getTrayImage());
  tray.setToolTip(APP_NAME);
  applyWindowIcon(win);
  refreshTrayMenu();
  tray.on('click', () => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  applyUnreadBadge(store.get('unreadCount', 0));

  if (pendingDeepLinks.length > 0 && win && !win.isDestroyed()) {
    const queued = pendingDeepLinks.slice();
    pendingDeepLinks = [];
    for (const link of queued) {
      win.webContents.send('deep-link', link);
    }
  }

  log('info', 'tray initialized');
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    showSplash();
    createWindow();
  } else if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
});

app.on('window-all-closed', () => {
  if (!store.get('runInBackground', true)) {
    app.quit();
  }
});

app.on('before-quit', () => {
  app.isQuiting = true;
});

process.on('uncaughtException', (err) => {
  log('error', 'uncaughtException', { error: String(err), stack: err?.stack || null });
});

process.on('unhandledRejection', (reason) => {
  log('error', 'unhandledRejection', { reason: safeJson(reason) });
});
