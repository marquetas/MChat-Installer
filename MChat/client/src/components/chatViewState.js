export const chatViewState = {
  currentList: null,
  detachComposer: null,
  detachChatStoreWatcher: null,
  typingTimer: null,
  lastVoiceRoomKey: '',
  currentRouteKey: '',
  currentMountToken: 0,
  isMountingConversation: false,
  lastConversationSignature: '',
  chatRefreshQueued: false,
  chatRefreshOptions: {},
  suppressNextConversationRefresh: false
};
