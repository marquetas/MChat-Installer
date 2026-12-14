import test from 'node:test';
import assert from 'node:assert/strict';
import { canMutateMessage } from '../server/services/permissionRules.js';

test('message owner can mutate their own message', () => {
  assert.equal(canMutateMessage('user-1', { sender_id: 'user-1' }), true);
});

test('non owner cannot mutate without manage privilege', () => {
  assert.equal(canMutateMessage('user-2', { sender_id: 'user-1' }), false);
});

test('manage privilege allows mutation', () => {
  assert.equal(canMutateMessage('user-2', { sender_id: 'user-1' }, { canManage: true }), true);
});
