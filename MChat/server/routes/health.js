export function healthRoutes(app) {
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'marblockchat', time: new Date().toISOString() });
  });
}
