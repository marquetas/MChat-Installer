import { authMiddleware } from '../middleware/auth.js';
import { bus } from '../eventBus.js';
import { getDmConversationByIdentifier, hideDmForUser, listDms } from '../services/friendService.js';
import { buildInviteEmbed, deleteMessage, listChannelMessages, listDmMessages, markConversationRead, sendChannelMessage, sendDmMessage, updateMessage } from '../services/messageService.js';
import { canAccessChannel, getChannel } from '../services/permissionService.js';
import { getInviteCard } from '../services/serverService.js';

function resolveDmConversationForUser(userId, identifier) {
  return getDmConversationByIdentifier(userId, identifier);
}

export function messagesRoutes(app) {
  app.get('/api/channels/:channelId/messages', authMiddleware, (req, res) => {
    try {
      const channel = getChannel(req.params.channelId);
      if (!channel) return res.status(404).json({ error: 'Channel not found' });
      if (!canAccessChannel(req.user.id, req.params.channelId)) return res.status(403).json({ error: 'Forbidden' });
      const messages = listChannelMessages(req.params.channelId, { before: req.query.before || null, limit: Number(req.query.limit || 60), userId: req.user.id });
      markConversationRead(req.user.id, 'channel', req.params.channelId);
      res.json({ messages });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/channels/:channelId/messages', authMiddleware, async (req, res) => {
    try {
      const content = req.body?.content;
      const replyToId = req.body?.replyToId || null;
      const clientSocketId = req.body?.clientSocketId || null;
      const embeds = req.body?.inviteCode
        ? (() => {
            const invite = getInviteCard(req.body.inviteCode);
            return invite ? buildInviteEmbed(invite) : [];
          })()
        : (req.body.embeds || []);
      if (!canAccessChannel(req.user.id, req.params.channelId)) return res.status(403).json({ error: 'Forbidden' });
      const message = await sendChannelMessage({
        senderId: req.user.id,
        channelId: req.params.channelId,
        content,
        replyToId,
        embeds,
        clientMessageId: req.body.clientMessageId || null
      });
      bus.emit('message:channel:new', { channelId: req.params.channelId, message, clientSocketId });
      res.json({ message });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/dms', authMiddleware, (req, res) => {
    try {
      res.json({ dms: listDms(req.user.id) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });


  app.delete('/api/dms/:identifier', authMiddleware, (req, res) => {
    try {
      const convo = resolveDmConversationForUser(req.user.id, req.params.identifier);
      hideDmForUser(req.user.id, convo.conversationId);
      bus.emit('dm:hidden', { userId: req.user.id, dmId: convo.conversationId, otherUserId: req.params.identifier, kind: 'dm' });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/dms/:identifier/messages', authMiddleware, (req, res) => {
    try {
      const convo = resolveDmConversationForUser(req.user.id, req.params.identifier);
      const messages = listDmMessages(convo.conversationId, { before: req.query.before || null, limit: Number(req.query.limit || 60), userId: req.user.id });
      markConversationRead(req.user.id, 'dm', convo.conversationId);
      res.json({ dm: convo.record, messages });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/dms/:identifier/messages', authMiddleware, async (req, res) => {
    try {
      const convo = resolveDmConversationForUser(req.user.id, req.params.identifier);
      const content = req.body?.content;
      const replyToId = req.body?.replyToId || null;
      const clientSocketId = req.body?.clientSocketId || null;
      const message = await sendDmMessage({
        senderId: req.user.id,
        conversationId: convo.conversationId,
        content,
        replyToId,
        embeds: req.body.embeds || [],
        clientMessageId: req.body.clientMessageId || null
      });
      bus.emit('message:dm:new', { dmId: convo.conversationId, otherUserId: req.params.identifier, message, clientSocketId });
      for (const userId of [req.user.id, convo.record?.other_id].filter(Boolean)) {
        bus.emit('dm:sync', { userId, dms: listDms(userId) });
      }
      res.json({ message });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/messages/:messageId', authMiddleware, (req, res) => {
    try {
      const message = updateMessage({ userId: req.user.id, messageId: req.params.messageId, content: req.body?.content });
      bus.emit('message:updated', { messageId: req.params.messageId, message, clientSocketId: req.body?.clientSocketId || null });
      res.json({ message });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/messages/:messageId', authMiddleware, (req, res) => {
    try {
      const message = deleteMessage({ userId: req.user.id, messageId: req.params.messageId });
      bus.emit('message:deleted', { messageId: req.params.messageId, message, clientSocketId: req.body?.clientSocketId || null });
      res.json({ message });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/conversations/:type/:id/read', authMiddleware, (req, res) => {
    try {
      if (req.params.type === 'channel' && !canAccessChannel(req.user.id, req.params.id)) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      markConversationRead(req.user.id, req.params.type, req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}
