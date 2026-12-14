export function normalizeDmRecord(dm, currentUserId, friendA = null, friendB = null) {
  if (!dm) return null;
  const participants = [friendA, friendB].filter(Boolean);
  const other = participants.find(user => String(user.id || '') !== String(currentUserId || '')) || null;
  const otherId = other?.id ?? (String(dm.user_low_id || '') === String(currentUserId || '') ? dm.user_high_id : dm.user_low_id);
  return {
    ...dm,
    other_id: otherId,
    other_username: other?.username || dm.other_username || '',
    other_tag: other?.tag || dm.other_tag || '',
    other_avatar: other?.avatar_url || dm.other_avatar || '',
    other_status: other?.status || dm.other_status || 'offline',
    other_bio: other?.bio || dm.other_bio || '',
    unread_count: Number(dm.unread_count || 0),
    is_friend_dm: 1
  };
}

export function upsertDmRecord(dms = [], nextDm) {
  if (!nextDm?.id) return dms;
  const next = [...(dms || [])];
  const idx = next.findIndex(row => String(row.id || '') === String(nextDm.id || ''));
  if (idx >= 0) next[idx] = { ...next[idx], ...nextDm };
  else next.unshift(nextDm);
  return next;
}
