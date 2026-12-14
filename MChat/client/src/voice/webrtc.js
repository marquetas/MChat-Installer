import { loadUserPrefs } from '../utils/userPrefs.js';
const RTC_CONFIG = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
};

function hasSecureVoiceContext() {
  return Boolean(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

function describeMicrophoneError(err) {
  const name = String(err?.name || '').toLowerCase();
  if (!hasSecureVoiceContext()) {
    return 'El chat de voz necesita HTTPS o localhost para pedir permiso de micrófono.';
  }
  if (name === 'notallowederror' || name === 'securityerror') {
    return 'El navegador bloqueó el micrófono. Revisa el permiso del sitio.';
  }
  if (name === 'notfounderror') {
    return 'No se encontró ningún micrófono disponible.';
  }
  if (name === 'notreadableerror') {
    return 'El micrófono está ocupado por otra aplicación.';
  }
  return err?.message || 'No se pudo acceder al micrófono.';
}

function normalizeSession(session) {
  if (!session) return null;
  return {
    id: session.id,
    serverId: session.serverId ?? session.server_id ?? null,
    channelId: session.channelId ?? session.channel_id ?? null,
    userId: session.userId ?? session.user_id ?? null,
    status: session.status,
    muted: Boolean(session.muted),
    deafened: Boolean(session.deafened),
    screenSharing: Boolean(session.screenSharing ?? session.screen_sharing),
    cameraEnabled: Boolean(session.cameraEnabled ?? session.camera_enabled),
    createdAt: session.createdAt ?? session.created_at ?? null,
    updatedAt: session.updatedAt ?? session.updated_at ?? null
  };
}

function normalizeParticipant(participant) {
  if (!participant) return null;
  return {
    sessionId: participant.sessionId ?? participant.session_id ?? null,
    serverId: participant.serverId ?? participant.server_id ?? null,
    channelId: participant.channelId ?? participant.channel_id ?? null,
    userId: participant.userId ?? participant.user_id ?? null,
    username: participant.username || 'Usuario',
    avatarUrl: participant.avatarUrl ?? participant.avatar_url ?? '',
    tag: participant.tag || '',
    status: String(participant.status || 'offline').toLowerCase(),
    muted: Boolean(participant.muted),
    deafened: Boolean(participant.deafened),
    screenSharing: Boolean(participant.screenSharing ?? participant.screen_sharing),
    cameraEnabled: Boolean(participant.cameraEnabled ?? participant.camera_enabled)
  };
}

function stringifyId(value) {
  return String(value ?? '');
}

function getVoicePrefs(store) {
  return store?.getState?.()?.ui?.userPrefs || loadUserPrefs();
}

function looksLikeScreenTrack(track) {
  if (!track) return false;
  const label = String(track.label || '').toLowerCase();
  const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
  const displaySurface = String(settings.displaySurface || '').toLowerCase();
  return Boolean(displaySurface && displaySurface !== 'monitor' || label.includes('screen') || label.includes('window') || label.includes('display') || label.includes('tab'));
}

function looksLikeScreenStream(stream) {
  return looksLikeScreenTrack(stream?.getVideoTracks?.()[0] || null);
}

function bindMediaStreamToVideo(video, stream, { mute = true } = {}) {
  if (!video) return;
  video.autoplay = true;
  video.playsInline = true;
  video.setAttribute('autoplay', '');
  video.setAttribute('playsinline', '');
  video.muted = Boolean(mute);
  video.volume = 0;
  video.disablePictureInPicture = true;
  video.controls = false;
  if (!stream) {
    if (video.srcObject) video.srcObject = null;
    return;
  }
  const attach = () => {
    if (!video || video.isConnected === false) return;
    if (video.srcObject !== stream) video.srcObject = stream;
    const playResult = video.play?.();
    if (playResult?.catch) playResult.catch(() => {});
  };
  attach();
  if (video.readyState < 1) {
    video.onloadedmetadata = () => {
      video.onloadedmetadata = null;
      attach();
    };
  }
  requestAnimationFrame(attach);
}

function getScreenCaptureMode(stream) {
  const track = stream?.getVideoTracks?.()[0] || null;
  const settings = typeof track?.getSettings === 'function' ? track.getSettings() : {};
  const displaySurface = String(settings.displaySurface || track?.label || '').toLowerCase();
  const label = String(track?.label || '').toLowerCase();
  const title = String(document?.title || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const host = String(window.location?.hostname || '').toLowerCase();
  const appName = 'marblockchat';
  const selfCapture = Boolean(
    (title && label.includes(title)) ||
    (title && label.includes(title.replace(/[^a-z0-9]+/gi, ' ').trim())) ||
    (host && label.includes(host)) ||
    label.includes(appName)
  );
  return {
    displaySurface,
    mirrorBlocked: selfCapture
  };
}

function getParticipantById(voiceState, peerId) {
  const id = String(peerId || '');
  const participants = Array.isArray(voiceState?.participants) ? voiceState.participants : [];
  return participants.find(participant => String(participant?.userId || participant?.user_id || '') === id) || null;
}

function isScreenParticipant(voiceState, peerId) {
  const participant = getParticipantById(voiceState, peerId);
  if (participant && participant.screenSharing) return true;
  return String(peerId || '') === String(voiceState?.session?.userId || voiceState?.session?.user_id || '') && Boolean(voiceState?.screenSharing);
}

function shouldInitiate(localUserId, remoteUserId) {
  const local = stringifyId(localUserId);
  const remote = stringifyId(remoteUserId);
  if (!local || !remote || local === remote) return false;
  return local > remote;
}


async function createAndSendOffer(socket, peerId, peer) {
  if (!socket || !peer || peer.signalingState !== 'stable') return;
  if (peer._negotiationLock) return;
  peer._negotiationLock = true;
  try {
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    socket.emit('voice:signal', { to: peerId, signal: { sdp: peer.localDescription } });
  } catch {
    // best effort
  } finally {
    peer._negotiationLock = false;
  }
}

export class VoiceManager {
  constructor(socket, store) {
    this.socket = socket;
    this.store = store;
    this.peers = new Map();
    this.localStream = null;
    this.screenStream = null;
    this.cameraStream = null;
    this.session = null;
    this.remoteAudioEls = new Map();
    this.remoteAudioSourceNodes = new Map();
    this.remoteAudioGainNodes = new Map();
    this.audioOutputDeviceId = '';
    this.pendingCandidates = new Map();
    this.speakingMonitors = new Map();
    this.audioContext = null;
    this.screenSenders = new Map();
    this.cameraSenders = new Map();
    this.remoteScreenStreams = new Map();
    this.remoteCameraStreams = new Map();
    this.remoteAudioStreams = new Map();
    this.participantAudioPrefs = new Map();
    this.screenSharePromise = null;
    this.screenCaptureMode = 'monitor';
    this.screenPreviewBlocked = false;
    this._mediaSyncRaf = 0;
    this._closed = false;
  }

  get currentUserId() {
    return this.store.getState()?.user?.id || null;
  }

  getPreferredAudioInputDeviceId() {
    return String(getVoicePrefs(this.store).voice?.audioInputDeviceId || '').trim();
  }

  getPreferredAudioOutputDeviceId() {
    const prefs = getVoicePrefs(this.store);
    return String(this.audioOutputDeviceId || prefs.voice?.audioOutputDeviceId || '').trim();
  }

  async applyAudioOutputDeviceToElement(audio) {
    const deviceId = this.getPreferredAudioOutputDeviceId();
    if (!audio || !deviceId || typeof audio.setSinkId !== 'function') return;
    try { await audio.setSinkId(deviceId); } catch {}
  }

  async applyAudioOutputDeviceToContext() {
    const deviceId = this.getPreferredAudioOutputDeviceId();
    if (!deviceId || !this.audioContext || typeof this.audioContext.setSinkId !== 'function') return;
    try { await this.audioContext.setSinkId(deviceId); } catch {}
  }

  async replaceLocalAudioTracks(nextStream) {
    const nextTrack = nextStream?.getAudioTracks?.()[0] || null;
    for (const peer of this.peers.values()) {
      for (const sender of peer.getSenders?.() || []) {
        if (sender.track?.kind !== 'audio') continue;
        try { await sender.replaceTrack(nextTrack); } catch {}
      }
    }
  }

  attachLocalTracksToPeer(peer) {
    if (!peer || !this.localStream) return;
    if (peer._localTracksAdded) return;
    for (const track of this.localStream.getTracks()) peer.addTrack(track, this.localStream);
    peer._localTracksAdded = true;
  }

  attachScreenTracksToPeer(peerId, peer) {
    if (!peer || !this.screenStream) return;
    const key = String(peerId);
    if (this.screenSenders.has(key)) return;
    const senders = [];
    for (const track of this.screenStream.getTracks()) {
      try {
        const sender = peer.addTrack(track, this.screenStream);
        if (sender) senders.push(sender);
      } catch {
        // best effort
      }
    }
    if (senders.length) {
      this.screenSenders.set(key, senders);
      this.renegotiatePeer(peerId);
    }
  }

  detachScreenTracksFromPeer(peerId, peer = null) {
    const key = String(peerId);
    const senders = this.screenSenders.get(key) || [];
    for (const sender of senders) {
      try {
        peer?.removeTrack(sender);
      } catch {
        // ignore
      }
    }
    this.screenSenders.delete(key);
    this.renegotiatePeer(key);
  }


  attachCameraTracksToPeer(peerId, peer) {
    if (!peer || !this.cameraStream) return;
    const key = String(peerId);
    if (this.cameraSenders.has(key)) return;
    const senders = [];
    for (const track of this.cameraStream.getTracks()) {
      try {
        const sender = peer.addTrack(track, this.cameraStream);
        if (sender) senders.push(sender);
      } catch {
        // best effort
      }
    }
    if (senders.length) {
      this.cameraSenders.set(key, senders);
      this.renegotiatePeer(peerId);
    }
  }

  detachCameraTracksFromPeer(peerId, peer = null) {
    const key = String(peerId);
    const senders = this.cameraSenders.get(key) || [];
    for (const sender of senders) {
      try {
        peer?.removeTrack(sender);
      } catch {
        // ignore
      }
    }
    this.cameraSenders.delete(key);
    this.renegotiatePeer(key);
  }

  renegotiatePeer(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer || !this.currentUserId || this._closed) return;
    if (!shouldInitiate(this.currentUserId, peerId)) return;
    queueMicrotask(() => createAndSendOffer(this.socket, peerId, peer));
  }

  async ensureAudioContext() {
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextCtor) return null;
    if (!this.audioContext) this.audioContext = new AudioContextCtor();
    if (this.audioContext.state === 'suspended') {
      try { await this.audioContext.resume(); } catch { /* ignore */ }
    }
    await this.applyAudioOutputDeviceToContext();
    return this.audioContext;
  }

  updateSpeakingState(userId, level = 0, source = 'remote') {
    const key = String(userId || '');
    if (!key) return;
    const voice = this.store.getState().voice || {};
    const speakingByUserId = { ...(voice.speakingByUserId || {}) };
    const nextEntry = level > 0 ? { speaking: true, level, source, updatedAt: Date.now() } : null;
    const prevEntry = speakingByUserId[key] || null;
    if (nextEntry) speakingByUserId[key] = nextEntry;
    else delete speakingByUserId[key];
    const activeSpeakerId = Object.entries(speakingByUserId)
      .sort((a, b) => (b[1]?.level || 0) - (a[1]?.level || 0))[0]?.[0] || null;
    const nextVoice = {
      ...voice,
      speakingByUserId,
      activeSpeakerId,
      session: this.session || voice.session || null
    };
    const changed = Boolean(nextEntry) !== Boolean(prevEntry) || (nextEntry && Math.abs((prevEntry?.level || 0) - level) > 0.08) || (!nextEntry && prevEntry);
    if (changed) this.store.setState({ voice: nextVoice });
  }

  stopSpeakingMonitor(userId) {
    const key = String(userId || '');
    const monitor = this.speakingMonitors.get(key);
    if (monitor?.rafId) cancelAnimationFrame(monitor.rafId);
    try { monitor?.sourceNode?.disconnect(); } catch {}
    try { monitor?.analyser?.disconnect(); } catch {}
    this.speakingMonitors.delete(key);
    this.updateSpeakingState(key, 0);
  }

  startSpeakingMonitor(userId, stream, { source = 'remote' } = {}) {
    const key = String(userId || '');
    if (!key || !stream) return;
    this.stopSpeakingMonitor(key);
    const monitor = {
      rafId: 0,
      sourceNode: null,
      analyser: null,
      lastEmitAt: 0,
      lastSpeaking: false,
      lastLevel: 0,
      noiseFloor: source === 'local' ? 0.01 : 0.012,
      speakingUntil: 0,
      lastSpeechAt: 0,
      holdFrames: 0,
      silenceFrames: 0
    };
    this.speakingMonitors.set(key, monitor);
    this.ensureAudioContext().then(ctx => {
      if (!ctx || !this.speakingMonitors.has(key)) return;
      try {
        const sourceNode = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.82;
        sourceNode.connect(analyser);
        monitor.sourceNode = sourceNode;
        monitor.analyser = analyser;
        const buf = new Float32Array(analyser.fftSize);
        const baseStartThreshold = source === 'local' ? 0.042 : 0.034;
        const baseStopThreshold = source === 'local' ? 0.022 : 0.018;
        const stopOnEnd = () => {
          this.updateSpeakingState(key, 0, source);
        };
        for (const track of stream.getTracks()) {
          track.addEventListener('ended', stopOnEnd, { once: true });
          track.addEventListener('mute', stopOnEnd, { once: false });
          track.addEventListener('unmute', () => this.updateSpeakingState(key, 0, source), { once: false });
        }
        monitor.speaking = false;
        const tick = () => {
          if (!this.speakingMonitors.has(key) || !monitor.analyser) return;
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          let peak = 0;
          for (let i = 0; i < buf.length; i += 1) {
            const sample = buf[i];
            const abs = Math.abs(sample);
            if (abs > peak) peak = abs;
            sum += sample * sample;
          }
          const level = Math.sqrt(sum / buf.length);
          const speechSignal = Math.max(level, peak * 0.72);
          const voiceState = this.store.getState().voice || {};
          const isSuppressed = source === 'local' && Boolean(voiceState.muted);
          const noiseFloorTarget = Math.min(0.05, Math.max(0.005, level * 0.82));
          monitor.noiseFloor = level < monitor.noiseFloor
            ? (monitor.noiseFloor * 0.972 + level * 0.028)
            : (monitor.noiseFloor * 0.991 + noiseFloorTarget * 0.009);
          const dynamicStart = Math.max(baseStartThreshold, monitor.noiseFloor * 3.1);
          const dynamicStop = Math.max(baseStopThreshold, monitor.noiseFloor * 1.65);
          const aboveStart = !isSuppressed && speechSignal >= dynamicStart;
          const belowStop = isSuppressed || speechSignal <= dynamicStop;
          const now = Date.now();
          if (aboveStart) {
            monitor.lastSpeechAt = now;
            monitor.speakingUntil = now + 120;
            monitor.speakingFrames = Math.min((monitor.speakingFrames || 0) + 1, 6);
            monitor.silenceFrames = 0;
          } else if (belowStop) {
            monitor.silenceFrames = Math.min((monitor.silenceFrames || 0) + 1, 12);
            monitor.speakingFrames = 0;
          } else {
            monitor.silenceFrames = 0;
            monitor.speakingFrames = Math.max(0, (monitor.speakingFrames || 0) - 1);
          }
          const keepAlive = now < monitor.speakingUntil;
          const staleSpeaking = monitor.speaking && (monitor.silenceFrames >= 4 || now - monitor.lastSpeechAt > 240);
          const nextSpeaking = !isSuppressed && Boolean(
            aboveStart ||
            (keepAlive && !staleSpeaking) ||
            (monitor.speaking && monitor.silenceFrames < 2)
          );
          const shouldEmit = nextSpeaking !== monitor.speaking || now - monitor.lastEmitAt > 180 || staleSpeaking;
          monitor.speaking = nextSpeaking;
          monitor.lastLevel = level;
          if (shouldEmit) {
            monitor.lastEmitAt = now;
            if (nextSpeaking) {
              this.updateSpeakingState(key, level, source);
            } else {
              this.updateSpeakingState(key, 0, source);
            }
          }
          if (!nextSpeaking && !aboveStart) {
            monitor.speakingFrames = 0;
          }
          monitor.rafId = requestAnimationFrame(tick);
        };
        tick();
      } catch {
        this.speakingMonitors.delete(key);
      }
    }).catch(() => {});
  }

  startLocalSpeakingMonitor() {
    if (!this.localStream || !this.currentUserId) return;
    this.startSpeakingMonitor(this.currentUserId, this.localStream, { source: 'local' });
  }

  stopAllSpeakingMonitors() {
    for (const key of [...this.speakingMonitors.keys()]) this.stopSpeakingMonitor(key);
  }

  async setScreenSharing(enabled) {
    const setPending = (pending) => {
      const voice = this.store.getState().voice || {};
      this.store.setState({ voice: { ...voice, screenSharePending: !!pending, session: this.session || voice.session || null } });
    };

    if (enabled) {
      if (this.screenStream) {
        const voice = this.store.getState().voice || {};
        this.store.setState({ voice: { ...voice, screenSharing: true, screenSharePending: false, screenPreviewBlocked: this.screenPreviewBlocked, session: this.session || voice.session || null } });
        this.scheduleVisibleMediaSync();
        if (this.session) this.socket.emit('voice:state', { sessionId: this.session.id, screen_sharing: true });
        return this.screenStream;
      }
      if (this.screenSharePromise) return this.screenSharePromise;
      if (!hasSecureVoiceContext()) throw new Error(describeMicrophoneError());

      const capturePromise = (async () => {
        setPending(true);
        try {
          const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
          const meta = getScreenCaptureMode(stream);
          this.screenStream = stream;
          this.screenCaptureMode = meta.displaySurface || 'monitor';
          this.screenPreviewBlocked = Boolean(meta.mirrorBlocked);
          stream.getVideoTracks()[0]?.addEventListener('ended', () => {
            this.setScreenSharing(false).catch(() => {});
          }, { once: true });
          for (const [peerId, peer] of this.peers.entries()) this.attachScreenTracksToPeer(peerId, peer);
          this.store.setState({ voice: { ...(this.store.getState().voice || {}), screenSharing: true, screenSharePending: false, screenPreviewBlocked: this.screenPreviewBlocked, session: this.session || this.store.getState().voice?.session || null } });
          this.scheduleVisibleMediaSync();
          if (this.session) this.socket.emit('voice:state', { sessionId: this.session.id, screen_sharing: true });
          return stream;
        } catch (err) {
          setPending(false);
          this.store.setState({ voice: { ...(this.store.getState().voice || {}), screenSharePending: false, screenPreviewBlocked: false, session: this.session || this.store.getState().voice?.session || null } });
          this.screenCaptureMode = 'monitor';
          this.screenPreviewBlocked = false;
          throw new Error(err?.message || 'No se pudo iniciar la compartición de pantalla.');
        } finally {
          this.screenSharePromise = null;
        }
      })();

      this.screenSharePromise = capturePromise;
      return capturePromise;
    }

    if (this.screenSharePromise) {
      try { await this.screenSharePromise; } catch {}
    }
    if (this.screenStream) {
      for (const track of this.screenStream.getTracks()) track.stop();
      this.screenStream = null;
    }
    this.screenCaptureMode = 'monitor';
    this.screenPreviewBlocked = false;
    for (const [peerId, peer] of this.peers.entries()) {
      this.detachScreenTracksFromPeer(peerId, peer);
    }
    this.store.setState({ voice: { ...(this.store.getState().voice || {}), screenSharing: false, screenSharePending: false, screenPreviewBlocked: false, session: this.session || this.store.getState().voice?.session || null } });
    this.scheduleVisibleMediaSync();
    if (this.session) this.socket.emit('voice:state', { sessionId: this.session.id, screen_sharing: false });
    return null;
  }

  async setCameraEnabled(enabled) {
    if (enabled) {
      if (!hasSecureVoiceContext()) throw new Error(describeMicrophoneError());
      if (this.cameraStream) {
        const voice = this.store.getState().voice || {};
        this.store.setState({ voice: { ...voice, cameraEnabled: true, session: this.session || voice.session || null } });
        this.scheduleVisibleMediaSync();
        if (this.session) this.socket.emit('voice:state', { sessionId: this.session.id, camera_enabled: true });
        return this.cameraStream;
      }
      try {
        this.cameraStream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30, max: 30 }
          },
          audio: false
        });
      } catch (err) {
        throw new Error(err?.message || 'No se pudo activar la cámara.');
      }
      this.cameraStream.getVideoTracks()[0]?.addEventListener('ended', () => {
        this.setCameraEnabled(false).catch(() => {});
      }, { once: true });
      if (this.screenStream) {
        for (const track of this.screenStream.getTracks()) track.stop();
        this.screenStream = null;
        for (const [peerId, peer] of this.peers.entries()) this.detachScreenTracksFromPeer(peerId, peer);
      }
      for (const [peerId, peer] of this.peers.entries()) this.attachCameraTracksToPeer(peerId, peer);
      this.store.setState({ voice: { ...(this.store.getState().voice || {}), cameraEnabled: true, session: this.session || this.store.getState().voice?.session || null } });
      this.scheduleVisibleMediaSync();
      if (this.session) this.socket.emit('voice:state', { sessionId: this.session.id, camera_enabled: true });
      return this.cameraStream;
    }

    if (this.cameraStream) {
      for (const track of this.cameraStream.getTracks()) track.stop();
      this.cameraStream = null;
    }
    for (const [peerId, peer] of this.peers.entries()) this.detachCameraTracksFromPeer(peerId, peer);
    this.store.setState({ voice: { ...(this.store.getState().voice || {}), cameraEnabled: false, session: this.session || this.store.getState().voice?.session || null } });
    this.scheduleVisibleMediaSync();
    if (this.session) this.socket.emit('voice:state', { sessionId: this.session.id, camera_enabled: false });
    return null;
  }

  async ensureMicrophoneAccess() {
    if (this.localStream) return this.localStream;
    if (!hasSecureVoiceContext()) {
      throw new Error(describeMicrophoneError());
    }

    if (navigator.permissions?.query) {
      try {
        const status = await navigator.permissions.query({ name: 'microphone' });
        if (status?.state === 'denied') {
          throw new Error('El permiso de micrófono está denegado en el navegador. Actívalo para usar voz.');
        }
      } catch {
        // Algunos navegadores no exponen la consulta para micrófono; seguimos con getUserMedia.
      }
    }

    try {
      const deviceId = this.getPreferredAudioInputDeviceId();
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(deviceId ? { deviceId: { exact: deviceId } } : {})
        },
        video: false
      });
    } catch (err) {
      if (this.getPreferredAudioInputDeviceId()) {
        try {
          this.localStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true
            },
            video: false
          });
        } catch (err2) {
          throw new Error(describeMicrophoneError(err2));
        }
      } else {
        throw new Error(describeMicrophoneError(err));
      }
    }

    for (const peer of this.peers.values()) this.attachLocalTracksToPeer(peer);
    this.startLocalSpeakingMonitor();
    return this.localStream;
  }

  async initLocalAudio() {
    return this.ensureMicrophoneAccess();
  }

  async startScreenShare() {
    this.screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    return this.screenStream;
  }

  async setAudioInputDevice(deviceId = '') {
    const nextDeviceId = String(deviceId || '').trim();
    const prefs = getVoicePrefs(this.store);
    const current = String(prefs.voice?.audioInputDeviceId || '').trim();
    if (current === nextDeviceId && this.localStream) return this.localStream;
    const hadStream = Boolean(this.localStream);
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) track.stop();
      this.localStream = null;
    }
    this.store.setState({ ui: { ...(this.store.getState().ui || {}), userPrefs: { ...(prefs || {}), voice: { ...(prefs.voice || {}), audioInputDeviceId: nextDeviceId } } } });
    const stream = await this.ensureMicrophoneAccess();
    if (hadStream) await this.replaceLocalAudioTracks(stream);
    return stream;
  }

  async setAudioOutputDevice(deviceId = '') {
    this.audioOutputDeviceId = String(deviceId || '').trim();
    const prefs = getVoicePrefs(this.store);
    this.store.setState({ ui: { ...(this.store.getState().ui || {}), userPrefs: { ...(prefs || {}), voice: { ...(prefs.voice || {}), audioOutputDeviceId: this.audioOutputDeviceId } } } });
    await this.applyAudioOutputDeviceToContext();
    for (const audio of this.remoteAudioEls.values()) await this.applyAudioOutputDeviceToElement(audio);
    this.scheduleVisibleMediaSync();
    return this.audioOutputDeviceId;
  }

  async join(channelId, serverId = null, options = {}) {
    this._closed = false;
    this.store.setState({ voice: { ...(this.store.getState().voice || {}), uiState: 'joining' } });

    try {
      await this.ensureMicrophoneAccess();
    } catch (err) {
      this.store.setState({ voice: { ...(this.store.getState().voice || {}), uiState: 'idle' } });
      throw err;
    }

    return new Promise((resolve, reject) => {
      this.socket.emit('voice:join', { channelId, serverId }, async ack => {
        if (!ack?.ok) {
          this.store.setState({ voice: { ...(this.store.getState().voice || {}), uiState: 'idle' } });
          return reject(new Error(ack?.error || 'Voice join failed'));
        }
        this.session = normalizeSession(ack.session);
        if (options?.dmId !== undefined) {
          this.session = { ...this.session, dmId: String(options.dmId), conversationType: options.conversationType || 'dm' };
        }
        await this.applyAudioOutputDeviceToContext().catch(() => null);
        this.store.setState({
          voice: {
            ...(this.store.getState().voice || {}),
            session: this.session,
            participants: Array.isArray(ack.participants) ? ack.participants : (this.store.getState().voice?.participants || []),
            uiState: 'connected'
          }
        });
        await this.ensureAudioContext().catch(() => null);
        await this.syncParticipants(ack.participants || [], this.session);
        resolve(this.session);
      });
    });
  }

  leave(channelId = this.session?.channelId || null) {
    return new Promise((resolve, reject) => {
      if (!this.session) {
        this.close();
        resolve(true);
        return;
      }
      this.socket.emit('voice:leave', { channelId }, ack => {
        if (!ack?.ok) return reject(new Error(ack?.error || 'Voice leave failed'));
        this.session = null;
        this.store.setState({ voice: { ...(this.store.getState().voice || {}), session: null, participants: [], uiState: 'idle', muted: false, deafened: false, screenSharing: false, cameraEnabled: false } });
        this.close();
        resolve(true);
      });
    });
  }

  setMuted(muted) {
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) track.enabled = !muted;
    }
    if (muted) this.stopSpeakingMonitor(this.currentUserId);
    else if (this.localStream && this.currentUserId) this.startSpeakingMonitor(this.currentUserId, this.localStream, { source: 'local' });
    this.store.setState({ voice: { ...(this.store.getState().voice || {}), muted: !!muted, session: this.session || this.store.getState().voice?.session || null } });
    if (this.session) this.socket.emit('voice:state', { sessionId: this.session.id, muted });
  }

  setDeafened(deafened) {
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) track.enabled = !deafened;
    }
    for (const key of this.remoteAudioStreams.keys()) {
      this.applyRemoteAudioPlaybackState(key);
    }
    this.store.setState({ voice: { ...(this.store.getState().voice || {}), deafened: !!deafened, session: this.session || this.store.getState().voice?.session || null } });
    if (this.session) this.socket.emit('voice:state', { sessionId: this.session.id, deafened });
  }

  setParticipantMuted(peerId, muted) {
    const key = String(peerId || '');
    if (!key) return;
    const next = { ...(this.participantAudioPrefs.get(key) || {}), muted: !!muted };
    this.participantAudioPrefs.set(key, next);
    this.applyRemoteAudioPlaybackState(key);
  }

  setParticipantVolume(peerId, volume = 1) {
    const key = String(peerId || '');
    if (!key) return;
    const next = { ...(this.participantAudioPrefs.get(key) || {}), volume: Math.max(0, Math.min(1, Number(volume) || 0)) };
    this.participantAudioPrefs.set(key, next);
    this.applyRemoteAudioPlaybackState(key);
  }

  getParticipantAudioPrefs(peerId) {
    return this.participantAudioPrefs.get(String(peerId || '')) || { muted: false, volume: 1 };
  }

  getRemoteAudioPlaybackState(peerId) {
    const key = String(peerId || '');
    const prefs = this.getParticipantAudioPrefs(key);
    const voiceState = this.store.getState()?.voice || {};
    const muted = Boolean(prefs.muted) || Boolean(voiceState.deafened);
    return {
      muted,
      volume: muted ? 0 : (typeof prefs.volume === 'number' ? prefs.volume : 1)
    };
  }

  applyRemoteAudioPlaybackState(peerId) {
    const key = String(peerId || '');
    if (!key) return;
    const state = this.getRemoteAudioPlaybackState(key);
    const gainNode = this.remoteAudioGainNodes.get(key);
    if (gainNode) {
      try {
        gainNode.gain.value = state.volume;
      } catch {
        // ignore
      }
    }
    const audio = this.remoteAudioEls.get(key);
    if (audio) {
      audio.muted = state.muted;
      audio.volume = state.volume;
      if (state.muted) {
        audio.pause?.();
      } else {
        this.applyAudioOutputDeviceToElement(audio).catch(() => {});
        audio.play?.().catch?.(() => {});
      }
    }
  }

  async connectRemoteAudio(peerId, audioStream) {
    const key = String(peerId || '');
    if (!key || !audioStream) return;
    const ctx = await this.ensureAudioContext().catch(() => null);
    if (!ctx) {
      let audio = this.remoteAudioEls.get(key);
      if (!audio) {
        audio = document.createElement('audio');
        audio.autoplay = true;
        audio.playsInline = true;
        audio.preload = 'auto';
        audio.dataset.peerId = key;
        audio.style.display = 'none';
        document.body.appendChild(audio);
        this.remoteAudioEls.set(key, audio);
      }
      if (audio.srcObject !== audioStream) audio.srcObject = audioStream;
      await this.applyAudioOutputDeviceToElement(audio);
      this.applyRemoteAudioPlaybackState(key);
      audio.play().catch(() => {});
      return;
    }

    let sourceNode = this.remoteAudioSourceNodes.get(key);
    let gainNode = this.remoteAudioGainNodes.get(key);
    if (!sourceNode || !gainNode) {
      try {
        sourceNode = ctx.createMediaStreamSource(audioStream);
        gainNode = ctx.createGain();
        sourceNode.connect(gainNode);
        gainNode.connect(ctx.destination);
        this.remoteAudioSourceNodes.set(key, sourceNode);
        this.remoteAudioGainNodes.set(key, gainNode);
      } catch {
        let audio = this.remoteAudioEls.get(key);
        if (!audio) {
          audio = document.createElement('audio');
          audio.autoplay = true;
          audio.playsInline = true;
          audio.preload = 'auto';
          audio.dataset.peerId = key;
          audio.style.display = 'none';
          document.body.appendChild(audio);
          this.remoteAudioEls.set(key, audio);
        }
        if (audio.srcObject !== audioStream) audio.srcObject = audioStream;
        await this.applyAudioOutputDeviceToElement(audio);
        this.applyRemoteAudioPlaybackState(key);
        audio.play().catch(() => {});
        return;
      }
    }

    this.applyRemoteAudioPlaybackState(key);
  }

  createPeerConnection(peerId) {
    let peer = this.peers.get(peerId);
    if (peer) return peer;

    peer = new RTCPeerConnection(RTC_CONFIG);
    this.peers.set(peerId, peer);
    this.pendingCandidates.set(peerId, []);

    this.attachLocalTracksToPeer(peer);
    this.attachScreenTracksToPeer(peerId, peer);
    this.attachCameraTracksToPeer(peerId, peer);

    peer.onicecandidate = ev => {
      if (ev.candidate) this.socket.emit('voice:signal', { to: peerId, signal: { candidate: ev.candidate } });
    };

    peer.ontrack = ev => {
      const stream = ev.streams?.[0] || new MediaStream([ev.track]);
      this.attachRemoteTrack(peerId, ev.track, stream);
    };

    peer.onnegotiationneeded = () => {
      this.renegotiatePeer(peerId);
    };

    peer.onconnectionstatechange = () => {
      const state = peer.connectionState;
      if (state === 'failed' || state === 'closed' || state === 'disconnected') {
        this.detachPeer(peerId);
      }
    };

    return peer;
  }
  attachRemoteTrack(peerId, track, stream) {
    if (!track) return;
    const key = String(peerId);
    if (track.kind === 'audio') {
      let audioStream = this.remoteAudioStreams.get(key);
      if (!audioStream) {
        audioStream = new MediaStream();
        this.remoteAudioStreams.set(key, audioStream);
      }
      if (!audioStream.getAudioTracks().some(t => t.id === track.id)) {
        audioStream.addTrack(track);
      }
      this.startSpeakingMonitor(key, audioStream, { source: 'remote' });
      this.connectRemoteAudio(key, audioStream).catch(() => {});
      return;
    }

    if (track.kind === 'video') {
      const voiceState = this.store.getState()?.voice || {};
      const isScreen = looksLikeScreenTrack(track) || isScreenParticipant(voiceState, key);
      if (isScreen) {
        this.remoteScreenStreams.set(key, stream);
        this.remoteCameraStreams.delete(key);
      } else {
        this.remoteCameraStreams.set(key, stream);
        if (!this.remoteScreenStreams.has(key)) this.remoteScreenStreams.delete(key);
      }
      this.scheduleVisibleMediaSync();
    }
  }
  scheduleVisibleMediaSync() {
    if (this._closed || this._mediaSyncRaf) return;
    this._mediaSyncRaf = requestAnimationFrame(() => {
      this._mediaSyncRaf = 0;
      this.syncVisibleMediaTargets();
    });
  }

  syncVisibleMediaTargets() {
    const stageVideo = document.getElementById('voice-screen-share-video');
    const cameraVideos = [...document.querySelectorAll('.voice-participant-video[data-peer-id]')];
    const state = this.store.getState();
    const voiceState = state.voice || {};
    const localScreenBlocked = Boolean(voiceState.screenPreviewBlocked || this.screenPreviewBlocked);
    const localScreenStream = voiceState.screenSharing ? this.screenStream : null;
    for (const [peerId, stream] of [...this.remoteCameraStreams.entries()]) {
      if (isScreenParticipant(voiceState, peerId)) {
        this.remoteScreenStreams.set(peerId, stream);
        this.remoteCameraStreams.delete(peerId);
      }
    }
    for (const [peerId, stream] of [...this.remoteScreenStreams.entries()]) {
      if (!isScreenParticipant(voiceState, peerId)) {
        this.remoteCameraStreams.set(peerId, stream);
        this.remoteScreenStreams.delete(peerId);
      }
    }
    const remoteScreenEntry = [...this.remoteScreenStreams.entries()].find(([peerId, stream]) => isScreenParticipant(voiceState, peerId) || looksLikeScreenStream(stream)) || null;
    const remoteScreenStream = remoteScreenEntry?.[1] || null;
    const stageStream = localScreenStream || remoteScreenStream || null;
    const stage = document.getElementById('voice-screen-stage');
    const empty = stage?.querySelector('.voice-room-screen-empty');
    const nextScreenId = stageStream ? `${stageStream.id || 'stream'}:${stageStream.active ? 1 : 0}` : '';

    if (stageVideo) {
      const currentId = stageVideo.dataset.streamId || '';
      if (stageStream) {
        bindMediaStreamToVideo(stageVideo, stageStream);
        stageVideo.hidden = false;
        stage?.classList?.add('is-visible');
        stage?.classList?.remove('is-waiting');
        stage?.classList?.toggle('is-mirror-guard', Boolean(voiceState.screenSharing && localScreenBlocked && !remoteScreenStream));
        if (currentId !== nextScreenId) stageVideo.dataset.streamId = nextScreenId;
        if (empty) {
          empty.hidden = true;
          empty.textContent = remoteScreenStream ? 'Tu pantalla se mostrará aquí.' : 'Compartiendo pantalla…';
        }
      } else {
        if (stageVideo.srcObject) stageVideo.srcObject = null;
        stageVideo.dataset.streamId = '';
        stageVideo.hidden = true;
        if (empty) {
          empty.hidden = false;
          empty.textContent = voiceState.screenSharing
            ? 'Compartiendo pantalla…'
            : 'Tu pantalla se mostrará aquí.';
        }
        stage?.classList?.remove('is-visible');
        stage?.classList?.add('is-waiting');
        stage?.classList?.remove('is-mirror-guard');
      }
    }

    for (const video of cameraVideos) {
      const peerId = String(video.dataset.peerId || '');
      const kind = String(video.dataset.voiceVideoKind || 'camera');
      const isSelf = peerId && String(peerId) === String(this.currentUserId || '');
      let stream = null;
      if (kind === 'screen') {
        stream = isSelf ? (voiceState.screenSharing ? this.screenStream : null) : (this.remoteScreenStreams.get(peerId) || this.remoteCameraStreams.get(peerId) || null);
      } else if (isSelf) {
        stream = voiceState.cameraEnabled ? this.cameraStream : null;
      } else {
        stream = this.remoteCameraStreams.get(peerId) || null;
      }

      const currentId = video.dataset.streamId || '';
      const nextId = stream ? `${stream.id || kind}:${stream.active ? 1 : 0}` : '';
      if (stream) {
        bindMediaStreamToVideo(video, stream);
        video.hidden = false;
        if (currentId !== nextId) video.dataset.streamId = nextId;
      } else {
        if (video.srcObject) video.srcObject = null;
        video.dataset.streamId = '';
        video.hidden = true;
      }
    }
  }

  detachPeer(peerId) {
    this.stopSpeakingMonitor(peerId);
    const peer = this.peers.get(peerId);
    if (peer) {
      this.detachScreenTracksFromPeer(peerId, peer);
      this.detachCameraTracksFromPeer(peerId, peer);
      try { peer.close(); } catch {}
      this.peers.delete(peerId);
    }
    const audio = this.remoteAudioEls.get(peerId);
    if (audio) {
      try { audio.pause(); } catch {}
      audio.srcObject = null;
      audio.remove();
      this.remoteAudioEls.delete(peerId);
    }
    const sourceNode = this.remoteAudioSourceNodes.get(String(peerId));
    if (sourceNode) {
      try { sourceNode.disconnect(); } catch {}
      this.remoteAudioSourceNodes.delete(String(peerId));
    }
    const gainNode = this.remoteAudioGainNodes.get(String(peerId));
    if (gainNode) {
      try { gainNode.disconnect(); } catch {}
      this.remoteAudioGainNodes.delete(String(peerId));
    }
    this.remoteScreenStreams.delete(String(peerId));
    this.remoteCameraStreams.delete(String(peerId));
    this.remoteAudioStreams.delete(String(peerId));
    this.scheduleVisibleMediaSync();
    this.pendingCandidates.delete(peerId);
  }

  async syncParticipants(participants = [], session = this.session || this.store.getState().voice?.session || null) {
    const normalizedSession = normalizeSession(session);
    const selfId = this.currentUserId;
    const list = Array.isArray(participants) ? participants.map(normalizeParticipant).filter(Boolean) : [];
    if (!normalizedSession || !selfId) return;

    if (this.localStream) {
      for (const peer of this.peers.values()) this.attachLocalTracksToPeer(peer);
    }

    const remoteIds = new Set();
    for (const participant of list) {
      const remoteId = participant.userId;
      if (!remoteId || stringifyId(remoteId) === stringifyId(selfId)) continue;
      remoteIds.add(stringifyId(remoteId));
      const peer = this.createPeerConnection(remoteId);
      const needsOffer = !peer.localDescription && !peer.remoteDescription && peer.signalingState === 'stable';
      if (shouldInitiate(selfId, remoteId) && needsOffer) {
        try {
          const offer = await peer.createOffer();
          await peer.setLocalDescription(offer);
          this.socket.emit('voice:signal', { to: remoteId, signal: { sdp: peer.localDescription } });
        } catch {
          // Best effort; the remote side can still initiate if needed.
        }
      }
    }

    for (const existingPeerId of [...this.peers.keys()]) {
      if (!remoteIds.has(stringifyId(existingPeerId))) {
        this.detachPeer(existingPeerId);
      }
    }
  }

  async handleSignal(from, signal) {
    const peerId = from;
    if (!peerId || !signal || this._closed) return;
    let peer = this.peers.get(peerId);
    if (!peer) {
      peer = this.createPeerConnection(peerId);
    }

    try {
      if (signal.sdp) {
        if (signal.sdp.type === 'offer') {
          await peer.setRemoteDescription(signal.sdp);
          const answer = await peer.createAnswer();
          await peer.setLocalDescription(answer);
          this.socket.emit('voice:signal', { to: peerId, signal: { sdp: peer.localDescription } });
        } else {
          await peer.setRemoteDescription(signal.sdp);
        }

        const queued = this.pendingCandidates.get(peerId) || [];
        while (queued.length) {
          const candidate = queued.shift();
          try { await peer.addIceCandidate(candidate); } catch {}
        }
      }

      if (signal.candidate) {
        if (peer.remoteDescription) {
          await peer.addIceCandidate(signal.candidate);
        } else {
          const queued = this.pendingCandidates.get(peerId) || [];
          queued.push(signal.candidate);
          this.pendingCandidates.set(peerId, queued);
        }
      }
    } catch {
      this.detachPeer(peerId);
    }
  }

  close() {
    this._closed = true;
    for (const peerId of [...this.peers.keys()]) this.detachPeer(peerId);
    this.pendingCandidates.clear();
    this.stopAllSpeakingMonitors();
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) track.stop();
      this.localStream = null;
    }
    if (this.screenStream) {
      for (const track of this.screenStream.getTracks()) track.stop();
      this.screenStream = null;
    }
    this.screenCaptureMode = 'monitor';
    this.screenPreviewBlocked = false;
    if (this.cameraStream) {
      for (const track of this.cameraStream.getTracks()) track.stop();
      this.cameraStream = null;
    }
    if (this.audioContext) {
      try { this.audioContext.close(); } catch {}
      this.audioContext = null;
    }
    this.screenSenders.clear();
    this.cameraSenders.clear();
    this.audioOutputDeviceId = '';
    this.remoteScreenStreams.clear();
    this.remoteCameraStreams.clear();
    this.remoteAudioStreams.clear();
    this.remoteAudioEls.clear();
    this.remoteAudioSourceNodes.clear();
    this.remoteAudioGainNodes.clear();
    if (this._mediaSyncRaf) cancelAnimationFrame(this._mediaSyncRaf);
    this._mediaSyncRaf = 0;
  }
}
