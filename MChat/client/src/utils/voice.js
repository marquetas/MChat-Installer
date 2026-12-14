export function buildVoiceSignature(voice = {}) {
  const session = voice.session || null;
  const roster = Array.isArray(voice.participants) ? voice.participants : [];
  const rosterSignature = roster.map(participant => [
    participant?.userId || participant?.user_id || '',
    participant?.muted ? 1 : 0,
    participant?.deafened ? 1 : 0,
    participant?.screenSharing ? 1 : 0,
    participant?.cameraEnabled ? 1 : 0
  ].join(':')).join('|');

  return [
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
    voice.composerMuted ? 1 : 0,
    rosterSignature
  ].join(':');
}

export function buildSpeakingSignature(voice = {}) {
  const speaking = voice.speakingByUserId && typeof voice.speakingByUserId === 'object'
    ? Object.entries(voice.speakingByUserId)
        .filter(([, value]) => value && value.speaking)
        .map(([userId, value]) => `${userId}:${value.speaking ? 1 : 0}`)
        .sort()
        .join('|')
    : '';
  return speaking;
}
