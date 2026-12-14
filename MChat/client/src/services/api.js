async function request(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed: ${res.status}`);
  return data;
}

export const api = {
  request,
  get: (url) => request(url),
  post: (url, body) => request(url, { method: 'POST', body: JSON.stringify(body || {}) }),
  put: (url, body) => request(url, { method: 'PUT', body: JSON.stringify(body || {}) }),
  del: (url, body) => request(url, { method: 'DELETE', body: JSON.stringify(body || {}) }),
  bootstrap: () => request('/api/bootstrap'),
  login: (body) => request('/api/auth/login', { method: 'POST', body: JSON.stringify(body) }),
  register: (body) => request('/api/auth/register', { method: 'POST', body: JSON.stringify(body) }),
  requestPasswordReset: (body) => request('/api/auth/password-reset/request', { method: 'POST', body: JSON.stringify(body || {}) }),
  confirmPasswordReset: (body) => request('/api/auth/password-reset/confirm', { method: 'POST', body: JSON.stringify(body || {}) }),
  logout: () => request('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) }),
  updateProfile: (body) => request('/api/me/profile', { method: 'PUT', body: JSON.stringify(body) }),
  updateMessage: (messageId, body = {}) => request(`/api/messages/${messageId}`, { method: 'PUT', body: JSON.stringify(body || {}) }),
  deleteMessage: (messageId, body = {}) => request(`/api/messages/${messageId}`, { method: 'DELETE', body: JSON.stringify(body || {}) }),
  getChannelMessages: (channelId, before = null, limit = null) => {
    const params = new URLSearchParams();
    if (before) params.set('before', before);
    if (limit != null && Number.isFinite(Number(limit))) params.set('limit', String(limit));
    const qs = params.toString();
    return request(`/api/channels/${channelId}/messages${qs ? `?${qs}` : ''}`);
  },
  sendChannelMessage: (channelId, body) => request(`/api/channels/${channelId}/messages`, { method: 'POST', body: JSON.stringify(body || {}) }),
  getDmMessages: (otherUserId, before = null, limit = null) => {
    const params = new URLSearchParams();
    if (before) params.set('before', before);
    if (limit != null && Number.isFinite(Number(limit))) params.set('limit', String(limit));
    const qs = params.toString();
    return request(`/api/dms/${otherUserId}/messages${qs ? `?${qs}` : ''}`);
  },
  sendDmMessage: (otherUserId, body) => request(`/api/dms/${otherUserId}/messages`, { method: 'POST', body: JSON.stringify(body || {}) }),
  friendsHome: () => request('/api/friends/home'),
  sendFriendRequest: (body) => request('/api/friends/request', { method: 'POST', body: JSON.stringify(body) }),
  acceptFriendRequest: (id) => request(`/api/friends/${id}/accept`, { method: 'POST', body: JSON.stringify({}) }),
  rejectFriendRequest: (id) => request(`/api/friends/${id}/reject`, { method: 'POST', body: JSON.stringify({}) }),
  removeFriend: (id) => request(`/api/friends/${id}`, { method: 'DELETE', body: JSON.stringify({}) }),
  deleteDm: (otherUserId) => request(`/api/dms/${otherUserId}`, { method: 'DELETE', body: JSON.stringify({}) }),
  updateServer: (serverId, body) => request(`/api/servers/${serverId}`, { method: 'PUT', body: JSON.stringify(body || {}) }),
  updateChannel: (serverId, channelId, body) => request(`/api/servers/${serverId}/channels/${channelId}`, { method: 'PUT', body: JSON.stringify(body || {}) }),
  createServer: (body) => request('/api/servers', { method: 'POST', body: JSON.stringify(body) }),
  deleteServer: (id) => request(`/api/servers/${id}`, { method: 'DELETE', body: JSON.stringify({}) }),
  leaveServer: (id) => request(`/api/servers/${id}/leave`, { method: 'POST', body: JSON.stringify({}) }),
  createChannel: (serverId, body) => request(`/api/servers/${serverId}/channels`, { method: 'POST', body: JSON.stringify(body || {}) }),
  deleteChannel: (serverId, channelId) => request(`/api/servers/${serverId}/channels/${channelId}`, { method: 'DELETE', body: JSON.stringify({}) }),
  getServer: (id) => request(`/api/servers/${id}`),
  getServerVoice: (id) => request(`/api/servers/${id}/voice`),
  joinServer: (id) => request(`/api/servers/${id}/join`, { method: 'POST', body: JSON.stringify({}) }),
  createInvite: (serverId, body) => request(`/api/servers/${serverId}/invites`, { method: 'POST', body: JSON.stringify(body || {}) }),
  joinInvite: (code) => request(`/api/invites/${code}/join`, { method: 'POST', body: JSON.stringify({}) }),
  readConversation: (type, id) => request(`/api/conversations/${type}/${id}/read`, { method: 'POST', body: JSON.stringify({}) }),

  uploadMessageFile: (file, { onProgress } = {}) => new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/uploads/message');
    xhr.withCredentials = true;
    xhr.upload.onprogress = event => {
      if (!event.lengthComputable) return;
      const percent = Math.max(0, Math.min(100, Math.round((event.loaded / event.total) * 100)));
      onProgress?.(percent);
    };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText || '{}'); } catch {}
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(data.error || `Upload failed: ${xhr.status}`));
        return;
      }
      resolve(data);
    };
    xhr.onerror = () => reject(new Error('Upload failed'));
    xhr.onabort = () => reject(new Error('Upload cancelled'));
    xhr.send(form);
  }),
  uploadAvatar: async (file) => {
    const form = new FormData();
    form.append('avatar', file);
    const res = await fetch('/api/me/avatar', { method: 'POST', credentials: 'include', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    return data;
  }
};
