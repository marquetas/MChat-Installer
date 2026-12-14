import { authMiddleware } from '../middleware/auth.js';
import { canUserCreateChannel, canUserDeleteChannel, canUserDeleteServer, canUserLeaveServer, createChannel, createInvite, createServer, deleteChannel, deleteServer, getInviteCard, getServer, joinInvite, joinServer, leaveServer, listChannels, listServerMembers, listServers, updateChannel, updateServer } from '../services/serverService.js';
import { listActiveVoiceParticipants } from '../services/voiceService.js';
import { bus } from '../eventBus.js';

export function serversRoutes(app) {
  app.get('/api/servers', authMiddleware, (req, res) => {
    try {
      res.json({ servers: listServers(req.user.id) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/servers', authMiddleware, (req, res) => {
    try {
      const { name, description } = req.body || {};
      const isPublic = req.body?.isPublic ?? req.body?.is_public;
      const server = createServer(req.user.id, { name, description, isPublic });
      const members = listServerMembers(server.id);
      bus.emit('server:members:sync', { serverId: server.id, members });
      res.json({ server, channels: listChannels(server.id), members });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/servers/:serverId', authMiddleware, (req, res) => {
    try {
      const { name, description } = req.body || {};
      const isPublic = req.body?.isPublic ?? req.body?.is_public;
      const server = updateServer(req.user.id, req.params.serverId, { name, description, is_public: isPublic });
      const members = listServerMembers(server.id);
      bus.emit('server:members:sync', { serverId: server.id, members });
      res.json({ ok: true, server, channels: listChannels(server.id), members });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/servers/:serverId/channels', authMiddleware, (req, res) => {
    try {
      const { name, type } = req.body || {};
      const channel = createChannel(req.user.id, req.params.serverId, { name, type });
      const members = listServerMembers(req.params.serverId);
      bus.emit('server:members:sync', { serverId: req.params.serverId, members });
      res.json({ ok: true, channel, channels: listChannels(req.params.serverId), members });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/servers/:serverId/channels/:channelId', authMiddleware, (req, res) => {
    try {
      const { name } = req.body || {};
      const channel = updateChannel(req.user.id, req.params.serverId, req.params.channelId, { name });
      const members = listServerMembers(req.params.serverId);
      bus.emit('server:members:sync', { serverId: req.params.serverId, members });
      res.json({ ok: true, channel, channels: listChannels(req.params.serverId), members });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/servers/:serverId/channels/:channelId', authMiddleware, (req, res) => {
    try {
      deleteChannel(req.user.id, req.params.serverId, req.params.channelId);
      const members = listServerMembers(req.params.serverId);
      bus.emit('server:members:sync', { serverId: req.params.serverId, members });
      res.json({ ok: true, serverId: req.params.serverId, channelId: req.params.channelId, channels: listChannels(req.params.serverId), members });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/servers/:serverId', authMiddleware, (req, res) => {
    try {
      deleteServer(req.user.id, req.params.serverId);
      res.json({ ok: true, serverId: req.params.serverId });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/servers/:serverId/leave', authMiddleware, (req, res) => {
    try {
      leaveServer(req.user.id, req.params.serverId);
      bus.emit('server:members:sync', { serverId: req.params.serverId, members: [] });
      res.json({ ok: true, serverId: req.params.serverId });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/servers/:serverId', authMiddleware, (req, res) => {
    const server = getServer(req.params.serverId, req.user.id);
    if (!server) return res.status(404).json({ error: 'Server not found' });
    res.json({ server, channels: listChannels(server.id), members: listServerMembers(server.id) });
  });

  app.get('/api/servers/:serverId/voice', authMiddleware, (req, res) => {
    try {
      const server = getServer(req.params.serverId, req.user.id);
      if (!server) return res.status(404).json({ error: 'Server not found' });
      const participants = listActiveVoiceParticipants({ serverId: req.params.serverId });
      const byChannel = participants.reduce((acc, participant) => {
        const key = String(participant.channelId || '');
        if (!key) return acc;
        if (!acc[key]) acc[key] = [];
        acc[key].push(participant);
        return acc;
      }, {});
      res.json({ ok: true, participants, byChannel });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/servers/:serverId/join', authMiddleware, (req, res) => {
    try {
      const server = joinServer(req.user.id, req.params.serverId);
      const members = listServerMembers(req.params.serverId);
      bus.emit('server:members:sync', { serverId: req.params.serverId, members });
      res.json({ server, channels: listChannels(req.params.serverId), members });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/servers/:serverId/invites', authMiddleware, (req, res) => {
    try {
      res.json({ invite: createInvite(req.user.id, req.params.serverId, req.body || {}) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/invites/:code', authMiddleware, (req, res) => {
    const invite = getInviteCard(req.params.code);
    if (!invite) return res.status(404).json({ error: 'Invite not found' });
    res.json({ invite });
  });

  app.post('/api/invites/:code/join', authMiddleware, (req, res) => {
    try {
      const server = joinInvite(req.user.id, req.params.code);
      const members = listServerMembers(server.id);
      bus.emit('server:members:sync', { serverId: server.id, members });
      res.json({ server, channels: listChannels(server.id), members });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}
