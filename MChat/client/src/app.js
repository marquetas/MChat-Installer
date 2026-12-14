import { store } from './store/index.js';
import { conversationStore, mergeConversationMessages } from './stores/conversationStore.js';
import { api } from './services/api.js';
import { renderShell } from './ui/layout.js';
import { createRouter } from './router/index.js';
import { bootstrapApp } from './actions/appActions.js';
import { connectSocket } from './socket/index.js';
import { renderServerRail } from './components/serverRail.js';
import { renderSidebar } from './components/sidebar.js';
import { renderMemberList } from './components/memberList.js';
import { mountChatPanel, refreshChatFromStore, refreshVoiceRoomFromStore } from './components/chatView.js';
import { renderHomeDashboard } from './components/homeDashboard.js';
import { renderFriendRequests } from './components/friendRequests.js';
import { renderChatView } from './components/chatView.js';
import { chatViewState } from './components/chatViewState.js';
import { setComposerReplyTarget } from './components/composer.js';
import { openServerSettingsModal } from './components/serverSettings.js';
import { openContextMenu, closeContextMenu } from './ui/contextMenu.js';
import { openModal, closeModal } from './ui/modal.js';
import { pushToast } from './ui/toast.js';
import { unlockNotificationAudio as primeNotificationAudio, playVoiceEventSound } from './ui/sound.js';
import { VoiceManager } from './voice/webrtc.js';
import { updateBrowserTitle } from './routeHelpers.js';
import { formatDisplayName, formatSecondaryTag, formatHandle } from './utils/format.js';
import { normalizeDmRecord, upsertDmRecord } from './utils/dm.js';
import { loadUserPrefs, patchUserPrefs, saveUserPrefs } from './utils/userPrefs.js';
import { matchesHotkey, formatHotkey, isEditableTarget } from './utils/hotkeys.js';
import { renderIcon } from './utils/icons.js';
import { avatarMarkup } from './components/avatar.js';
import { buildVoiceSignature, buildSpeakingSignature } from './utils/voice.js';

let socket = null;
let router = null;
let voiceManager = null;
let renderQueued = false;
let bootstrapped = false;
let lastChromeSignature = '';
let lastVoiceSignature = '';
let readSyncKey = '';
let readSyncTimer = null;

let lastDesktopUnreadCount = -1;
let pendingDeepLink = null;
let updaterBridgeBound = false;
let updaterAutoCheckTriggered = false;
let updaterState = {
  status: 'idle',
  version: '',
  percent: 0,
  message: '',
  error: '',
  downloaded: false,
  available: false,
  installReady: false,
  checking: false,
  downloading: false
};

function getDesktopBridge() {
  const mchatDesktop = window.mchatDesktop || null;
  const desktopSettings = window.desktopSettings || null;
  const desktopNotifications = window.desktopNotifications || null;
  const mchatUpdater = window.mchatUpdater || null;
  return {
    mchatDesktop,
    desktopSettings,
    desktopNotifications,
    mchatUpdater,
    isDesktop: Boolean(mchatDesktop?.isDesktop)
  };
}

function renderLogoMarkup(className = 'app-logo') {
  return `<img class="${className}" src="/assets/logo.svg" alt="MChat" draggable="false">`;
}

function ensureAppShell() {
  const app = document.getElementById('app');
  if (!app) return null;
  let shell = app.querySelector('.app-shell');
  if (!shell && store.getState().user?.id) {
    app.innerHTML = renderShell();
    shell = app.querySelector('.app-shell');
  }
  return shell;
}

function getUnreadTotal(state = store.getState()) {
  return (state.unread || []).reduce((sum, item) => sum + Number(item?.count || 0), 0);
}

function syncDesktopUnreadBadge(state = store.getState()) {
  const desktopNotifications = window.desktopNotifications || null;
  if (!desktopNotifications) return;
  const total = getUnreadTotal(state);
  if (total === lastDesktopUnreadCount) return;
  lastDesktopUnreadCount = total;
  try {
    if (total > 0 && typeof desktopNotifications.setUnreadCount === 'function') {
      desktopNotifications.setUnreadCount(total);
    } else if (typeof desktopNotifications.clearUnreadCount === 'function') {
      desktopNotifications.clearUnreadCount();
    }
  } catch (error) {
    console.warn('desktopNotifications.setUnreadCount failed', error);
  }
}

function resolveDeepLinkRoute(link, state = store.getState()) {
  const raw = String(link || '').trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (String(url.protocol || '').toLowerCase() !== 'mchat:') return null;
  const host = String(url.hostname || '').trim().toLowerCase();
  const pathId = decodeURIComponent((url.pathname || '').replace(/^\/+/, '') || url.host || '').trim();
  const targetId = pathId || decodeURIComponent(String(url.searchParams.get('id') || '')).trim();
  if (!targetId) return null;

  if (host === 'user') {
    return { view: 'dm', dmUserId: targetId, dmId: null };
  }

  if (host === 'chat') {
    const channelMatch = (state.servers || [])
      .flatMap(server => (server.channels || []).map(channel => ({ serverId: server.id, channelId: channel.id })))
      .find(entry => String(entry.channelId || '') === targetId);
    if (channelMatch) {
      return { view: 'server', serverId: channelMatch.serverId, channelId: channelMatch.channelId };
    }

    const dmMatch = (state.dms || []).find(dm => String(dm.id || '') === targetId || String(dm.other_id || '') === targetId);
    if (dmMatch) {
      return { view: 'dm', dmUserId: dmMatch.other_id, dmId: dmMatch.id };
    }

    const dmMeta = Object.entries(state.cache?.dmMeta || {}).find(([, meta]) => String(meta?.id || '') === targetId || String(meta?.other_id || '') === targetId);
    if (dmMeta) {
      return { view: 'dm', dmUserId: dmMeta[0], dmId: dmMeta[1]?.id || targetId };
    }

    return { view: 'dm', dmUserId: targetId, dmId: null };
  }

  return null;
}

function safeDesktopCall(fn) {
  try {
    return fn?.();
  } catch (error) {
    console.warn(error);
    return null;
  }
}

function isUpdaterAvailable() {
  return typeof window.mchatUpdater !== 'undefined' && Boolean(window.mchatUpdater);
}

function normalizeUpdaterSnapshot(snapshot = {}) {
  const rawStatus = String(snapshot.status || snapshot.state || '').trim().toLowerCase();
  const percentValue = Number(snapshot.percent ?? snapshot.progress?.percent ?? snapshot.progress ?? 0);
  const percent = Number.isFinite(percentValue) ? Math.max(0, Math.min(100, percentValue)) : 0;
  const version = String(snapshot.version || snapshot.availableVersion || snapshot.releaseVersion || '').trim();
  return {
    status: rawStatus || 'idle',
    version,
    percent,
    message: String(snapshot.message || snapshot.detail || snapshot.reason || '').trim(),
    error: String(snapshot.error || '').trim(),
    downloaded: Boolean(snapshot.downloaded || rawStatus === 'downloaded'),
    available: Boolean(snapshot.available || rawStatus === 'available' || version),
    installReady: Boolean(snapshot.installReady || rawStatus === 'downloaded'),
    checking: Boolean(snapshot.checking || rawStatus === 'checking'),
    downloading: Boolean(snapshot.downloading || rawStatus === 'downloading')
  };
}

function syncUpdaterPanel() {
  if (typeof window.__MB_REFRESH_SETTINGS_TAB__ === 'function') {
    window.__MB_REFRESH_SETTINGS_TAB__();
  }
}

function setUpdaterState(next = {}) {
  updaterState = { ...updaterState, ...next };
  syncUpdaterPanel();
}

function bindUpdaterBridge() {
  if (!isUpdaterAvailable() || updaterBridgeBound) return;
  const updater = window.mchatUpdater;
  updaterBridgeBound = true;

  try {
    updater.onStatus?.(snapshot => {
      setUpdaterState(normalizeUpdaterSnapshot(snapshot));
    });
  } catch (error) {
    console.warn('mchatUpdater.onStatus failed', error);
  }

  try {
    updater.onProgress?.(progress => {
      const percentValue = Number(progress?.percent ?? progress ?? 0);
      const percent = Number.isFinite(percentValue) ? Math.max(0, Math.min(100, percentValue)) : 0;
      setUpdaterState({ percent, downloading: percent > 0 && percent < 100 });
    });
  } catch (error) {
    console.warn('mchatUpdater.onProgress failed', error);
  }

  Promise.resolve()
    .then(() => updater.getStatus?.())
    .then(snapshot => {
      if (snapshot) setUpdaterState(normalizeUpdaterSnapshot(snapshot));
    })
    .catch(error => {
      console.warn('mchatUpdater.getStatus failed', error);
    });
}

async function runUpdaterAction(action) {
  if (!isUpdaterAvailable()) return;
  const updater = window.mchatUpdater;
  const actions = {
    check: updater.checkForUpdates,
    download: updater.downloadUpdate,
    install: updater.installUpdate
  };
  const handler = actions[action];
  if (typeof handler !== 'function') return;
  try {
    await handler.call(updater);
  } catch (error) {
    setUpdaterState({ status: 'error', error: error?.message || 'No se pudo completar la acción' });
    throw error;
  }
}

async function autoCheckDesktopUpdates() {
  if (!isUpdaterAvailable() || updaterAutoCheckTriggered) return;
  updaterAutoCheckTriggered = true;
  try {
    await runUpdaterAction('check');
  } catch (error) {
    console.warn('mchatUpdater.checkForUpdates failed', error);
  }
}

function getFriendHandleString(snapshot = {}) {
  const username = String(snapshot.username || '').trim();
  const tag = String(snapshot.tag || '').trim();
  return tag ? `${username}#${tag}` : username;
}

function getConversationReadTarget(route = {}, state = store.getState()) {
  if (route.view === 'server' && route.channelId) {
    return { type: 'channel', id: String(route.channelId) };
  }
  if (route.view === 'dm') {
    const dmId = route.dmId || state.cache?.dmMeta?.[route.dmUserId]?.id || (state.dms || []).find(row => String(row.other_id || '') === String(route.dmUserId || ''))?.id || null;
    if (dmId) return { type: 'dm', id: String(dmId) };
  }
  return null;
}

async function markConversationAsRead(route = {}, state = store.getState()) {
  const target = getConversationReadTarget(route, state);
  if (!target) return;
  try {
    await api.readConversation(target.type, target.id);
  } catch {}

  const currentState = store.getState();
  const unread = (currentState.unread || []).filter(item => !(item.conversation_type === target.type && String(item.conversation_id || '') === target.id));
  const patch = { unread };
  if (target.type === 'dm') {
    patch.dms = (currentState.dms || []).map(dm => String(dm.id || '') === target.id ? { ...dm, unread_count: 0 } : dm);
  }
  store.setState(patch);
}

function scheduleVisibleConversationReadSync(state = store.getState()) {
  const target = getConversationReadTarget(state.route || {}, state);
  if (!target) return;
  const key = `${target.type}:${target.id}`;
  if (readSyncKey === key && readSyncTimer) return;
  readSyncKey = key;
  clearTimeout(readSyncTimer);
  readSyncTimer = setTimeout(() => {
    readSyncTimer = null;
    const nextState = store.getState();
    const nextTarget = getConversationReadTarget(nextState.route || {}, nextState);
    if (!nextTarget) return;
    if (`${nextTarget.type}:${nextTarget.id}` !== key) return;
    markConversationAsRead(nextState.route || {}, nextState).catch(() => {});
  }, 120);
}


function updateDmMetaCache(dmUserId, dm) {
  if (!dmUserId || !dm) return;
  const currentState = store.getState();
  store.setState({
    cache: {
      ...(currentState.cache || {}),
      dmMeta: {
        ...(currentState.cache?.dmMeta || {}),
        [String(dmUserId)]: dm
      }
    }
  });
}


async function syncVisibleConversationFromServer() {
  const state = store.getState();
  const route = state.route || {};
  if (route.view === 'server' && route.serverId && route.channelId) {
    socket?.emit('server:room:join', { serverId: route.serverId });
    socket?.emit('channel:join', { channelId: route.channelId });
    try {
      const data = await api.getChannelMessages(route.channelId);
      const latestRoute = store.getState().route || {};
      if (latestRoute.view === 'server' && String(latestRoute.channelId || '') === String(route.channelId || '')) {
        const currentMessages = conversationStore.getConversation('channelMessages', route.channelId) || [];
        conversationStore.replaceConversation('channelMessages', route.channelId, mergeConversationMessages(currentMessages, Array.isArray(data?.messages) ? data.messages : []));
      }
    } catch {}
    return;
  }
  if (route.view === 'dm' && route.dmUserId) {
    socket?.emit('dm:join', { otherUserId: route.dmUserId });
    try {
      const data = await api.getDmMessages(route.dmUserId);
      const latestRoute = store.getState().route || {};
      if (latestRoute.view === 'dm' && String(latestRoute.dmUserId || '') === String(route.dmUserId || '')) {
        const currentMessages = conversationStore.getConversation('dmMessages', route.dmUserId) || [];
        conversationStore.replaceConversation('dmMessages', route.dmUserId, mergeConversationMessages(currentMessages, Array.isArray(data?.messages) ? data.messages : []));
        if (data?.dm) {
          updateDmMetaCache(route.dmUserId, data.dm);
        }
      }
    } catch {}
  }
}


function getUserPrefs() {
  return store.getState().ui?.userPrefs || loadUserPrefs();
}

function persistUserPrefs(patch) {
  const prefs = saveUserPrefs(patchUserPrefs(patch));
  const state = store.getState();
  store.setState({
    ui: {
      ...(state.ui || {}),
      userPrefs: prefs,
      keybinds: prefs.keybinds || {}
    }
  });
  return prefs;
}


function renderStartupScreen(message = 'Cargando MarblockChat...') {
  const app = document.getElementById('app');
  if (!app) return;
  app.innerHTML = `
    <div class="auth-shell auth-shell-loading">
      <section class="auth-brand-panel">
        <div class="auth-brand-mark auth-brand-mark-logo">${renderLogoMarkup('auth-brand-logo')}</div>
        <div class="auth-copy">
          <h1>MarblockChat</h1>
          <p class="muted">Preparando la aplicación…</p>
        </div>
      </section>
      <section class="auth-card auth-card-single">
        <div class="auth-copy auth-copy-compact">
          <h1>${message}</h1>
          <p class="muted">Un momento mientras cargamos tu sesión.</p>
        </div>
      </section>
    </div>
  `;
}

function getPreferredVoiceDevices() {
  const prefs = getUserPrefs();
  return {
    input: String(prefs.voice?.audioInputDeviceId || '').trim(),
    output: String(prefs.voice?.audioOutputDeviceId || '').trim()
  };
}

async function enumerateAudioDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return { inputs: [], outputs: [] };
  const devices = await navigator.mediaDevices.enumerateDevices();
  const inputs = [];
  const outputs = [];
  for (const device of devices) {
    if (device.kind === 'audioinput') {
      inputs.push({ deviceId: device.deviceId || '', label: device.label || '', index: inputs.length + 1 });
    } else if (device.kind === 'audiooutput') {
      outputs.push({ deviceId: device.deviceId || '', label: device.label || '', index: outputs.length + 1 });
    }
  }
  return { inputs, outputs };
}

function describeVoiceDevice(device, kind) {
  if (!device) return kind === 'input' ? 'Micrófono predeterminado' : 'Salida predeterminada';
  return device.label || (kind === 'input' ? `Micrófono ${device.index}` : `Salida ${device.index}`);
}

async function refreshVoiceDeviceSelectors(panel = document) {
  const inputSelect = panel?.querySelector('[data-device-select="input"]');
  const outputSelect = panel?.querySelector('[data-device-select="output"]');
  if (!inputSelect && !outputSelect) return;
  const prefs = getUserPrefs();
  const selectedInput = String(prefs.voice?.audioInputDeviceId || '');
  const selectedOutput = String(prefs.voice?.audioOutputDeviceId || '');
  try {
    const { inputs, outputs } = await enumerateAudioDevices();
    if (inputSelect) {
      inputSelect.innerHTML = [
        '<option value="">Micrófono predeterminado</option>',
        ...inputs.map(device => `<option value="${escapeHtml(device.deviceId)}" ${device.deviceId === selectedInput ? 'selected' : ''}>${escapeHtml(describeVoiceDevice(device, 'input'))}</option>`)
      ].join('');
      inputSelect.disabled = false;
    }
    if (outputSelect) {
      outputSelect.innerHTML = [
        '<option value="">Salida predeterminada</option>',
        ...outputs.map(device => `<option value="${escapeHtml(device.deviceId)}" ${device.deviceId === selectedOutput ? 'selected' : ''}>${escapeHtml(describeVoiceDevice(device, 'output'))}</option>`)
      ].join('');
      outputSelect.disabled = false;
    }
  } catch {
    if (inputSelect) inputSelect.innerHTML = '<option value="">Micrófono predeterminado</option>';
    if (outputSelect) outputSelect.innerHTML = '<option value="">Salida predeterminada</option>';
  }
}

function syncVoiceControlState(kind, enabled) {
  const selectors = {
    mic: '.voice-room-control[data-action="toggle-mic"], .sidebar-voice-dock [data-action="toggle-mic"]',
    audio: '.voice-room-control[data-action="toggle-audio"], .sidebar-voice-dock [data-action="toggle-audio"]',
    screen: '.voice-room-control[data-action="toggle-screen"], .sidebar-voice-dock [data-action="toggle-screen"]',
    camera: '.voice-room-control[data-action="toggle-camera"], .sidebar-voice-dock [data-action="toggle-camera"]'
  };
  const labels = {
    mic: { titleOn: 'Silenciar micrófono', titleOff: 'Activar micrófono' },
    audio: { titleOn: 'Ensordecer', titleOff: 'Activar audio' },
    screen: { titleOn: 'Dejar de compartir pantalla', titleOff: 'Compartir pantalla' },
    camera: { titleOn: 'Desactivar cámara', titleOff: 'Activar cámara' }
  };
  const copy = labels[kind];
  document.querySelectorAll(selectors[kind] || '').forEach(btn => {
    btn.classList.toggle('is-active', !!enabled);
    btn.setAttribute('aria-pressed', String(!!enabled));
    btn.title = enabled ? copy.titleOn : copy.titleOff;
    btn.setAttribute('aria-label', enabled ? copy.titleOn : copy.titleOff);
  });
}

async function triggerVoiceAction(type) {
  const voice = store.getState().voice || {};
  if (type === 'toggle-mic') {
    const nextMuted = !voice.muted;
    store.setState({ voice: { ...voice, muted: nextMuted } });
    syncVoiceControlState('mic', nextMuted);
    voiceManager?.setMuted(nextMuted);
    playVoiceEventSound(nextMuted ? 'mute' : 'unmute');
    return true;
  }
  if (type === 'toggle-audio') {
    const nextDeafened = !voice.deafened;
    store.setState({ voice: { ...voice, deafened: nextDeafened } });
    syncVoiceControlState('audio', nextDeafened);
    voiceManager?.setDeafened(nextDeafened);
    playVoiceEventSound(nextDeafened ? 'deafen' : 'undeafen');
    return true;
  }
  if (type === 'toggle-camera') {
    const nextCameraEnabled = !voice.cameraEnabled;
    try {
      if (nextCameraEnabled) {
        await voiceManager?.setCameraEnabled(true);
        syncVoiceControlState('camera', true);
        pushToast('Cámara activada', 'success');
      } else {
        await voiceManager?.setCameraEnabled(false);
        syncVoiceControlState('camera', false);
        pushToast('Cámara desactivada', 'success');
      }
      return true;
    } catch (err) {
      pushToast(err.message, 'error');
      return false;
    }
  }
  if (type === 'toggle-screen') {
    const prefs = getUserPrefs();
    if (prefs.voice?.allowScreenShare === false) {
      pushToast('La compartición de pantalla está desactivada en ajustes.', 'info');
      return false;
    }
    try {
      if (voice.screenSharing) {
        await voiceManager?.setScreenSharing(false);
        syncVoiceControlState('screen', false);
        pushToast('Compartición de pantalla detenida', 'success');
      } else {
        await voiceManager?.setScreenSharing(true);
        syncVoiceControlState('screen', true);
        pushToast('Compartiendo pantalla', 'success');
      }
      return true;
    } catch (err) {
      pushToast(err.message, 'error');
      return false;
    }
  }
  if (type === 'disconnect-voice') {
    const session = store.getState().voice?.session;
    if (session && voiceManager) {
      try {
        await voiceManager.leave(session.channelId || session.channel_id || null);
        store.setState({ voice: { ...(store.getState().voice || {}), session: null, muted: false, deafened: false, screenSharing: false, screenPreviewCollapsed: false, cameraEnabled: false } });
        refreshVoiceRoomFromStore({ voiceManager });
        syncVoiceControlState('mic', false);
        syncVoiceControlState('audio', false);
        syncVoiceControlState('screen', false);
        syncVoiceControlState('camera', false);
        playVoiceEventSound('leave');
        pushToast('Desconectado de la llamada', 'success');
      } catch (err) {
        pushToast(err.message, 'error');
      }
    }
    return true;
  }
  return false;
}

export async function startApp() {
  renderStartupScreen();

  router = createRouter(async route => {
    const previousState = store.getState();
    const previousRoute = previousState.route || {};
    const prevTarget = getConversationReadTarget(previousRoute, previousState);
    const nextTarget = getConversationReadTarget(route, previousState);
    const changedConversation = (previousRoute.view === 'server' && previousRoute.channelId) || previousRoute.view === 'dm'
      ? (!prevTarget || !nextTarget || prevTarget.type !== nextTarget.type || String(prevTarget.id || '') !== String(nextTarget.id || ''))
      : false;

    if (changedConversation) {
      markConversationAsRead(previousRoute, previousState).catch(() => {});
    }

    store.setState({ route });
    updateBrowserTitle(route);
    await syncRoute(route);
  });

  const initialRoute = router.parse();
  const initialPrefs = loadUserPrefs();
  store.setState({ route: initialRoute, ui: { ...(store.getState().ui || {}), userPrefs: initialPrefs, keybinds: initialPrefs.keybinds || {} } });
  router.persist(initialRoute);

  store.subscribe((state, prev) => {
    const chromeSig = buildChromeSignature(state);
    const prevSig = buildChromeSignature(prev || {});
    const voiceSig = buildVoiceSignature(state.voice || {});
    const prevVoiceSig = buildVoiceSignature(prev?.voice || {});
    const speakingSig = buildSpeakingSignature(state.voice || {});
    const prevSpeakingSig = buildSpeakingSignature(prev?.voice || {});
    if (chromeSig !== prevSig) {
      renderChrome();
    }
    syncDesktopUnreadBadge(state);
    if (voiceSig !== prevVoiceSig) {
      syncVoiceControlState('mic', Boolean(state.voice?.muted));
      syncVoiceControlState('audio', Boolean(state.voice?.deafened));
      syncVoiceControlState('screen', Boolean(state.voice?.screenSharing));
      syncVoiceControlState('camera', Boolean(state.voice?.cameraEnabled));
      renderChrome();
      if (state.route?.view === 'server') {
        refreshVoiceRoomFromStore({ voiceManager });
      }
      queueMicrotask(() => {
        syncVoiceControlState('mic', Boolean(store.getState().voice?.muted));
        syncVoiceControlState('audio', Boolean(store.getState().voice?.deafened));
        syncVoiceControlState('screen', Boolean(store.getState().voice?.screenSharing));
        syncVoiceControlState('camera', Boolean(store.getState().voice?.cameraEnabled));
        refreshVoiceRoomFromStore({ voiceManager });
      });
      voiceManager?.scheduleVisibleMediaSync?.();
    }
    if (speakingSig !== prevSpeakingSig) {
      queueMicrotask(() => {
        const voiceRoot = document.getElementById('voice-room') || document;
        window.__MB_SYNC_VOICE_SPEAKING?.(voiceRoot, store.getState().voice || {});
      });
    }
  });

  try {
    pendingDeepLink = await safeDesktopCall(() => window.mchatDesktop?.getInitialDeepLink?.()) || null;
    const authResetToken = parseAuthResetToken();
    await bootstrapApp();
    bootstrapped = true;
    if (authResetToken || !store.getState().user?.id) {
      renderAuthScreen();
      return;
    }
  } catch (err) {
    console.error(err);
    bootstrapped = false;
    renderAuthScreen();
    return;
  }

  syncDesktopUnreadBadge(store.getState());
  bindUpdaterBridge();
  window.__MB_USER_ID = store.getState().user?.id || null;
  socket = connectSocket(store);
  window.__MB_SOCKET_ID = socket?.id || null;
  socket.on('connect', async () => {
    window.__MB_SOCKET_ID = socket?.id || null;
    await syncVisibleConversationFromServer();
  });
  socket.on('disconnect', () => { window.__MB_SOCKET_ID = null; });
  voiceManager = new VoiceManager(socket, store);
  connectSocket(store, voiceManager);
  autoCheckDesktopUpdates();

  const applyRouteFromDeepLink = link => {
    const deepRoute = resolveDeepLinkRoute(link, store.getState());
    if (!deepRoute || !router) return false;
    router.navigate(deepRoute, true);
    return true;
  };
  if (pendingDeepLink) {
    applyRouteFromDeepLink(pendingDeepLink);
  }
  if (window.mchatDesktop?.onDeepLink) {
    window.mchatDesktop.onDeepLink(link => applyRouteFromDeepLink(link));
  }
  document.addEventListener('pointerdown', primeNotificationAudio, { once: true, passive: true, capture: true });
  document.addEventListener('keydown', primeNotificationAudio, { once: true, passive: true, capture: true });

  bindEvents();

  const syncReadOnFocusLoss = () => {
    const state = store.getState();
    const route = state.route || {};
    if (route.view !== 'server' && route.view !== 'dm') return;
    scheduleVisibleConversationReadSync(state);
  };
  window.addEventListener('blur', syncReadOnFocusLoss);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') syncReadOnFocusLoss();
  });
  window.addEventListener('pagehide', syncReadOnFocusLoss);

  window.addEventListener('keydown', handleGlobalKeybinds, true);
  window.addEventListener('marblockchat:navigate', ev => {
    const route = ev.detail || {};
    if (!router || !route) return;
    router.navigate(route);
  });
  window.__MB_RENDER_CHROME = renderChrome;
  window.__MB_EDIT_LAST_MESSAGE__ = openEditLastMessageModal;
  renderChrome();
  await syncRoute(store.getState().route || initialRoute, true);
}

function handleGlobalKeybinds(ev) {
  if (ev.defaultPrevented || isEditableTarget(ev.target)) return;
  const prefs = getUserPrefs();
  const binds = prefs.keybinds || {};
  const entries = [
    ['mute', 'toggle-mic'],
    ['deafen', 'toggle-audio'],
    ['screen', 'toggle-screen'],
    ['disconnect', 'disconnect-voice']
  ];
  for (const [key, action] of entries) {
    if (matchesHotkey(ev, binds[key])) {
      ev.preventDefault();
      ev.stopPropagation();
      triggerVoiceAction(action);
      return;
    }
  }
}


function parseAuthResetToken() {
  try {
    const url = new URL(window.location.href);
    if (url.pathname.replace(/^\/+/, '') !== 'reset-password') return null;
    return String(url.searchParams.get('token') || '').trim() || null;
  } catch {
    return null;
  }
}

function clearAuthResetUrl() {
  try {
    history.replaceState(history.state, '', '/home');
  } catch {}
}

function renderAuthScreen() {
  let mode = 'login';
  let resetToken = parseAuthResetToken();
  const isDesktop = Boolean(window.mchatDesktop?.isDesktop);

  const render = () => {
    const loginHint = 'Correo electrónico';
    const registerHint = 'Nombre de usuario';
    const resetMode = mode === 'reset';
    document.getElementById('app').innerHTML = `
      <div class="auth-shell">
        <section class="auth-brand-panel">
          <div class="auth-brand-mark auth-brand-mark-logo">${renderLogoMarkup('auth-brand-logo')}</div>
          <div class="auth-copy">
            <h1>MarblockChat</h1>
            <p class="muted">Menos ruido. Más conversación.</p>
          </div>
          ${!isDesktop ? `
            <button type="button" class="auth-desktop-cta" id="desktop-download-btn">
              <span class="auth-desktop-cta-icon" aria-hidden="true">${renderIcon('download')}</span>
              <span class="auth-desktop-cta-copy">
                <strong>Descargar la app de escritorio</strong>
                <small>Último release oficial para Windows</small>
              </span>
            </button>
          ` : ''}
        </section>
        <section class="auth-card auth-card-single">
          <div class="auth-copy auth-copy-compact">
            <h1>${resetMode ? 'Restablecer contraseña' : mode === 'login' ? 'Entrar' : 'Crear cuenta'}</h1>
            <p class="muted">${resetMode ? 'Crea una nueva contraseña para tu cuenta' : mode === 'login' ? 'Accede a tu espacio' : 'Primero nombre de usuario y luego correo electrónico'}</p>
          </div>
          <form id="${resetMode ? 'reset' : mode}-form" class="auth-form auth-form-${resetMode ? 'reset' : mode}" novalidate>
            <div class="auth-fields">
              ${resetMode ? `
                <input name="password" type="password" placeholder="Nueva contraseña" autocomplete="new-password" minlength="6" required />
                <input name="password_confirm" type="password" placeholder="Confirmar contraseña" autocomplete="new-password" minlength="6" required />
              ` : ''}
              ${!resetMode && mode === 'register' ? `<input name="username" type="text" placeholder="${registerHint}" autocomplete="username" minlength="3" maxlength="24" required />` : ''}
              ${!resetMode ? `<input name="email" type="email" placeholder="${loginHint}" autocomplete="email" required />` : ''}
              ${!resetMode ? `<input name="password" type="password" placeholder="Contraseña" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" required />` : ''}
              ${!resetMode && mode === 'register' ? '<input name="password_confirm" type="password" placeholder="Confirmar contraseña" autocomplete="new-password" required />' : ''}
            </div>
            <div class="auth-error" id="auth-error" aria-live="polite"></div>
            <button type="submit" class="auth-primary">${resetMode ? 'Guardar nueva contraseña' : mode === 'login' ? 'Entrar' : 'Crear cuenta'}</button>
            ${resetMode ? '<button type="button" class="auth-switch" data-back-login>Volver al login</button>' : `
              <button type="button" class="auth-switch" data-auth-toggle>
                ${mode === 'login' ? '¿No tienes cuenta? Crear cuenta' : '¿Ya tienes cuenta? Entrar'}
              </button>
              ${mode === 'login' ? '<button type="button" class="auth-switch auth-switch-secondary" data-forgot-password>He olvidado mi contraseña</button>' : ''}
            `}
          </form>
        </section>
      </div>
    `;

    const form = document.getElementById(`${resetMode ? 'reset' : mode}-form`);
    const toggle = document.querySelector('[data-auth-toggle]');
    const forgotBtn = document.querySelector('[data-forgot-password]');
    const backLoginBtn = document.querySelector('[data-back-login]');
    const error = document.getElementById('auth-error');
    const usernameInput = form.querySelector('input[name="username"]');
    const emailInput = form.querySelector('input[name="email"]');
    const passwordInput = form.querySelector('input[name="password"]');
    const confirmInput = form.querySelector('input[name="password_confirm"]');
    const downloadBtn = document.getElementById('desktop-download-btn');

    const clearErrorState = () => {
      form.classList.remove('auth-form-error');
      [usernameInput, emailInput, passwordInput, confirmInput].forEach(input => input?.classList.remove('is-error'));
    };

    const handleDesktopDownload = async () => {
      if (!downloadBtn) return;
      const original = downloadBtn.innerHTML;
      downloadBtn.disabled = true;
      downloadBtn.classList.add('is-loading');
      downloadBtn.innerHTML = '<span class="auth-desktop-cta-copy"><strong>Buscando última versión…</strong><small>Abriendo el instalador más reciente</small></span>';
      try {
        const response = await fetch('https://api.github.com/repos/marquetas/MChat-Installer/releases/latest', {
          headers: { 'Accept': 'application/vnd.github+json' }
        });
        if (!response.ok) throw new Error(`GitHub release lookup failed: ${response.status}`);
        const release = await response.json();
        const assets = Array.isArray(release?.assets) ? release.assets : [];
        const installer = assets.find(asset => {
          const name = String(asset?.name || '').toLowerCase();
          return name.endsWith('.exe') || name.endsWith('.msi');
        }) || assets.find(asset => {
          const name = String(asset?.name || '').toLowerCase();
          return !name.endsWith('.yml') && !name.endsWith('.blockmap');
        });
        const downloadUrl = installer?.browser_download_url;
        if (!downloadUrl) throw new Error('No installer asset found in latest release');
        window.location.assign(downloadUrl);
      } catch (err) {
        error.textContent = 'No se pudo abrir la descarga de escritorio.';
      } finally {
        if (downloadBtn) {
          downloadBtn.disabled = false;
          downloadBtn.classList.remove('is-loading');
          downloadBtn.innerHTML = original;
        }
      }
    };

    const openForgotPasswordModal = () => {
      openModal({
        title: 'Recuperar contraseña',
        content: `
          <form class="modal-form auth-form auth-form-reset" id="password-reset-request-form">
            <div class="field">
              <label>Correo electrónico</label>
              <input name="email" type="email" placeholder="correo@ejemplo.com" autocomplete="email" required />
            </div>
            <div class="modal-error" id="password-reset-request-error" aria-live="polite"></div>
            <button type="submit" class="modal-primary">Enviar enlace</button>
            <p class="muted" style="margin:0;font-size:12px;line-height:1.5">Si la cuenta existe, recibirás un enlace que caduca en 15 minutos.</p>
          </form>
        `
      });
      const modalForm = document.getElementById('password-reset-request-form');
      const modalError = document.getElementById('password-reset-request-error');
      modalForm?.addEventListener('submit', async ev => {
        ev.preventDefault();
        modalError.textContent = '';
        const body = Object.fromEntries(new FormData(modalForm).entries());
        try {
          await api.requestPasswordReset({ email: body.email });
          closeModal();
          pushToast('Si la cuenta existe, te hemos enviado un enlace de recuperación.', 'success');
        } catch (err) {
          modalError.textContent = String(err?.message || 'No se pudo enviar el correo');
        }
      });
    };

    if (downloadBtn) downloadBtn.onclick = handleDesktopDownload;
    if (toggle) toggle.onclick = () => { mode = mode === 'login' ? 'register' : 'login'; render(); };
    if (forgotBtn) forgotBtn.onclick = openForgotPasswordModal;
    if (backLoginBtn) backLoginBtn.onclick = () => {
      resetToken = null;
      clearAuthResetUrl();
      mode = 'login';
      render();
    };

    form.onsubmit = async ev => {
      ev.preventDefault();
      error.textContent = '';
      clearErrorState();
      const body = Object.fromEntries(new FormData(form).entries());
      try {
        if (resetMode) {
          if (!resetToken) throw new Error('Enlace de recuperación inválido o caducado');
          if ((body.password || '') !== (body.password_confirm || '')) {
            throw new Error('Las contraseñas no coinciden');
          }
          await api.confirmPasswordReset({ token: resetToken, password: body.password });
          pushToast('Contraseña actualizada. Ya puedes entrar.', 'success');
          resetToken = null;
          clearAuthResetUrl();
          mode = 'login';
          render();
          return;
        }
        if (mode === 'register') {
          if (!String(body.username || '').trim()) throw new Error('El nombre de usuario es obligatorio');
          if (String(body.username || '').trim().length < 3) throw new Error('El nombre de usuario debe tener al menos 3 caracteres');
          if ((body.password || '') !== (body.password_confirm || '')) {
            throw new Error('Las contraseñas no coinciden');
          }
          if (!String(body.email || '').trim()) throw new Error('El correo electrónico es obligatorio');
          await api.register({ username: body.username, email: body.email, password: body.password });
        } else {
          if (!String(body.email || '').trim()) throw new Error('El correo electrónico es obligatorio');
          await api.login({ email: body.email, password: body.password });
        }
        location.reload();
      } catch (err) {
        const message = String(err?.message || '');
        const lowered = message.toLowerCase();
        if (lowered.includes('invalid credentials') || lowered.includes('usuario o contraseña incorrectos') || lowered.includes('correo o contraseña incorrectos')) {
          error.textContent = 'Correo o contraseña incorrectos';
          form.classList.add('auth-form-error');
          emailInput?.classList.add('is-error');
          passwordInput?.classList.add('is-error');
        } else if (lowered.includes('passwords do not match') || lowered.includes('las contraseñas no coinciden')) {
          error.textContent = 'Las contraseñas no coinciden';
          form.classList.add('auth-form-error');
          passwordInput?.classList.add('is-error');
          confirmInput?.classList.add('is-error');
        } else if (lowered.includes('nombre de usuario') || lowered.includes('invalid username')) {
          error.textContent = message;
          form.classList.add('auth-form-error');
          usernameInput?.classList.add('is-error');
        } else {
          error.textContent = message || 'Ha ocurrido un error';
          form.classList.add('auth-form-error');
          if (resetMode && lowered.includes('token')) {
            resetToken = null;
            clearAuthResetUrl();
          }
        }
      }
    };
  };
  render();
}

function getUserProfileSnapshot(userId, fallback = {}) {
  const state = store.getState();
  const currentUser = state.user?.id === userId ? state.user : null;
  const friend = (state.friends?.friends || []).find(row => String(row.id || row.other_id || '') === String(userId || '')) || null;
  const serverMember = (state.servers || [])
    .flatMap(server => (server.members || []).map(member => ({ server, member })))
    .find(({ member }) => String(member?.id || '') === String(userId || ''));
  const dm = (state.dms || []).find(row => String(row.other_id || '') === String(userId || '')) || null;
  const presence = state.presences?.[userId] || null;
  const source = currentUser || friend || serverMember?.member || dm || fallback || {};
  return {
    id: source.id || source.other_id || userId,
    username: source.username || source.other_username || fallback.username || 'Usuario',
    tag: source.tag || source.other_tag || fallback.tag || '',
    avatar_url: source.avatar_url || source.other_avatar || fallback.avatar_url || '',
    bio: source.bio || source.other_bio || fallback.bio || '',
    status: (presence?.status || source.status || source.other_status || fallback.status || 'offline').toLowerCase()
  };
}

function insertComposerText(text) {
  const input = document.getElementById('composer-input');
  if (!input) return false;
  const start = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
  const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : start;
  const value = input.value;
  input.value = `${value.slice(0, start)}${text}${value.slice(end)}`;
  const cursor = start + text.length;
  input.focus();
  input.setSelectionRange(cursor, cursor);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

function closeUserFlyout() {
  const root = document.getElementById('flyout-root');
  if (root) root.innerHTML = '';
}

function openUserFlyout(user, x = 0, y = 0) {
  const root = document.getElementById('flyout-root');
  if (!root || !user) return;
  const state = store.getState();
  const snapshot = getUserProfileSnapshot(user.id, user);
  const top = Math.max(16, Math.min(y, window.innerHeight - 420));
  const left = Math.max(16, Math.min(x, window.innerWidth - 340));
  const bannerUrl = safeMediaUrl(snapshot.avatar_url);
  const avatarUrl = safeMediaUrl(snapshot.avatar_url);
  const displayName = formatDisplayName(snapshot);
  const displayTag = formatSecondaryTag(snapshot);
  const isSelf = String(snapshot.id || '') === String(state.user?.id || '');
  const isFriend = (state.friends?.friends || []).some(row => String(row.id || row.other_id || '') === String(snapshot.id || ''));
  const hasOutgoingFriendRequest = (state.friends?.outgoing || []).some(row => String(row.to_user_id || row.id || '') === String(snapshot.id || ''));
  const canSendFriendRequest = !isSelf && !isFriend;
  const friendHandle = getFriendHandleString(snapshot);
  root.innerHTML = `
    <div class="flyout-backdrop"></div>
    <div class="user-flyout" style="left:${left}px; top:${top}px;">
      <div class="user-flyout-banner ${bannerUrl ? 'has-image' : ''}"${bannerUrl ? ` style="--flyout-banner-image:url('${escapeHtml(bannerUrl)}')"` : ''}>
        <div class="user-flyout-banner-overlay"></div>
        <div class="user-flyout-head">
          <div class="user-flyout-profile">
            ${avatarMarkup(snapshot, 52, { showStatusDot: false, className: 'user-flyout-avatar' })}
            <div class="user-flyout-meta">
              <div class="identity-line user-flyout-name-line">
                <strong>${escapeHtml(displayName)}</strong>
                ${displayTag ? `<span class="identity-tag">#${escapeHtml(displayTag)}</span>` : ''}
              </div>
              <span class="user-flyout-status">${snapshot.status}</span>
            </div>
          </div>
          <button type="button" class="icon-btn" data-flyout-close aria-label="Cerrar">${renderIcon('close')}</button>
        </div>
      </div>
      <div class="user-flyout-body">
        <div class="user-flyout-bio">${snapshot.bio ? escapeHtml(snapshot.bio) : '<span class="muted">Sin bio disponible.</span>'}</div>
        ${!isSelf ? `
          <label class="field user-flyout-field user-flyout-dm-field">
            <span>Mensaje directo rápido</span>
            <div class="user-flyout-dm-composer">
              <textarea id="user-flyout-dm" rows="1" placeholder="Escribe un MD..."></textarea>
              <button type="button" class="user-flyout-dm-send" data-flyout-action="send-dm" aria-label="Enviar mensaje" title="Enviar mensaje">${renderIcon('send')}</button>
            </div>
          </label>
        ` : ''}
        <div class="user-flyout-actions">
          <button type="button" class="ghost-btn" data-flyout-action="mention">Mencionar</button>
          ${!isSelf ? `<button type="button" class="ghost-btn" data-flyout-action="dm">Abrir DM</button>` : ''}
          ${canSendFriendRequest ? `<button type="button" class="ghost-btn user-flyout-friend-btn icon-only ${hasOutgoingFriendRequest ? 'is-pending' : ''}" data-flyout-action="friend" ${hasOutgoingFriendRequest ? 'disabled aria-disabled="true"' : ''} aria-label="${hasOutgoingFriendRequest ? 'Solicitud ya enviada' : 'Añadir amigo'}" title="${hasOutgoingFriendRequest ? 'Solicitud ya enviada' : 'Añadir amigo'}">${renderIcon('user-plus')}</button>` : ''}
        </div>
      </div>
    </div>
  `;
  const closeBtn = root.querySelector('[data-flyout-close]');
  const backdrop = root.querySelector('.flyout-backdrop');
  const input = root.querySelector('#user-flyout-dm');
  const sendDm = async () => {
    if (isSelf) return;
    const text = String(input?.value || '').trim();
    if (!text) return;
    try {
      await api.sendDmMessage(snapshot.id, { content: text, clientSocketId: window.__MB_SOCKET_ID || null });
      closeUserFlyout();
      router.navigate({ view: 'dm', dmUserId: snapshot.id, dmId: null });
      pushToast({ title: 'Mensaje enviado', subtitle: `DM con ${displayName}` }, 'success');
    } catch (err) {
      pushToast(err.message, 'error');
    }
  };
  closeBtn?.addEventListener('click', closeUserFlyout);
  backdrop?.addEventListener('click', closeUserFlyout);
  input?.addEventListener('keydown', ev => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      ev.stopPropagation();
      void sendDm();
    }
  });
  root.querySelector('[data-flyout-action="mention"]')?.addEventListener('click', () => {
    insertComposerText(`@${displayName} `);
    closeUserFlyout();
  });
  root.querySelector('[data-flyout-action="dm"]')?.addEventListener('click', () => {
    closeUserFlyout();
    router.navigate({ view: 'dm', dmUserId: snapshot.id, dmId: null });
  });
  root.querySelector('[data-flyout-action="friend"]')?.addEventListener('click', async () => {
    const button = root.querySelector('[data-flyout-action="friend"]');
    try {
      if (isSelf || isFriend || hasOutgoingFriendRequest) return;
      if (button) {
        button.disabled = true;
        button.classList.add('is-pending');
      }
      await api.sendFriendRequest({ username: friendHandle, userId: snapshot.id, message: '' });
      const freshFriends = await api.friendsHome().catch(() => null);
      if (freshFriends) store.setState({ friends: freshFriends });
      pushToast({ title: 'Solicitud enviada', subtitle: `Amistad enviada a ${displayName}` }, 'success');
      closeUserFlyout();
    } catch (err) {
      if (button) {
        button.disabled = false;
        button.classList.remove('is-pending');
      }
      pushToast(err.message, 'error');
    }
  });
  root.querySelector('[data-flyout-action="send-dm"]')?.addEventListener('click', () => { void sendDm(); });

  requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(root));
}

function openUserContextMenu(user, x, y) {
  const snapshot = getUserProfileSnapshot(user.id, user);
  const displayName = formatDisplayName(snapshot);
  const isSelf = String(snapshot.id || '') === String(store.getState().user?.id || '');
  const isFriend = (store.getState().friends?.friends || []).some(row => String(row.id || row.other_id || '') === String(snapshot.id || ''));
  openContextMenu([
    { label: 'Ver perfil', onClick: () => openUserFlyout(snapshot, x, y) },
    ...(!isSelf ? [{ label: 'Enviar mensaje directo', onClick: () => router.navigate({ view: 'dm', dmUserId: snapshot.id, dmId: null }) }] : []),
    ...(!isSelf && isFriend ? [{ label: 'Eliminar amigo', danger: true, onClick: () => { void removeFriendAndRefresh(snapshot, { closeFlyout: false }); } }] : []),
    { label: 'Mencionar', onClick: () => insertComposerText(`@${displayName} `) },
    { label: 'Silenciar usuario', onClick: () => pushToast('Silenciar usuario estará disponible más adelante', 'info') },
    { label: 'Bloquear', onClick: () => pushToast('Bloqueo de usuario estará disponible más adelante', 'info') }
  ], x, y);
}

function openVoiceParticipantContextMenu(user, x, y) {
  const snapshot = getUserProfileSnapshot(user.id, user);
  const currentUserId = store.getState().user?.id;
  const isSelf = String(snapshot.id || '') === String(currentUserId || '');
  const voicePrefs = voiceManager?.getParticipantAudioPrefs?.(snapshot.id) || { muted: false, volume: 1 };
  const muted = Boolean(voicePrefs.muted);
  const volume = Number.isFinite(Number(voicePrefs.volume)) ? Number(voicePrefs.volume) : 1;
  const items = [
    { label: 'Ver perfil', onClick: () => openUserFlyout(snapshot, x, y) }
  ];
  if (!isSelf) {
    items.push({ type: 'toggle', label: muted ? 'Quitar silencio' : 'Silenciar en mi lado', checked: muted, onClick: () => voiceManager?.setParticipantMuted?.(snapshot.id, !muted) });
    items.push({ type: 'range', label: 'Volumen', value: volume, min: 0, max: 1, step: 0.01, valueLabel: `${Math.round(volume * 100)}%`, onInput: next => voiceManager?.setParticipantVolume?.(snapshot.id, next) });
  }
  items.push({ label: 'Bloquear', onClick: () => pushToast('Bloqueo de usuario estará disponible más adelante', 'info') });
  openContextMenu(items, x, y);
}



function getEventTargetFromPath(ev, selector) {
  if (!ev) return null;
  const direct = ev.target?.closest?.(selector);
  if (direct) return direct;
  const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
  for (const node of path) {
    if (node && typeof node.matches === 'function' && node.matches(selector)) return node;
  }
  return null;
}

function openMediaViewer({ src, title = 'Imagen', downloadName = '' }) {
  const safeSrc = safeMediaUrl(src);
  if (!safeSrc) {
    pushToast('No se pudo abrir la imagen', 'error');
    return;
  }
  const safeTitle = escapeHtml(title || 'Imagen');
  const fallbackName = String(downloadName || title || 'imagen').trim().replace(/[\/:*?"<>|]+/g, '_') || 'imagen';
  const safeDownloadName = escapeHtml(fallbackName);
  openModal({
    title: title || 'Imagen',
    content: `
      <div class="media-viewer-modal">
        <div class="media-viewer-stage" aria-label="Visualizador de imagen">
          <img class="media-viewer-image" src="${escapeHtml(safeSrc)}" alt="${safeTitle}" draggable="false">
        </div>
        <div class="media-viewer-actions">
          <a class="modal-primary media-viewer-download" href="${escapeHtml(safeSrc)}" download="${safeDownloadName}" target="_blank" rel="noreferrer noopener">${renderIcon('download')} Descargar</a>
        </div>
      </div>
    `
  });

  requestAnimationFrame(() => {
    const modal = document.querySelector('.modal-card.is-media-viewer');
    const stage = modal?.querySelector('.media-viewer-stage');
    const image = stage?.querySelector('.media-viewer-image');
    if (!stage || !image) return;

    const state = {
      zoom: 1,
      panX: 0,
      panY: 0,
      dragging: false,
      lastX: 0,
      lastY: 0,
      baseW: 0,
      baseH: 0
    };

    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

    const applyBounds = () => {
      const stageRect = stage.getBoundingClientRect();
      const zoomedW = state.baseW * state.zoom;
      const zoomedH = state.baseH * state.zoom;
      const limitX = Math.max(0, (zoomedW - stageRect.width) / 2);
      const limitY = Math.max(0, (zoomedH - stageRect.height) / 2);
      state.panX = clamp(state.panX, -limitX, limitX);
      state.panY = clamp(state.panY, -limitY, limitY);
      image.style.width = `${state.baseW}px`;
      image.style.height = `${state.baseH}px`;
      image.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
      image.style.cursor = state.zoom > 1 ? (state.dragging ? 'grabbing' : 'grab') : 'default';
      image.style.maxWidth = 'none';
      image.style.maxHeight = 'none';
      image.style.willChange = 'transform';
    };

    const fitToStage = () => {
      const stageRect = stage.getBoundingClientRect();
      const naturalW = Number(image.naturalWidth || 0);
      const naturalH = Number(image.naturalHeight || 0);
      if (!naturalW || !naturalH || !stageRect.width || !stageRect.height) return;
      const portrait = naturalH > naturalW;
      stage.classList.toggle('is-portrait', portrait);
      stage.classList.toggle('is-landscape', !portrait);
      const fitScale = Math.min(stageRect.width / naturalW, stageRect.height / naturalH);
      state.baseW = Math.max(1, naturalW * fitScale);
      state.baseH = Math.max(1, naturalH * fitScale);
      state.zoom = 1;
      state.panX = 0;
      state.panY = 0;
      applyBounds();
    };

    const onPointerDown = ev => {
      if (state.zoom <= 1 || (ev.button != null && ev.button !== 0)) return;
      state.dragging = true;
      state.lastX = ev.clientX;
      state.lastY = ev.clientY;
      stage.setPointerCapture?.(ev.pointerId);
      ev.preventDefault();
    };

    const onPointerMove = ev => {
      if (!state.dragging) return;
      state.panX += ev.clientX - state.lastX;
      state.panY += ev.clientY - state.lastY;
      state.lastX = ev.clientX;
      state.lastY = ev.clientY;
      applyBounds();
      ev.preventDefault();
    };

    const onPointerUp = ev => {
      if (!state.dragging) return;
      state.dragging = false;
      try { stage.releasePointerCapture?.(ev?.pointerId); } catch {}
      applyBounds();
    };

    const onWheel = ev => {
      ev.preventDefault();
      const delta = ev.deltaY > 0 ? -0.08 : 0.08;
      state.zoom = clamp(Number((state.zoom + delta).toFixed(2)), 1, 3.2);
      if (state.zoom === 1) {
        state.panX = 0;
        state.panY = 0;
      }
      applyBounds();
    };

    image.addEventListener('dragstart', ev => { ev.preventDefault(); ev.stopPropagation(); });
    stage.addEventListener('pointerdown', onPointerDown);
    stage.addEventListener('pointermove', onPointerMove);
    stage.addEventListener('pointerup', onPointerUp);
    stage.addEventListener('pointercancel', onPointerUp);
    stage.addEventListener('pointerleave', onPointerUp);
    stage.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('resize', fitToStage);

    if (image.complete && image.naturalWidth) {
      fitToStage();
    } else {
      image.addEventListener('load', fitToStage, { once: true });
    }

    const observer = new MutationObserver(() => {
      if (!document.body.contains(modal)) {
        window.removeEventListener('resize', fitToStage);
        stage.removeEventListener('pointerdown', onPointerDown);
        stage.removeEventListener('pointermove', onPointerMove);
        stage.removeEventListener('pointerup', onPointerUp);
        stage.removeEventListener('pointercancel', onPointerUp);
        stage.removeEventListener('pointerleave', onPointerUp);
        stage.removeEventListener('wheel', onWheel);
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

function bindDmTargets(root = document) {
  const targets = root.querySelectorAll('[data-nav="dm"], [data-action="open-dm"], [data-dm-user-id]:not([data-action])');
  for (const el of targets) {
    if (el.__mbDmBound) continue;
    el.__mbDmBound = true;
    const open = ev => {
      const dmUserId = el.dataset.dmUserId;
      if (!dmUserId) return;
      ev.preventDefault();
      ev.stopPropagation();
      router?.navigate({ view: 'dm', dmUserId, dmId: el.dataset.dmId || null });
    };
    el.addEventListener('click', open);
    el.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ') open(ev);
    });
  }
}

function bindEvents() {

  const app = document.getElementById('app');

  app.addEventListener('click', async ev => {
    const downloadAction = ev.target.closest('[data-download-url]');
    if (downloadAction) {
      ev.preventDefault();
      ev.stopPropagation();
      const url = safeMediaUrl(downloadAction.dataset.downloadUrl || '');
      if (!url) return;
      const name = String(downloadAction.dataset.downloadName || 'download').trim() || 'download';
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = name;
      anchor.rel = 'noreferrer noopener';
      anchor.target = '_blank';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      requestAnimationFrame(() => anchor.remove());
      return;
    }
    const imageAttachment = ev.target.closest('.message-image-attachment-link, .message-image-attachment-img, .message-image-attachment');
    if (imageAttachment) {
      ev.preventDefault();
      ev.stopPropagation();
      const link = imageAttachment.closest('.message-image-attachment-link') || imageAttachment;
      const src = link.dataset.mediaViewerSrc || link.getAttribute('href') || link.querySelector?.('img')?.src || '';
      const title = link.dataset.mediaViewerTitle || link.querySelector?.('img')?.alt || 'Imagen';
      openMediaViewer({ src, title, downloadName: title });
      return;
    }
    const replyTarget = ev.target.closest('.message-reply-preview, .message-replied-banner');
    if (replyTarget) {
      const replyId = replyTarget.dataset.replyTargetId;
      if (replyId) {
        const target = document.querySelector(`[data-message-id="${CSS.escape(String(replyId))}"]`);
        target?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        target?.classList?.add('is-flash-target');
        setTimeout(() => target?.classList?.remove('is-flash-target'), 1400);
      }
      return;
    }
    const userTarget = ev.target.closest('.message-user-trigger, .member-row[data-user-id], .request-card[data-user-id]');
    if (userTarget) {
      const userId = userTarget.dataset.userId;
      if (userId) {
        const snapshot = getUserProfileSnapshot(userId, {
          username: userTarget.dataset.userUsername || 'Usuario',
          tag: userTarget.dataset.userTag || '',
          avatar_url: userTarget.dataset.userAvatar || '',
          bio: userTarget.dataset.userBio || '',
          status: userTarget.dataset.userStatus || 'offline'
        });
        openUserFlyout(snapshot, ev.clientX, ev.clientY);
        return;
      }
    }
    const nav = ev.target.closest('[data-nav]');
    if (nav) {
      const type = nav.dataset.nav;
      if (type === 'home') {
        router.navigate({ view: 'home' });
        return;
      }
      if (type === 'server') {
        router.navigate({
          view: 'server',
          serverId: nav.dataset.serverId,
          channelId: nav.dataset.channelId || (store.getState().servers.find(s => s.id === nav.dataset.serverId)?.channels?.find(c => c.type === 'text')?.id || null)
        });
        return;
      }
      if (type === 'dm') {
        router.navigate({ view: 'dm', dmUserId: nav.dataset.dmUserId, dmId: nav.dataset.dmId || null });
        return;
      }
    }

    const channel = ev.target.closest('[data-channel-id]');
    if (channel) {
      const route = store.getState().route;
      router.navigate({ view: 'server', serverId: route.serverId, channelId: channel.dataset.channelId });
      return;
    }

    const dm = getEventTargetFromPath(ev, '[data-dm-user-id]');
    if (dm) {
      router.navigate({ view: 'dm', dmUserId: dm.dataset.dmUserId, dmId: dm.dataset.dmId || null });
      return;
    }

    const joinInviteBtn = ev.target.closest('[data-join-invite]');
    if (joinInviteBtn) {
      ev.preventDefault();
      const code = String(joinInviteBtn.dataset.joinInvite || '').trim();
      if (!code) return;
      try {
        const response = await api.joinInvite(code);
        const joined = response.server ? { ...response.server, channels: response.channels || [], members: response.members || [] } : null;
        if (!joined) throw new Error('Invite join failed');
        const servers = [...(store.getState().servers || []).filter(s => s.id !== joined.id), joined];
        store.setState({ servers });
        const fallback = (joined.channels || []).find(ch => ch.type === 'text') || (joined.channels || [])[0] || null;
        router.navigate(fallback ? { view: 'server', serverId: joined.id, channelId: fallback.id } : { view: 'home' });
        pushToast('Te has unido al servidor', 'success');
      } catch (err) {
        pushToast(err.message, 'error');
      }
      return;
    }

    const action = ev.target.closest('[data-action]');
    if (action) {
      const type = action.dataset.action;
      if (type === 'open-friends-page') return router.navigate({ view: 'friends' });
        if (type === 'set-home-tab') {
          const tab = action.dataset.tab || 'all';
          store.setState({ ui: { ...store.getState().ui, activeHomeTab: tab } });
          renderChrome();
          return;
        }
      if (type === 'open-dm') {
        const dmUserId = action.dataset.dmUserId;
        if (!dmUserId) return;
        router.navigate({ view: 'dm', dmUserId, dmId: action.dataset.dmId || null });
        return;
      }
      if (type === 'set-friends-tab') {
        const tab = action.dataset.tab || 'incoming';
        store.setState({ ui: { ...store.getState().ui, activeFriendsTab: tab } });
        renderChrome();
        return;
      }
      if (type === 'open-add-friend') return openAddFriendModal();
      if (type === 'open-server-menu') {
        return openContextMenu([
          { label: 'Crear un servidor nuevo', onClick: openCreateServerModal },
          { label: 'Unirse a un servidor mediante enlace', onClick: openJoinServerModal }
        ], ev.clientX, ev.clientY);
      }
      if (type === 'open-server-invite') {
        const serverId = action.dataset.serverId || store.getState().route.serverId;
        if (!serverId) return;
        try {
          const invite = await api.createInvite(serverId, { maxUses: 0 });
          pushToast(`Invitación creada: ${invite.invite.code}`, 'success');
          const { openInviteModal } = await import('./components/chatView.js');
          await openInviteModal(serverId, invite);
        } catch (err) {
          pushToast(err.message, 'error');
        }
        return;
      }
      if (type === 'open-global-search') return openGlobalSearchModal();
      if (type === 'open-settings') return openSettingsModal();
      if (type === 'create-channel') return openCreateChannelModal();
      if (type === 'open-server-actions') {
        const serverId = store.getState().route.serverId;
        const server = store.getState().servers.find(s => String(s.id || '') === String(serverId || ''));
        if (!server) return;
        const currentUserId = store.getState().user?.id;
        const member = (server.members || []).find(m => String(m.id || '') === String(currentUserId || ''));
        const role = String(member?.role_name || '').toLowerCase();
        const canCreate = String(server.owner_id || '') === String(currentUserId || '') || role === 'admin' || role === 'ayudante';
        const canDelete = String(server.owner_id || '') === String(currentUserId || '') || role === 'admin';
        const canLeave = String(server.owner_id || '') !== String(currentUserId || '');
        const items = [];
        if (canCreate) {
          items.push({ label: 'Crear canal de texto', onClick: () => openCreateChannelModal('text') });
          items.push({ label: 'Crear canal de voz', onClick: () => openCreateChannelModal('voice') });
          items.push({ label: 'Ajustes del servidor', onClick: () => openServerSettingsModal(serverId) });
        }
        if (canDelete) items.push({ label: 'Eliminar servidor', danger: true, onClick: () => confirmDeleteServer(serverId) });
        if (canLeave) items.push({ label: 'Salir del servidor', danger: true, onClick: () => confirmLeaveServer(serverId) });
        openContextMenu(items, window.innerWidth / 2, 120);
        return;
      }
      if (type === 'copy-user-tag') {
        const handle = action.dataset.handle || `${store.getState().user?.username || 'Usuario'}#${String(store.getState().user?.tag || '0000')}`;
        try {
          await navigator.clipboard.writeText(handle);
          pushToast('Tag copiado al portapapeles', 'success');
        } catch {
          pushToast('No se pudo copiar el tag', 'error');
        }
        return;
      }
      if (type === 'logout') return logout();
      if (type === 'toggle-mic' || type === 'toggle-audio' || type === 'toggle-screen' || type === 'toggle-camera' || type === 'disconnect-voice') {
        await triggerVoiceAction(type);
        return;
      }
      if (type === 'accept-request' || type === 'reject-request') {
        const id = action.dataset.id;
        try {
          action.disabled = true;
          if (type === 'accept-request') {
            const result = await api.acceptFriendRequest(id);
            const currentUserId = store.getState().user?.id;
            if (result?.dm) {
              const normalizedDm = normalizeDmRecord(result.dm, currentUserId, result.friendA, result.friendB);
              const currentDms = store.getState().dms || [];
              const withoutSame = currentDms.filter(dm => String(dm.id || '') !== String(normalizedDm.id || '') && String(dm.other_id || '') !== String(normalizedDm.other_id || ''));
              store.setState({ dms: [normalizedDm, ...withoutSame] });
            }
          }
          if (type === 'reject-request') await api.rejectFriendRequest(id);
        } catch (err) {
          action.disabled = false;
          pushToast(err.message, 'error');
        }
        return;
      }
    }
  }, true);

  app.addEventListener('dragstart', ev => {
    const imageNode = ev.target.closest('.message-image-attachment-link, .message-image-attachment-img, .message-image-attachment');
    if (imageNode) {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = 'none';
        ev.dataTransfer.dropEffect = 'none';
        try { ev.dataTransfer.setData('text/plain', ''); } catch {}
      }
    }
  }, true);


  app.addEventListener('submit', async ev => {
    const form = ev.target.closest('#friends-add-form');
    if (form) {
      ev.preventDefault();
      const error = form.querySelector('#friends-add-error');
      const submit = form.querySelector('.friends-add-submit');
      const body = Object.fromEntries(new FormData(form).entries());
      try {
        await submitFriendRequest(body.username, { submitBtn: submit, errorEl: error, clearOnSuccess: true });
        form.reset();
      } catch (err) {
        if (error && !error.textContent) error.textContent = err.message;
      }
      return;
    }
  });
  app.addEventListener('change', async ev => {
    const status = ev.target.closest('[data-action="change-status"]');
    if (status) {
      try {
        const data = await api.updateProfile({ status: status.value });
        store.setState({ user: data.user });
        renderChrome();
      } catch (err) {
        pushToast(err.message, 'error');
      }
    }
  });

  window.addEventListener('marblockchat:voice-participant-context', ev => {
    const { user, x, y } = ev.detail || {};
    if (!user) return;
    openVoiceParticipantContextMenu(user, x, y);
  });

  document.addEventListener('contextmenu', ev => {
    const userTarget = getEventTargetFromPath(ev, '.message-user-trigger, .member-row[data-user-id], .request-card[data-user-id]');
    if (userTarget) {
      ev.preventDefault();
      const userId = userTarget.dataset.userId;
      if (!userId) return;
      const snapshot = getUserProfileSnapshot(userId, {
        username: userTarget.dataset.userUsername || 'Usuario',
        tag: userTarget.dataset.userTag || '',
        avatar_url: userTarget.dataset.userAvatar || '',
        bio: userTarget.dataset.userBio || '',
        status: userTarget.dataset.userStatus || 'offline'
      });
      openUserContextMenu(snapshot, ev.clientX, ev.clientY);
      return;
    }

    const messageNode = getEventTargetFromPath(ev, '[data-message-id]');
    if (messageNode) {
      ev.preventDefault();
      const messageId = messageNode.dataset.messageId;
      const message = findCurrentMessageById(messageId);
      if (!message) return;
      const route = store.getState().route;
      const state = store.getState();
      const currentUserId = state.user?.id;
      const server = route.view === 'server' ? state.servers.find(s => String(s.id || '') === String(route.serverId || '')) : null;
      const member = server ? (server.members || []).find(m => String(m.id || '') === String(currentUserId || '')) : null;
      const role = String(member?.role_name || '').toLowerCase();
      const isOwner = String(server?.owner_id || '') === String(currentUserId || '');
      const canManageMessages = route.view === 'server' && (isOwner || role === 'admin' || role === 'ayudante');
      const isOwn = String(message.sender_id || '') === String(currentUserId || '');
      const items = [
        { label: 'Copiar mensaje', onClick: async () => { try { await navigator.clipboard.writeText(String(message.content || '')); pushToast('Mensaje copiado', 'success'); } catch { pushToast('No se pudo copiar', 'error'); } } }
      ];
      items.push({ label: 'Responder', onClick: () => { setComposerReplyTarget(message); document.getElementById('composer-input')?.focus(); } });
      if (isOwn) items.push({ label: 'Editar mensaje', onClick: () => openEditMessageModal(message) });
      if (isOwn || canManageMessages) items.push({ label: 'Eliminar mensaje', danger: true, onClick: () => confirmDeleteMessage(message) });
      openContextMenu(items, ev.clientX, ev.clientY);
      return;
    }
    const voiceParticipant = getEventTargetFromPath(ev, '.voice-room-participant-pill[data-user-id], .voice-room-tile[data-user-id]');
    if (voiceParticipant) {
      ev.preventDefault();
      const snapshot = getUserProfileSnapshot(voiceParticipant.dataset.userId, {
        username: voiceParticipant.dataset.userUsername || 'Usuario',
        avatar_url: voiceParticipant.dataset.userAvatar || '',
        status: voiceParticipant.dataset.userStatus || 'offline',
        tag: voiceParticipant.dataset.userTag || ''
      });
      openVoiceParticipantContextMenu(snapshot, ev.clientX, ev.clientY);
      return;
    }

    const channelNode = getEventTargetFromPath(ev, '[data-channel-id]');
    if (channelNode && store.getState().route.view === 'server') {
      ev.preventDefault();
      const serverId = store.getState().route.serverId;
      const channelId = channelNode.dataset.channelId;
      const access = getServerAccess(serverId);
      const channel = access.server?.channels?.find(ch => ch.id === channelId);
      if (!channel) return;
      const items = [
        { label: 'Abrir', onClick: () => router.navigate({ view: 'server', serverId, channelId }) }
      ];
      if (access.canDeleteChannel) items.push({ label: 'Eliminar canal', danger: true, onClick: () => confirmDeleteChannel(serverId, channelId) });
      openContextMenu(items, ev.clientX, ev.clientY);
      return;
    }

    const dm = getEventTargetFromPath(ev, '[data-dm-user-id]');
    if (dm) {
      ev.preventDefault();
      const otherUserId = dm.dataset.dmUserId;
      const dmId = dm.dataset.dmId || null;
      openContextMenu([
        { label: 'Abrir', onClick: () => router.navigate({ view: 'dm', dmUserId: otherUserId, dmId }) },
        { label: 'Eliminar DM', danger: true, onClick: async () => {
          try {
            const state = store.getState();
            const dmRecord = (state.dms || []).find(row => String(row.other_id || '') === String(otherUserId));
            const targetDmId = dmRecord?.id || dmId || null;
            await api.deleteDm(otherUserId);
            const nextDms = (state.dms || []).filter(row => String(row.other_id || '') !== String(otherUserId));
            const nextUnread = (state.unread || []).filter(row => !(row.conversation_type === 'dm' && String(row.conversation_id || '') === String(targetDmId || '')));
            conversationStore.clearConversation('dmMessages', otherUserId);
            store.setState({ dms: nextDms, unread: nextUnread });
            if (state.route.view === 'dm' && String(state.route.dmUserId || '') === String(otherUserId)) {
              router.navigate({ view: 'home' });
            }
            pushToast('DM eliminado', 'success');
          } catch (err) {
            pushToast(err.message, 'error');
          }
        } },
        { label: 'Cerrar', onClick: () => closeContextMenu() }
      ], ev.clientX, ev.clientY);
      return;
    }
    const serverPill = ev.target.closest('[data-server-id]');
    if (serverPill) {
      ev.preventDefault();
      const serverId = serverPill.dataset.serverId;
      const server = store.getState().servers.find(s => String(s.id || '') === String(serverId || ''));
      if (!server) return;
      const state = store.getState();
      const member = (server.members || []).find(m => String(m.id || '') === String(state.user?.id || ''));
      const role = String(member?.role_name || '').toLowerCase();
      const canCreate = String(server.owner_id || '') === String(state.user?.id || '') || role === 'admin' || role === 'ayudante';
      const canDelete = String(server.owner_id || '') === String(state.user?.id || '') || role === 'admin';
      const canLeave = String(server.owner_id || '') !== String(state.user?.id || '');
      const items = [
        { label: 'Abrir', onClick: () => router.navigate({ view: 'server', serverId, channelId: server.channels?.find(c => c.type === 'text')?.id || server.channels?.[0]?.id || null }) },
        { label: 'Crear invitación', onClick: async () => { try { await api.createInvite(serverId, { maxUses: 0 }); pushToast('Invitación creada', 'success'); } catch (err) { pushToast(err.message, 'error'); } } }
      ];
      if (canCreate) {
        items.push({ label: 'Crear canal de texto', onClick: () => openCreateChannelModal('text', serverId) });
        items.push({ label: 'Crear canal de voz', onClick: () => openCreateChannelModal('voice', serverId) });
      }
      if (canLeave) items.push({ label: 'Salir del servidor', danger: true, onClick: () => confirmLeaveServer(serverId) });
      if (canDelete) {
        items.push({ label: 'Eliminar servidor', danger: true, onClick: () => confirmDeleteServer(serverId) });
      }
      openContextMenu(items, ev.clientX, ev.clientY);
    }
  }, true);

  window.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') closeContextMenu();
  });

  store.on('typing:start', payload => {
    const route = store.getState().route;
    const currentConversation = route.view === 'server' ? route.channelId : route.view === 'dm' ? route.dmUserId : null;
    if (!payload || !currentConversation || payload.conversationId !== currentConversation) return;
    if (payload.userId === store.getState().user?.id) return;
    const indicator = document.getElementById('typing-indicator');
    if (indicator) indicator.textContent = `${payload.username || 'Alguien'} está escribiendo…`;
  });

  store.on('typing:stop', payload => {
    const route = store.getState().route;
    const currentConversation = route.view === 'server' ? route.channelId : route.view === 'dm' ? route.dmUserId : null;
    if (!payload || !currentConversation || payload.conversationId !== currentConversation) return;
    const indicator = document.getElementById('typing-indicator');
    if (indicator) indicator.textContent = '';
  });
}

async function syncRoute(route) {
  if (!bootstrapped) return;
  if (route.view === 'server' && route.serverId) {
    socket?.emit('server:room:join', { serverId: route.serverId });
    try {
      const voiceRoster = await api.getServerVoice(route.serverId);
      if (store.getState().route.serverId === route.serverId) {
        store.setState({
          voice: {
            ...(store.getState().voice || {}),
            rosterByChannelId: voiceRoster.byChannel || {}
          }
        });
      }
    } catch {}
  }
  if (route.view === 'server' && route.serverId && route.channelId) socket?.emit('channel:join', { channelId: route.channelId });
  if (route.view === 'dm' && route.dmUserId) socket?.emit('dm:join', { otherUserId: route.dmUserId });
  ensureAppShell();
  await mountChatPanel({ socket, router, voiceManager });
  renderChrome();
}



function buildChatSignature(state = {}) {
  const route = state.route || {};
  const relevantConversation = route.view === 'server' ? route.channelId : route.view === 'dm' ? route.dmUserId : '';
  const relevantMessages = route.view === 'server'
    ? (conversationStore.getConversation('channelMessages', String(relevantConversation || '')) || [])
    : route.view === 'dm'
      ? (conversationStore.getConversation('dmMessages', String(relevantConversation || '')) || [])
      : [];
  const lastMessage = relevantMessages[relevantMessages.length - 1] || null;
  return [
    route.view || '',
    route.serverId || '',
    route.channelId || '',
    route.dmUserId || '',
    route.dmId || '',
    relevantMessages.length,
    lastMessage?.id || '',
    lastMessage?.updated_at || lastMessage?.created_at || ''
  ].join('::');
}

function buildChromeSignature(state = {}) {
  const route = state.route || {};
  const ui = state.ui || {};
  const user = state.user || {};
  const servers = Array.isArray(state.servers) ? state.servers : [];
  const dms = Array.isArray(state.dms) ? state.dms : [];
  const friends = state.friends || {};
  const unread = Array.isArray(state.unread) ? state.unread : [];
  const presences = state.presences || {};
  const voice = state.voice || {};
  const session = voice.session || null;
  const roster = Array.isArray(voice.participants) ? voice.participants : [];
  const rosterSignature = roster.map(participant => [
    participant?.userId || participant?.user_id || '',
    participant?.muted ? 1 : 0,
    participant?.deafened ? 1 : 0,
    participant?.screenSharing ? 1 : 0,
    participant?.cameraEnabled ? 1 : 0
  ].join(':')).join('|');
  return JSON.stringify({
    ready: Boolean(state.ready),
    route: [route.view || '', route.serverId || '', route.channelId || '', route.dmUserId || '', route.dmId || ''].join(':'),
    user: [user.id || '', user.username || '', user.tag || '', user.avatar_url || '', user.status || '', user.bio || ''].join(':'),
    servers: servers.map(server => [
      server.id || '',
      server.name || '',
      (server.channels || []).map(ch => `${ch.id || ''}:${ch.type || ''}:${ch.name || ''}`).join('|'),
      (server.members || []).length
    ].join('~')).join('||'),
    dms: dms.map(dm => [dm.id || '', dm.other_id || '', dm.other_username || '', dm.other_status || '', dm.unread_count || 0].join(':')).join('||'),
    friends: [friends?.counts?.received || 0, friends?.counts?.sent || 0, friends?.counts?.online || 0].join(':'),
    unread: unread.map(item => [item.conversation_type || '', item.conversation_id || '', item.count || 0].join(':')).join('|'),
    presences: Object.entries(presences).slice(0, 50).map(([id, row]) => `${id}:${row?.status || ''}`).join('|'),
    voice: [
      session?.id || '',
      session?.channelId || session?.channel_id || '',
      voice.uiState || '',
      voice.muted ? 1 : 0,
      voice.deafened ? 1 : 0,
      voice.screenSharing ? 1 : 0,
      voice.cameraEnabled ? 1 : 0,
      voice.screenSharePending ? 1 : 0,
      voice.screenPreviewBlocked ? 1 : 0,
      voice.screenPreviewCollapsed ? 1 : 0,
      rosterSignature
    ].join(':'),
    homeTab: ui.activeHomeTab || '',
    friendsTab: ui.activeFriendsTab || ''
  });
}



function renderSkeletonShell() {
  return {
    rail: `
      <div class="skeleton-rail">
        <div class="skeleton skeleton-circle"></div>
        <div class="skeleton skeleton-circle"></div>
        <div class="skeleton skeleton-circle"></div>
        <div class="skeleton skeleton-circle"></div>
      </div>
    `,
    sidebar: `
      <div class="skeleton-stack">
        <div class="skeleton skeleton-line skeleton-line-lg"></div>
        <div class="skeleton skeleton-line"></div>
        <div class="skeleton skeleton-line"></div>
        <div class="skeleton skeleton-line"></div>
        <div class="skeleton skeleton-line"></div>
        <div class="skeleton skeleton-line"></div>
      </div>
    `,
    chat: `
      <div class="skeleton-chat">
        <div class="skeleton skeleton-line skeleton-line-xl"></div>
        <div class="skeleton skeleton-line skeleton-line-md"></div>
        <div class="skeleton skeleton-line skeleton-line-md"></div>
        <div class="skeleton skeleton-line skeleton-line-lg"></div>
      </div>
    `,
    members: `
      <div class="skeleton-stack">
        <div class="skeleton skeleton-line skeleton-line-sm"></div>
        <div class="skeleton skeleton-line skeleton-line-sm"></div>
        <div class="skeleton skeleton-line skeleton-line-sm"></div>
        <div class="skeleton skeleton-line skeleton-line-sm"></div>
      </div>
    `
  };
}

function renderChrome() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    const shell = ensureAppShell() || document.querySelector('.app-shell');
    const routeView = store.getState().route.view;
    const isLanding = ['home', 'friends'].includes(routeView);

    if (!store.getState().ready) {
      if (!shell) return;
      const rail = document.getElementById('server-rail');
      const sidebar = document.getElementById('sidebar');
      const members = document.getElementById('members');
      const chat = document.getElementById('chat');
      shell.classList.toggle('home-mode', isLanding);
      shell.classList.toggle('dm-mode', routeView === 'dm');
      const skeleton = renderSkeletonShell();
      if (rail) rail.innerHTML = skeleton.rail;
      if (sidebar) sidebar.innerHTML = skeleton.sidebar;
      if (chat) chat.innerHTML = skeleton.chat;
      if (members) members.innerHTML = skeleton.members;
      return;
    }

    if (!shell) return;

    const rail = document.getElementById('server-rail');
    const sidebar = document.getElementById('sidebar');
    const members = document.getElementById('members');
    shell.classList.toggle('home-mode', isLanding);
    shell.classList.toggle('dm-mode', routeView === 'dm');

    if (rail) rail.innerHTML = renderServerRail();
    const state = store.getState();
    const sidebarSignature = [
      routeView,
      state.route.serverId || '',
      state.route.channelId || '',
      state.route.dmUserId || '',
      isLanding ? 'landing' : 'main',
      buildVoiceSignature(state.voice || {}),
      (state.dms || []).map(dm => [dm.id || '', dm.other_id || '', dm.other_username || '', dm.other_tag || '', dm.last_message_at || dm.updated_at || '', dm.unread_count || 0].join(':')).join('|'),
      [state.friends?.counts?.received || 0, state.friends?.counts?.sent || 0, state.friends?.counts?.online || 0].join(':'),
      (state.unread || []).map(item => [item.conversation_type || '', item.conversation_id || '', item.count || 0].join(':')).join('|')
    ].join('::');
    if (sidebar && sidebar.__mbSidebarSignature !== sidebarSignature) {
      sidebar.__mbSidebarSignature = sidebarSignature;
      sidebar.innerHTML = renderSidebar();
      requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(sidebar));
    }
    bindDmTargets(shell);
    requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(shell));

    if (isLanding || routeView === 'dm') {
      if (routeView === 'friends') {
        const friendsRoot = document.getElementById('friends-dashboard');
        if (friendsRoot) friendsRoot.innerHTML = renderFriendRequests();
      } else if (routeView === 'home') {
        const dashboard = document.getElementById('home-dashboard');
        if (dashboard) dashboard.innerHTML = renderHomeDashboard();
      }
      if (members) members.innerHTML = '';
    } else {
      if (members) members.innerHTML = renderMemberList();
      refreshVoiceRoomFromStore({ voiceManager });
      requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(shell));
    }
  });
}


function openGlobalSearchModal() {
  const state = store.getState();
  const index = buildGlobalSearchIndex(state);

  openModal({
    title: 'Buscar',
    content: `
      <form class="modal-form search-modal-form" id="global-search-form">
        <label class="field search-field">
          <span>Buscar</span>
          <div class="search-input-shell">
            <span class="search-input-icon" aria-hidden="true">${renderIcon('search', 'search-input-icon-svg')}</span>
            <input name="query" id="global-search-input" placeholder="Usuarios, mensajes o servidores" autocomplete="off" />
          </div>
        </label>
        <div class="search-results" id="search-results">
          <div class="status-inline">Empieza a escribir para buscar en la app.</div>
        </div>
      </form>
    `
  });

  const input = document.getElementById('global-search-input');
  const results = document.getElementById('search-results');

  const renderResults = () => {
    const query = String(input.value || '').trim().toLowerCase();
    if (!query) {
      results.innerHTML = '<div class="status-inline">Empieza a escribir para buscar en la app.</div>';
      return;
    }
    const matches = index.filter(item => item.key.includes(query) || item.haystack.includes(query)).slice(0, 12);
    if (!matches.length) {
      results.innerHTML = '<div class="status-inline">No hay resultados para esa búsqueda.</div>';
      return;
    }
    results.innerHTML = matches.map(item => {
      const kindLabel = item.kindLabel || ({
        server: 'Servidor',
        channel: 'Canal',
        user: 'Usuario',
        message: 'Mensaje'
      })[item.kind] || 'Resultado';
      const leading = item.leading || (item.kind === 'channel' ? '#' : item.kind === 'user' ? '' : '■');
      const leadingMarkup = item.kind === 'user'
        ? (item.avatarUrl
          ? (isGifUrl(item.avatarUrl)
            ? `<canvas class="search-result-avatar avatar-gif" style="width:36px;height:36px" data-gif-avatar="${escapeHtml(safeMediaUrl(item.avatarUrl))}" data-gif-loops="2" aria-label="Avatar animado"></canvas>`
            : `<img class="search-result-avatar" src="${escapeHtml(safeMediaUrl(item.avatarUrl))}" alt="">`)
          : `<div class="search-result-avatar search-result-avatar-fallback">${escapeHtml((item.title || 'U').slice(0, 1).toUpperCase())}</div>`)
        : `<div class="search-result-icon search-result-icon-${item.kind || 'server'}">${escapeHtml(leading)}</div>`;
      return `
        <button type="button" class="search-result search-result-${item.kind || 'server'}" data-search-type="${escapeHtml(item.type)}" data-search-id="${escapeHtml(item.id)}" data-search-server-id="${escapeHtml(item.serverId || '')}" data-search-channel-id="${escapeHtml(item.channelId || '')}" data-search-dm-id="${escapeHtml(item.dmId || '')}">
          <span class="search-result-leading">${leadingMarkup}</span>
          <span class="search-result-body">
            <strong>${escapeHtml(item.title)}</strong>
            <span class="search-result-subtitle">${escapeHtml(item.subtitle)}</span>
          </span>
          <span class="search-result-kind">${kindLabel}</span>
        </button>
      `;
    }).join('');
    requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(results));
  };

  input.addEventListener('input', renderResults);
  input.focus();
  renderResults();

  results.onclick = ev => {
    const row = ev.target.closest('[data-search-type]');
    if (!row) return;
    const type = row.dataset.searchType;
    closeModal();

    if (type === 'server') {
      router.navigate({ view: 'server', serverId: row.dataset.searchServerId, channelId: row.dataset.searchChannelId || null });
      return;
    }
    if (type === 'dm' || type === 'friend') {
      const dm = state.dms.find(d => String(d.other_id || '') === String(row.dataset.searchId || ''));
      router.navigate({ view: dm ? 'dm' : 'home', dmUserId: row.dataset.searchId, dmId: dm?.id || null });
      return;
    }
    if (type === 'message') {
      if (row.dataset.searchServerId) router.navigate({ view: 'server', serverId: row.dataset.searchServerId, channelId: row.dataset.searchChannelId || null });
      if (row.dataset.searchDmId) router.navigate({ view: 'dm', dmUserId: row.dataset.searchId, dmId: row.dataset.searchDmId || null });
    }
  };
}

function buildGlobalSearchIndex(state) {
  const items = [];
  for (const server of state.servers || []) {
    items.push({
      type: 'server',
      kind: 'server',
      id: server.id,
      serverId: server.id,
      channelId: server.channels?.find(c => c.type === 'text')?.id || server.channels?.[0]?.id || '',
      title: server.name,
      subtitle: server.description || 'Servidor',
      key: String(server.name || '').toLowerCase(),
      haystack: `${server.name} ${server.description || ''}`.toLowerCase()
    });
    for (const channel of server.channels || []) {
      items.push({
        type: 'server',
        kind: 'channel',
        id: `${server.id}:${channel.id}`,
        serverId: server.id,
        channelId: channel.id,
        title: `# ${channel.name}`,
        subtitle: server.name,
        key: String(channel.name || '').toLowerCase(),
        haystack: `${server.name} ${channel.name}`.toLowerCase()
      });
    }
  }
  for (const friend of state.friends?.friends || []) {
    items.push({
      type: 'friend',
      kind: 'user',
      id: friend.id,
      avatarUrl: friend.avatar_url || friend.avatarUrl || '',
      title: formatHandle(friend),
      subtitle: friend.bio || friend.status || 'Amigo',
      key: String(friend.username || '').toLowerCase(),
      haystack: `${friend.username} ${friend.tag || ''} ${friend.bio || ''} ${friend.status || ''}`.toLowerCase()
    });
  }
  for (const dm of state.dms || []) {
    items.push({
      type: 'dm',
      kind: 'user',
      id: dm.other_id,
      dmId: dm.id,
      avatarUrl: dm.other_avatar || dm.avatar_url || '',
      title: formatHandle(dm),
      subtitle: dm.last_message || dm.other_bio || 'Mensaje directo',
      key: String(dm.other_username || '').toLowerCase(),
      haystack: `${dm.other_username || ''} ${dm.other_tag || ''} ${dm.last_message || ''} ${dm.other_bio || ''}`.toLowerCase()
    });
  }
  for (const [conversationId, messages] of Object.entries(state.conversations?.channelMessages || {})) {
    const server = (state.servers || []).find(s => (s.channels || []).some(c => c.id === conversationId));
    for (const msg of (messages || []).slice(-20)) {
      items.push({
        type: 'message',
        kind: 'message',
        id: `${conversationId}:${msg.id}`,
        serverId: server?.id || '',
        channelId: conversationId,
        title: msg.sender_username || msg.sender_id || 'Mensaje',
        subtitle: (msg.content || '').slice(0, 120) || 'Mensaje',
        key: String(msg.content || '').toLowerCase(),
        haystack: `${msg.sender_username || ''} ${msg.content || ''}`.toLowerCase()
      });
    }
  }
  for (const [otherId, messages] of Object.entries(state.conversations?.dmMessages || {})) {
    const dm = state.dms.find(d => d.other_id === otherId);
    for (const msg of (messages || []).slice(-20)) {
      items.push({
        type: 'message',
        kind: 'message',
        id: `${otherId}:${msg.id}`,
        dmId: dm?.id || '',
        searchDmId: otherId,
        title: msg.sender_username || msg.sender_id || 'Mensaje',
        subtitle: (msg.content || '').slice(0, 120) || 'Mensaje',
        key: String(msg.content || '').toLowerCase(),
        haystack: `${msg.sender_username || ''} ${msg.content || ''}`.toLowerCase()
      });
    }
  }
  return items;
}

function getServerAccess(serverId) {
  const state = store.getState();
  const server = state.servers.find(s => String(s.id || '') === String(serverId || ''));
  const currentUserId = state.user?.id;
  if (!server || !currentUserId) return { server: null, canCreate: false, canDeleteServer: false, canLeave: false, canDeleteChannel: false, canManageMessages: false };
  const member = (server.members || []).find(m => String(m.id || '') === String(currentUserId || ''));
  const role = String(member?.role_name || '').toLowerCase();
  const isOwner = String(server.owner_id || '') === String(currentUserId || '');
  const isAdminLike = isOwner || role === 'admin' || role === 'ayudante';
  return {
    server,
    member,
    role,
    isOwner,
    canCreate: isAdminLike,
    canDeleteServer: isOwner || role === 'admin',
    canLeave: !isOwner,
    canDeleteChannel: isAdminLike,
    canManageMessages: isAdminLike
  };
}

function getCurrentConversationMessages(route = store.getState().route) {
  if (route.view === 'server' && route.channelId) return conversationStore.getConversation('channelMessages', route.channelId) || [];
  if (route.view === 'dm' && route.dmUserId) return conversationStore.getConversation('dmMessages', route.dmUserId) || [];
  return [];
}

function findCurrentMessageById(messageId) {
  return getCurrentConversationMessages().find(m => String(m.id || '') === String(messageId || '')) || null;
}

function setCurrentConversationMessages(nextMessages) {
  const route = store.getState().route;
  if (route.view === 'server' && route.channelId) {
    conversationStore.replaceConversation('channelMessages', route.channelId, nextMessages);
  } else if (route.view === 'dm' && route.dmUserId) {
    conversationStore.replaceConversation('dmMessages', route.dmUserId, nextMessages);
  }
  refreshChatFromStore();
}

function withSuppressedChatRefresh(fn) {
  chatViewState.suppressNextConversationRefresh = true;
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.finally(() => {
        chatViewState.suppressNextConversationRefresh = false;
      });
    }
    chatViewState.suppressNextConversationRefresh = false;
    return result;
  } catch (err) {
    chatViewState.suppressNextConversationRefresh = false;
    throw err;
  }
}

function patchCurrentMessage(message) {
  chatViewState.currentList?.patchMessage?.(message);
}

function removeCurrentMessage(identifier) {
  chatViewState.currentList?.removeMessage?.(identifier);
}

function openEditMessageModal(message) {
  openModal({
    title: 'Editar mensaje',
    content: `
      <form class="modal-form" id="edit-message-form">
        <label class="field">
          <span>Contenido</span>
          <textarea name="content" id="edit-message-content" rows="6" required></textarea>
        </label>
        <div class="modal-foot-right">
          <button type="submit" class="modal-primary" id="edit-message-submit">Guardar cambios</button>
        </div>
        <div class="auth-error" id="edit-message-error" aria-live="polite"></div>
      </form>
    `
  });
  const form = document.getElementById('edit-message-form');
  const error = document.getElementById('edit-message-error');
  const submit = document.getElementById('edit-message-submit');
  const contentInput = document.getElementById('edit-message-content');
  if (contentInput) {
    contentInput.value = String(message?.content || '');
    contentInput.focus();
    contentInput.setSelectionRange(contentInput.value.length, contentInput.value.length);
    contentInput.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        form?.requestSubmit?.();
      }
    });
  }
  form.onsubmit = async ev => {
    ev.preventDefault();
    error.textContent = '';
    const content = document.getElementById('edit-message-content')?.value || '';
    const originalText = submit?.textContent || 'Guardar cambios';
    if (submit) { submit.disabled = true; submit.textContent = 'Guardando…'; }
    try {
      const response = await api.updateMessage(message.id, { content, clientSocketId: socket?.id || null });
      const updated = response.message;
      withSuppressedChatRefresh(() => {
        const route = store.getState().route;
        if (route.view === 'server' && route.channelId) {
          conversationStore.upsertConversationMessage('channelMessages', route.channelId, updated);
        } else if (route.view === 'dm' && route.dmUserId) {
          conversationStore.upsertConversationMessage('dmMessages', route.dmUserId, updated);
        }
      });
      patchCurrentMessage(updated);
      closeModal();
      pushToast('Mensaje editado', 'success');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      if (submit) { submit.disabled = false; submit.textContent = originalText; }
    }
  };
}

function getLastOwnMessageForRoute(route = store.getState().route) {
  const state = store.getState();
  const userId = String(state.user?.id || '');
  if (!userId) return null;
  if (route?.view === 'server' && route?.channelId) {
    const messages = conversationStore.getConversation('channelMessages', route.channelId) || [];
    return [...messages].reverse().find(message => String(message?.sender_id || '') === userId && !message?.deleted_at && !message?.deleted) || null;
  }
  if (route?.view === 'dm' && route?.dmUserId) {
    const messages = conversationStore.getConversation('dmMessages', route.dmUserId) || [];
    return [...messages].reverse().find(message => String(message?.sender_id || '') === userId && !message?.deleted_at && !message?.deleted) || null;
  }
  return null;
}

function openEditLastMessageModal() {
  const message = getLastOwnMessageForRoute();
  if (!message) {
    pushToast('No hay ningún mensaje propio reciente para editar.', 'info');
    return false;
  }
  openEditMessageModal(message);
  return true;
}

function confirmDeleteMessage(message) {
  openModal({
    title: 'Eliminar mensaje',
    content: `
      <div class="modal-form">
        <p class="modal-copy">Este mensaje se eliminará de la conversación.</p>
        <div class="modal-foot-right">
          <button type="button" class="modal-primary danger" id="confirm-delete-message-btn">Eliminar mensaje</button>
        </div>
      </div>
    `
  });
  const btn = document.getElementById('confirm-delete-message-btn');
  btn.onclick = async () => {
    try {
      const response = await api.deleteMessage(message.id, { clientSocketId: socket?.id || null });
      const deleted = response.message;
      withSuppressedChatRefresh(() => {
        const route = store.getState().route;
        if (route.view === 'server' && route.channelId) {
          conversationStore.upsertConversationMessage('channelMessages', route.channelId, deleted);
        } else if (route.view === 'dm' && route.dmUserId) {
          conversationStore.upsertConversationMessage('dmMessages', route.dmUserId, deleted);
        }
      });
      patchCurrentMessage(deleted);
      closeModal();
      pushToast('Mensaje eliminado', 'success');
    } catch (err) {
      pushToast(err.message, 'error');
    }
  };
}

function confirmDeleteChannel(serverId, channelId) {
  const state = store.getState();
  const server = state.servers.find(s => String(s.id || '') === String(serverId || ''));
  const channel = server?.channels?.find(c => String(c.id || '') === String(channelId || ''));
  openModal({
    title: 'Eliminar canal',
    content: `
      <div class="modal-form">
        <p class="modal-copy">Vas a eliminar <strong>${channel?.type === 'voice' ? '🔊 ' : '# '}${escapeHtml(channel?.name || 'canal')}</strong>. Se borrarán también sus mensajes.</p>
        <div class="modal-foot-right">
          <button type="button" class="modal-primary danger" id="confirm-delete-channel-btn">Eliminar canal</button>
        </div>
      </div>
    `
  });
  const btn = document.getElementById('confirm-delete-channel-btn');
  btn.onclick = async () => {
    try {
      const route = store.getState().route;
      const currentVoice = store.getState().voice?.session;
      if (currentVoice?.channelId === channelId && voiceManager) {
        await voiceManager.leave(channelId).catch(() => {});
      }
      await api.deleteChannel(serverId, channelId);
      const fresh = await api.getServer(serverId);
      const nextServers = (store.getState().servers || []).map(s => String(s.id || '') === String(serverId || '') ? { ...s, channels: fresh.channels || [], members: fresh.members || [] } : s);
      store.setState({ servers: nextServers, voice: { ...(store.getState().voice || {}), session: currentVoice?.channelId === channelId ? null : store.getState().voice?.session || null } });
      if (route.view === 'server' && route.serverId === serverId && route.channelId === channelId) {
        const fallback = (fresh.channels || []).find(ch => ch.type === 'text') || (fresh.channels || [])[0] || null;
        router.navigate(fallback ? { view: 'server', serverId, channelId: fallback.id } : { view: 'home' }, true);
      }
      closeModal();
      pushToast('Canal eliminado', 'success');
    } catch (err) {
      pushToast(err.message, 'error');
    }
  };
}

async function submitFriendRequest(handle, { submitBtn = null, errorEl = null, successMessage = 'Solicitud enviada', clearOnSuccess = false } = {}) {
  const normalized = String(handle || '').trim();
  if (!normalized) {
    if (errorEl) errorEl.textContent = 'Escribe un nombre de usuario o un tag.';
    throw new Error('Escribe un nombre de usuario o un tag.');
  }
  if (errorEl) errorEl.textContent = '';
  const previousText = submitBtn?.textContent || '';
  try {
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Enviando...';
    }
    const response = await api.sendFriendRequest({ username: normalized });
    pushToast({ title: successMessage, subtitle: `Solicitud enviada a ${normalized}` }, 'success');
    return response;
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = previousText || 'Enviar solicitud';
    }
  }
}

async function removeFriendAndRefresh(user, { closeFlyout = false } = {}) {
  const snapshot = getUserProfileSnapshot(user?.id, user);
  const displayName = formatDisplayName(snapshot);
  await api.removeFriend(snapshot.id);
  const [friendsData] = await Promise.all([
    api.friendsHome(),
    syncVisibleConversationFromServer().catch(() => null)
  ]);
  store.setState({ friends: friendsData });
  if (closeFlyout) closeUserFlyout();
  pushToast({ title: 'Amigo eliminado', subtitle: `Se ha eliminado a ${displayName}` }, 'success');
}

function openAddFriendModal() {
  openModal({
    title: 'Añadir amigo',
    content: `
      <form class="modal-form" id="add-friend-form">
        <label class="field">
          <span>Usuario o tag</span>
          <input name="username" placeholder="ejemplo o ejemplo#0000" autocomplete="off" inputmode="text" required />
        </label>
        <div class="field-hint muted">Puedes escribir <strong>usuario</strong> o <strong>usuario#0000</strong>.</div>
        <div class="modal-foot-right">
          <button type="submit" class="modal-primary">Enviar solicitud</button>
        </div>
        <div class="auth-error" id="modal-error" aria-live="polite"></div>
      </form>
    `
  });
  const form = document.getElementById('add-friend-form');
  const error = document.getElementById('modal-error');
  const submit = form?.querySelector('button[type="submit"]');
  form.onsubmit = async ev => {
    ev.preventDefault();
    const body = Object.fromEntries(new FormData(form).entries());
    try {
      await submitFriendRequest(body.username, { submitBtn: submit, errorEl: error });
      closeModal();
    } catch (err) {
      if (error && !error.textContent) error.textContent = err.message;
    }
  };
}

function openCreateServerModal() {
  openModal({
    title: 'Crear nuevo servidor',
    content: `
      <form class="modal-form" id="create-server-form">
        <label class="field"><span>Nombre</span><input name="name" placeholder="Espacio dedicado para tu grupo o proyecto" required /></label>
        <label class="field"><span>Descripción</span><textarea name="description" rows="3" placeholder="Breve descripción del servidor"></textarea></label>
        <div class="modal-foot-right"><button type="submit" class="modal-primary">Crear servidor</button></div>
        <div class="auth-error" id="modal-error" aria-live="polite"></div>
      </form>
    `
  });
  const form = document.getElementById('create-server-form');
  const error = document.getElementById('modal-error');
  form.onsubmit = async ev => {
    ev.preventDefault();
    error.textContent = '';
    const raw = Object.fromEntries(new FormData(form).entries());
    const submit = form.querySelector('button[type="submit"]');
    const originalText = submit?.textContent || 'Crear servidor';
    if (submit) { submit.disabled = true; submit.textContent = 'Creando…'; }
    try {
      const response = await api.createServer({ name: raw.name, description: raw.description || '', isPublic: false });
      const created = response.server ? { ...response.server, channels: response.channels || [], members: response.members || [] } : null;
      if (!created) throw new Error('Server creation failed');
      const state = store.getState();
      const servers = [...(state.servers || []).filter(s => s.id !== created.id), created];
      store.setState({ servers });
      closeModal();
      pushToast('Servidor creado', 'success');
      const textChannel = created.channels?.find(c => c.type === 'text') || created.channels?.[0] || null;
      router.navigate({
        view: 'server',
        serverId: created.id,
        channelId: textChannel?.id || null
      });
    } catch (err) {
      error.textContent = err.message;
    } finally {
      if (submit) { submit.disabled = false; submit.textContent = originalText; }
    }
  };
}

function confirmDeleteServer(serverId) {
  openModal({
    title: 'Eliminar servidor',
    content: `
      <div class="modal-form">
        <p class="modal-copy">Esta acción elimina el servidor y todos sus canales y mensajes.</p>
        <div class="modal-foot-right">
          <button type="button" class="modal-primary danger" id="confirm-delete-server-btn">Eliminar servidor</button>
        </div>
      </div>
    `
  });
  const btn = document.getElementById('confirm-delete-server-btn');
  btn.onclick = async () => {
    try {
      const state = store.getState();
      if (state.voice?.session?.serverId === serverId && voiceManager) {
        await voiceManager.leave(state.voice.session.channelId || state.voice.session.channel_id || null).catch(() => {});
        store.setState({ voice: { ...(state.voice || {}), session: null } });
        refreshVoiceRoomFromStore({ voiceManager });
      }
      await api.deleteServer(serverId);
      store.setState({ servers: (store.getState().servers || []).filter(s => s.id !== serverId) });
      if (store.getState().route.view === 'server' && store.getState().route.serverId === serverId) {
        router.navigate({ view: 'home' }, true);
      }
      closeModal();
      pushToast('Servidor eliminado', 'success');
    } catch (err) {
      pushToast(err.message, 'error');
    }
  };
}

function confirmLeaveServer(serverId) {
  openModal({
    title: 'Salir del servidor',
    content: `
      <div class="modal-form">
        <p class="modal-copy">Vas a salir de este servidor. Podrás volver a unirte si tienes una invitación.</p>
        <div class="modal-foot-right">
          <button type="button" class="modal-primary danger" id="confirm-leave-server-btn">Salir del servidor</button>
        </div>
      </div>
    `
  });
  const btn = document.getElementById('confirm-leave-server-btn');
  btn.onclick = async () => {
    try {
      const state = store.getState();
      if (state.voice?.session?.serverId === serverId && voiceManager) {
        await voiceManager.leave(state.voice.session.channelId || state.voice.session.channel_id || null).catch(() => {});
        store.setState({ voice: { ...(state.voice || {}), session: null } });
        refreshVoiceRoomFromStore({ voiceManager });
      }
      await api.leaveServer(serverId);
      store.setState({ servers: (store.getState().servers || []).filter(s => s.id !== serverId) });
      if (store.getState().route.view === 'server' && store.getState().route.serverId === serverId) {
        router.navigate({ view: 'home' }, true);
      }
      closeModal();
      pushToast('Has salido del servidor', 'success');
    } catch (err) {
      pushToast(err.message, 'error');
    }
  };
}

function openCreateChannelModal(defaultType = 'text', serverIdOverride = null) {
  const serverId = serverIdOverride || store.getState().route.serverId;
  const server = store.getState().servers.find(s => String(s.id || '') === String(serverId || ''));
  if (!server) return;
  openModal({
    title: 'Crear canal',
    content: `
      <form class="modal-form create-channel-form" id="create-channel-form">
        <label class="field"><span>Nombre del canal</span><input name="name" placeholder="general" required /></label>
        <label class="field"><span>Tipo</span>
          <select name="type">
            <option value="text" ${defaultType === 'text' ? 'selected' : ''}>Texto</option>
            <option value="voice" ${defaultType === 'voice' ? 'selected' : ''}>Voz</option>
          </select>
        </label>
        <div class="modal-foot-right"><button type="submit" class="modal-primary">Crear</button></div>
        <div class="auth-error" id="create-channel-error" aria-live="polite"></div>
      </form>
    `
  });
  const form = document.getElementById('create-channel-form');
  const error = document.getElementById('create-channel-error');
  form.onsubmit = async ev => {
    ev.preventDefault();
    error.textContent = '';
    const data = Object.fromEntries(new FormData(form).entries());
    const submit = form.querySelector('button[type="submit"]');
    const originalText = submit?.textContent || 'Crear';
    if (submit) { submit.disabled = true; submit.textContent = 'Creando…'; }
    try {
      const response = await api.createChannel(serverId, data);
      const nextServer = { ...server, channels: response.channels || [], members: response.members || server.members || [] };
      const servers = (store.getState().servers || []).map(s => String(s.id || '') === String(serverId || '') ? nextServer : s);
      store.setState({ servers });
      closeModal();
      pushToast('Canal creado', 'success');
      const created = response.channel || (response.channels || []).find(ch => ch.name === String(data.name || '').trim().toLowerCase());
      if (created && String(created.type || '').toLowerCase() === 'text') {
        router.navigate({ view: 'server', serverId, channelId: created.id });
      } else {
        renderChrome();
      }
    } catch (err) {
      error.textContent = err.message;
    } finally {
      if (submit) { submit.disabled = false; submit.textContent = originalText; }
    }
  };
}

function openJoinServerModal() {
  openModal({
    title: 'Unirse mediante código',
    content: `
      <form class="modal-form" id="join-server-form">
        <label class="field"><span>Código de invitación</span><input name="code" placeholder="ABCD-1234" required /></label>
        <div class="modal-foot-right"><button type="submit" class="modal-primary">Unirse</button></div>
        <div class="auth-error" id="modal-error" aria-live="polite"></div>
      </form>
    `
  });
  const form = document.getElementById('join-server-form');
  const error = document.getElementById('modal-error');
  form.onsubmit = async ev => {
    ev.preventDefault();
    error.textContent = '';
    const code = new FormData(form).get('code');
    const submit = form.querySelector('button[type="submit"]');
    const originalText = submit?.textContent || 'Unirse';
    if (submit) { submit.disabled = true; submit.textContent = 'Uniendo…'; }
    try {
      const response = await api.joinInvite(String(code || '').trim());
      const joined = response.server ? { ...response.server, channels: response.channels || [], members: response.members || [] } : null;
      if (!joined) throw new Error('Invite join failed');
      const state = store.getState();
      const servers = [...(state.servers || []).filter(s => s.id !== joined.id), joined];
      store.setState({ servers });
      closeModal();
      pushToast('Te has unido al servidor', 'success');
      const textChannel = joined.channels?.find(c => c.type === 'text') || joined.channels?.[0] || null;
      router.navigate({
        view: 'server',
        serverId: joined.id,
        channelId: textChannel?.id || null
      });
    } catch (err) {
      error.textContent = err.message;
    } finally {
      if (submit) { submit.disabled = false; submit.textContent = originalText; }
    }
  };
}

async function openSettingsModal() {
  const user = store.getState().user;
  const desktopBridge = getDesktopBridge();
  const desktopSettings = desktopBridge.desktopSettings;
  const isDesktop = desktopBridge.isDesktop;
  const tabs = [
    { id: 'account', label: 'Mi Cuenta' },
    { id: 'voice', label: 'Voz' },
    { id: 'notifications', label: 'Notificaciones' },
    ...(isDesktop ? [{ id: 'application', label: 'Aplicación' }] : [])
  ];
  let activeTab = 'account';
  const applicationState = {
    startupEnabled: false,
    startupLoaded: !isDesktop,
    minimizeToTrayEnabled: false,
    minimizeToTrayLoaded: !isDesktop,
    runInBackgroundEnabled: false,
    runInBackgroundLoaded: !isDesktop
  };
  let pendingAvatarFile = null;
  let pendingAvatarPreview = null;

  openModal({
    title: 'Configuración',
    content: `
      <div class="settings-modal-shell">
        <nav class="settings-modal-nav" id="settings-modal-nav" aria-label="Secciones de ajustes">
          ${tabs.map(tab => `<button type="button" class="settings-nav-item ${tab.id === activeTab ? 'is-active' : ''}" data-settings-tab="${tab.id}">${tab.label}</button>`).join('')}
        </nav>
        <div class="settings-modal-panel" id="settings-modal-panel"></div>
      </div>
    `
  });

  const panel = document.getElementById('settings-modal-panel');
  const nav = document.getElementById('settings-modal-nav');

  const renderAccountTab = () => `
    <form class="modal-form settings-form settings-section" id="settings-form">
      <div class="avatar-picker avatar-picker-card">
        <div class="avatar-picker-stage">
          <button type="button" class="avatar-picker-btn" id="avatar-picker-btn" aria-label="Cambiar avatar">
            ${user?.avatar_url ? `<img src="${escapeHtml(safeMediaUrl(user.avatar_url))}" alt="">` : escapeHtml((user?.username || '?').slice(0, 2).toUpperCase())}
          </button>
        </div>
        <div class="avatar-picker-copy">
          <strong>Avatar de perfil</strong>
          <span>Haz clic para elegir, recortar y guardar una nueva imagen.</span>
        </div>
        <input id="avatar-file-input" class="file-input-native" type="file" accept="image/*" />
        <div class="avatar-picker-actions">
          <button type="button" class="modal-secondary avatar-reset-btn" id="avatar-reset-btn">Usar avatar predeterminado</button>
        </div>
      </div>
      <label class="field"><span>Nombre de usuario</span><input name="username" value="${escapeHtml(user?.username || '')}" required /></label>
      <label class="field"><span>Estado</span>
        <select name="status">
          ${['online','away','busy','offline'].map(s => `<option value="${s}" ${((user?.status || 'online')===s) ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </label>
      <label class="field"><span>Bio corta</span><textarea name="bio" rows="3">${escapeHtml(user?.bio || '')}</textarea></label>
      <div class="modal-foot-actions settings-foot-actions">
        <div class="modal-foot-left">
          <button type="button" class="modal-secondary danger settings-logout-btn" id="logout-btn">Cerrar sesión</button>
        </div>
        <div class="modal-foot-right">
          <button type="submit" class="modal-primary">Guardar cambios</button>
        </div>
      </div>
      <div class="auth-error" id="modal-error" aria-live="polite"></div>
    </form>
  `;

  const renderVoiceTab = () => {
    const prefs = getUserPrefs();
    return `
      <section class="settings-section">
        <h4>Voz</h4>
        <div class="settings-note">Opciones base de llamada y comportamiento del audio.</div>
        <div class="settings-option-grid">
          <label class="toggle-row settings-toggle-row settings-option-card">
            <span>
              <strong>Auto-conectar a voz</strong>
              <em>Reanuda la voz al entrar en un canal compatible.</em>
            </span>
            <input class="toggle-switch" type="checkbox" ${prefs.voice?.autoConnect !== false ? 'checked' : ''} data-pref-key="voice.autoConnect" />
          </label>
          <label class="toggle-row settings-toggle-row settings-option-card">
            <span>
              <strong>Mostrar hablante activo</strong>
              <em>Resalta el avatar de quien está hablando.</em>
            </span>
            <input class="toggle-switch" type="checkbox" ${prefs.voice?.activeSpeaker !== false ? 'checked' : ''} data-pref-key="voice.activeSpeaker" />
          </label>
          <label class="toggle-row settings-toggle-row settings-option-card">
            <span>
              <strong>Permitir compartir pantalla</strong>
              <em>Muestra el botón de compartir pantalla en voz.</em>
            </span>
            <input class="toggle-switch" type="checkbox" ${prefs.voice?.allowScreenShare !== false ? 'checked' : ''} data-pref-key="voice.allowScreenShare" />
          </label>
        </div>
        <div class="settings-device-grid">
            <label class="field settings-device-field">
              <span>Entrada de micrófono</span>
              <select data-device-select="input" disabled>
                <option value="">Micrófono predeterminado</option>
              </select>
            </label>
            <label class="field settings-device-field">
              <span>Salida de audio</span>
              <select data-device-select="output" disabled>
                <option value="">Salida predeterminada</option>
              </select>
            </label>
          </div>
          <div class="settings-keybinds">
            <label class="field settings-keybind-field">
              <span>Atajo para mutear</span>
              <input type="text" data-keybind-input="mute" value="${escapeHtml(formatHotkey(prefs.keybinds?.mute || 'Ctrl+Shift+M'))}" placeholder="Ctrl+Shift+M" />
            </label>
            <label class="field settings-keybind-field">
              <span>Atajo para ensordecer</span>
              <input type="text" data-keybind-input="deafen" value="${escapeHtml(formatHotkey(prefs.keybinds?.deafen || 'Ctrl+Shift+D'))}" placeholder="Ctrl+Shift+D" />
            </label>
            <label class="field settings-keybind-field">
              <span>Atajo para compartir pantalla</span>
              <input type="text" data-keybind-input="screen" value="${escapeHtml(formatHotkey(prefs.keybinds?.screen || 'Ctrl+Shift+S'))}" placeholder="Ctrl+Shift+S" />
            </label>
            <label class="field settings-keybind-field">
              <span>Atajo para desconectar</span>
              <input type="text" data-keybind-input="disconnect" value="${escapeHtml(formatHotkey(prefs.keybinds?.disconnect || 'Escape'))}" placeholder="Escape" />
            </label>
          </div>
        </div>
      </section>
    `;
  };

  const renderNotificationsTab = () => {
    const prefs = getUserPrefs();
    return `
      <section class="settings-section">
        <h4>Notificaciones</h4>
        <div class="settings-note">Preferencias visuales y avisos de escritorio.</div>
        <div class="settings-option-grid">
          <label class="toggle-row settings-toggle-row settings-option-card">
            <span>
              <strong>Toasts de mensajes directos</strong>
              <em>Muestra avisos flotantes cuando te escriben por DM.</em>
            </span>
            <input class="toggle-switch" type="checkbox" ${prefs.notifications?.dmToasts !== false ? 'checked' : ''} data-pref-key="notifications.dmToasts" />
          </label>
          <label class="toggle-row settings-toggle-row settings-option-card">
            <span>
              <strong>Badges de no leídos</strong>
              <em>Marca con contador las conversaciones pendientes.</em>
            </span>
            <input class="toggle-switch" type="checkbox" ${prefs.notifications?.unreadBadges !== false ? 'checked' : ''} data-pref-key="notifications.unreadBadges" />
          </label>
          <label class="toggle-row settings-toggle-row settings-option-card">
            <span>
              <strong>Resaltar menciones</strong>
              <em>Subraya mensajes con menciones a tu usuario.</em>
            </span>
            <input class="toggle-switch" type="checkbox" ${prefs.notifications?.highlightMentions !== false ? 'checked' : ''} data-pref-key="notifications.highlightMentions" />
          </label>
          <label class="toggle-row settings-toggle-row settings-option-card">
            <span>
              <strong>Sonido de notificación</strong>
              <em>Emite un aviso breve al recibir mensajes nuevos.</em>
            </span>
            <input class="toggle-switch" type="checkbox" ${prefs.notifications?.messageSounds !== false ? 'checked' : ''} data-pref-key="notifications.messageSounds" />
          </label>
        </div>
      </section>
    `;
  };

  const renderApplicationTab = () => {
    if (!isDesktop) {
      return '';
    }

    const hasUpdater = typeof window.mchatUpdater !== 'undefined';
    const startupChecked = applicationState.startupLoaded && applicationState.startupEnabled;
    const minimizeChecked = applicationState.minimizeToTrayLoaded && applicationState.minimizeToTrayEnabled;
    const backgroundChecked = applicationState.runInBackgroundLoaded && applicationState.runInBackgroundEnabled;
    const versionLabel = desktopBridge.mchatDesktop?.version || '1.0.0';
    const platformLabel = desktopBridge.mchatDesktop?.platform || 'unknown';
    const updateTitle = (() => {
      switch (updaterState.status) {
        case 'checking': return 'Buscando actualizaciones…';
        case 'available': return 'Nueva actualización disponible';
        case 'downloaded': return 'Actualización lista para instalar';
        case 'downloading': return 'Descargando actualización…';
        case 'not-available': return 'No hay actualizaciones nuevas';
        case 'error': return 'No se pudo comprobar';
        default: return 'Estado de actualizaciones';
      }
    })();
    const updateSubtitle = (() => {
      if (updaterState.error) return updaterState.error;
      if (updaterState.message) return updaterState.message;
      if (updaterState.available && updaterState.version) return `Versión disponible: ${updaterState.version}`;
      if (updaterState.percent > 0 && updaterState.percent < 100) return `Descargando: ${updaterState.percent}%`;
      if (updaterState.installReady) return 'La descarga ha terminado. Ya puedes instalar y reiniciar.';
      return 'Busca, descarga e instala nuevas versiones de MChat Desktop.';
    })();
    const showDownload = updaterState.status === 'available' || (updaterState.available && !updaterState.downloaded && !updaterState.installReady);
    const showInstall = updaterState.status === 'downloaded' || updaterState.installReady;
    const showProgress = updaterState.status === 'downloading' || (updaterState.percent > 0 && updaterState.percent < 100);
    return `
      <section class="settings-section settings-section-desktop">
        <div class="settings-section-head settings-section-head-desktop">
          <div>
            <h4>Aplicación</h4>
            <div class="settings-note">Ajustes exclusivos de escritorio.</div>
          </div>
          <div class="desktop-version-card">
            <strong>MChat Desktop v${escapeHtml(versionLabel)}</strong>
            <span>${escapeHtml(platformLabel)}</span>
          </div>
        </div>
        <div class="settings-option-grid">
          <label class="toggle-row settings-toggle-row settings-option-card">
            <span>
              <strong>Iniciar MChat con Windows</strong>
              <em>Abre MChat automáticamente al iniciar sesión en Windows.</em>
            </span>
            <input class="toggle-switch" type="checkbox" ${startupChecked ? 'checked' : ''} data-desktop-setting="startup" ${applicationState.startupLoaded ? '' : 'disabled'} />
          </label>
          <label class="toggle-row settings-toggle-row settings-option-card">
            <span>
              <strong>Minimizar a bandeja al cerrar</strong>
              <em>Envía la app a la bandeja en lugar de cerrarla.</em>
            </span>
            <input class="toggle-switch" type="checkbox" ${minimizeChecked ? 'checked' : ''} data-desktop-setting="minimizeToTray" ${applicationState.minimizeToTrayLoaded ? '' : 'disabled'} />
          </label>
          <label class="toggle-row settings-toggle-row settings-option-card">
            <span>
              <strong>Ejecutar en segundo plano</strong>
              <em>Permite mantener la app activa aunque no esté visible.</em>
            </span>
            <input class="toggle-switch" type="checkbox" ${backgroundChecked ? 'checked' : ''} data-desktop-setting="runInBackground" ${applicationState.runInBackgroundLoaded ? '' : 'disabled'} />
          </label>
        </div>
        ${hasUpdater ? `
          <section class="settings-section settings-updates-section">
            <div class="settings-section-head settings-section-head-desktop">
              <div>
                <h4>Actualizaciones</h4>
                <div class="settings-note">Busca, descarga e instala la versión más reciente desde dentro de la app.</div>
              </div>
              <div class="desktop-update-badge">
                <strong>${escapeHtml(updateTitle)}</strong>
                <span>${escapeHtml(updaterState.status || 'idle')}</span>
              </div>
            </div>
            <div class="desktop-update-card">
              <div class="desktop-update-copy">
                <strong>${escapeHtml(updaterState.version ? `Versión disponible: ${updaterState.version}` : 'Sin versión pendiente')}</strong>
                <span>${escapeHtml(updateSubtitle)}</span>
              </div>
              ${showProgress ? `
                <div class="desktop-update-progress" aria-label="Progreso de descarga">
                  <div class="desktop-update-progress-bar" style="width:${Math.max(0, Math.min(100, updaterState.percent || 0))}%"></div>
                </div>
                <small class="desktop-update-progress-text">${Math.max(0, Math.min(100, updaterState.percent || 0))}%</small>
              ` : ''}
              <div class="desktop-update-actions">
                <button type="button" class="modal-primary" data-update-action="check">Buscar actualizaciones</button>
                ${showDownload ? `<button type="button" class="modal-primary" data-update-action="download">Descargar actualización</button>` : ''}
                ${showInstall ? `<button type="button" class="modal-primary" data-update-action="install">Instalar y reiniciar</button>` : ''}
              </div>
            </div>
          </section>
        ` : ''}
      </section>
    `;
  };




  const openAvatarCropper = file => new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const root = document.getElementById('modal-root');
    const modalBody = root?.querySelector('.modal-body');
    if (!modalBody) {
      URL.revokeObjectURL(url);
      resolve(null);
      return;
    }

    const overlay = document.createElement('div');
    overlay.className = 'avatar-cropper-overlay';
    overlay.innerHTML = `
      <div class="avatar-cropper">
        <div class="avatar-cropper-head">
          <div>
            <h3>Editar imagen</h3>
            <p>Ajusta el encuadre, cambia el zoom y confirma el recorte final.</p>
          </div>
        </div>
        <div class="avatar-cropper-grid">
          <section class="avatar-cropper-stage" id="avatar-cropper-stage" aria-label="Zona de recorte">
            <img id="avatar-cropper-image" alt="" draggable="false" ondragstart="return false">
            <div class="avatar-cropper-mask" aria-hidden="true"></div>
          </section>
          <aside class="avatar-cropper-meta">
            <div class="avatar-cropper-preview-label">Vista previa</div>
            <div class="avatar-cropper-preview-frame">
              <div class="avatar-cropper-preview-circle" id="avatar-cropper-preview-circle">
                <img id="avatar-cropper-preview-image" alt="" draggable="false" aria-hidden="true">
              </div>
            </div>
            <div class="avatar-cropper-hint">Arrastra para centrar. El recorte final será circular.</div>
            <label class="field avatar-cropper-field">
              <span>Zoom</span>
              <input id="avatar-cropper-zoom" type="range" min="1" max="3" step="0.01" value="1" />
            </label>
            <div class="modal-foot-actions avatar-cropper-actions">
              <div class="modal-foot-left">
                <button type="button" class="modal-secondary" id="avatar-cropper-cancel">Cancelar</button>
              </div>
              <div class="modal-foot-right">
                <button type="button" class="modal-primary" id="avatar-cropper-confirm">Usar imagen</button>
              </div>
            </div>
          </aside>
        </div>
      </div>
    `;

    modalBody.style.position = modalBody.style.position || 'relative';
    modalBody.appendChild(overlay);
    const image = overlay.querySelector('#avatar-cropper-image');
    const previewImage = overlay.querySelector('#avatar-cropper-preview-image');
    const zoomInput = overlay.querySelector('#avatar-cropper-zoom');
    const confirmBtn = overlay.querySelector('#avatar-cropper-confirm');
    const cancelBtn = overlay.querySelector('#avatar-cropper-cancel');
    if (!image || !previewImage || !zoomInput || !confirmBtn || !cancelBtn) {
      overlay.remove();
      URL.revokeObjectURL(url);
      resolve(null);
      return;
    }

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const state = { scale: 1, offsetX: 0, offsetY: 0, dragging: false, startX: 0, startY: 0 };
    let naturalW = 0;
    let naturalH = 0;
    const stage = overlay.querySelector('#avatar-cropper-stage');
    const previewFrame = overlay.querySelector('.avatar-cropper-preview-frame');

    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

    const getMetrics = (boxW, boxH) => {
      const baseScale = Math.max(boxW / naturalW, boxH / naturalH);
      const scale = baseScale * state.scale;
      const drawnW = naturalW * scale;
      const drawnH = naturalH * scale;
      return {
        baseScale,
        scale,
        drawnW,
        drawnH,
        limitX: Math.max(0, (drawnW - boxW) / 2),
        limitY: Math.max(0, (drawnH - boxH) / 2)
      };
    };

    const applyToTarget = (target, boxW, boxH, referenceW = boxW, referenceH = boxH) => {
      if (!target || !boxW || !boxH || !naturalW || !naturalH) return;
      const { drawnW, drawnH } = getMetrics(boxW, boxH);
      const offsetX = referenceW ? (state.offsetX / referenceW) * boxW : 0;
      const offsetY = referenceH ? (state.offsetY / referenceH) * boxH : 0;
      target.style.width = `${drawnW}px`;
      target.style.height = `${drawnH}px`;
      target.style.left = `${(boxW / 2) - (drawnW / 2) + offsetX}px`;
      target.style.top = `${(boxH / 2) - (drawnH / 2) + offsetY}px`;
      target.style.transform = 'none';
      target.style.maxWidth = 'none';
      target.style.maxHeight = 'none';
    };

    const render = () => {
      if (!naturalW || !naturalH) return;
      const stageRect = stage?.getBoundingClientRect();
      const previewRect = previewFrame?.getBoundingClientRect();
      const stageW = Math.max(180, Math.floor(stageRect?.width || 240));
      const stageH = Math.max(180, Math.floor(stageRect?.height || 240));
      const previewW = Math.max(160, Math.floor(previewRect?.width || 220));
      const previewH = Math.max(160, Math.floor(previewRect?.height || 220));
      const stageMetrics = getMetrics(stageW, stageH);
      state.offsetX = clamp(state.offsetX, -stageMetrics.limitX, stageMetrics.limitX);
      state.offsetY = clamp(state.offsetY, -stageMetrics.limitY, stageMetrics.limitY);
      applyToTarget(image, stageW, stageH);
      applyToTarget(previewImage, previewW, previewH, stageW, stageH);
      const previewContainer = previewImage?.parentElement;
      if (previewContainer) {
        previewContainer.style.width = `${previewW}px`;
        previewContainer.style.height = `${previewH}px`;
      }
    };

    const stopNativeDrag = ev => {
      ev.preventDefault();
      ev.stopPropagation();
      return false;
    };

    image.addEventListener('dragstart', stopNativeDrag);
    previewImage.addEventListener('dragstart', stopNativeDrag);
    image.addEventListener('selectstart', stopNativeDrag);
    previewImage.addEventListener('selectstart', stopNativeDrag);
    image.style.userSelect = 'none';
    image.style.webkitUserDrag = 'none';
    previewImage.style.userSelect = 'none';
    previewImage.style.webkitUserDrag = 'none';
    image.style.touchAction = 'none';

    const syncSource = () => {
      previewImage.src = image.src;
    };

    image.onload = () => {
      naturalW = image.naturalWidth;
      naturalH = image.naturalHeight;
      zoomInput.value = String(state.scale);
      syncSource();
      render();
    };
    image.src = url;
    previewImage.src = url;

    zoomInput.addEventListener('input', () => {
      state.scale = Number(zoomInput.value || 1);
      render();
    });

    const pointerDown = ev => {
      if (ev.button != null && ev.button !== 0) return;
      state.dragging = true;
      state.startX = ev.clientX;
      state.startY = ev.clientY;
      image.setPointerCapture?.(ev.pointerId);
      ev.preventDefault();
    };

    const pointerMove = ev => {
      if (!state.dragging) return;
      const stageRect = stage?.getBoundingClientRect();
      const stageW = Math.max(1, Number(stageRect?.width || 1));
      const stageH = Math.max(1, Number(stageRect?.height || 1));
      const stageMetrics = getMetrics(stageW, stageH);
      state.offsetX = clamp(state.offsetX + (ev.clientX - state.startX), -stageMetrics.limitX, stageMetrics.limitX);
      state.offsetY = clamp(state.offsetY + (ev.clientY - state.startY), -stageMetrics.limitY, stageMetrics.limitY);
      state.startX = ev.clientX;
      state.startY = ev.clientY;
      render();
      ev.preventDefault();
    };

    const pointerUp = ev => {
      state.dragging = false;
      try { image.releasePointerCapture?.(ev?.pointerId); } catch {}
    };

    image.addEventListener('pointerdown', pointerDown);
    image.addEventListener('pointermove', pointerMove);
    image.addEventListener('pointerup', pointerUp);
    image.addEventListener('pointercancel', pointerUp);
    image.addEventListener('pointerleave', pointerUp);
    image.addEventListener('mousedown', pointerDown);
    window.addEventListener('mousemove', pointerMove, { passive: false });
    window.addEventListener('mouseup', pointerUp);

    const syncPreviewOnResize = () => requestAnimationFrame(render);
    const resizeObserver = 'ResizeObserver' in window
      ? new ResizeObserver(syncPreviewOnResize)
      : null;
    resizeObserver?.observe(stage);
    resizeObserver?.observe(previewFrame);
    window.addEventListener('resize', syncPreviewOnResize);

    const cleanup = () => {
      window.removeEventListener('mousemove', pointerMove);
      window.removeEventListener('mouseup', pointerUp);
      window.removeEventListener('resize', syncPreviewOnResize);
      resizeObserver?.disconnect?.();
      overlay.remove();
      URL.revokeObjectURL(url);
    };

    cancelBtn.onclick = ev => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      cleanup();
      resolve(null);
    };

    confirmBtn.onclick = async ev => {
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
      const size = 512;
      canvas.width = size;
      canvas.height = size;
      const stageRect = stage?.getBoundingClientRect();
      const stageW = Math.max(1, Math.floor(stageRect?.width || 240));
      const stageH = Math.max(1, Math.floor(stageRect?.height || 240));
      const { drawnW, drawnH } = getMetrics(size, size);
      const offsetX = (size - drawnW) / 2 + (state.offsetX / stageW) * size;
      const offsetY = (size - drawnH) / 2 + (state.offsetY / stageH) * size;
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(image, offsetX, offsetY, drawnW, drawnH);
      const blob = await new Promise(res => canvas.toBlob(res, 'image/png', 0.96));
      cleanup();
      if (!blob) return resolve(null);
      resolve(new File([blob], file.name.replace(/\.[^.]+$/, '') + '.png', { type: 'image/png' }));
    };
  });

  const bindPrefsTab = () => {
    const inputs = panel?.querySelectorAll('[data-pref-key]') || [];
    inputs.forEach(input => {
      input.onchange = () => {
        const key = String(input.dataset.prefKey || '');
        const checked = Boolean(input.checked);
        const [group, name] = key.split('.');
        if (!group || !name) return;
        persistUserPrefs({ [group]: { [name]: checked } });
        if (group === 'voice' && name === 'activeSpeaker') {
          refreshVoiceRoomFromStore({ voiceManager });
        }
      };
    });

    const deviceInputs = panel?.querySelectorAll('[data-device-select]') || [];
    deviceInputs.forEach(select => {
      select.onchange = async () => {
        const kind = String(select.dataset.deviceSelect || '');
        const value = String(select.value || '');
        persistUserPrefs({ voice: kind === 'input' ? { audioInputDeviceId: value } : { audioOutputDeviceId: value } });
        try {
          if (kind === 'input') {
            await voiceManager?.setAudioInputDevice?.(value);
          } else {
            await voiceManager?.setAudioOutputDevice?.(value);
          }
        } catch (err) {
          pushToast(err?.message || 'No se pudo aplicar el dispositivo', 'error');
        }
      };
    });

    refreshVoiceDeviceSelectors(panel);

    const keybindInputs = panel?.querySelectorAll('[data-keybind-input]') || [];
    keybindInputs.forEach(input => {
      const key = String(input.dataset.keybindInput || '');
      const commit = value => {
        const next = formatHotkey(value || '');
        persistUserPrefs({ keybinds: { [key]: next || '' } });
        input.value = next;
      };
      input.addEventListener('keydown', ev => {
        if (ev.key === 'Tab') return;
        ev.preventDefault();
        if ((ev.key === 'Backspace' || ev.key === 'Delete') && !ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey) {
          ev.preventDefault();
          commit('');
          return;
        }
        if (ev.key === 'Escape' && !ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey) {
          commit('Escape');
          return;
        }
        const parts = [];
        if (ev.ctrlKey) parts.push('Ctrl');
        if (ev.shiftKey) parts.push('Shift');
        if (ev.altKey) parts.push('Alt');
        if (ev.metaKey) parts.push('Cmd');
        const rawKey = String(ev.key || '').trim();
        const mapped = rawKey === ' ' ? 'Space' : rawKey.length === 1 ? rawKey.toUpperCase() : rawKey;
        if (!mapped || ['Control', 'Shift', 'Alt', 'Meta'].includes(mapped)) return;
        parts.push(mapped);
        commit(parts.join('+'));
      });
      input.addEventListener('blur', () => commit(input.value));
    });
  };

  const bindApplicationTab = () => {
    if (!isDesktop) return;
    const controls = [
      { key: 'startup', selector: '[data-desktop-setting="startup"]', getter: 'getStartup', setter: 'setStartup' },
      { key: 'minimizeToTray', selector: '[data-desktop-setting="minimizeToTray"]', getter: 'getMinimizeToTray', setter: 'setMinimizeToTray' },
      { key: 'runInBackground', selector: '[data-desktop-setting="runInBackground"]', getter: 'getRunInBackground', setter: 'setRunInBackground' }
    ];

    controls.forEach(control => {
      const checkbox = panel?.querySelector(control.selector);
      const getter = desktopSettings?.[control.getter];
      const setter = desktopSettings?.[control.setter];
      if (!checkbox || !getter || !setter) return;
      checkbox.disabled = true;
      Promise.resolve()
        .then(() => getter())
        .then(enabled => {
          applicationState[`${control.key}Enabled`] = Boolean(enabled);
          applicationState[`${control.key}Loaded`] = true;
          checkbox.checked = Boolean(enabled);
          checkbox.disabled = false;
        })
        .catch(() => {
          applicationState[`${control.key}Loaded`] = true;
          checkbox.disabled = true;
        });
      checkbox.addEventListener('change', async () => {
        checkbox.disabled = true;
        try {
          await setter(Boolean(checkbox.checked));
          applicationState[`${control.key}Enabled`] = Boolean(checkbox.checked);
        } catch (error) {
          checkbox.checked = applicationState[`${control.key}Enabled`];
          pushToast(error?.message || 'No se pudo guardar la preferencia de escritorio', 'error');
        } finally {
          checkbox.disabled = false;
        }
      });
    });

    const updateButtons = panel?.querySelectorAll('[data-update-action]') || [];
    updateButtons.forEach(button => {
      button.addEventListener('click', async () => {
        const action = String(button.dataset.updateAction || '');
        if (!action) return;
        button.disabled = true;
        try {
          if (action === 'check') {
            setUpdaterState({ status: 'checking', error: '' });
          }
          await runUpdaterAction(action);
        } catch (error) {
          pushToast(error?.message || 'No se pudo completar la acción', 'error');
        } finally {
          button.disabled = false;
        }
      });
    });

    if (isUpdaterAvailable()) {
      Promise.resolve()
        .then(() => window.mchatUpdater?.getStatus?.())
        .then(snapshot => {
          if (snapshot) setUpdaterState(normalizeUpdaterSnapshot(snapshot));
        })
        .catch(() => {});
    }
  };

  const bindAccountTab = () => {
    const form = document.getElementById('settings-form');
    const avatarBtn = document.getElementById('avatar-picker-btn');
    const fileInput = document.getElementById('avatar-file-input');
    const avatarResetBtn = document.getElementById('avatar-reset-btn');
    const error = document.getElementById('modal-error');
    const logoutBtn = document.getElementById('logout-btn');
    if (!form || !avatarBtn || !fileInput || !logoutBtn) return;

    let pendingAvatarClear = false;
    let pendingAvatarUploaded = false;

    const renderAvatarPreview = (src, forceGif = false) => {
      const safeSrc = safeMediaUrl(src, { allowBlob: true });
      const shouldAnimate = Boolean(forceGif || isGifUrl(safeSrc) || (String(src || '').startsWith('blob:') && String(pendingAvatarFile?.type || '').toLowerCase() === 'image/gif'));
      avatarBtn.innerHTML = safeSrc
        ? (shouldAnimate
          ? `<canvas class="avatar-picker-preview avatar-gif" style="width:100%;height:100%" data-gif-avatar="${escapeHtml(safeSrc)}" data-gif-loops="2" aria-label="Avatar animado"></canvas>`
          : `<img src="${escapeHtml(safeSrc)}" alt="">`)
        : `${escapeHtml((user?.username || '?').slice(0, 2).toUpperCase())}`;
      requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(avatarBtn));
    };

    const syncAvatarToState = avatarUrl => {
      if (!avatarUrl) return;
      const current = store.getState().user || user || {};
      const nextUser = { ...current, avatar_url: avatarUrl };
      store.setState({ user: nextUser });
      renderAvatarPreview(avatarUrl);
      pendingAvatarUploaded = true;
      pendingAvatarFile = null;
      if (pendingAvatarPreview) {
        URL.revokeObjectURL(pendingAvatarPreview);
        pendingAvatarPreview = null;
      }
    };

    const clearAvatarSelection = () => {
      pendingAvatarFile = null;
      pendingAvatarPreview = null;
      pendingAvatarUploaded = false;
      pendingAvatarClear = true;
      if (fileInput) fileInput.value = '';
      renderAvatarPreview('');
      pushToast('Se usará el avatar predeterminado al guardar.', 'info');
    };

    avatarBtn.onclick = () => fileInput.click();
    avatarResetBtn?.addEventListener('click', clearAvatarSelection);
    fileInput.onchange = async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      pendingAvatarClear = false;
      try {
        const isGif = String(file.type || '').toLowerCase() === 'image/gif';
        const uploadFile = isGif ? file : await openAvatarCropper(file);
        if (!uploadFile) return;
        if (pendingAvatarPreview) URL.revokeObjectURL(pendingAvatarPreview);
        pendingAvatarPreview = URL.createObjectURL(uploadFile);
        renderAvatarPreview(pendingAvatarPreview, isGif);
        const avatarData = await api.uploadAvatar(uploadFile);
        syncAvatarToState(avatarData.avatarUrl);
        pushToast(isGif ? 'GIF de avatar actualizado' : 'Avatar actualizado', 'success');
      } catch (err) {
        error.textContent = err.message;
      }
    };

    logoutBtn.onclick = async () => { await logout(); };
    form.onsubmit = async ev => {
      ev.preventDefault();
      error.textContent = '';
      const body = Object.fromEntries(new FormData(form).entries());
      try {
        if (pendingAvatarClear) body.avatar_url = null;
        const data = await api.updateProfile(body);
        const userNext = { ...data.user, avatar_url: pendingAvatarClear ? null : (store.getState().user?.avatar_url || data.user.avatar_url) };
        const nextPresence = { ...(store.getState().presences || {}), [userNext.id]: { ...(store.getState().presences?.[userNext.id] || {}), status: userNext.status } };
        store.setState({ user: userNext, presences: nextPresence });
        socket?.emit?.('presence:update', { status: userNext.status });
        pushToast('Perfil guardado', 'success');
        closeModal();
        renderChrome();
      } catch (err) {
        error.textContent = err.message;
      }
    };
  };

  const renderActiveTab = () => {
    if (!panel) return;
    const renderers = {
      account: renderAccountTab,
      voice: renderVoiceTab,
      notifications: renderNotificationsTab,
      application: renderApplicationTab
    };
    const renderTab = renderers[activeTab] || renderAccountTab;
    panel.innerHTML = renderTab();
    nav?.querySelectorAll('[data-settings-tab]').forEach(btn => btn.classList.toggle('is-active', btn.dataset.settingsTab === activeTab));
    window.__MB_REFRESH_SETTINGS_TAB__ = () => {
      if (activeTab === 'application') renderActiveTab();
    };
    if (activeTab === 'account') bindAccountTab();
    if (activeTab === 'voice' || activeTab === 'notifications') bindPrefsTab();
    if (activeTab === 'application') bindApplicationTab();
  };

  nav?.addEventListener('click', ev => {
    const btn = ev.target.closest('[data-settings-tab]');
    if (!btn) return;
    activeTab = btn.dataset.settingsTab || 'account';
    renderActiveTab();
  });

  if (navigator.mediaDevices?.removeEventListener && navigator.mediaDevices.__mbDeviceChangeHandler) {
    navigator.mediaDevices.removeEventListener('devicechange', navigator.mediaDevices.__mbDeviceChangeHandler);
  }
  navigator.mediaDevices.__mbDeviceChangeHandler = () => {
    if (activeTab === 'voice') refreshVoiceDeviceSelectors(panel);
  };
  navigator.mediaDevices?.addEventListener?.('devicechange', navigator.mediaDevices.__mbDeviceChangeHandler);

  bindUpdaterBridge();
  renderActiveTab();
}


async function logout() {
  try {
    await api.logout();
  } finally {
    location.reload();
  }
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[s] || s));
}

function safeMediaUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('/')) return raw;
  if (raw.startsWith('blob:')) return raw;
  try {
    const url = new URL(raw, window.location.origin);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.toString();
  } catch {
    return '';
  }
}

function isGifUrl(value) {
  return /\.gif(?:$|[?#])/i.test(String(value || '').trim());
}

function readGifByte(data, offset) {
  return data[offset] ?? 0;
}

function readGifWord(data, offset) {
  return readGifByte(data, offset) | (readGifByte(data, offset + 1) << 8);
}

function decodeGifSubBlocks(data, offset) {
  const bytes = [];
  let cursor = offset;
  while (cursor < data.length) {
    const size = readGifByte(data, cursor++);
    if (!size) break;
    for (let i = 0; i < size && cursor + i < data.length; i += 1) bytes.push(readGifByte(data, cursor + i));
    cursor += size;
  }
  return { bytes: new Uint8Array(bytes), nextOffset: cursor };
}

function decodeGifLzw(minCodeSize, data) {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let dict = [];

  const reset = () => {
    dict = [];
    for (let i = 0; i < clearCode; i += 1) dict[i] = [i];
    dict[clearCode] = null;
    dict[endCode] = null;
    codeSize = minCodeSize + 1;
  };
  reset();

  let bitPos = 0;
  const readCode = () => {
    let code = 0;
    for (let i = 0; i < codeSize; i += 1) {
      const byteIndex = bitPos >> 3;
      if (byteIndex >= data.length) return null;
      const bit = (data[byteIndex] >> (bitPos & 7)) & 1;
      code |= bit << i;
      bitPos += 1;
    }
    return code;
  };

  const output = [];
  let prev = null;

  while (true) {
    const code = readCode();
    if (code === null) break;
    if (code === clearCode) {
      reset();
      prev = null;
      continue;
    }
    if (code === endCode) break;

    let entry = null;
    if (dict[code]) entry = dict[code].slice();
    else if (code === dict.length && prev) entry = prev.concat(prev[0]);
    if (!entry) break;

    output.push(...entry);
    if (prev) {
      dict.push(prev.concat(entry[0]));
      if (dict.length === (1 << codeSize) && codeSize < 12) codeSize += 1;
    }
    prev = entry;
  }

  return output;
}

function composeGifFrame(basePixels, frame, width, height, palette, transparentIndex) {
  const { x, y, w, h, pixels } = frame;
  for (let row = 0; row < h; row += 1) {
    const destY = y + row;
    if (destY < 0 || destY >= height) continue;
    for (let col = 0; col < w; col += 1) {
      const destX = x + col;
      if (destX < 0 || destX >= width) continue;
      const idx = pixels[row * w + col];
      if (transparentIndex !== null && idx === transparentIndex) continue;
      const color = palette[idx];
      if (!color) continue;
      const offset = (destY * width + destX) * 4;
      basePixels[offset] = color[0];
      basePixels[offset + 1] = color[1];
      basePixels[offset + 2] = color[2];
      basePixels[offset + 3] = 255;
    }
  }
}

function clearGifRect(basePixels, frame, width, height) {
  const { x, y, w, h } = frame;
  for (let row = 0; row < h; row += 1) {
    const destY = y + row;
    if (destY < 0 || destY >= height) continue;
    for (let col = 0; col < w; col += 1) {
      const destX = x + col;
      if (destX < 0 || destX >= width) continue;
      const offset = (destY * width + destX) * 4;
      basePixels[offset] = 0;
      basePixels[offset + 1] = 0;
      basePixels[offset + 2] = 0;
      basePixels[offset + 3] = 0;
    }
  }
}

function cloneGifBuffer(buffer) {
  return new Uint8ClampedArray(buffer);
}

async function decodeGifFrames(blob) {
  const data = new Uint8Array(await blob.arrayBuffer());
  if (data.length < 13) return null;
  const header = String.fromCharCode(...data.slice(0, 6));
  if (!header.startsWith('GIF')) return null;

  const width = readGifWord(data, 6);
  const height = readGifWord(data, 8);
  const packed = readGifByte(data, 10);
  const gctFlag = Boolean(packed & 0x80);
  const gctSize = 2 ** ((packed & 0x07) + 1);
  let offset = 13;

  let globalPalette = [];
  if (gctFlag) {
    for (let i = 0; i < gctSize && offset + 2 < data.length; i += 1) {
      globalPalette.push([readGifByte(data, offset), readGifByte(data, offset + 1), readGifByte(data, offset + 2)]);
      offset += 3;
    }
  }

  const frames = [];
  let gce = { disposal: 0, transparentIndex: null, delay: 10 };

  while (offset < data.length) {
    const introducer = readGifByte(data, offset++);
    if (introducer === 0x3B) break;
    if (introducer === 0x21) {
      const label = readGifByte(data, offset++);
      if (label === 0xF9) {
        const blockSize = readGifByte(data, offset++);
        if (blockSize >= 4 && offset + blockSize <= data.length) {
          const packedFields = readGifByte(data, offset);
          const disposal = (packedFields >> 2) & 0x07;
          const transparent = Boolean(packedFields & 0x01);
          const delay = Math.max(2, readGifWord(data, offset + 1));
          const transIndex = readGifByte(data, offset + 3);
          gce = { disposal, delay, transparentIndex: transparent ? transIndex : null };
        }
        offset += blockSize;
        if (readGifByte(data, offset) === 0x00) offset += 1;
        continue;
      }
      if (label === 0xFF) {
        const blockSize = readGifByte(data, offset++);
        offset += blockSize;
        const skip = decodeGifSubBlocks(data, offset);
        offset = skip.nextOffset;
        continue;
      }
      const skip = decodeGifSubBlocks(data, offset);
      offset = skip.nextOffset;
      continue;
    }
    if (introducer === 0x2C) {
      const x = readGifWord(data, offset); offset += 2;
      const y = readGifWord(data, offset); offset += 2;
      const w = readGifWord(data, offset); offset += 2;
      const h = readGifWord(data, offset); offset += 2;
      const descriptorPacked = readGifByte(data, offset++);
      const localPaletteFlag = Boolean(descriptorPacked & 0x80);
      const interlaced = Boolean(descriptorPacked & 0x40);
      const localPaletteSize = 2 ** ((descriptorPacked & 0x07) + 1);

      let palette = globalPalette;
      if (localPaletteFlag) {
        palette = [];
        for (let i = 0; i < localPaletteSize && offset + 2 < data.length; i += 1) {
          palette.push([readGifByte(data, offset), readGifByte(data, offset + 1), readGifByte(data, offset + 2)]);
          offset += 3;
        }
      }

      const minCodeSize = readGifByte(data, offset++);
      const sub = decodeGifSubBlocks(data, offset);
      offset = sub.nextOffset;
      const indices = decodeGifLzw(minCodeSize, sub.bytes);
      const pixels = new Uint16Array(w * h);

      if (interlaced) {
        const passStarts = [0, 4, 2, 1];
        const passSteps = [8, 8, 4, 2];
        let cursor = 0;
        for (let pass = 0; pass < 4; pass += 1) {
          for (let row = passStarts[pass]; row < h; row += passSteps[pass]) {
            for (let col = 0; col < w; col += 1) {
              pixels[row * w + col] = indices[cursor++] ?? 0;
            }
          }
        }
      } else {
        for (let i = 0; i < pixels.length; i += 1) {
          pixels[i] = indices[i] ?? 0;
        }
      }

      frames.push({
        x, y, w, h, pixels,
        palette,
        transparentIndex: gce.transparentIndex,
        delay: Math.max(20, (gce.delay || 10) * 10),
        disposal: gce.disposal || 0
      });

      gce = { disposal: 0, transparentIndex: null, delay: 10 };
      continue;
    }

    break;
  }

  if (!frames.length) return null;
  return { width, height, frames };
}

const gifAvatarPlaybackCache = window.__MB_GIF_AVATAR_CACHE || (window.__MB_GIF_AVATAR_CACHE = new Map());

async function playLimitedGifAvatar(imageEl, src, loops = 2) {
  if (!imageEl || !src) return false;
  if (gifAvatarPlaybackCache.get(src)?.completed) return true;
  const playLoops = Math.max(1, Number(loops) || 1);

  try {
    const res = await fetch(src, { credentials: 'include' });
    if (!res.ok) return false;
    const blob = await res.blob();
    const decoded = await decodeGifFrames(blob);
    if (!decoded?.frames?.length) return false;

    const canvas = imageEl instanceof HTMLCanvasElement ? imageEl : null;
    if (!canvas) return false;

    canvas.width = Math.max(1, decoded.width || 88);
    canvas.height = Math.max(1, decoded.height || 88);
    canvas.classList.add('avatar-gif');
    const ctx = canvas.getContext?.('2d');
    if (!ctx) return false;

    const working = new Uint8ClampedArray(canvas.width * canvas.height * 4);
    const frameImages = decoded.frames.map(frame => {
      const saved = frame.disposal === 3 ? cloneGifBuffer(working) : null;
      composeGifFrame(working, frame, canvas.width, canvas.height, frame.palette, frame.transparentIndex);
      const imageData = new ImageData(new Uint8ClampedArray(working), canvas.width, canvas.height);
      if (frame.disposal === 2) {
        clearGifRect(working, frame, canvas.width, canvas.height);
      } else if (frame.disposal === 3 && saved) {
        working.set(saved);
      }
      return { imageData, delay: frame.delay };
    });

    if (!frameImages.length) return false;

    const previewCanvas = document.createElement('canvas');
    previewCanvas.width = canvas.width;
    previewCanvas.height = canvas.height;
    const previewCtx = previewCanvas.getContext?.('2d');
    if (previewCtx) previewCtx.putImageData(frameImages[0].imageData, 0, 0);
    const previewDataUrl = previewCtx ? previewCanvas.toDataURL('image/png') : '';

    const shell = canvas.closest?.('.avatar-shell');

    let loopCount = 0;
    let frameIndex = 0;
    const drawFrame = index => {
      const frame = frameImages[index];
      if (frame) ctx.putImageData(frame.imageData, 0, 0);
    };

    const schedule = () => {
      drawFrame(frameIndex);
      canvas.classList.add('is-ready');
      shell?.classList.add('is-gif-ready');
      const frame = frameImages[frameIndex];
      frameIndex += 1;
      if (frameIndex >= frameImages.length) {
        frameIndex = 0;
        loopCount += 1;
        if (loopCount >= playLoops) {
          gifAvatarPlaybackCache.set(src, { completed: true, at: Date.now(), previewDataUrl, width: canvas.width, height: canvas.height });
          return;
        }
      }
      setTimeout(schedule, Math.max(20, frame?.delay || 100));
    };

    schedule();
    return true;
  } catch {
    return false;
  }
}

function paintCachedGifPreview(canvas, cached) {
  if (!(canvas instanceof HTMLCanvasElement)) return false;
  const src = String(cached?.previewDataUrl || '').trim();
  if (!src) return false;

  const width = Math.max(1, Number(cached?.width) || canvas.width || 88);
  const height = Math.max(1, Number(cached?.height) || canvas.height || 88);
  canvas.width = width;
  canvas.height = height;
  canvas.classList.add('avatar-gif');

  const ctx = canvas.getContext?.('2d');
  if (!ctx) return false;

  const img = new Image();
  img.onload = () => {
    try {
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      canvas.classList.add('is-ready');
      canvas.closest?.('.avatar-shell')?.classList.add('is-gif-ready');
    } catch {}
  };
  img.src = src;
  return true;
}

function initializeLimitedGifAvatars(root = document) {
  if (!root?.querySelectorAll) return;
  const canvases = root.querySelectorAll('[data-gif-avatar]:not([data-gif-loaded])');
  for (const canvas of canvases) {
    const src = String(canvas.dataset?.gifAvatar || '').trim();
    if (!src) continue;
    const loops = Math.max(1, Number(canvas.dataset?.gifLoops || 2) || 2);
    canvas.dataset.gifLoaded = '1';
    const cached = gifAvatarPlaybackCache.get(src);
    if (cached?.completed) {
      paintCachedGifPreview(canvas, cached);
      continue;
    }
    playLimitedGifAvatar(canvas, src, loops).catch(() => {
      try { delete canvas.dataset.gifLoaded; } catch {}
    });
  }
}
window.__MB_INIT_GIF_AVATARS = initializeLimitedGifAvatars;

