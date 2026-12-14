export function canMutateMessage(userId, row, { canManage = false } = {}) {
  if (!row) return false;
  if (String(row.sender_id || '') === String(userId || '')) return true;
  return Boolean(canManage);
}
