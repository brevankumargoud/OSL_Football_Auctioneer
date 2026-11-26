import http from 'node:http';
import { handleApiRequest } from './src/server/router';

const PORT = parseInt(process.env.PORT || '3001', 10);
const HOST = process.env.HOST || '0.0.0.0';

const server = http.createServer(async (req, res) => {
  if (req.url && req.url.startsWith('/api')) {
    await handleApiRequest(req, res);
  } else {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        service: 'OSL Auction Engine Backend API Server',
        status: 'online',
        endpoints: [
          '/api/health',
          '/api/sessions/active',
          '/api/teams/balances?sessionId=<UUID>',
          '/api/teams/squads?sessionId=<UUID>&teamId=<UUID>',
          '/api/teams',
          'PATCH /api/teams/:id',
          'GET /api/lots/active?sessionId=<UUID>',
          'POST /api/lots/draw',
          'POST /api/lots/:id/sold',
          'POST /api/lots/:id/unsold',
          'POST /api/lots/:id/bid',
        ],
      })
    );
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[OSL Server] Backend API server listening at http://${HOST}:${PORT}`);
});

export default server;
