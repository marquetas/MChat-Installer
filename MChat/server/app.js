import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { authRoutes } from './routes/auth.js';
import { bootstrapRoutes } from './routes/bootstrap.js';
import { friendsRoutes } from './routes/friends.js';
import { healthRoutes } from './routes/health.js';
import { logsRoutes } from './routes/logs.js';
import { messagesRoutes } from './routes/messages.js';
import { serversRoutes } from './routes/servers.js';
import { uploadsRoutes } from './routes/uploads.js';
import { rateLimit } from './middleware/rateLimit.js';
import { errorHandler } from './middleware/errorHandler.js';
import { UPLOAD_DIR } from './config.js';

const app = express();
const clientDir = path.resolve('client');
const indexFile = path.join(clientDir, 'index.html');

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(rateLimit({ limit: 180, windowMs: 60_000 }));

app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static(clientDir, { extensions: ['html'] }));

healthRoutes(app);
logsRoutes(app);
authRoutes(app);
bootstrapRoutes(app);
friendsRoutes(app);
serversRoutes(app);
messagesRoutes(app);
uploadsRoutes(app);

app.get(/^\/(?!api\/|socket\.io\/|uploads\/).*/, (_req, res, next) => {
  if (fs.existsSync(indexFile)) return res.sendFile(indexFile);
  next();
});

app.use(errorHandler);

export { app };
