import { authMiddleware } from '../middleware/auth.js';
import { getFriendHome, listDms } from '../services/friendService.js';
import { getUnread } from '../services/messageService.js';
import { listServers, listChannels, listServerMembers } from '../services/serverService.js';
import { db } from '../db.js';

export function bootstrapRoutes(app) {
  app.get('/api/bootstrap', authMiddleware, (req, res) => {
    try {
      const userId = req.user.id;
      const servers = listServers(userId).map(server => ({
        ...server,
        channels: listChannels(server.id),
        members: listServerMembers(server.id)
      }));
      res.json({
        user: req.user,
        servers,
        dms: listDms(userId),
        friends: getFriendHome(userId),
        unread: getUnread(userId),
        presences: db.prepare('SELECT * FROM presence').all(),
        home: { selectedTab: 'all' }
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}
