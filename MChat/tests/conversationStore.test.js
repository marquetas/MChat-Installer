import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOptimisticMessage,
  dedupeConversationMessages,
  getMessageDayKey,
  mergeConversationMessages,
  removeConversationMessage,
  sortConversationMessages
} from '../client/src/stores/conversationStore.js';

test('sorts messages by timestamp and keeps stable order', () => {
  const rows = sortConversationMessages([
    { id: 'b', created_at: '2025-01-02T00:00:00Z' },
    { id: 'a', created_at: '2025-01-01T00:00:00Z' }
  ]);
  assert.equal(rows[0].id, 'a');
  assert.equal(rows[1].id, 'b');
});

test('dedupes by id and client message id', () => {
  const rows = dedupeConversationMessages([
    { id: '1', client_message_id: 'tmp-1' },
    { id: '1', client_message_id: 'tmp-1' },
    { id: '2', client_message_id: 'tmp-2' }
  ]);
  assert.equal(rows.length, 2);
});

test('merges optimistic message with server payload', () => {
  const optimistic = createOptimisticMessage({
    sender: { id: 'u1', username: 'Ana', avatar_url: '', status: 'online' },
    conversationType: 'channel',
    conversationId: 'c1',
    content: 'Hola',
    contentHtml: '<p>Hola</p>',
    clientMessageId: 'tmp-123'
  });
  const merged = mergeConversationMessages([optimistic], [{
    id: 'm1',
    client_message_id: 'tmp-123',
    created_at: optimistic.created_at,
    content: 'Hola',
    sender_id: 'u1'
  }]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'm1');
  assert.equal(merged[0].client_message_id, 'tmp-123');
});

test('removes messages by id or client id', () => {
  const rows = removeConversationMessage([
    { id: '1', client_message_id: 'tmp-1' },
    { id: '2', client_message_id: 'tmp-2' }
  ], { clientMessageId: 'tmp-1' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, '2');
});

test('generates day key', () => {
  assert.match(getMessageDayKey({ created_at: '2025-02-03T12:00:00Z' }), /^2025-02-03$/);
});


test('store batch coalesces multiple state changes', async () => {
  const { store } = await import('../client/src/store/index.js');
  const events = [];
  const unsubscribe = store.subscribe((state, prev) => {
    events.push({ state: structuredClone(state), prev: structuredClone(prev) });
  });
  const initial = structuredClone(store.getState());
  store.batch(() => {
    store.setState({ ui: { ...store.getState().ui, activeHomeTab: 'all' } });
    store.setState({ route: { ...store.getState().route, view: 'home' } });
  });
  unsubscribe();
  assert.ok(events.length >= 1);
  assert.equal(events.at(-1).state.ui.activeHomeTab, 'all');
  // restore
  store.setState(initial);
});

test('replaceConversation is idempotent for identical snapshots', async () => {
  const { store } = await import('../client/src/store/index.js');
  const { conversationStore } = await import('../client/src/stores/conversationStore.js');
  const key = 'test-channel';
  const events = [];
  const unsubscribe = store.subscribe((state, prev) => {
    events.push({ state: structuredClone(state), prev: structuredClone(prev) });
  });

  conversationStore.replaceConversation('channelMessages', key, [
    { id: '1', created_at: '2025-01-01T00:00:00Z', content: 'hola' }
  ]);
  const before = events.length;
  conversationStore.replaceConversation('channelMessages', key, [
    { id: '1', created_at: '2025-01-01T00:00:00Z', content: 'hola' }
  ]);

  unsubscribe();
  assert.equal(events.length, before);
});
