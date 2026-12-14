import { authMiddleware } from '../middleware/auth.js';
import { acceptFriendRequest, getFriendHome, rejectFriendRequest, removeFriend, sendFriendRequest } from '../services/friendService.js';

export function friendsRoutes(app) {
  app.get('/api/friends/home', authMiddleware, (req, res) => {
    try {
      res.json(getFriendHome(req.user.id));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/friends/request', authMiddleware, (req, res) => {
    try {
      const result = sendFriendRequest(req.user.id, req.body.userId || req.body.username, req.body.message);
      res.json({ request: result });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/friends/:requestId/accept', authMiddleware, (req, res) => {
    try {
      res.json(acceptFriendRequest(req.user.id, req.params.requestId));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/friends/:requestId/reject', authMiddleware, (req, res) => {
    try {
      res.json(rejectFriendRequest(req.user.id, req.params.requestId));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/friends/:friendId', authMiddleware, (req, res) => {
    try {
      res.json(removeFriend(req.user.id, req.params.friendId));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}
