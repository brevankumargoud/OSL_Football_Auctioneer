import type { IncomingMessage, ServerResponse } from 'node:http';
import { sanitizeUserFacingError } from '../utils/errorMessages.ts';
import {
  handleGetActiveSession,
  handleStartSession,
  handlePauseSession,
  handleResumeSession,
  handleStopSession,
  handleTransitionStage,
  handleGetSetupSettings,
  handleUpdateSetupSettings,
  handleUpdateSquadComposition,
  handleUpdateSetupSquadComposition,
  handleCreateAndStartNewSession,
  handleResetEntireAuctionData,
} from './routes/sessionRoutes.ts';
import {
  handleGetTeamPurseBalances,
  handleGetSquadMembers,
  handleGetTeams,
  handleCreateTeam,
  handleUpdateTeam,
  handleRemoveTeam,
  handleRestoreTeam,
  handleAddRetainedPlayer,
  handleRemoveRetainedPlayer,
  handleUploadCaptainPhoto,
  handleUploadTeamLogo,
  handleRemoveTeamLogo,
} from './routes/teamRoutes.ts';
import {
  handleGetCaptains,
  handleProvisionCaptain,
} from './routes/captainRoutes.ts';
import {
  handleDrawNextPlayer,
  handleGetActiveLot,
  handleGetLotHistory,
  handleMarkLotSold,
  handleMarkLotUnsold,
  handleRecordBid,
  handleUndoLastBid,
} from './routes/lotRoutes.ts';
import {
  handleGetPlayers,
  handleCreatePlayer,
  handleUpdatePlayer,
  handleDeletePlayer,
  handleEmergencyRemoveStagedPlayers,
} from './routes/playerRoutes.ts';
import {
  handleGetPoolConfigurations,
  handleUpdatePoolConfigurations,
} from './routes/poolRoutes.ts';
import { handleGetBootstrap } from './routes/bootstrapRoutes.ts';
import {
  runWithRequestTiming,
  getRequestTimings,
  buildServerTimingHeader,
  type RequestTimings,
} from './timing.ts';

function parseBody(req: IncomingMessage, maxBytes: number = 1e6): Promise<any> {
  const preParsed = (req as IncomingMessage & { body?: unknown }).body;
  if (req.readableEnded && preParsed !== undefined) {
    if (typeof preParsed === 'string') {
      if (!preParsed.trim()) return Promise.resolve({});
      try {
        return Promise.resolve(JSON.parse(preParsed));
      } catch {
        return Promise.reject(new Error('Invalid JSON payload'));
      }
    }
    return Promise.resolve(preParsed ?? {});
  }

  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
      // Safeguard against payload flooding
      if (body.length > maxBytes) {
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

const DEFAULT_ALLOWED_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

function getAllowedCorsOrigins(): string[] {
  const raw = process.env.CORS_ALLOWED_ORIGINS;
  const vercelOrigins = [
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '',
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : '',
  ].filter(Boolean);

  if (!raw || !raw.trim()) {
    return Array.from(new Set([...DEFAULT_ALLOWED_ORIGINS, ...vercelOrigins]));
  }
  const parsed = raw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return parsed.length > 0
    ? parsed
    : Array.from(new Set([...DEFAULT_ALLOWED_ORIGINS, ...vercelOrigins]));
}

function buildCorsHeaders(origin?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };

  if (origin && getAllowedCorsOrigins().includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }

  return headers;
}

function sendResponse(
  res: ServerResponse,
  statusCode: number,
  data: any,
  origin?: string,
  headers: Record<string, string> = {},
  timings?: RequestTimings,
  reqMeta?: { method: string; pathname: string }
) {
  let normalizedData = data;
  if (statusCode >= 400 && data && typeof data === 'object') {
    let updated = false;
    const nextData: Record<string, any> = { ...data };

    if (typeof data.error === 'string') {
      const rawMsg = data.error;
      const friendlyMsg = sanitizeUserFacingError(rawMsg);
      if (friendlyMsg !== rawMsg) {
        console.warn(`[OSL API Sanitized Error ${statusCode}]`, rawMsg);
        nextData.error = friendlyMsg;
        updated = true;
      }
    }

    if (statusCode >= 500 && typeof data.message === 'string') {
      console.warn(`[OSL API Sanitized 5xx Message ${statusCode}]`, data.message);
      nextData.message = 'An unexpected server error occurred.';
      updated = true;
    }

    if (updated) {
      normalizedData = nextData;
    }
  }

  const payload = JSON.stringify(normalizedData);
  const byteLength = Buffer.byteLength(payload);
  const timingHeaders: Record<string, string> = {};
  if (timings) {
    timingHeaders['Server-Timing'] = buildServerTimingHeader(timings);
    const totalMs = Math.max(0, performance.now() - timings.startTime);
    if (reqMeta) {
      console.log(
        JSON.stringify({
          type: 'osl_api_timing',
          method: reqMeta.method,
          path: reqMeta.pathname,
          status: statusCode,
          totalMs: Number(totalMs.toFixed(1)),
          authMs: Number(timings.authMs.toFixed(1)),
          authCacheHit: Boolean(timings.authCacheHit),
          dbMs: Number(timings.dbMs.toFixed(1)),
          bytes: byteLength,
        })
      );
    }
  }

  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Content-Length': byteLength,
    ...buildCorsHeaders(origin),
    ...timingHeaders,
    ...headers,
  });
  res.end(payload);
}

/**
 * Core dispatch function for all /api/* requests.
 */
export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const { promise } = runWithRequestTiming(async () => {
    const host = req.headers.host || 'localhost';
    const reqUrl = new URL(req.url || '/', `http://${host}`);
    const pathname = reqUrl.pathname.replace(/\/+$/, '') || '/';
    const method = (req.method || 'GET').toUpperCase();
    const authHeader = req.headers.authorization;
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const reply = (statusCode: number, data: any) =>
      sendResponse(res, statusCode, data, origin, {}, getRequestTimings(), { method, pathname });

    // Log API request for debugging and tracing
    console.log(`[OSL API] ${method} ${pathname}${reqUrl.search}`);

    // 1. Handle CORS Preflight OPTIONS requests
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        ...buildCorsHeaders(origin),
        'Access-Control-Max-Age': '86400',
      });
      res.end();
      return;
    }

    try {
      // 1b. Consolidated Bootstrap route: GET /api/bootstrap
      if (pathname === '/api/bootstrap' && method === 'GET') {
        const result = await handleGetBootstrap(authHeader);
        reply(result.status, result.body);
        return;
      }
    // 2. Health check route
    if (pathname === '/api/health' && method === 'GET') {
      reply(200, {
        status: 'healthy',
        timestamp: new Date().toISOString(),
        service: 'OSL Auctioneer Backend API',
      });
      return;
    }

    // 3. Active Session route: GET /api/sessions/active or /api/auction/active-session
    if (
      (pathname === '/api/sessions/active' || pathname === '/api/auction/active-session') &&
      method === 'GET'
    ) {
      const result = await handleGetActiveSession();
      reply(result.status, result.body);
      return;
    }

    // 4. Team Balances route: GET /api/teams/balances
    if (pathname === '/api/teams/balances' && method === 'GET') {
      const sessionId = reqUrl.searchParams.get('sessionId');
      const result = await handleGetTeamPurseBalances(sessionId);
      reply(result.status, result.body);
      return;
    }

    // 5. Squad Members route: GET /api/teams/squads
    if (pathname === '/api/teams/squads' && method === 'GET') {
      const sessionId = reqUrl.searchParams.get('sessionId');
      const teamId = reqUrl.searchParams.get('teamId');
      const result = await handleGetSquadMembers(sessionId, teamId);
      reply(result.status, result.body);
      return;
    }

    // 6. Teams List route: GET /api/teams (?includeInactive=true)
    if (pathname === '/api/teams' && method === 'GET') {
      const includeInactive = reqUrl.searchParams.get('includeInactive') === 'true';
      const result = await handleGetTeams(includeInactive);
      reply(result.status, result.body);
      return;
    }

    // 6b. Create Team route: POST /api/teams (Admin Protected)
    if (pathname === '/api/teams' && method === 'POST') {
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleCreateTeam(body, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 7. Active Lot route: GET /api/lots/active
    if (pathname === '/api/lots/active' && method === 'GET') {
      const sessionId = reqUrl.searchParams.get('sessionId');
      const result = await handleGetActiveLot(sessionId);
      reply(result.status, result.body);
      return;
    }

    // 8. Draw Next Player route: POST /api/lots/draw (Admin Protected)
    if (pathname === '/api/lots/draw' && method === 'POST') {
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const sessionId = body?.sessionId || reqUrl.searchParams.get('sessionId');
      const result = await handleDrawNextPlayer(sessionId, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 9. Mark Lot Sold route: POST /api/lots/:id/sold (Admin Protected)
    const soldLotMatch = pathname.match(/^\/api\/lots\/([0-9a-fA-F-]+)\/sold$/);
    if (soldLotMatch && method === 'POST') {
      const lotId = soldLotMatch[1];
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleMarkLotSold(lotId, body, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 10. Mark Lot Unsold route: POST /api/lots/:id/unsold (Admin Protected)
    const unsoldLotMatch = pathname.match(/^\/api\/lots\/([0-9a-fA-F-]+)\/unsold$/);
    if (unsoldLotMatch && method === 'POST') {
      const lotId = unsoldLotMatch[1];
      const result = await handleMarkLotUnsold(lotId, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 11. Record Bid route: POST /api/lots/:id/bid (Admin Protected)
    const bidLotMatch = pathname.match(/^\/api\/lots\/([0-9a-fA-F-]+)\/bid$/);
    if (bidLotMatch && method === 'POST') {
      const lotId = bidLotMatch[1];
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleRecordBid(lotId, body, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 11b. Undo Last Bid route: POST /api/lots/:id/undo-bid (Admin Protected)
    const undoBidLotMatch = pathname.match(/^\/api\/lots\/([0-9a-fA-F-]+)\/undo-bid$/);
    if (undoBidLotMatch && method === 'POST') {
      const lotId = undoBidLotMatch[1];
      const result = await handleUndoLastBid(lotId, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 12. Team Update route: PATCH /api/teams/:id
    const patchTeamMatch = pathname.match(/^\/api\/teams\/([0-9a-fA-F-]+)$/);
    if (patchTeamMatch && method === 'PATCH') {
      const teamId = patchTeamMatch[1];
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleUpdateTeam(teamId, body, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 12a. Remove Team route: DELETE /api/teams/:id?sessionId=<UUID?> (Admin Protected)
    if (patchTeamMatch && method === 'DELETE') {
      const sessionId = reqUrl.searchParams.get('sessionId');
      const result = await handleRemoveTeam(patchTeamMatch[1], sessionId, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 12a-2. Restore Deactivated Team route: POST /api/teams/:id/restore (Admin Protected)
    const restoreTeamMatch = pathname.match(/^\/api\/teams\/([0-9a-fA-F-]+)\/restore$/);
    if (restoreTeamMatch && method === 'POST') {
      const sessionId = reqUrl.searchParams.get('sessionId');
      const result = await handleRestoreTeam(restoreTeamMatch[1], sessionId, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 12b. Add Retained Player route: POST /api/teams/:id/retained
    const addRetainedMatch = pathname.match(/^\/api\/teams\/([0-9a-fA-F-]+)\/retained$/);
    if (addRetainedMatch && method === 'POST') {
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleAddRetainedPlayer(addRetainedMatch[1], body, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 12c. Remove Retained Player route: DELETE /api/teams/:id/retained/:playerId?sessionId=<UUID>
    const removeRetainedMatch = pathname.match(
      /^\/api\/teams\/([0-9a-fA-F-]+)\/retained\/([0-9a-fA-F-]+)$/
    );
    if (removeRetainedMatch && method === 'DELETE') {
      const sessionId = reqUrl.searchParams.get('sessionId');
      const result = await handleRemoveRetainedPlayer(
        removeRetainedMatch[1],
        removeRetainedMatch[2],
        sessionId,
        authHeader
      );
      reply(result.status, result.body);
      return;
    }

    // 12d. Upload Captain Photo route: POST /api/teams/:id/captain-photo (Admin Protected)
    const captainPhotoMatch = pathname.match(/^\/api\/teams\/([0-9a-fA-F-]+)\/captain-photo$/);
    if (captainPhotoMatch && method === 'POST') {
      let body: any;
      try {
        body = await parseBody(req, 8 * 1024 * 1024);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleUploadCaptainPhoto(captainPhotoMatch[1], body, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 12d-2. Upload/Remove Dedicated Team Logo routes: POST/DELETE /api/teams/:id/logo (Admin Protected)
    const teamLogoMatch = pathname.match(/^\/api\/teams\/([0-9a-fA-F-]+)\/logo$/);
    if (teamLogoMatch && method === 'POST') {
      let body: any;
      try {
        body = await parseBody(req, 8 * 1024 * 1024);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleUploadTeamLogo(teamLogoMatch[1], body, authHeader);
      reply(result.status, result.body);
      return;
    }

    if (teamLogoMatch && method === 'DELETE') {
      const result = await handleRemoveTeamLogo(teamLogoMatch[1], authHeader);
      reply(result.status, result.body);
      return;
    }

    // 12e. Admin Captain Account Management routes: GET /api/admin/captains, POST /api/admin/captains
    if (pathname === '/api/admin/captains' && method === 'GET') {
      const result = await handleGetCaptains(authHeader);
      reply(result.status, result.body);
      return;
    }

    if (pathname === '/api/admin/captains' && method === 'POST') {
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleProvisionCaptain(body, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 13. Lot History & Unsold Queue route: GET /api/lots/history?sessionId=<UUID>
    if (pathname === '/api/lots/history' && method === 'GET') {
      const sessionId = reqUrl.searchParams.get('sessionId');
      const result = await handleGetLotHistory(sessionId);
      reply(result.status, result.body);
      return;
    }

    // 14. Players Catalog routes: GET /api/players, POST /api/players, PATCH/DELETE /api/players/:id
    if (pathname === '/api/players' && method === 'GET') {
      const sessionId = reqUrl.searchParams.get('sessionId');
      const scope = reqUrl.searchParams.get('scope');
      const result = await handleGetPlayers(sessionId, scope, authHeader);
      reply(result.status, result.body);
      return;
    }

    if (pathname === '/api/players' && method === 'POST') {
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleCreatePlayer(body, authHeader);
      reply(result.status, result.body);
      return;
    }

    if (pathname === '/api/players/emergency-reset' && method === 'POST') {
      const result = await handleEmergencyRemoveStagedPlayers(authHeader);
      reply(result.status, result.body);
      return;
    }

    const playerMatch = pathname.match(/^\/api\/players\/([0-9a-fA-F-]+)$/);
    if (playerMatch && method === 'PATCH') {
      const playerId = playerMatch[1];
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleUpdatePlayer(playerId, body, authHeader);
      reply(result.status, result.body);
      return;
    }

    if (playerMatch && method === 'DELETE') {
      const playerId = playerMatch[1];
      const result = await handleDeletePlayer(playerId, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 15. Pool Configurations routes: GET /api/pool-configurations, PUT /api/pool-configurations
    if (pathname === '/api/pool-configurations' && method === 'GET') {
      const sessionId = reqUrl.searchParams.get('sessionId');
      const result = await handleGetPoolConfigurations(sessionId);
      reply(result.status, result.body);
      return;
    }

    if (pathname === '/api/pool-configurations' && method === 'PUT') {
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleUpdatePoolConfigurations(body, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 16. Session Lifecycle & Stage Transition routes
    if (pathname === '/api/sessions/new' && method === 'POST') {
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleCreateAndStartNewSession(body, authHeader);
      reply(result.status, result.body);
      return;
    }

    if (pathname === '/api/sessions/reset-all' && method === 'POST') {
      const result = await handleResetEntireAuctionData(authHeader);
      reply(result.status, result.body);
      return;
    }

    const startSessionMatch = pathname.match(/^\/api\/sessions\/([0-9a-fA-F-]+)\/start$/);
    if (startSessionMatch && method === 'POST') {
      const result = await handleStartSession(startSessionMatch[1], authHeader);
      reply(result.status, result.body);
      return;
    }

    const pauseSessionMatch = pathname.match(/^\/api\/sessions\/([0-9a-fA-F-]+)\/pause$/);
    if (pauseSessionMatch && method === 'POST') {
      const result = await handlePauseSession(pauseSessionMatch[1], authHeader);
      reply(result.status, result.body);
      return;
    }

    const resumeSessionMatch = pathname.match(/^\/api\/sessions\/([0-9a-fA-F-]+)\/resume$/);
    if (resumeSessionMatch && method === 'POST') {
      const result = await handleResumeSession(resumeSessionMatch[1], authHeader);
      reply(result.status, result.body);
      return;
    }

    const stopSessionMatch = pathname.match(/^\/api\/sessions\/([0-9a-fA-F-]+)\/stop$/);
    if (stopSessionMatch && method === 'POST') {
      const result = await handleStopSession(stopSessionMatch[1], authHeader);
      reply(result.status, result.body);
      return;
    }

    const transitionSessionMatch = pathname.match(/^\/api\/sessions\/([0-9a-fA-F-]+)\/transition$/);
    if (transitionSessionMatch && method === 'POST') {
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleTransitionStage(transitionSessionMatch[1], body, authHeader);
      reply(result.status, result.body);
      return;
    }

    const squadCompositionMatch = pathname.match(
      /^\/api\/sessions\/([0-9a-fA-F-]+)\/squad-composition$/
    );
    if (squadCompositionMatch && method === 'PATCH') {
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleUpdateSquadComposition(
        squadCompositionMatch[1],
        body,
        authHeader
      );
      reply(result.status, result.body);
      return;
    }

    if (pathname === '/api/setup/settings' && method === 'GET') {
      const result = await handleGetSetupSettings();
      reply(result.status, result.body);
      return;
    }

    if (pathname === '/api/setup/settings' && method === 'PATCH') {
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleUpdateSetupSettings(body, authHeader);
      reply(result.status, result.body);
      return;
    }

    if (pathname === '/api/setup/squad-composition' && method === 'PATCH') {
      let body: any;
      try {
        body = await parseBody(req);
      } catch (err: any) {
        reply(400, { error: err.message || 'Invalid JSON body' });
        return;
      }
      const result = await handleUpdateSetupSquadComposition(body, authHeader);
      reply(result.status, result.body);
      return;
    }

    // 8. 404 Route Not Found
    reply(404, {
      error: 'Not Found',
      message: `API endpoint '${method} ${pathname}' does not exist on this server.`,
    });
  } catch (err: any) {
    console.error(`[API Router Error] Unhandled exception on ${method} ${pathname}:`, err);
    reply(500, {
      error: 'Internal Server Error',
      message: 'An unexpected server error occurred.',
    });
  }
  });
  await promise;
}
