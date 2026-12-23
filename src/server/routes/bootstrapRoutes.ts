import { handleGetActiveSession, handleGetSetupSettings } from './sessionRoutes.ts';
import { handleGetTeamPurseBalances, handleGetSquadMembers } from './teamRoutes.ts';
import { handleGetActiveLot, handleGetLotHistory } from './lotRoutes.ts';
import { handleGetPlayers } from './playerRoutes.ts';
import { handleGetPoolConfigurations } from './poolRoutes.ts';
import { recordDbTiming } from '../timing.ts';

/**
 * GET /api/bootstrap
 * Consolidated initial/manual hydration endpoint that resolves the active session once
 * and fetches all required session state in a single parallel batch inside one invocation,
 * eliminating the 9-request browser waterfall and redundant pool_configurations queries.
 */
export async function handleGetBootstrap(
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const t0 = performance.now();
  try {
    const sessionRes = await handleGetActiveSession();
    if (sessionRes.status === 404 || !sessionRes.body?.session) {
      recordDbTiming(performance.now() - t0);
      return {
        status: 200,
        body: {
          session: null,
          balances: [],
          squads: [],
          activeLot: null,
          players: [],
          stagingPlayers: [],
          history: [],
          unsoldQueue: [],
          poolAUnsoldQueue: [],
          poolBUnsoldQueue: [],
          poolConfigs: [],
          setupSettings: {
            initialPursePerTeam: 100000,
            minSquadSize: 1,
            minPoolAPlayers: null,
            minPoolBPlayers: 0,
            exactPoolAAllocation: false,
          },
        },
      };
    }

    if (sessionRes.status !== 200) {
      recordDbTiming(performance.now() - t0);
      return sessionRes;
    }

    const session = sessionRes.body.session;
    const sessionId = session.id as string;

    const [
      balancesRes,
      squadsRes,
      activeLotRes,
      playersRes,
      stagingRes,
      historyRes,
      poolConfigsRes,
      setupSettingsRes,
    ] = await Promise.all([
      handleGetTeamPurseBalances(sessionId),
      handleGetSquadMembers(sessionId, null),
      handleGetActiveLot(sessionId).catch(() => ({ status: 200, body: { lot: null } })),
      handleGetPlayers(sessionId, null, authHeader),
      handleGetPlayers(sessionId, 'staging', authHeader).catch(() => ({
        status: 200,
        body: { players: [] },
      })),
      handleGetLotHistory(sessionId),
      handleGetPoolConfigurations(sessionId),
      handleGetSetupSettings().catch(() => ({
        status: 200,
        body: {
          initialPursePerTeam: 100000,
          minSquadSize: 1,
          minPoolAPlayers: null,
          minPoolBPlayers: 0,
          exactPoolAAllocation: false,
        },
      })),
    ]);

    recordDbTiming(performance.now() - t0);

    // Never silently mask core database query failures as empty auction state
    const requiredChecks = [
      { name: 'balances', res: balancesRes },
      { name: 'squads', res: squadsRes },
      { name: 'players', res: playersRes },
      { name: 'history', res: historyRes },
      { name: 'poolConfigs', res: poolConfigsRes },
    ];
    for (const check of requiredChecks) {
      if (check.res.status !== 200) {
        return {
          status: check.res.status || 500,
          body: {
            error:
              check.res.body?.error ||
              `Failed to load required auction bootstrap section: ${check.name}.`,
          },
        };
      }
    }

    return {
      status: 200,
      body: {
        session,
        balances: balancesRes.body.balances || [],
        squads: squadsRes.body.squads || [],
        activeLot: activeLotRes.status === 200 ? activeLotRes.body.lot || null : null,
        players: playersRes.body.players || [],
        stagingPlayers: stagingRes.status === 200 ? stagingRes.body.players || [] : [],
        history: historyRes.body.history || [],
        unsoldQueue: historyRes.body.unsoldQueue || [],
        poolAUnsoldQueue: historyRes.body.poolAUnsoldQueue || [],
        poolBUnsoldQueue: historyRes.body.poolBUnsoldQueue || [],
        poolConfigs: poolConfigsRes.body.configurations || [],
        setupSettings:
          setupSettingsRes.status === 200
            ? setupSettingsRes.body
            : {
                initialPursePerTeam: 100000,
                minSquadSize: 1,
                minPoolAPlayers: null,
                minPoolBPlayers: 0,
                exactPoolAAllocation: false,
              },
      },
    };
  } catch (err: any) {
    recordDbTiming(performance.now() - t0);
    console.error('[BootstrapRoutes] Unexpected error in handleGetBootstrap:', err);
    return {
      status: 500,
      body: { error: err.message || 'Internal server error loading auction bootstrap state.' },
    };
  }
}
