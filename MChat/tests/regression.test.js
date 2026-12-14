import test from 'node:test';
import assert from 'node:assert/strict';
import { createRouter } from '../client/src/router/index.js';
import { getConversationSignature } from '../client/src/components/chatViewSession.js';
import { updateBrowserTitle } from '../client/src/routeHelpers.js';
import { buildVoiceSignature } from '../client/src/utils/voice.js';
import { safeMediaUrl, isGifUrl } from '../client/src/utils/media.js';
import { initials } from '../client/src/utils/format.js';
import { normalizeDmRecord, upsertDmRecord } from '../client/src/utils/dm.js';
import { notifyIncomingMessage } from '../client/src/socket/modules/chat.js';

function withGlobals(overrides, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(overrides)) {
    previous[key] = globalThis[key];
    globalThis[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      globalThis[key] = value;
    }
  }
}

test('router parses routes and clears stale ids when navigating to home', () => {
  const historyCalls = [];
  const routeChanges = [];
  withGlobals({
    window: {
      location: { pathname: '/server/s1/channel/c1' },
      addEventListener: () => {}
    },
    history: {
      pushState: (...args) => historyCalls.push(['push', ...args]),
      replaceState: (...args) => historyCalls.push(['replace', ...args])
    },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {}
    }
  }, () => {
    const router = createRouter(route => routeChanges.push(route));
    assert.deepEqual(router.parse(), { view: 'server', serverId: 's1', channelId: 'c1' });

    router.navigate({ view: 'dm', dmUserId: 'u2' });
    router.navigate({ view: 'home' }, true);
  });

  assert.equal(historyCalls[0][0], 'push');
  assert.deepEqual(historyCalls[0][1], { view: 'dm', serverId: null, channelId: null, dmUserId: 'u2', dmId: null });
  assert.equal(historyCalls[1][0], 'replace');
  assert.deepEqual(historyCalls[1][1], { view: 'home', serverId: null, channelId: null, dmUserId: null, dmId: null });
  assert.equal(routeChanges.at(-1).view, 'home');
});

test('browser title matches the active view', () => {
  const previousDocument = globalThis.document;
  globalThis.document = { title: '' };
  try {
    updateBrowserTitle({ view: 'dm' });
    assert.equal(document.title, 'MarblockChat · DM');
    updateBrowserTitle({ view: 'home' });
    assert.equal(document.title, 'MarblockChat · Inicio');
  } finally {
    globalThis.document = previousDocument;
  }
});

test('voice signature changes with session, participant state and speaking activity', () => {
  const base = buildVoiceSignature({
    session: { id: 'v1', channelId: 'c1' },
    muted: false,
    deafened: false,
    screenSharing: false,
    cameraEnabled: false,
    participants: [{ userId: 'u1', muted: false, deafened: false, screenSharing: false, cameraEnabled: false }],
    speakingByUserId: {}
  });
  const updated = buildVoiceSignature({
    session: { id: 'v1', channelId: 'c1' },
    muted: false,
    deafened: false,
    screenSharing: true,
    cameraEnabled: false,
    participants: [{ userId: 'u1', muted: true, deafened: false, screenSharing: false, cameraEnabled: false }],
    speakingByUserId: { u1: { speaking: true, level: 0.42, updatedAt: 12345 } }
  });
  assert.notEqual(base, updated);
  assert.match(updated, /u1:1:/);
});

test('media helpers accept safe urls and detect gif avatars', () => {
  withGlobals({
    window: { location: { origin: 'https://marblock.es.eu.org' } }
  }, () => {
    assert.equal(safeMediaUrl('/uploads/avatar.png'), '/uploads/avatar.png');
    assert.equal(safeMediaUrl('https://example.com/image.png'), 'https://example.com/image.png');
    assert.equal(safeMediaUrl('javascript:alert(1)'), '');
    assert.equal(safeMediaUrl('blob:https://marblock.es.eu.org/abc', { allowBlob: true }).startsWith('blob:'), true);
    assert.equal(isGifUrl('https://example.com/avatar.gif?x=1'), true);
    assert.equal(isGifUrl('https://example.com/avatar.png'), false);
  });
});

test('dm normalization keeps the other user and upserts by id', () => {
  const normalized = normalizeDmRecord({ id: 'dm1', user_low_id: 'u1', user_high_id: 'u2' }, 'u1', { id: 'u2', username: 'Ana', avatar_url: 'a.gif', status: 'online', bio: 'Hola' });
  assert.equal(normalized.other_id, 'u2');
  assert.equal(normalized.other_username, 'Ana');
  assert.equal(normalized.other_avatar, 'a.gif');
  assert.equal(normalized.is_friend_dm, 1);

  const rows = upsertDmRecord([{ id: 'dm1', unread_count: 1 }], { id: 'dm1', unread_count: 3 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].unread_count, 3);
});

test('initials stay usable for display avatars', () => {
  assert.equal(initials('Marcos Pérez'), 'MP');
  assert.equal(initials('A'), 'A');
  assert.equal(initials(''), 'U');
});

test('conversation signature stays stable across pure content edits', () => {
  const baseState = {
    route: { view: 'server', serverId: 's1', channelId: 'c1' },
    ui: { userPrefs: {} },
    conversations: {
      channelMessages: {
        c1: [
          { id: 'm1', sender_id: 'u1', content: 'Hola', created_at: '2025-01-01T00:00:00.000Z', embeds: [] },
          { id: 'm2', sender_id: 'u2', content: 'Mundo', created_at: '2025-01-01T00:01:00.000Z', embeds: [] }
        ]
      },
      dmMessages: {}
    }
  };
  const editedState = structuredClone(baseState);
  editedState.conversations.channelMessages.c1[0].content = 'Hola editado';
  editedState.conversations.channelMessages.c1[0].updated_at = '2025-01-01T00:02:00.000Z';
  editedState.conversations.channelMessages.c1[0].edited_at = '2025-01-01T00:02:00.000Z';
  const base = getConversationSignature(baseState);
  const edited = getConversationSignature(editedState);
  assert.equal(base, edited);
});


test('desktop notifications are suppressed for active conversations and self messages', () => {
  const calls = [];
  withGlobals({
    window: {
      mchatDesktop: { isDesktop: true },
      desktopNotifications: { notify: payload => calls.push(payload) }
    },
    document: { hidden: true, hasFocus: () => false, getElementById: () => null }
  }, () => {
    const baseState = {
      user: { id: 'u1' },
      route: { view: 'server', serverId: 's1', channelId: 'c1' },
      cache: { dmMeta: {} }
    };

    notifyIncomingMessage({ sender_id: 'u2', channel_id: 'c1', sender_username: 'Ana', content: 'Hola canal' }, baseState);
    notifyIncomingMessage({ sender_id: 'u2', channel_id: 'c9', sender_username: 'Ana', content: 'Fuera' }, baseState);
    notifyIncomingMessage({ sender_id: 'u1', channel_id: 'c9', sender_username: 'Yo', content: 'Propio' }, baseState);

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      type: 'channel',
      title: 'Servidor · #canal',
      body: 'Fuera',
      messageId: '',
      senderName: 'Ana',
      channelId: 'c9',
      dmId: null,
      serverName: 'Servidor',
      channelName: 'canal',
      silent: true
    });
  });
});
