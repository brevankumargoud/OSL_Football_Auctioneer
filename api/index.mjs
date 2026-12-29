// src/utils/errorMessages.ts
function sanitizeUserFacingError(rawError, fallback = "An unexpected operation error occurred. Please try again.") {
  const message = typeof rawError === "string" ? rawError.trim() : rawError instanceof Error ? rawError.message.trim() : typeof rawError?.error === "string" ? String(rawError.error).trim() : typeof rawError?.message === "string" ? String(rawError.message).trim() : "";
  if (!message) {
    return fallback;
  }
  const lower = message.toLowerCase();
  if (lower.includes("uq_players_session_name_ci")) {
    return "A player or captain with this name already exists in this auction session. Please enter a unique name for every player, captain, and retained player.";
  }
  if (lower.includes("uq_staging_players_name_ci")) {
    return "A player with this name already exists in the staged list. Please enter a unique name.";
  }
  if (lower.includes("uq_teams_name") || lower.includes("uq_teams_active_name_ci") || lower.includes("uq_session_teams_session_name_ci")) {
    return "This team name is already used by another team in the current session. Please enter a unique team name.";
  }
  if (lower.includes("uq_teams_short_code") || lower.includes("uq_teams_active_short_code_ci")) {
    return "This team short code is already used by another team in the current session. Please choose a different short code.";
  }
  if (lower.includes("duplicate key value violates unique constraint")) {
    return "This entry duplicates an existing record. Please enter a unique name.";
  }
  if (lower.includes("requires a where clause")) {
    return "This data operation could not be completed safely. Please contact the administrator.";
  }
  if (lower.includes("violates foreign key constraint")) {
    return "This record is linked to active or historical auction data and cannot be removed or altered.";
  }
  if (lower.includes("violates check constraint")) {
    return "One or more entered values are outside the permitted auction rules.";
  }
  if (lower.includes("null value in column")) {
    if (lower.includes("session_teams")) {
      return "The application configuration is out of sync with the database. Please apply the latest database updates and try again.";
    }
    return "A required field is missing. Please fill in all required details and try again.";
  }
  if (lower.includes("invalid input syntax for type uuid")) {
    return "Invalid item reference. Please refresh the page and try again.";
  }
  if (lower.includes("schema cache") || lower.includes("does not exist") || lower.includes("pgrst")) {
    return "The application configuration is out of sync with the database. Please refresh or apply the latest database updates.";
  }
  if (lower.includes("access denied") || lower.includes("permission denied for")) {
    return "You do not have administrator authorization to perform this action.";
  }
  if (lower.includes("jwt expired") || lower.includes("invalid jwt")) {
    return "Your authentication session has expired. Please sign in again.";
  }
  return message.replace(/^database error[^:]*:\s*/i, "");
}

// src/server/routes/sessionRoutes.ts
import { z } from "zod";

// src/server/db.ts
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
function getSupabaseUrl() {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  if (!url || url.includes("your-project")) {
    throw new Error(
      "[ServerDB] Missing required server environment variable: SUPABASE_URL (or VITE_SUPABASE_URL)."
    );
  }
  return url;
}
function getAnonEnvConfig() {
  const url = getSupabaseUrl();
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || process.env.PUBLISHABLE_KEY || "").trim();
  if (!anonKey || anonKey.includes("your-anon-key")) {
    throw new Error(
      "[ServerDB] Missing required server environment variable: SUPABASE_ANON_KEY (or VITE_SUPABASE_ANON_KEY)."
    );
  }
  return { url, anonKey };
}
function getServiceRoleEnvConfig() {
  const url = getSupabaseUrl();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!serviceRoleKey || serviceRoleKey.includes("your-server-only-service-role-key")) {
    throw new Error(
      "[ServerDB] Missing required server environment variable: SUPABASE_SERVICE_ROLE_KEY."
    );
  }
  return { url, serviceRoleKey };
}
function isServiceRoleConfigured() {
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  return Boolean(
    serviceRoleKey && !serviceRoleKey.includes("your-server-only-service-role-key")
  );
}
var cachedAnonSupabase = null;
var cachedServiceRoleSupabase = null;
function getAnonServerSupabase() {
  if (!cachedAnonSupabase) {
    const { url, anonKey } = getAnonEnvConfig();
    cachedAnonSupabase = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    });
  }
  return cachedAnonSupabase;
}
function getServiceRoleSupabase() {
  if (!cachedServiceRoleSupabase) {
    const { url, serviceRoleKey } = getServiceRoleEnvConfig();
    cachedServiceRoleSupabase = createClient(url, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    });
  }
  return cachedServiceRoleSupabase;
}
var anonServerSupabase = new Proxy({}, {
  get(_target, prop, receiver) {
    const client = getAnonServerSupabase();
    const value = Reflect.get(client, prop, receiver);
    return typeof value === "function" ? value.bind(client) : value;
  }
});
var AUTH_CLIENT_TTL_MS = 3e4;
var AUTH_CLIENT_MAX_ENTRIES = 128;
var authClientCache = /* @__PURE__ */ new Map();
function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}
function pruneAuthClientCache(now) {
  if (authClientCache.size < AUTH_CLIENT_MAX_ENTRIES) return;
  for (const [key, entry] of authClientCache) {
    if (entry.expiresAt <= now) {
      authClientCache.delete(key);
    }
  }
  if (authClientCache.size >= AUTH_CLIENT_MAX_ENTRIES) {
    const oldestKey = authClientCache.keys().next().value;
    if (oldestKey) authClientCache.delete(oldestKey);
  }
}
function getAuthenticatedServerSupabase(userAccessToken) {
  if (!userAccessToken) {
    return getAnonServerSupabase();
  }
  const now = Date.now();
  const key = hashToken(userAccessToken);
  const existing = authClientCache.get(key);
  if (existing && existing.expiresAt > now) {
    return existing.client;
  }
  pruneAuthClientCache(now);
  const { url, anonKey } = getAnonEnvConfig();
  const client = createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    },
    global: {
      headers: {
        Authorization: `Bearer ${userAccessToken}`
      }
    }
  });
  authClientCache.set(key, {
    client,
    expiresAt: now + AUTH_CLIENT_TTL_MS
  });
  return client;
}

// src/server/auth.ts
import { createHash as createHash2 } from "node:crypto";

// src/server/timing.ts
import { AsyncLocalStorage } from "node:async_hooks";
var timingStorage = new AsyncLocalStorage();
function runWithRequestTiming(fn) {
  const timings = {
    startTime: performance.now(),
    authMs: 0,
    dbMs: 0
  };
  const promise = timingStorage.run(timings, fn);
  return { promise, timings };
}
function getRequestTimings() {
  return timingStorage.getStore();
}
function recordAuthTiming(durationMs, cacheHit = false) {
  const store = timingStorage.getStore();
  if (store) {
    store.authMs += durationMs;
    if (cacheHit) store.authCacheHit = true;
  }
}
function recordDbTiming(durationMs) {
  const store = timingStorage.getStore();
  if (store) {
    store.dbMs += durationMs;
  }
}
function buildServerTimingHeader(timings) {
  const totalMs = Math.max(0, performance.now() - timings.startTime);
  const parts = [
    `total;dur=${totalMs.toFixed(1)}`,
    `auth;dur=${timings.authMs.toFixed(1)}${timings.authCacheHit ? ';desc="cache-hit"' : ""}`,
    `db;dur=${timings.dbMs.toFixed(1)}`
  ];
  return parts.join(", ");
}

// src/server/auth.ts
var AUTH_CACHE_TTL_MS = 2e4;
var AUTH_CACHE_MAX_ENTRIES = 256;
var authVerificationCache = /* @__PURE__ */ new Map();
function hashAuthToken(token) {
  return createHash2("sha256").update(token).digest("hex");
}
function getJwtExpMs(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const payloadJson = Buffer.from(parts[1], "base64url").toString("utf8");
    const payload = JSON.parse(payloadJson);
    if (typeof payload?.exp === "number" && Number.isFinite(payload.exp)) {
      return payload.exp * 1e3;
    }
    return null;
  } catch {
    return null;
  }
}
function computeAuthCacheExpiry(nowMs, tokenExpMs, ttlMs = AUTH_CACHE_TTL_MS) {
  const ttlCap = nowMs + ttlMs;
  if (tokenExpMs !== null) {
    if (tokenExpMs <= nowMs) return null;
    return Math.min(ttlCap, tokenExpMs);
  }
  return ttlCap;
}
function pruneAuthCache(now) {
  if (authVerificationCache.size < AUTH_CACHE_MAX_ENTRIES) return;
  for (const [k, v] of authVerificationCache) {
    if (v.expiresAt <= now) {
      authVerificationCache.delete(k);
    }
  }
  if (authVerificationCache.size >= AUTH_CACHE_MAX_ENTRIES) {
    const oldest = authVerificationCache.keys().next().value;
    if (oldest) authVerificationCache.delete(oldest);
  }
}
async function verifyUserAuth(authHeader) {
  const t0 = performance.now();
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    recordAuthTiming(performance.now() - t0, false);
    return {
      authenticated: false,
      user: null,
      error: "Missing or malformed Authorization header. Expected Bearer token format."
    };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    recordAuthTiming(performance.now() - t0, false);
    return {
      authenticated: false,
      user: null,
      error: "Empty authentication token provided."
    };
  }
  const now = Date.now();
  const cacheKey = hashAuthToken(token);
  const cached = authVerificationCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    recordAuthTiming(performance.now() - t0, true);
    return cached.result;
  }
  try {
    const {
      data: { user },
      error: userErr
    } = await anonServerSupabase.auth.getUser(token);
    if (userErr || !user) {
      recordAuthTiming(performance.now() - t0, false);
      return {
        authenticated: false,
        user: null,
        error: userErr?.message || "Invalid or expired session token."
      };
    }
    const client = getAuthenticatedServerSupabase(token);
    let isAdmin = false;
    const { data: rpcResult, error: rpcError } = await client.rpc("is_auction_admin");
    if (!rpcError && typeof rpcResult === "boolean") {
      isAdmin = rpcResult;
    } else {
      const { data: adminRows, error: tableErr } = await client.from("app_admin_users").select("role").eq("user_id", user.id).in("role", ["auction_admin", "super_admin"]).limit(1);
      if (!tableErr && Array.isArray(adminRows) && adminRows.length > 0) {
        isAdmin = true;
      }
    }
    if (!isAdmin && user.app_metadata?.role && ["auction_admin", "super_admin"].includes(user.app_metadata.role)) {
      isAdmin = true;
    }
    let isCaptain = false;
    let captainTeamId = null;
    if (!isAdmin) {
      const { data: capProfile, error: capErr } = await client.rpc("get_my_captain_profile");
      if (!capErr && capProfile && capProfile.is_captain === true && capProfile.team_id) {
        isCaptain = true;
        captainTeamId = String(capProfile.team_id);
      } else {
        const { data: capRows, error: capTableErr } = await client.from("app_captain_users").select("team_id").eq("user_id", user.id).limit(1);
        if (!capTableErr && Array.isArray(capRows) && capRows.length > 0) {
          isCaptain = true;
          captainTeamId = String(capRows[0].team_id);
        }
      }
    }
    const result = {
      authenticated: true,
      user: {
        id: user.id,
        email: user.email,
        role: isAdmin ? user.app_metadata?.role || "auction_admin" : isCaptain ? "captain" : user.app_metadata?.role,
        isAdmin,
        isCaptain,
        captainTeamId
      }
    };
    const expiresAt = computeAuthCacheExpiry(now, getJwtExpMs(token));
    if (expiresAt !== null) {
      pruneAuthCache(now);
      authVerificationCache.set(cacheKey, { result, expiresAt });
    }
    recordAuthTiming(performance.now() - t0, false);
    return result;
  } catch (err) {
    recordAuthTiming(performance.now() - t0, false);
    console.error("[ServerAuth] Unexpected error during token verification:", err);
    return {
      authenticated: false,
      user: null,
      error: err.message || "Authentication verification error."
    };
  }
}

// src/utils/purseProtection.ts
function validateSquadCompositionConfig(config2) {
  if (!Number.isInteger(config2.minSquadSize) || config2.minSquadSize <= 0) {
    return {
      valid: false,
      error: "Minimum Squad Size must be a positive integer greater than zero."
    };
  }
  if (config2.minPoolAPlayers !== null && (!Number.isInteger(config2.minPoolAPlayers) || config2.minPoolAPlayers < 0)) {
    return {
      valid: false,
      error: "Minimum Players from Pool A must be a non-negative integer or left empty."
    };
  }
  if (!Number.isInteger(config2.minPoolBPlayers) || config2.minPoolBPlayers < 0) {
    return {
      valid: false,
      error: "Minimum Players from Pool B must be a non-negative integer."
    };
  }
  if (config2.exactPoolAAllocation && config2.minPoolAPlayers === null) {
    return {
      valid: false,
      error: "Exact Pool A Allocation requires a configured Pool A player count."
    };
  }
  if (config2.minPoolAPlayers !== null && config2.minPoolAPlayers + config2.minPoolBPlayers > config2.minSquadSize) {
    return {
      valid: false,
      error: `Sum of Pool A minimum (${config2.minPoolAPlayers}) and Pool B minimum (${config2.minPoolBPlayers}) cannot exceed Minimum Squad Size (${config2.minSquadSize}).`
    };
  }
  return { valid: true, error: null };
}
function calculateReserveBreakdown(params) {
  const {
    config: config2,
    counts,
    poolABasePrice = 0,
    poolBBasePrice = 0,
    activeLotPool = null,
    sessionStage = null
  } = params;
  const remainingPoolASlots = config2.minPoolAPlayers !== null ? Math.max(0, config2.minPoolAPlayers - counts.poolACount) : 0;
  const remainingPoolBSlots = Math.max(0, config2.minPoolBPlayers - counts.poolBCount);
  let reservedPoolASlots = 0;
  let reservedPoolBSlots = 0;
  let poolAReserveReleased = false;
  let poolBReserveReleased = false;
  if (sessionStage === "unsold_final" || sessionStage === "concluded") {
    reservedPoolASlots = 0;
    reservedPoolBSlots = 0;
    poolAReserveReleased = true;
    poolBReserveReleased = true;
  } else if (sessionStage === "pool_b" || sessionStage === "pool_b_unsold") {
    reservedPoolASlots = 0;
    poolAReserveReleased = true;
    reservedPoolBSlots = activeLotPool === "Pool B" ? Math.max(0, remainingPoolBSlots - 1) : remainingPoolBSlots;
  } else {
    reservedPoolASlots = activeLotPool === "Pool A" ? Math.max(0, remainingPoolASlots - 1) : remainingPoolASlots;
    reservedPoolBSlots = activeLotPool === "Pool B" ? Math.max(0, remainingPoolBSlots - 1) : remainingPoolBSlots;
  }
  const safePoolABase = Number.isFinite(poolABasePrice) && poolABasePrice > 0 ? poolABasePrice : 0;
  const safePoolBBase = Number.isFinite(poolBBasePrice) && poolBBasePrice > 0 ? poolBBasePrice : 0;
  const poolAReserve = reservedPoolASlots * safePoolABase;
  const poolBReserve = reservedPoolBSlots * safePoolBBase;
  const totalReserve = poolAReserve + poolBReserve;
  const poolAAllocationComplete = Boolean(
    config2.exactPoolAAllocation && config2.minPoolAPlayers !== null && counts.poolACount >= config2.minPoolAPlayers
  );
  return {
    remainingPoolASlots,
    remainingPoolBSlots,
    reservedPoolASlots,
    reservedPoolBSlots,
    poolAReserve,
    poolBReserve,
    totalReserve,
    poolAReserveReleased,
    poolBReserveReleased,
    poolAAllocationComplete
  };
}
function calculateReservedPurse(config2, counts, poolBBasePrice, poolABasePrice = 0, activeLotPool = null, sessionStage = null) {
  return calculateReserveBreakdown({
    config: config2,
    counts,
    poolABasePrice,
    poolBBasePrice,
    activeLotPool,
    sessionStage
  }).totalReserve;
}
function computeTeamSquadCounts(teamId, squadPlayers) {
  let totalSquadSize = 0;
  let poolACount = 0;
  let poolBCount = 0;
  for (const player of squadPlayers) {
    if (player.teamId !== teamId) continue;
    totalSquadSize += 1;
    if (!player.isCaptain && !player.isRetained) {
      if (player.pool === "Pool A") {
        poolACount += 1;
      } else if (player.pool === "Pool B") {
        poolBCount += 1;
      }
    }
  }
  return { totalSquadSize, poolACount, poolBCount };
}

// src/server/routes/sessionRoutes.ts
var uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var squadCompositionSchema = z.object({
  minSquadSize: z.number({ message: "Minimum Squad Size must be a valid integer." }).int("Minimum Squad Size must be a whole number.").positive("Minimum Squad Size must be greater than zero."),
  minPoolAPlayers: z.number({ message: "Minimum Players from Pool A must be a valid integer." }).int("Minimum Players from Pool A must be a whole number.").nonnegative("Minimum Players from Pool A must be zero or greater.").nullable(),
  minPoolBPlayers: z.number({ message: "Minimum Players from Pool B must be a valid integer." }).int("Minimum Players from Pool B must be a whole number.").nonnegative("Minimum Players from Pool B must be zero or greater."),
  exactPoolAAllocation: z.boolean().optional().default(false)
});
var transitionStageSchema = z.object({
  nextStage: z.enum([
    "pool_a",
    "pool_a_unsold",
    "pool_b",
    "pool_b_unsold",
    "unsold_final",
    "concluded"
  ])
});
var updateInitialPurseSchema = z.object({
  initialPursePerTeam: z.number({ message: "Initial purse per team must be a valid number." }).positive("Initial purse per team must be greater than zero.").optional(),
  poolABasePrice: z.number().nonnegative("Pool A base price must be non-negative.").optional(),
  poolAMinIncrement: z.number().positive("Pool A minimum increment must be positive.").optional(),
  poolBBasePrice: z.number().nonnegative("Pool B base price must be non-negative.").optional(),
  poolBMinIncrement: z.number().positive("Pool B minimum increment must be positive.").optional()
});
async function handleGetActiveSession() {
  try {
    const { data: liveSessions, error: liveErr } = await anonServerSupabase.from("auction_sessions").select("*").in("status", ["live", "paused"]).order("updated_at", { ascending: false }).limit(1);
    if (liveErr) {
      console.error("[SessionRoutes] Error querying live auction sessions:", liveErr);
      return {
        status: 500,
        body: { error: `Failed to query live auction session: ${liveErr.message}` }
      };
    }
    if (liveSessions && liveSessions.length > 0) {
      return {
        status: 200,
        body: { session: liveSessions[0] }
      };
    }
    const { data: upcomingSessions, error: upcomingErr } = await anonServerSupabase.from("auction_sessions").select("*").in("status", ["draft", "setup"]).order("updated_at", { ascending: false }).limit(1);
    if (upcomingErr) {
      console.error("[SessionRoutes] Error querying upcoming auction sessions:", upcomingErr);
      return {
        status: 500,
        body: { error: `Failed to query setup auction session: ${upcomingErr.message}` }
      };
    }
    if (upcomingSessions && upcomingSessions.length > 0) {
      return {
        status: 200,
        body: { session: upcomingSessions[0] }
      };
    }
    const { data: fallbackSessions, error: fallbackErr } = await anonServerSupabase.from("auction_sessions").select("*").order("created_at", { ascending: false }).limit(1);
    if (fallbackErr) {
      console.error("[SessionRoutes] Error querying fallback auction session:", fallbackErr);
      return {
        status: 500,
        body: { error: `Failed to query fallback auction session: ${fallbackErr.message}` }
      };
    }
    if (fallbackSessions && fallbackSessions.length > 0) {
      return {
        status: 200,
        body: { session: fallbackSessions[0] }
      };
    }
    return {
      status: 404,
      body: { error: "No auction sessions found in database." }
    };
  } catch (err) {
    console.error("[SessionRoutes] Unexpected error in handleGetActiveSession:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error while resolving active session." }
    };
  }
}
async function executeSessionLifecycleRpc(sessionId, rpcName, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  if (!uuidRegex.test(sessionId)) {
    return { status: 400, body: { error: "Invalid sessionId (valid UUID required)." } };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data, error } = await client.rpc(rpcName, { p_session_id: sessionId });
    if (error) {
      const msg = error.message || `Failed to execute ${rpcName}.`;
      const status = msg.includes("Access Denied") ? 403 : msg.includes("not found") ? 404 : 400;
      return { status, body: { error: msg } };
    }
    const { data: updatedSession } = await client.from("auction_sessions").select("*").eq("id", sessionId).single();
    return {
      status: 200,
      body: {
        status: "success",
        result: data,
        session: updatedSession || null
      }
    };
  } catch (err) {
    console.error(`[SessionRoutes] Unexpected error in ${rpcName}:`, err);
    return { status: 500, body: { error: err.message || "Internal server error." } };
  }
}
function handleStartSession(sessionId, authHeader) {
  return executeSessionLifecycleRpc(sessionId, "osl_start_session", authHeader);
}
function handlePauseSession(sessionId, authHeader) {
  return executeSessionLifecycleRpc(sessionId, "osl_pause_session", authHeader);
}
function handleResumeSession(sessionId, authHeader) {
  return executeSessionLifecycleRpc(sessionId, "osl_resume_session", authHeader);
}
function handleStopSession(sessionId, authHeader) {
  return executeSessionLifecycleRpc(sessionId, "osl_stop_session", authHeader);
}
async function handleTransitionStage(sessionId, rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  if (!uuidRegex.test(sessionId)) {
    return { status: 400, body: { error: "Invalid sessionId (valid UUID required)." } };
  }
  const parsed = transitionStageSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: "Validation Error", details: parsed.error.format() }
    };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data, error } = await client.rpc("osl_transition_stage", {
      p_session_id: sessionId,
      p_next_stage: parsed.data.nextStage
    });
    if (error) {
      const msg = error.message || "Failed to transition auction stage.";
      const status = msg.includes("Access Denied") ? 403 : msg.includes("not found") ? 404 : 400;
      return { status, body: { error: msg } };
    }
    const { data: updatedSession } = await client.from("auction_sessions").select("*").eq("id", sessionId).single();
    return {
      status: 200,
      body: {
        status: "success",
        result: data,
        session: updatedSession || null
      }
    };
  } catch (err) {
    console.error("[SessionRoutes] Unexpected error in handleTransitionStage:", err);
    return { status: 500, body: { error: err.message || "Internal server error." } };
  }
}
async function handleGetSetupSettings() {
  try {
    const { data, error } = await anonServerSupabase.from("auction_setup_settings").select("*").eq("id", "default").single();
    if (error) {
      return {
        status: 500,
        body: { error: `Failed to fetch setup settings: ${error.message}` }
      };
    }
    return {
      status: 200,
      body: {
        initialPursePerTeam: Number(data?.initial_purse_per_team ?? 1e5),
        minSquadSize: Number(data?.min_squad_size ?? 1),
        minPoolAPlayers: data?.min_pool_a_players === null || data?.min_pool_a_players === void 0 ? null : Number(data.min_pool_a_players),
        minPoolBPlayers: Number(data?.min_pool_b_players ?? 0),
        exactPoolAAllocation: Boolean(data?.exact_pool_a_allocation),
        poolABasePrice: data?.pool_a_base_price === null || data?.pool_a_base_price === void 0 ? void 0 : Number(data.pool_a_base_price),
        poolAMinIncrement: data?.pool_a_min_increment === null || data?.pool_a_min_increment === void 0 ? void 0 : Number(data.pool_a_min_increment),
        poolBBasePrice: data?.pool_b_base_price === null || data?.pool_b_base_price === void 0 ? void 0 : Number(data.pool_b_base_price),
        poolBMinIncrement: data?.pool_b_min_increment === null || data?.pool_b_min_increment === void 0 ? void 0 : Number(data.pool_b_min_increment),
        updatedAt: data?.updated_at || null
      }
    };
  } catch (err) {
    console.error("[SessionRoutes] Unexpected error in handleGetSetupSettings:", err);
    return { status: 500, body: { error: err.message || "Internal server error." } };
  }
}
async function handleUpdateSetupSettings(rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  const parsed = updateInitialPurseSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: "Validation Error", details: parsed.error.format() }
    };
  }
  const {
    initialPursePerTeam,
    poolABasePrice,
    poolAMinIncrement,
    poolBBasePrice,
    poolBMinIncrement
  } = parsed.data;
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const patchPayload = {
      id: "default",
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    };
    if (initialPursePerTeam !== void 0) {
      patchPayload.initial_purse_per_team = initialPursePerTeam;
    }
    if (poolABasePrice !== void 0) {
      patchPayload.pool_a_base_price = poolABasePrice;
    }
    if (poolAMinIncrement !== void 0) {
      patchPayload.pool_a_min_increment = poolAMinIncrement;
    }
    if (poolBBasePrice !== void 0) {
      patchPayload.pool_b_base_price = poolBBasePrice;
    }
    if (poolBMinIncrement !== void 0) {
      patchPayload.pool_b_min_increment = poolBMinIncrement;
    }
    const { data: upserted, error: upsertErr } = await client.from("auction_setup_settings").upsert(patchPayload, { onConflict: "id" }).select().single();
    if (upsertErr) {
      return {
        status: 400,
        body: { error: upsertErr.message || "Failed to save setup settings." }
      };
    }
    return {
      status: 200,
      body: {
        status: "success",
        initialPursePerTeam: Number(upserted.initial_purse_per_team),
        poolABasePrice: upserted.pool_a_base_price === null || upserted.pool_a_base_price === void 0 ? void 0 : Number(upserted.pool_a_base_price),
        poolAMinIncrement: upserted.pool_a_min_increment === null || upserted.pool_a_min_increment === void 0 ? void 0 : Number(upserted.pool_a_min_increment),
        poolBBasePrice: upserted.pool_b_base_price === null || upserted.pool_b_base_price === void 0 ? void 0 : Number(upserted.pool_b_base_price),
        poolBMinIncrement: upserted.pool_b_min_increment === null || upserted.pool_b_min_increment === void 0 ? void 0 : Number(upserted.pool_b_min_increment)
      }
    };
  } catch (err) {
    console.error("[SessionRoutes] Unexpected error in handleUpdateSetupSettings:", err);
    return { status: 500, body: { error: err.message || "Internal server error." } };
  }
}
async function handleCreateAndStartNewSession(rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  const title = typeof rawBody?.title === "string" ? rawBody.title.trim() : null;
  const seasonLabel = typeof rawBody?.seasonLabel === "string" ? rawBody.seasonLabel.trim() : null;
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data, error } = await client.rpc("osl_create_and_start_session", {
      p_title: title || null,
      p_season_label: seasonLabel || null
    });
    if (error) {
      const msg = error.message || "Failed to create and start new auction session.";
      const status = msg.includes("Access Denied") ? 403 : 400;
      return { status, body: { error: msg } };
    }
    const newSessionId = data?.session_id;
    let newSession = null;
    if (newSessionId) {
      const { data: sessRow } = await client.from("auction_sessions").select("*").eq("id", newSessionId).single();
      newSession = sessRow || null;
    }
    return {
      status: 201,
      body: {
        status: "success",
        result: data,
        session: newSession
      }
    };
  } catch (err) {
    console.error("[SessionRoutes] Unexpected error in handleCreateAndStartNewSession:", err);
    return { status: 500, body: { error: err.message || "Internal server error." } };
  }
}
async function handleResetEntireAuctionData(authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data, error } = await client.rpc("osl_reset_entire_auction_data");
    if (error) {
      const msg = error.message || "Failed to reset auction data.";
      const status = msg.includes("Access Denied") ? 403 : 400;
      return { status, body: { error: msg } };
    }
    const freshSessionId = data?.fresh_session_id || null;
    const dbPhotoPaths = Array.isArray(data?.deleted_photo_paths) ? data.deleted_photo_paths.filter((p) => typeof p === "string" && p.trim().length > 0) : [];
    const storageClient = (isServiceRoleConfigured() ? getServiceRoleSupabase() : client).storage.from("player-photos");
    const allPaths = new Set(dbPhotoPaths);
    const storageErrors = [];
    const collectFolderFiles = async (prefix) => {
      const { data: entries, error: listErr } = await storageClient.list(prefix, { limit: 1e3 });
      if (listErr) {
        storageErrors.push(`list(${prefix}): ${listErr.message}`);
        return;
      }
      if (!Array.isArray(entries)) return;
      for (const entry of entries) {
        if (!entry.name) continue;
        const fullPath = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.id === null) {
          await collectFolderFiles(fullPath);
        } else {
          allPaths.add(fullPath);
        }
      }
    };
    await collectFolderFiles("players");
    const pathsToDelete = Array.from(allPaths);
    const failedPaths = [];
    for (let i = 0; i < pathsToDelete.length; i += 100) {
      const batch = pathsToDelete.slice(i, i + 100);
      const { error: removeErr } = await storageClient.remove(batch);
      if (removeErr) {
        const { error: adminRemoveErr } = await client.storage.from("player-photos").remove(batch);
        if (adminRemoveErr) {
          storageErrors.push(adminRemoveErr.message);
          failedPaths.push(...batch);
        }
      }
    }
    if (failedPaths.length > 0 || storageErrors.length > 0) {
      return {
        status: 500,
        body: {
          error: `Database reset completed, but Storage photo cleanup was incomplete: ${storageErrors.join("; ")}`,
          storageCleanupComplete: false,
          freshSessionId,
          failedPhotoPaths: failedPaths
        }
      };
    }
    return {
      status: 200,
      body: {
        status: "success",
        freshSessionId,
        teamsResetCount: Number(data?.teams_reset_count ?? 0),
        deletedPhotoCount: pathsToDelete.length,
        storageCleanupComplete: true
      }
    };
  } catch (err) {
    console.error("[SessionRoutes] Unexpected error in handleResetEntireAuctionData:", err);
    return { status: 500, body: { error: err.message || "Internal server error resetting auction data." } };
  }
}
async function handleUpdateSquadComposition(sessionId, rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  if (!uuidRegex.test(sessionId)) {
    return { status: 400, body: { error: "Invalid sessionId (valid UUID required)." } };
  }
  const parsed = squadCompositionSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || "Validation Error";
    return {
      status: 400,
      body: { error: firstIssue, details: parsed.error.format() }
    };
  }
  const ruleCheck = validateSquadCompositionConfig(parsed.data);
  if (!ruleCheck.valid) {
    return {
      status: 400,
      body: { error: ruleCheck.error || "Invalid squad composition configuration." }
    };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data, error } = await client.rpc("osl_update_squad_composition", {
      p_session_id: sessionId,
      p_min_squad_size: parsed.data.minSquadSize,
      p_min_pool_a_players: parsed.data.minPoolAPlayers,
      p_min_pool_b_players: parsed.data.minPoolBPlayers,
      p_exact_pool_a_allocation: Boolean(parsed.data.exactPoolAAllocation)
    });
    if (error) {
      const msg = error.message || "Failed to update squad composition settings.";
      const status = msg.includes("Access Denied") ? 403 : msg.includes("not found") ? 404 : 400;
      return { status, body: { error: msg } };
    }
    const { data: updatedSession } = await client.from("auction_sessions").select("*").eq("id", sessionId).single();
    return {
      status: 200,
      body: {
        status: "success",
        result: data,
        session: updatedSession || null
      }
    };
  } catch (err) {
    console.error("[SessionRoutes] Unexpected error in handleUpdateSquadComposition:", err);
    return { status: 500, body: { error: err.message || "Internal server error." } };
  }
}
async function handleUpdateSetupSquadComposition(rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  const parsed = squadCompositionSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || "Validation Error";
    return {
      status: 400,
      body: { error: firstIssue, details: parsed.error.format() }
    };
  }
  const ruleCheck = validateSquadCompositionConfig(parsed.data);
  if (!ruleCheck.valid) {
    return {
      status: 400,
      body: { error: ruleCheck.error || "Invalid squad composition configuration." }
    };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data, error } = await client.rpc("osl_save_setup_squad_composition", {
      p_min_squad_size: parsed.data.minSquadSize,
      p_min_pool_a_players: parsed.data.minPoolAPlayers,
      p_min_pool_b_players: parsed.data.minPoolBPlayers,
      p_exact_pool_a_allocation: Boolean(parsed.data.exactPoolAAllocation)
    });
    if (error) {
      const msg = error.message || "Failed to save setup squad composition settings.";
      const status = msg.includes("Access Denied") ? 403 : 400;
      return { status, body: { error: msg } };
    }
    return {
      status: 200,
      body: {
        status: "success",
        result: data,
        squadComposition: {
          minSquadSize: Number(data?.min_squad_size ?? parsed.data.minSquadSize),
          minPoolAPlayers: data?.min_pool_a_players === null || data?.min_pool_a_players === void 0 ? null : Number(data.min_pool_a_players),
          minPoolBPlayers: Number(data?.min_pool_b_players ?? parsed.data.minPoolBPlayers),
          exactPoolAAllocation: Boolean(data?.exact_pool_a_allocation ?? parsed.data.exactPoolAAllocation)
        }
      }
    };
  } catch (err) {
    console.error("[SessionRoutes] Unexpected error in handleUpdateSetupSquadComposition:", err);
    return { status: 500, body: { error: err.message || "Internal server error." } };
  }
}

// src/server/routes/teamRoutes.ts
import { z as z2 } from "zod";
var uuidRegex2 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var createTeamSchema = z2.object({
  name: z2.string({ message: "Team name is required." }).trim().min(1, "Team name cannot be empty."),
  captainName: z2.string({ message: "Captain name is required." }).trim().min(1, "Captain name cannot be empty."),
  captainRole: z2.enum(["Forward", "Midfielder", "Defender", "Goalkeeper"], {
    message: "Captain role must be Forward, Midfielder, Defender, or Goalkeeper."
  }),
  shortCode: z2.string().trim().max(6, "Short code must be at most 6 characters.").optional().nullable(),
  logoPath: z2.string().trim().optional().nullable()
});
var updateTeamSchema = z2.object({
  name: z2.string().trim().min(1, "Team name cannot be empty."),
  captainName: z2.string().trim().min(1, "Captain name cannot be empty."),
  captainRole: z2.enum(["Forward", "Midfielder", "Defender", "Goalkeeper"], {
    message: "Captain role must be Forward, Midfielder, Defender, or Goalkeeper."
  })
});
var addRetainedPlayerSchema = z2.object({
  sessionId: z2.string().regex(uuidRegex2, "Valid sessionId UUID is required."),
  name: z2.string().trim().min(1, "Retained player name is required."),
  role: z2.enum(["Forward", "Midfielder", "Defender", "Goalkeeper"], {
    message: "Role must be Forward, Midfielder, Defender, or Goalkeeper."
  }),
  photoPath: z2.string().trim().optional().nullable(),
  playerId: z2.string().regex(uuidRegex2, "playerId must be a valid UUID.").optional().nullable()
});
async function handleGetTeamPurseBalances(sessionId) {
  if (!sessionId || !uuidRegex2.test(sessionId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required query parameter: sessionId (valid UUID required)." }
    };
  }
  try {
    const { data: balances, error } = await anonServerSupabase.from("team_purse_balances").select("*").eq("session_id", sessionId).order("team_name", { ascending: true });
    if (error) {
      console.error("[TeamRoutes] Error querying team_purse_balances:", error);
      return {
        status: 500,
        body: { error: `Database error querying purse balances: ${error.message}` }
      };
    }
    return {
      status: 200,
      body: { balances: balances || [] }
    };
  } catch (err) {
    console.error("[TeamRoutes] Unexpected error in handleGetTeamPurseBalances:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error querying team purse balances." }
    };
  }
}
async function handleGetSquadMembers(sessionId, teamId) {
  if (!sessionId || !uuidRegex2.test(sessionId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required query parameter: sessionId (valid UUID required)." }
    };
  }
  if (teamId && !uuidRegex2.test(teamId)) {
    return {
      status: 400,
      body: { error: "Invalid query parameter: teamId must be a valid UUID." }
    };
  }
  try {
    let query = anonServerSupabase.from("team_squad_members").select(`
        id,
        session_id,
        team_id,
        player_id,
        acquisition_type,
        cost,
        assigned_at,
        player:players (
          id,
          name,
          role,
          role_detail,
          pool,
          dept,
          photo_url,
          photo_path,
          is_captain,
          is_retained,
          notes
        ),
        lot:auction_lots (
          id,
          lot_number,
          pool_at_draw,
          outcome,
          base_price,
          current_bid,
          final_price,
          winning_team_id,
          settled_at,
          bids (
            id,
            team_id,
            bid_sequence,
            bid_amount,
            placed_at,
            team:teams (
              name
            )
          )
        ),
        team:teams (
          id,
          name,
          short_code,
          logo_path
        )
      `).eq("session_id", sessionId).order("assigned_at", { ascending: true });
    if (teamId) {
      query = query.eq("team_id", teamId);
    }
    const { data: squads, error } = await query;
    if (error) {
      console.error("[TeamRoutes] Error querying team_squad_members:", error);
      return {
        status: 500,
        body: { error: `Database error querying squad members: ${error.message}` }
      };
    }
    const snapshotMap = /* @__PURE__ */ new Map();
    try {
      const { data: snapshots } = await anonServerSupabase.from("session_teams").select("team_id, team_name, short_code, logo_path").eq("session_id", sessionId);
      if (Array.isArray(snapshots)) {
        for (const s of snapshots) {
          if (s?.team_id && s?.team_name) {
            snapshotMap.set(s.team_id, {
              name: s.team_name,
              short_code: s.short_code,
              logo_path: s.logo_path ?? null
            });
          }
        }
      }
    } catch {
    }
    const hydratedSquads = (squads || []).map((sm) => {
      const snap = snapshotMap.get(sm.team_id);
      const nextLot = sm.lot && Array.isArray(sm.lot.bids) ? {
        ...sm.lot,
        bids: sm.lot.bids.map((b) => {
          const bidSnap = b?.team_id ? snapshotMap.get(b.team_id) : void 0;
          if (!bidSnap?.name) return b;
          return {
            ...b,
            team: { ...b.team || {}, name: bidSnap.name }
          };
        })
      } : sm.lot;
      if (!snap) {
        return { ...sm, lot: nextLot };
      }
      return {
        ...sm,
        lot: nextLot,
        team: {
          ...sm.team || {},
          id: sm.team_id,
          name: snap.name || sm.team?.name,
          short_code: snap.short_code || sm.team?.short_code,
          logo_path: snap.logo_path !== void 0 ? snap.logo_path : sm.team?.logo_path
        }
      };
    });
    return {
      status: 200,
      body: { squads: hydratedSquads }
    };
  } catch (err) {
    console.error("[TeamRoutes] Unexpected error in handleGetSquadMembers:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error querying squad members." }
    };
  }
}
async function handleGetTeams(includeInactive = false) {
  try {
    let query = anonServerSupabase.from("teams").select("*").order("name", { ascending: true });
    if (!includeInactive) {
      query = query.eq("is_active", true);
    }
    const { data: teams, error } = await query;
    if (error) {
      return {
        status: 500,
        body: { error: `Database error querying teams: ${error.message}` }
      };
    }
    return {
      status: 200,
      body: { teams: teams || [] }
    };
  } catch (err) {
    return {
      status: 500,
      body: { error: err.message || "Internal server error querying teams." }
    };
  }
}
async function handleCreateTeam(rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to add teams." }
    };
  }
  const parsed = createTeamSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || "Validation Error";
    return {
      status: 400,
      body: { error: firstIssue, details: parsed.error.format() }
    };
  }
  const { name, captainName, captainRole, shortCode, logoPath } = parsed.data;
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data, error } = await client.rpc("osl_create_team", {
      p_name: name,
      p_captain_name: captainName,
      p_captain_role: captainRole,
      p_short_code: shortCode || null,
      p_logo_path: logoPath || null
    });
    if (error) {
      const msg = error.message || "Failed to create team.";
      const status = msg.includes("Access Denied") ? 403 : msg.includes("Duplicate") || msg.includes("Conflict") ? 409 : msg.includes("Validation Error") ? 400 : 500;
      return { status, body: { error: msg } };
    }
    return {
      status: 201,
      body: {
        status: "success",
        team: data
      }
    };
  } catch (err) {
    console.error("[TeamRoutes] Unexpected error in handleCreateTeam:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error creating team." }
    };
  }
}
async function handleRemoveTeam(teamId, sessionId, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to remove teams." }
    };
  }
  if (!uuidRegex2.test(teamId)) {
    return { status: 400, body: { error: "Invalid teamId (valid UUID required)." } };
  }
  if (sessionId && !uuidRegex2.test(sessionId)) {
    return { status: 400, body: { error: "Invalid sessionId (valid UUID required)." } };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data, error } = await client.rpc("osl_remove_team", {
      p_team_id: teamId,
      p_session_id: sessionId || null
    });
    if (error) {
      const msg = error.message || "Failed to remove team.";
      const status = msg.includes("Access Denied") ? 403 : msg.includes("not found") ? 404 : msg.includes("Removal blocked") ? 409 : msg.includes("Validation Error") ? 400 : 500;
      return { status, body: { error: msg } };
    }
    const deletableLogoPath = data?.deleted_logo_path;
    if (deletableLogoPath && typeof deletableLogoPath === "string") {
      await client.storage.from("player-photos").remove([deletableLogoPath]).catch(() => {
      });
    }
    return {
      status: 200,
      body: {
        status: "success",
        result: data
      }
    };
  } catch (err) {
    console.error("[TeamRoutes] Unexpected error in handleRemoveTeam:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error removing team." }
    };
  }
}
async function handleRestoreTeam(teamId, sessionId, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to restore teams." }
    };
  }
  if (!uuidRegex2.test(teamId)) {
    return { status: 400, body: { error: "Invalid teamId (valid UUID required)." } };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data, error } = await client.rpc("osl_restore_team", {
      p_team_id: teamId,
      p_session_id: sessionId && uuidRegex2.test(sessionId) ? sessionId : null
    });
    if (error) {
      const msg = error.message || "Failed to restore team.";
      const status = msg.includes("Access Denied") ? 403 : msg.includes("not found") ? 404 : msg.includes("Conflict") ? 409 : 400;
      return { status, body: { error: msg } };
    }
    return {
      status: 200,
      body: {
        status: "success",
        result: data
      }
    };
  } catch (err) {
    console.error("[TeamRoutes] Unexpected error in handleRestoreTeam:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error restoring team." }
    };
  }
}
async function handleUpdateTeam(teamId, rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return {
      status: 401,
      body: { error: "Unauthorized: Authentication required." }
    };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to modify franchise information." }
    };
  }
  const parseResult = updateTeamSchema.safeParse(rawBody);
  if (!parseResult.success) {
    return {
      status: 400,
      body: {
        error: "Validation Error",
        details: parseResult.error.format()
      }
    };
  }
  const { name, captainName, captainRole } = parseResult.data;
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const normalizedCaptain = captainName.trim().toLowerCase();
    const [otherTeamsRes, stagedRes] = await Promise.all([
      client.from("teams").select("id, name, captain_name").eq("is_active", true),
      client.from("staging_players").select("id, name")
    ]);
    if (!otherTeamsRes.error && Array.isArray(otherTeamsRes.data)) {
      const dupCap = otherTeamsRes.data.find(
        (t) => t.id !== teamId && typeof t.captain_name === "string" && t.captain_name.trim().toLowerCase() === normalizedCaptain
      );
      if (dupCap) {
        return {
          status: 409,
          body: {
            error: `Captain "${captainName.trim()}" is already leading ${dupCap.name}. Please enter a unique captain name.`
          }
        };
      }
    }
    if (!stagedRes.error && Array.isArray(stagedRes.data)) {
      const dupStaged = stagedRes.data.find(
        (p) => typeof p.name === "string" && p.name.trim().toLowerCase() === normalizedCaptain
      );
      if (dupStaged) {
        return {
          status: 409,
          body: {
            error: `"${captainName.trim()}" is already listed in the staged player roster. Remove or rename the staged player, or enter a unique captain name.`
          }
        };
      }
    }
    const { data: rpcData, error: rpcError } = await client.rpc("osl_update_team", {
      p_team_id: teamId,
      p_name: name,
      p_captain_name: captainName,
      p_captain_role: captainRole
    });
    if (rpcError) {
      const msg = rpcError.message || "Failed to update team via osl_update_team.";
      const status = msg.includes("Access Denied") ? 403 : msg.includes("not found") ? 404 : msg.includes("Duplicate Team Name") || msg.includes("Conflict") ? 409 : msg.includes("Validation Error") ? 400 : 500;
      return {
        status,
        body: { error: msg }
      };
    }
    return {
      status: 200,
      body: {
        status: "success",
        team: rpcData
      }
    };
  } catch (err) {
    console.error("[TeamRoutes] Unexpected error in handleUpdateTeam:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error updating team." }
    };
  }
}
async function handleAddRetainedPlayer(teamId, rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to add retained players." }
    };
  }
  if (!uuidRegex2.test(teamId)) {
    return { status: 400, body: { error: "Invalid teamId (valid UUID required)." } };
  }
  const parsed = addRetainedPlayerSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: "Validation Error", details: parsed.error.format() }
    };
  }
  const { sessionId, name, role, photoPath, playerId } = parsed.data;
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data, error } = await client.rpc("osl_add_retained_player", {
      p_session_id: sessionId,
      p_team_id: teamId,
      p_name: name,
      p_role: role,
      p_photo_path: photoPath ?? null,
      p_player_id: playerId ?? null
    });
    if (error) {
      const msg = error.message || "Failed to add retained player.";
      const status = msg.includes("Access Denied") ? 403 : msg.includes("not found") ? 404 : msg.includes("Duplicate") || msg.includes("Conflict") ? 409 : msg.includes("Validation Error") ? 400 : 500;
      return { status, body: { error: msg } };
    }
    return {
      status: 201,
      body: {
        status: "success",
        retainedPlayer: data
      }
    };
  } catch (err) {
    console.error("[TeamRoutes] Unexpected error in handleAddRetainedPlayer:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error adding retained player." }
    };
  }
}
async function handleRemoveRetainedPlayer(teamId, playerId, sessionId, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to remove retained players." }
    };
  }
  if (!uuidRegex2.test(teamId) || !uuidRegex2.test(playerId)) {
    return { status: 400, body: { error: "Invalid teamId or playerId (valid UUID required)." } };
  }
  if (!sessionId || !uuidRegex2.test(sessionId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required query parameter: sessionId (valid UUID required)." }
    };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data, error } = await client.rpc("osl_remove_retained_player", {
      p_session_id: sessionId,
      p_team_id: teamId,
      p_player_id: playerId
    });
    if (error) {
      const msg = error.message || "Failed to remove retained player.";
      const status = msg.includes("Access Denied") ? 403 : msg.includes("not found") ? 404 : msg.includes("Protected Asset") ? 409 : 400;
      return { status, body: { error: msg } };
    }
    return {
      status: 200,
      body: {
        status: "success",
        result: data
      }
    };
  } catch (err) {
    console.error("[TeamRoutes] Unexpected error in handleRemoveRetainedPlayer:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error removing retained player." }
    };
  }
}
var ALLOWED_CAPTAIN_PHOTO_TYPES = /* @__PURE__ */ new Set(["image/jpeg", "image/png", "image/webp"]);
var MAX_CAPTAIN_PHOTO_BYTES = 5 * 1024 * 1024;
function validateCaptainPhotoBuffer(buffer, contentType) {
  if (!ALLOWED_CAPTAIN_PHOTO_TYPES.has(contentType)) {
    return {
      valid: false,
      error: "Unsupported image format. Only JPEG, PNG, and WebP images are allowed."
    };
  }
  if (!buffer || buffer.length === 0) {
    return { valid: false, error: "Uploaded image file is empty." };
  }
  if (buffer.length > MAX_CAPTAIN_PHOTO_BYTES) {
    return { valid: false, error: "Image file size exceeds the 5 MB maximum limit." };
  }
  const isJpeg = buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
  const isPng = buffer.length >= 8 && buffer[0] === 137 && buffer[1] === 80 && buffer[2] === 78 && buffer[3] === 71;
  const isWebp = buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
  if (contentType === "image/jpeg" && isJpeg) return { valid: true, ext: "jpg" };
  if (contentType === "image/png" && isPng) return { valid: true, ext: "png" };
  if (contentType === "image/webp" && isWebp) return { valid: true, ext: "webp" };
  return {
    valid: false,
    error: "File contents do not match the declared image format."
  };
}
async function handleUploadCaptainPhoto(teamId, rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to manage captain photographs." }
    };
  }
  if (!uuidRegex2.test(teamId)) {
    return { status: 400, body: { error: "Invalid teamId (valid UUID required)." } };
  }
  const contentType = typeof rawBody?.contentType === "string" ? rawBody.contentType.trim() : "";
  const base64Data = typeof rawBody?.base64Data === "string" ? rawBody.base64Data.trim() : "";
  if (!base64Data) {
    return { status: 400, body: { error: "Image payload is required." } };
  }
  const cleanedBase64 = base64Data.replace(/^data:[^;]+;base64,/, "");
  const buffer = Buffer.from(cleanedBase64, "base64");
  const validation = validateCaptainPhotoBuffer(buffer, contentType);
  if (!validation.valid || !validation.ext) {
    return { status: 400, body: { error: validation.error || "Invalid image file." } };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const objectPath = `captains/${teamId}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${validation.ext}`;
    const { error: uploadErr } = await client.storage.from("player-photos").upload(objectPath, buffer, {
      cacheControl: "3600",
      upsert: false,
      contentType
    });
    if (uploadErr) {
      return {
        status: 400,
        body: { error: uploadErr.message || "Failed to upload captain photograph to storage." }
      };
    }
    const { data: rpcData, error: rpcErr } = await client.rpc("osl_update_team_captain_photo", {
      p_team_id: teamId,
      p_captain_photo_path: objectPath
    });
    if (rpcErr) {
      await client.storage.from("player-photos").remove([objectPath]).catch(() => {
      });
      return {
        status: 400,
        body: { error: rpcErr.message || "Failed to save captain photograph reference." }
      };
    }
    const oldPath = rpcData?.old_photo_path;
    if (oldPath && typeof oldPath === "string" && oldPath !== objectPath) {
      await client.storage.from("player-photos").remove([oldPath]).catch(() => {
      });
    }
    const { data: publicUrlData } = client.storage.from("player-photos").getPublicUrl(objectPath);
    return {
      status: 200,
      body: {
        status: "success",
        captainPhotoPath: objectPath,
        captainPhotoUrl: publicUrlData?.publicUrl || null
      }
    };
  } catch (err) {
    return {
      status: 500,
      body: { error: err.message || "Internal server error uploading captain photograph." }
    };
  }
}
var validateTeamLogoBuffer = validateCaptainPhotoBuffer;
async function handleUploadTeamLogo(teamId, rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to manage team logos." }
    };
  }
  if (!uuidRegex2.test(teamId)) {
    return { status: 400, body: { error: "Invalid teamId (valid UUID required)." } };
  }
  const contentType = typeof rawBody?.contentType === "string" ? rawBody.contentType.trim() : "";
  const base64Data = typeof rawBody?.base64Data === "string" ? rawBody.base64Data.trim() : "";
  if (!base64Data) {
    return { status: 400, body: { error: "Image payload is required." } };
  }
  const cleanedBase64 = base64Data.replace(/^data:[^;]+;base64,/, "");
  const buffer = Buffer.from(cleanedBase64, "base64");
  const validation = validateTeamLogoBuffer(buffer, contentType);
  if (!validation.valid || !validation.ext) {
    return { status: 400, body: { error: validation.error || "Invalid team logo file." } };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const objectPath = `logos/${teamId}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${validation.ext}`;
    const { error: uploadErr } = await client.storage.from("player-photos").upload(objectPath, buffer, {
      cacheControl: "3600",
      upsert: false,
      contentType
    });
    if (uploadErr) {
      return {
        status: 400,
        body: { error: uploadErr.message || "Failed to upload team logo to storage." }
      };
    }
    const { data: rpcData, error: rpcErr } = await client.rpc("osl_update_team_logo", {
      p_team_id: teamId,
      p_logo_path: objectPath
    });
    if (rpcErr) {
      await client.storage.from("player-photos").remove([objectPath]).catch(() => {
      });
      return {
        status: 400,
        body: { error: rpcErr.message || "Failed to save team logo reference." }
      };
    }
    const oldPath = rpcData?.old_logo_path;
    const canDeleteOld = Boolean(rpcData?.can_delete_old);
    if (canDeleteOld && oldPath && typeof oldPath === "string" && oldPath !== objectPath) {
      await client.storage.from("player-photos").remove([oldPath]).catch(() => {
      });
    }
    const { data: publicUrlData } = client.storage.from("player-photos").getPublicUrl(objectPath);
    return {
      status: 200,
      body: {
        status: "success",
        logoPath: objectPath,
        logoUrl: publicUrlData?.publicUrl || null
      }
    };
  } catch (err) {
    return {
      status: 500,
      body: { error: err.message || "Internal server error uploading team logo." }
    };
  }
}
async function handleRemoveTeamLogo(teamId, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to manage team logos." }
    };
  }
  if (!uuidRegex2.test(teamId)) {
    return { status: 400, body: { error: "Invalid teamId (valid UUID required)." } };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data: rpcData, error: rpcErr } = await client.rpc("osl_update_team_logo", {
      p_team_id: teamId,
      p_logo_path: null
    });
    if (rpcErr) {
      return {
        status: 400,
        body: { error: rpcErr.message || "Failed to remove team logo reference." }
      };
    }
    const oldPath = rpcData?.old_logo_path;
    const canDeleteOld = Boolean(rpcData?.can_delete_old);
    if (canDeleteOld && oldPath && typeof oldPath === "string") {
      await client.storage.from("player-photos").remove([oldPath]).catch(() => {
      });
    }
    return {
      status: 200,
      body: {
        status: "success",
        teamId,
        logoPath: null
      }
    };
  } catch (err) {
    return {
      status: 500,
      body: { error: err.message || "Internal server error removing team logo." }
    };
  }
}

// src/server/routes/captainRoutes.ts
import { z as z3 } from "zod";
var uuidRegex3 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isDuplicateEmailError(err) {
  if (!err) return false;
  const code = String(err.code || "").toLowerCase();
  const msg = String(err.message || "").toLowerCase();
  return code === "email_exists" || err.status === 422 || msg.includes("already been registered") || msg.includes("already exists") || msg.includes("duplicate key");
}
async function findAuthUserIdByEmail(normalizedEmail) {
  const adminClient = getServiceRoleSupabase();
  const { data: capRow } = await adminClient.from("app_captain_users").select("user_id").ilike("email", normalizedEmail).maybeSingle();
  if (capRow?.user_id) {
    return capRow.user_id;
  }
  const perPage = 200;
  for (let page = 1; page <= 25; page++) {
    const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage });
    if (error || !data?.users?.length) {
      return null;
    }
    const matched = data.users.find(
      (u) => (u.email || "").trim().toLowerCase() === normalizedEmail
    );
    if (matched?.id) {
      return matched.id;
    }
    if (data.users.length < perPage) {
      return null;
    }
  }
  return null;
}
async function checkAdminUserConflict(userId) {
  const adminClient = getServiceRoleSupabase();
  const { data: adminConflict } = await adminClient.from("app_admin_users").select("user_id").eq("user_id", userId).maybeSingle();
  return Boolean(adminConflict);
}
async function findActiveTeamConflict(userId, normalizedEmail, targetTeamId) {
  const adminClient = getServiceRoleSupabase();
  const [{ data: byUser }, { data: byEmail }] = await Promise.all([
    adminClient.from("app_captain_users").select("team_id, teams!inner(id, name, is_active)").eq("user_id", userId).neq("team_id", targetTeamId).maybeSingle(),
    adminClient.from("app_captain_users").select("team_id, teams!inner(id, name, is_active)").ilike("email", normalizedEmail).neq("team_id", targetTeamId).maybeSingle()
  ]);
  for (const row of [byUser, byEmail]) {
    const teamRel = Array.isArray(row?.teams) ? row.teams[0] : row?.teams;
    if (teamRel?.is_active === true) {
      return teamRel.name || "another active team";
    }
  }
  return null;
}
var provisionCaptainSchema = z3.object({
  teamId: z3.string().regex(uuidRegex3, "Valid teamId UUID is required."),
  email: z3.string().trim().email("A valid email address is required."),
  password: z3.string().min(8, "Captain password must be at least 8 characters long.").max(128, "Password exceeds maximum length.")
});
async function handleGetCaptains(authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const [teamsRes, capRes] = await Promise.all([
      client.from("teams").select("id, name, short_code, captain_name, captain_photo_path").order("name"),
      client.from("app_captain_users").select("user_id, team_id, email, captain_name, granted_at")
    ]);
    if (teamsRes.error) {
      return { status: 500, body: { error: teamsRes.error.message } };
    }
    const capByTeam = /* @__PURE__ */ new Map();
    for (const row of capRes.data || []) {
      capByTeam.set(row.team_id, row);
    }
    const captains = (teamsRes.data || []).map((t) => {
      const cap = capByTeam.get(t.id);
      return {
        teamId: t.id,
        teamName: t.name,
        shortCode: t.short_code,
        captainName: t.captain_name,
        captainPhotoPath: t.captain_photo_path || null,
        provisioned: Boolean(cap),
        userId: cap?.user_id || null,
        email: cap?.email || null,
        grantedAt: cap?.granted_at || null
      };
    });
    return {
      status: 200,
      body: {
        captains,
        provisioningEnabled: isServiceRoleConfigured()
      }
    };
  } catch (err) {
    return { status: 500, body: { error: err.message || "Failed to load captain accounts." } };
  }
}
async function handleProvisionCaptain(rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  const parsed = provisionCaptainSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: parsed.error.issues[0]?.message || "Validation Error" }
    };
  }
  if (!isServiceRoleConfigured()) {
    return {
      status: 503,
      body: {
        error: "Server-side captain provisioning requires SUPABASE_SERVICE_ROLE_KEY to be configured in the server environment."
      }
    };
  }
  const adminClient = getServiceRoleSupabase();
  const { teamId, email, password } = parsed.data;
  const normalizedEmail = email.toLowerCase();
  try {
    const { data: team, error: teamErr } = await adminClient.from("teams").select("id, name, captain_name").eq("id", teamId).single();
    if (teamErr || !team) {
      return { status: 404, body: { error: "Team not found." } };
    }
    const { data: existingCap } = await adminClient.from("app_captain_users").select("user_id, email").eq("team_id", teamId).maybeSingle();
    const captainAuthPayload = {
      email: normalizedEmail,
      password,
      email_confirm: true,
      app_metadata: { role: "captain", team_id: team.id },
      user_metadata: { captain_name: team.captain_name, team_name: team.name }
    };
    const reusePreviousSessionUser = async () => {
      const existingUserId = await findAuthUserIdByEmail(normalizedEmail);
      if (!existingUserId) {
        return {
          error: {
            status: 400,
            message: "An account with this email already exists, but could not be located for reassignment."
          }
        };
      }
      if (await checkAdminUserConflict(existingUserId)) {
        return {
          error: {
            status: 409,
            message: "Cannot assign an administrator account as a team captain."
          }
        };
      }
      const activeTeamName = await findActiveTeamConflict(
        existingUserId,
        normalizedEmail,
        team.id
      );
      if (activeTeamName) {
        return {
          error: {
            status: 409,
            message: `This email is already assigned to active team "${activeTeamName}" in the current setup.`
          }
        };
      }
      const { data: reassigned, error: reassignErr } = await adminClient.auth.admin.updateUserById(
        existingUserId,
        captainAuthPayload
      );
      if (reassignErr || !reassigned?.user) {
        return {
          error: {
            status: 400,
            message: reassignErr?.message || "Failed to update existing captain Auth account."
          }
        };
      }
      return { userId: reassigned.user.id };
    };
    let userId;
    if (existingCap?.user_id) {
      const { data: updated, error: updateErr } = await adminClient.auth.admin.updateUserById(
        existingCap.user_id,
        captainAuthPayload
      );
      if (updateErr || !updated?.user) {
        if (isDuplicateEmailError(updateErr)) {
          const reused = await reusePreviousSessionUser();
          if (reused.error || !reused.userId) {
            return {
              status: reused.error?.status || 400,
              body: { error: reused.error?.message || "Failed to reuse captain Auth account." }
            };
          }
          userId = reused.userId;
        } else {
          return {
            status: 400,
            body: { error: updateErr?.message || "Failed to update captain Auth account." }
          };
        }
      } else {
        userId = updated.user.id;
      }
    } else {
      const { data: created, error: createErr } = await adminClient.auth.admin.createUser(
        captainAuthPayload
      );
      if (createErr || !created?.user) {
        if (isDuplicateEmailError(createErr)) {
          const reused = await reusePreviousSessionUser();
          if (reused.error || !reused.userId) {
            return {
              status: reused.error?.status || 400,
              body: { error: reused.error?.message || "Failed to reuse captain Auth account." }
            };
          }
          userId = reused.userId;
        } else {
          return {
            status: 400,
            body: { error: createErr?.message || "Failed to create captain Auth account." }
          };
        }
      } else {
        userId = created.user.id;
      }
    }
    if (await checkAdminUserConflict(userId)) {
      return {
        status: 409,
        body: { error: "Cannot assign an administrator account as a team captain." }
      };
    }
    await adminClient.from("app_captain_users").delete().eq("user_id", userId).neq("team_id", team.id);
    await adminClient.from("app_captain_users").delete().ilike("email", normalizedEmail).neq("team_id", team.id);
    const { error: upsertErr } = await adminClient.from("app_captain_users").upsert(
      {
        user_id: userId,
        team_id: team.id,
        email: normalizedEmail,
        captain_name: team.captain_name
      },
      { onConflict: "team_id" }
    );
    if (upsertErr) {
      return {
        status: 400,
        body: { error: upsertErr.message || "Failed to register captain team binding." }
      };
    }
    return {
      status: 200,
      body: {
        status: "success",
        captain: {
          userId,
          teamId: team.id,
          teamName: team.name,
          captainName: team.captain_name,
          email: normalizedEmail
        }
      }
    };
  } catch (err) {
    return {
      status: 500,
      body: { error: err.message || "Internal server error provisioning captain account." }
    };
  }
}

// src/server/routes/lotRoutes.ts
async function timedDb(fn) {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    recordDbTiming(performance.now() - t0);
  }
}
var uuidRegex4 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function mapLotToResponse(lot) {
  const bids = Array.isArray(lot.bids) ? lot.bids.sort((a, b) => (a.bid_sequence || 0) - (b.bid_sequence || 0)).map((b) => ({
    id: b.id,
    bidAmount: Number(b.bid_amount),
    teamName: b.team?.name || "Unknown Team",
    timestamp: new Date(b.placed_at).toLocaleTimeString("en-IN", { hour12: false })
  })) : [];
  return {
    id: lot.id,
    sessionId: lot.session_id,
    lotNumber: lot.lot_number,
    poolAtDraw: lot.pool_at_draw,
    outcome: lot.outcome,
    basePrice: Number(lot.base_price),
    currentBid: Number(lot.current_bid),
    leadingTeamId: lot.leading_team_id || null,
    leadingTeamName: lot.leading_team?.name || null,
    drawnAt: lot.drawn_at,
    player: lot.player ? {
      id: lot.player.id,
      name: lot.player.name,
      role: lot.player.role,
      roleDetail: lot.player.role_detail || lot.player.role,
      pool: lot.player.pool,
      dept: lot.player.dept || "OSL Player",
      photoUrl: lot.player.photo_url || "",
      photoPath: lot.player.photo_path || null,
      isCaptain: Boolean(lot.player.is_captain),
      isRetained: Boolean(lot.player.is_retained)
    } : null,
    bids
  };
}
async function handleDrawNextPlayer(sessionId, authHeader) {
  const authResult = await verifyUserAuth(authHeader);
  if (!authResult.authenticated || !authResult.user) {
    return {
      status: 401,
      body: { error: "Unauthorized: Authentication required." }
    };
  }
  if (!authResult.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to draw auction lots." }
    };
  }
  if (!sessionId || !uuidRegex4.test(sessionId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required parameter: sessionId (valid UUID required)." }
    };
  }
  const token = authHeader?.replace(/^Bearer\s+/i, "").trim();
  const client = token ? getAuthenticatedServerSupabase(token) : anonServerSupabase;
  try {
    let { data: drawResult, error: drawErr } = await timedDb(
      () => client.rpc("osl_draw_next_player", {
        p_session_id: sessionId
      })
    );
    let autoStartedSession = null;
    if (drawErr && typeof drawErr.message === "string" && /Current status:\s*(draft|setup)/i.test(drawErr.message)) {
      console.log(`[LotRoutes] Auto-activating auction session ${sessionId} via osl_start_session...`);
      const { error: startErr } = await timedDb(
        () => client.rpc("osl_start_session", {
          p_session_id: sessionId
        })
      );
      if (startErr) {
        console.error("[LotRoutes] Failed to auto-start session:", startErr);
        return {
          status: 500,
          body: { error: `Failed to activate auction session: ${startErr.message}` }
        };
      }
      const [retryRes, sessRes] = await timedDb(
        () => Promise.all([
          client.rpc("osl_draw_next_player", { p_session_id: sessionId }),
          client.from("auction_sessions").select("*").eq("id", sessionId).single()
        ])
      );
      drawResult = retryRes.data;
      drawErr = retryRes.error;
      autoStartedSession = sessRes.data || null;
    }
    if (drawErr) {
      console.error("[LotRoutes] Error executing osl_draw_next_player:", drawErr);
      const msg = drawErr.message || "Database error executing player draw.";
      if (/not found/i.test(msg)) {
        return {
          status: 404,
          body: { error: msg }
        };
      }
      if (/completed|paused/i.test(msg)) {
        return {
          status: 400,
          body: { error: msg }
        };
      }
      if (msg.includes("Pool exhaustion")) {
        return {
          status: 400,
          body: { error: msg, code: "POOL_EXHAUSTED" }
        };
      }
      if (msg.includes("Queue empty")) {
        return {
          status: 400,
          body: { error: msg, code: "UNSOLD_QUEUE_EMPTY" }
        };
      }
      if (msg.includes("active lot is currently on the block")) {
        return {
          status: 409,
          body: { error: msg, code: "ACTIVE_LOT_EXISTS" }
        };
      }
      return {
        status: 500,
        body: { error: msg }
      };
    }
    const lotId = drawResult?.lot_id;
    if (!lotId) {
      return {
        status: 500,
        body: { error: "Database function did not return a valid lot_id.", raw: drawResult }
      };
    }
    const { data: lotRecord, error: fetchErr } = await timedDb(
      () => client.from("auction_lots").select(`
          id,
          session_id,
          lot_number,
          pool_at_draw,
          outcome,
          base_price,
          current_bid,
          leading_team_id,
          drawn_at,
          player:players (*),
          leading_team:teams!auction_lots_leading_team_id_fkey (*)
        `).eq("id", lotId).single()
    );
    if (fetchErr || !lotRecord) {
      console.warn("[LotRoutes] Lot created but failed to hydrate full record:", fetchErr);
      return {
        status: 201,
        body: {
          status: "success",
          session: autoStartedSession,
          lot: {
            id: lotId,
            sessionId,
            lotNumber: drawResult.lot_number,
            basePrice: Number(drawResult.base_price),
            currentBid: Number(drawResult.base_price),
            playerId: drawResult.player_id
          }
        }
      };
    }
    return {
      status: 201,
      body: {
        status: "success",
        session: autoStartedSession,
        lot: mapLotToResponse(lotRecord)
      }
    };
  } catch (err) {
    console.error("[LotRoutes] Unexpected error in handleDrawNextPlayer:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error while drawing player." }
    };
  }
}
async function handleGetActiveLot(sessionId) {
  if (!sessionId || !uuidRegex4.test(sessionId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required query parameter: sessionId (valid UUID required)." }
    };
  }
  try {
    const { data: activeLots, error } = await anonServerSupabase.from("auction_lots").select(`
        id,
        session_id,
        lot_number,
        pool_at_draw,
        outcome,
        base_price,
        current_bid,
        leading_team_id,
        drawn_at,
        player:players (*),
        leading_team:teams!auction_lots_leading_team_id_fkey (*),
        bids:bids (
          id,
          bid_sequence,
          bid_amount,
          placed_at,
          team:teams (name)
        )
      `).eq("session_id", sessionId).eq("outcome", "active").order("created_at", { ascending: false }).limit(1);
    if (error) {
      console.error("[LotRoutes] Error querying active lot:", error);
      return {
        status: 500,
        body: { error: `Database error querying active lot: ${error.message}` }
      };
    }
    if (!activeLots || activeLots.length === 0) {
      return {
        status: 200,
        body: { lot: null }
      };
    }
    return {
      status: 200,
      body: { lot: mapLotToResponse(activeLots[0]) }
    };
  } catch (err) {
    console.error("[LotRoutes] Unexpected error in handleGetActiveLot:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error while fetching active lot." }
    };
  }
}
async function handleGetLotHistory(sessionId) {
  if (!sessionId || !uuidRegex4.test(sessionId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required query parameter: sessionId (valid UUID required)." }
    };
  }
  try {
    const [lotsRes, squadsRes] = await Promise.all([
      anonServerSupabase.from("auction_lots").select(`
          id,
          session_id,
          player_id,
          lot_number,
          pool_at_draw,
          outcome,
          base_price,
          current_bid,
          final_price,
          winning_team_id,
          unsold_order,
          drawn_at,
          settled_at,
          player:players (
            id,
            name,
            role,
            role_detail,
            pool,
            photo_url,
            photo_path
          ),
          winning_team:teams!auction_lots_winning_team_id_fkey (
            id,
            name
          ),
          bids:bids (
            id,
            bid_sequence,
            bid_amount,
            placed_at,
            team:teams (name)
          )
        `).eq("session_id", sessionId).in("outcome", ["sold", "unsold"]).order("settled_at", { ascending: false }).order("lot_number", { ascending: false }),
      anonServerSupabase.from("team_squad_members").select("player_id").eq("session_id", sessionId)
    ]);
    if (lotsRes.error) {
      return {
        status: 500,
        body: { error: `Database error querying auction history: ${lotsRes.error.message}` }
      };
    }
    const allSettled = lotsRes.data || [];
    const squadPlayerIds = new Set((squadsRes.data || []).map((s) => s.player_id));
    const poolARound2Ids = new Set(
      allSettled.filter((l) => l.pool_at_draw === "Pool A Unsold" || l.pool_at_draw === "Unsold Final").map((l) => l.player_id)
    );
    const poolBRound2Ids = new Set(
      allSettled.filter((l) => l.pool_at_draw === "Pool B Unsold" || l.pool_at_draw === "Unsold Final").map((l) => l.player_id)
    );
    const poolAUnsoldQueue = allSettled.filter(
      (l) => l.pool_at_draw === "Pool A" && l.outcome === "unsold" && !poolARound2Ids.has(l.player_id) && !squadPlayerIds.has(l.player_id)
    ).sort((a, b) => (a.unsold_order || 0) - (b.unsold_order || 0)).map((l) => l.player_id);
    const poolBUnsoldQueue = allSettled.filter(
      (l) => l.pool_at_draw === "Pool B" && l.outcome === "unsold" && !poolBRound2Ids.has(l.player_id) && !squadPlayerIds.has(l.player_id)
    ).sort((a, b) => (a.unsold_order || 0) - (b.unsold_order || 0)).map((l) => l.player_id);
    const unsoldQueue = [...poolAUnsoldQueue, ...poolBUnsoldQueue];
    const history = allSettled.map((l) => {
      const settledDate = l.settled_at ? new Date(l.settled_at) : new Date(l.drawn_at);
      const bids = Array.isArray(l.bids) ? l.bids.sort((a, b) => (a.bid_sequence || 0) - (b.bid_sequence || 0)).map((b) => ({
        id: b.id,
        bidAmount: Number(b.bid_amount),
        teamName: b.team?.name || "Unknown Team",
        timestamp: new Date(b.placed_at).toLocaleTimeString("en-IN", { hour12: false })
      })) : [];
      return {
        id: l.id,
        lotNumber: l.lot_number,
        playerId: l.player_id,
        playerName: l.player?.name || "Unknown Player",
        role: l.player?.role || "Midfielder",
        roleDetail: l.player?.role_detail || void 0,
        pool: l.pool_at_draw === "Unsold Final" ? "Final Unsold" : l.pool_at_draw,
        outcome: l.outcome,
        basePrice: Number(l.base_price),
        winningTeam: l.winning_team?.name || void 0,
        finalPrice: l.final_price != null ? Number(l.final_price) : void 0,
        photoUrl: l.player?.photo_url || void 0,
        photoPath: l.player?.photo_path || null,
        bids,
        time: settledDate.toLocaleTimeString("en-IN", { hour12: false }),
        settledAt: l.settled_at || l.drawn_at,
        finalizedAt: settledDate.getTime()
      };
    });
    return {
      status: 200,
      body: { history, unsoldQueue, poolAUnsoldQueue, poolBUnsoldQueue }
    };
  } catch (err) {
    console.error("[LotRoutes] Unexpected error in handleGetLotHistory:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error querying lot history." }
    };
  }
}
async function handleMarkLotSold(lotId, body, authHeader) {
  const authResult = await verifyUserAuth(authHeader);
  if (!authResult.authenticated || !authResult.user) {
    return {
      status: 401,
      body: { error: "Unauthorized: Authentication required." }
    };
  }
  if (!authResult.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to settle lots." }
    };
  }
  if (!lotId || !uuidRegex4.test(lotId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required parameter: lotId (valid UUID required)." }
    };
  }
  const winningTeamId = body?.winningTeamId;
  const finalPrice = Number(body?.finalPrice);
  if (!winningTeamId || !uuidRegex4.test(winningTeamId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required parameter: winningTeamId (valid UUID required)." }
    };
  }
  if (isNaN(finalPrice) || finalPrice <= 0) {
    return {
      status: 400,
      body: { error: "Invalid or missing required parameter: finalPrice (positive number required)." }
    };
  }
  const token = authHeader?.replace(/^Bearer\s+/i, "").trim();
  const client = token ? getAuthenticatedServerSupabase(token) : anonServerSupabase;
  try {
    const { data: soldResult, error: soldErr } = await timedDb(
      () => client.rpc("osl_mark_lot_sold", {
        p_lot_id: lotId,
        p_winning_team_id: winningTeamId,
        p_final_price: finalPrice
      })
    );
    if (soldErr) {
      console.error("[LotRoutes] Error executing osl_mark_lot_sold:", soldErr);
      const msg = soldErr.message || "Database error settling lot as sold.";
      const status = /not found/i.test(msg) ? 404 : 400;
      const code = msg.includes("No bids were placed") ? "NO_VALID_BID" : msg.includes("Bidding mismatch") ? "BID_MISMATCH" : void 0;
      return {
        status,
        body: code ? { error: msg, code } : { error: msg }
      };
    }
    if (soldResult?.status === "already_settled") {
      return {
        status: 200,
        body: { status: "already_settled", lotId, result: soldResult }
      };
    }
    return {
      status: 200,
      body: {
        status: "success",
        result: soldResult
      }
    };
  } catch (err) {
    console.error("[LotRoutes] Unexpected error in handleMarkLotSold:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error while settling lot as sold." }
    };
  }
}
async function handleMarkLotUnsold(lotId, authHeader) {
  const authResult = await verifyUserAuth(authHeader);
  if (!authResult.authenticated || !authResult.user) {
    return {
      status: 401,
      body: { error: "Unauthorized: Authentication required." }
    };
  }
  if (!authResult.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to settle lots." }
    };
  }
  if (!lotId || !uuidRegex4.test(lotId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required parameter: lotId (valid UUID required)." }
    };
  }
  const token = authHeader?.replace(/^Bearer\s+/i, "").trim();
  const client = token ? getAuthenticatedServerSupabase(token) : anonServerSupabase;
  try {
    const { data: unsoldResult, error: unsoldErr } = await timedDb(
      () => client.rpc("osl_mark_lot_unsold", {
        p_lot_id: lotId
      })
    );
    if (unsoldErr) {
      console.error("[LotRoutes] Error executing osl_mark_lot_unsold:", unsoldErr);
      const msg = unsoldErr.message || "Database error marking lot unsold.";
      const status = /not found/i.test(msg) ? 404 : 400;
      return {
        status,
        body: { error: msg }
      };
    }
    if (unsoldResult?.status === "already_unsold") {
      return {
        status: 200,
        body: { status: "already_unsold", lotId, result: unsoldResult }
      };
    }
    return {
      status: 200,
      body: {
        status: "success",
        result: unsoldResult
      }
    };
  } catch (err) {
    console.error("[LotRoutes] Unexpected error in handleMarkLotUnsold:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error while marking lot unsold." }
    };
  }
}
async function handleRecordBid(lotId, body, authHeader) {
  const authResult = await verifyUserAuth(authHeader);
  if (!authResult.authenticated || !authResult.user) {
    return {
      status: 401,
      body: { error: "Unauthorized: Authentication required." }
    };
  }
  if (!authResult.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to record bids." }
    };
  }
  if (!lotId || !uuidRegex4.test(lotId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required parameter: lotId (valid UUID required)." }
    };
  }
  const teamId = body?.teamId;
  const amount = Number(body?.amount);
  if (!teamId || !uuidRegex4.test(teamId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required parameter: teamId (valid UUID required)." }
    };
  }
  if (isNaN(amount) || amount <= 0) {
    return {
      status: 400,
      body: { error: "Invalid or missing required parameter: amount (positive number required)." }
    };
  }
  const token = authHeader?.replace(/^Bearer\s+/i, "").trim();
  const client = token ? getAuthenticatedServerSupabase(token) : anonServerSupabase;
  try {
    const { data: bidResult, error: bidErr } = await timedDb(
      () => client.rpc("osl_record_bid", {
        p_lot_id: lotId,
        p_team_id: teamId,
        p_amount: amount
      })
    );
    if (bidErr) {
      console.error("[LotRoutes] Error executing osl_record_bid:", bidErr);
      return {
        status: 400,
        body: { error: bidErr.message || "Database error recording bid." }
      };
    }
    const bidAmount = Number(bidResult?.amount ?? amount);
    const leadingTeamName = String(bidResult?.leading_team || "");
    const bidEntry = bidResult?.bid_id ? {
      id: String(bidResult.bid_id),
      bidAmount,
      teamName: leadingTeamName,
      timestamp: (/* @__PURE__ */ new Date()).toLocaleTimeString("en-IN", { hour12: false })
    } : null;
    return {
      status: 200,
      body: {
        status: "success",
        result: bidResult,
        bid: bidEntry,
        activeLotUpdate: {
          lotId,
          currentBid: bidAmount,
          leadingTeamId: teamId,
          leadingTeamName: leadingTeamName || null
        }
      }
    };
  } catch (err) {
    console.error("[LotRoutes] Unexpected error in handleRecordBid:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error while recording bid." }
    };
  }
}
async function handleUndoLastBid(lotId, authHeader) {
  const authResult = await verifyUserAuth(authHeader);
  if (!authResult.authenticated || !authResult.user) {
    return {
      status: 401,
      body: { error: "Unauthorized: Authentication required." }
    };
  }
  if (!authResult.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required to undo bids." }
    };
  }
  if (!lotId || !uuidRegex4.test(lotId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required parameter: lotId (valid UUID required)." }
    };
  }
  const token = authHeader?.replace(/^Bearer\s+/i, "").trim();
  const client = token ? getAuthenticatedServerSupabase(token) : anonServerSupabase;
  try {
    const { data: undoResult, error: undoErr } = await timedDb(
      () => client.rpc("osl_undo_last_bid", {
        p_lot_id: lotId
      })
    );
    if (undoErr) {
      console.error("[LotRoutes] Error executing osl_undo_last_bid:", undoErr);
      return {
        status: 400,
        body: { error: undoErr.message || "Database error undoing last bid." }
      };
    }
    let restoredTeamName = null;
    const restoredTeamId = undoResult?.restored_team_id || null;
    if (restoredTeamId) {
      const { data: teamRow } = await timedDb(
        () => client.from("teams").select("name").eq("id", restoredTeamId).single()
      );
      restoredTeamName = teamRow?.name || null;
    }
    return {
      status: 200,
      body: {
        status: "success",
        result: undoResult,
        activeLotUpdate: {
          lotId,
          undoneBidId: undoResult?.undone_bid_id || null,
          currentBid: Number(undoResult?.restored_amount ?? 0),
          leadingTeamId: restoredTeamId,
          leadingTeamName: restoredTeamName
        }
      }
    };
  } catch (err) {
    console.error("[LotRoutes] Unexpected error in handleUndoLastBid:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error while undoing last bid." }
    };
  }
}

// src/server/routes/playerRoutes.ts
import { z as z4 } from "zod";
var uuidRegex5 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function findStagingNameConflict(client, candidateName, excludeStagingId) {
  const normalized = candidateName.trim().toLowerCase();
  const [stagedRes, teamsRes, retainedRes] = await Promise.all([
    client.from("staging_players").select("id, name"),
    client.from("teams").select("id, name, captain_name"),
    client.from("players").select("id, name").eq("is_retained", true).order("created_at", { ascending: false }).limit(50)
  ]);
  if (!stagedRes.error && Array.isArray(stagedRes.data)) {
    const dup = stagedRes.data.find(
      (p) => p.id !== excludeStagingId && typeof p.name === "string" && p.name.trim().toLowerCase() === normalized
    );
    if (dup) {
      return `A player named "${candidateName.trim()}" already exists in the staged roster. Please enter a unique name.`;
    }
  }
  if (!teamsRes.error && Array.isArray(teamsRes.data)) {
    const capDup = teamsRes.data.find(
      (t) => typeof t.captain_name === "string" && t.captain_name.trim().toLowerCase() === normalized
    );
    if (capDup) {
      return `"${candidateName.trim()}" is already assigned as the Captain of ${capDup.name}. Please enter a unique player name.`;
    }
  }
  if (!retainedRes.error && Array.isArray(retainedRes.data)) {
    const retDup = retainedRes.data.find(
      (p) => typeof p.name === "string" && p.name.trim().toLowerCase() === normalized
    );
    if (retDup) {
      return `"${candidateName.trim()}" is already registered as a Retained Player. Please enter a unique player name.`;
    }
  }
  return null;
}
var createPlayerSchema = z4.object({
  name: z4.string().trim().min(1, "Player name is required."),
  role: z4.enum(["Forward", "Midfielder", "Defender", "Goalkeeper"]),
  roleDetail: z4.string().trim().optional().nullable(),
  pool: z4.enum(["Pool A", "Pool B"]).default("Pool A"),
  dept: z4.string().trim().optional().nullable(),
  photoUrl: z4.string().trim().url("Photo URL must be a valid URL.").optional().nullable().or(z4.literal("")),
  photoPath: z4.string().trim().optional().nullable(),
  isCaptain: z4.boolean().optional().default(false),
  isRetained: z4.boolean().optional().default(false),
  notes: z4.string().trim().optional().nullable()
});
var updatePlayerSchema = z4.object({
  name: z4.string().trim().min(1, "Player name cannot be empty.").optional(),
  role: z4.enum(["Forward", "Midfielder", "Defender", "Goalkeeper"]).optional(),
  roleDetail: z4.string().trim().optional().nullable(),
  pool: z4.enum(["Pool A", "Pool B"]).optional(),
  dept: z4.string().trim().optional().nullable(),
  photoUrl: z4.string().trim().url("Photo URL must be a valid URL.").optional().nullable().or(z4.literal("")),
  photoPath: z4.string().trim().optional().nullable(),
  notes: z4.string().trim().optional().nullable()
});
async function handleGetPlayers(sessionId, scope, authHeader) {
  if (sessionId && !uuidRegex5.test(sessionId)) {
    return {
      status: 400,
      body: { error: "Invalid query parameter: sessionId must be a valid UUID." }
    };
  }
  try {
    const token = authHeader?.replace(/^Bearer\s+/i, "").trim();
    const readClient = token ? getAuthenticatedServerSupabase(token) : anonServerSupabase;
    const poolBasePrices = {
      "Pool A": 8e3,
      "Pool B": 4e3
    };
    const applyPoolConfigs = (configsData) => {
      if (!Array.isArray(configsData)) return;
      for (const cfg of configsData) {
        if (cfg.pool_name === "Pool A" || cfg.pool_name === "Pool B") {
          poolBasePrices[cfg.pool_name] = Number(cfg.base_price);
        }
      }
    };
    if (scope === "staging") {
      const [configsRes2, stagedRes] = await Promise.all([
        sessionId ? readClient.from("pool_configurations").select("pool_name, base_price").eq("session_id", sessionId) : Promise.resolve({ data: null, error: null }),
        readClient.from("staging_players").select("*").order("created_at", { ascending: true }).order("name", { ascending: true })
      ]);
      if (!configsRes2.error) {
        applyPoolConfigs(configsRes2.data);
      }
      if (stagedRes.error) {
        return {
          status: 500,
          body: { error: `Database error querying staging players: ${stagedRes.error.message}` }
        };
      }
      const mappedStaging = (stagedRes.data || []).map((p, idx) => ({
        id: p.id,
        lotNumber: idx + 1,
        name: p.name,
        role: p.role,
        roleDetail: p.role_detail || p.role,
        pool: p.pool,
        basePrice: poolBasePrices[p.pool] ?? 4e3,
        dept: p.dept || void 0,
        photoUrl: p.photo_url || void 0,
        photoPath: p.photo_path || void 0,
        status: "available",
        isCaptain: false,
        isRetained: false,
        hasProtectedHistory: false,
        notes: p.notes || void 0
      }));
      return {
        status: 200,
        body: { players: mappedStaging }
      };
    }
    const [configsRes, playersRes, lotsRes, squadsRes] = await Promise.all([
      sessionId ? readClient.from("pool_configurations").select("pool_name, base_price").eq("session_id", sessionId) : Promise.resolve({ data: null, error: null }),
      sessionId ? anonServerSupabase.from("players").select("*").eq("session_id", sessionId).order("created_at", { ascending: true }).order("name", { ascending: true }) : anonServerSupabase.from("players").select("*").order("created_at", { ascending: true }).order("name", { ascending: true }),
      sessionId ? anonServerSupabase.from("auction_lots").select(`
              id,
              player_id,
              lot_number,
              pool_at_draw,
              outcome,
              base_price,
              final_price,
              winning_team_id,
              settled_at,
              winning_team:teams!auction_lots_winning_team_id_fkey (name)
            `).eq("session_id", sessionId).order("lot_number", { ascending: false }) : Promise.resolve({ data: null, error: null }),
      sessionId ? anonServerSupabase.from("team_squad_members").select("player_id, team_id, acquisition_type, cost, team:teams(name)").eq("session_id", sessionId) : Promise.resolve({ data: null, error: null })
    ]);
    if (!configsRes.error) {
      applyPoolConfigs(configsRes.data);
    }
    if (playersRes.error) {
      return {
        status: 500,
        body: { error: `Database error querying players: ${playersRes.error.message}` }
      };
    }
    const lotByPlayerId = /* @__PURE__ */ new Map();
    const squadByPlayerId = /* @__PURE__ */ new Map();
    if (sessionId) {
      if (!lotsRes.error && Array.isArray(lotsRes.data)) {
        for (const lot of lotsRes.data) {
          if (lot.outcome === "cancelled") continue;
          if (!lotByPlayerId.has(lot.player_id)) {
            lotByPlayerId.set(lot.player_id, lot);
          }
        }
      }
      if (!squadsRes.error && Array.isArray(squadsRes.data)) {
        for (const sm of squadsRes.data) {
          squadByPlayerId.set(sm.player_id, sm);
        }
      }
    }
    let sessionScopedPlayers = playersRes.data || [];
    if (sessionId) {
      const presentIds = new Set(sessionScopedPlayers.map((p) => p.id));
      const missingIds = Array.from(
        /* @__PURE__ */ new Set([...squadByPlayerId.keys(), ...lotByPlayerId.keys()])
      ).filter((id) => !presentIds.has(id));
      if (missingIds.length > 0) {
        const { data: extraPlayers } = await anonServerSupabase.from("players").select("*").in("id", missingIds);
        if (Array.isArray(extraPlayers) && extraPlayers.length > 0) {
          sessionScopedPlayers = [...sessionScopedPlayers, ...extraPlayers];
        }
      }
    }
    const mapped = sessionScopedPlayers.map((p, idx) => {
      const latestLot = lotByPlayerId.get(p.id);
      const squadEntry = squadByPlayerId.get(p.id);
      let status = "available";
      if (squadEntry || latestLot?.outcome === "sold" || p.is_captain || p.is_retained) {
        status = "sold";
      } else if (latestLot?.outcome === "unsold") {
        status = "unsold";
      }
      return {
        id: p.id,
        lotNumber: latestLot?.lot_number || idx + 1,
        name: p.name,
        role: p.role,
        roleDetail: p.role_detail || p.role,
        pool: p.pool,
        basePrice: latestLot ? Number(latestLot.base_price) : poolBasePrices[p.pool] ?? 4e3,
        dept: p.dept || void 0,
        photoUrl: p.photo_url || void 0,
        photoPath: p.photo_path || void 0,
        status,
        soldPrice: squadEntry ? Number(squadEntry.cost) : latestLot?.final_price != null ? Number(latestLot.final_price) : void 0,
        winningTeam: squadEntry?.team?.name || latestLot?.winning_team?.name || void 0,
        teamId: squadEntry?.team_id || latestLot?.winning_team_id || void 0,
        isCaptain: Boolean(p.is_captain),
        isRetained: Boolean(p.is_retained),
        hasProtectedHistory: Boolean(
          p.is_captain || p.is_retained || squadEntry || latestLot && ["active", "sold", "unsold"].includes(latestLot.outcome)
        ),
        notes: p.notes || void 0
      };
    });
    return {
      status: 200,
      body: { players: mapped }
    };
  } catch (err) {
    console.error("[PlayerRoutes] Unexpected error in handleGetPlayers:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error querying players." }
    };
  }
}
async function handleCreatePlayer(rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  const parsed = createPlayerSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: "Validation Error", details: parsed.error.format() }
    };
  }
  const data = parsed.data;
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const conflictMsg = await findStagingNameConflict(client, data.name);
    if (conflictMsg) {
      return {
        status: 409,
        body: { error: conflictMsg }
      };
    }
    const { data: inserted, error: insertErr } = await client.from("staging_players").insert({
      name: data.name,
      role: data.role,
      role_detail: data.roleDetail || `${data.role} (${data.role.slice(0, 3).toUpperCase()})`,
      pool: data.pool,
      dept: data.dept || null,
      photo_url: data.photoUrl || null,
      photo_path: data.photoPath || null,
      notes: data.notes || null
    }).select().single();
    if (insertErr) {
      const status = insertErr.code === "23505" ? 409 : 400;
      return {
        status,
        body: { error: insertErr.message || "Failed to create player." }
      };
    }
    return {
      status: 201,
      body: {
        status: "success",
        player: inserted
      }
    };
  } catch (err) {
    console.error("[PlayerRoutes] Unexpected error in handleCreatePlayer:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error creating player." }
    };
  }
}
async function handleUpdatePlayer(playerId, rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  if (!uuidRegex5.test(playerId)) {
    return { status: 400, body: { error: "Invalid player ID (valid UUID required)." } };
  }
  const parsed = updatePlayerSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: "Validation Error", details: parsed.error.format() }
    };
  }
  const data = parsed.data;
  if (Object.keys(data).length === 0) {
    return { status: 400, body: { error: "No fields provided for update." } };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    if (data.name !== void 0) {
      const conflictMsg = await findStagingNameConflict(client, data.name, playerId);
      if (conflictMsg) {
        return {
          status: 409,
          body: { error: conflictMsg }
        };
      }
    }
    const updatePayload = {
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    };
    if (data.name !== void 0) updatePayload.name = data.name;
    if (data.role !== void 0) updatePayload.role = data.role;
    if (data.roleDetail !== void 0) updatePayload.role_detail = data.roleDetail;
    if (data.pool !== void 0) updatePayload.pool = data.pool;
    if (data.dept !== void 0) updatePayload.dept = data.dept;
    if (data.photoUrl !== void 0) updatePayload.photo_url = data.photoUrl || null;
    if (data.photoPath !== void 0) updatePayload.photo_path = data.photoPath || null;
    if (data.notes !== void 0) updatePayload.notes = data.notes;
    const { data: updated, error: updateErr } = await client.from("staging_players").update(updatePayload).eq("id", playerId).select().single();
    if (updateErr) {
      const status = updateErr.code === "23505" ? 409 : updateErr.code === "PGRST116" ? 404 : 400;
      return {
        status,
        body: { error: updateErr.message || "Failed to update player." }
      };
    }
    return {
      status: 200,
      body: {
        status: "success",
        player: updated
      }
    };
  } catch (err) {
    console.error("[PlayerRoutes] Unexpected error in handleUpdatePlayer:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error updating player." }
    };
  }
}
async function handleDeletePlayer(playerId, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  if (!uuidRegex5.test(playerId)) {
    return { status: 400, body: { error: "Invalid player ID (valid UUID required)." } };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data: stagedPlayer, error: fetchErr } = await client.from("staging_players").select("id, name, photo_path").eq("id", playerId).single();
    if (fetchErr || !stagedPlayer) {
      return { status: 404, body: { error: "Staged player not found." } };
    }
    const { error: deleteErr } = await client.from("staging_players").delete().eq("id", playerId);
    if (deleteErr) {
      return {
        status: 400,
        body: { error: deleteErr.message || "Failed to delete staged player." }
      };
    }
    let deletablePhotoPath = stagedPlayer.photo_path || null;
    if (deletablePhotoPath) {
      const { data: refPlayers } = await client.from("players").select("id").eq("photo_path", deletablePhotoPath).limit(1);
      if (refPlayers && refPlayers.length > 0) {
        deletablePhotoPath = null;
      }
    }
    return {
      status: 200,
      body: {
        status: "success",
        deletedId: playerId,
        deletedPhotoPath: deletablePhotoPath
      }
    };
  } catch (err) {
    console.error("[PlayerRoutes] Unexpected error in handleDeletePlayer:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error deleting player." }
    };
  }
}
async function handleEmergencyRemoveStagedPlayers(authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return {
      status: 403,
      body: { error: "Forbidden: Administrator privileges required." }
    };
  }
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data, error } = await client.rpc("osl_emergency_remove_staged_players");
    if (error) {
      const msg = error.message || "Failed to remove staged players.";
      const status = msg.includes("Access Denied") ? 403 : msg.includes("Conflict") ? 409 : 400;
      return { status, body: { error: msg } };
    }
    return {
      status: 200,
      body: {
        status: "success",
        deletedCount: Number(data?.deleted_count ?? 0),
        preservedProtectedCount: Number(data?.preserved_protected_count ?? 0),
        deletedPhotoPaths: Array.isArray(data?.deleted_photo_paths) ? data.deleted_photo_paths : []
      }
    };
  } catch (err) {
    console.error("[PlayerRoutes] Unexpected error in handleEmergencyRemoveStagedPlayers:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error removing staged players." }
    };
  }
}

// src/server/routes/poolRoutes.ts
import { z as z5 } from "zod";
var uuidRegex6 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var poolConfigItemSchema = z5.object({
  poolName: z5.enum(["Pool A", "Pool B", "Unsold Final"]),
  basePrice: z5.number().nonnegative("Base price must be non-negative."),
  minBidIncrement: z5.number().positive("Minimum bid increment must be positive.")
});
var updatePoolConfigsSchema = z5.object({
  sessionId: z5.string().regex(uuidRegex6, "Valid sessionId UUID is required."),
  configurations: z5.array(poolConfigItemSchema).min(1, "At least one pool configuration is required.")
});
async function handleGetPoolConfigurations(sessionId) {
  if (!sessionId || !uuidRegex6.test(sessionId)) {
    return {
      status: 400,
      body: { error: "Invalid or missing required query parameter: sessionId (valid UUID required)." }
    };
  }
  try {
    const { data, error } = await anonServerSupabase.from("pool_configurations").select("*").eq("session_id", sessionId).order("pool_name", { ascending: true });
    if (error) {
      return {
        status: 500,
        body: { error: `Database error querying pool configurations: ${error.message}` }
      };
    }
    return {
      status: 200,
      body: { configurations: data || [] }
    };
  } catch (err) {
    console.error("[PoolRoutes] Unexpected error in handleGetPoolConfigurations:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error querying pool configurations." }
    };
  }
}
async function handleUpdatePoolConfigurations(rawBody, authHeader) {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: "Unauthorized: Authentication required." } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: "Forbidden: Administrator privileges required." } };
  }
  const parsed = updatePoolConfigsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: "Validation Error", details: parsed.error.format() }
    };
  }
  const { sessionId, configurations } = parsed.data;
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const client = getAuthenticatedServerSupabase(token);
  try {
    const { data: activeLots, error: lotErr } = await client.from("auction_lots").select("id, lot_number").eq("session_id", sessionId).eq("outcome", "active").limit(1);
    if (lotErr) {
      return {
        status: 500,
        body: { error: `Database error checking active lots: ${lotErr.message}` }
      };
    }
    if (activeLots && activeLots.length > 0) {
      return {
        status: 409,
        body: {
          error: `Cannot update pool configuration while Lot #${activeLots[0].lot_number} is active on the auction block.`
        }
      };
    }
    const poolBCfg = configurations.find((c) => c.poolName === "Pool B");
    if (poolBCfg) {
      const [sessRes, balRes, squadRes] = await Promise.all([
        client.from("auction_sessions").select("min_squad_size, min_pool_a_players, min_pool_b_players").eq("id", sessionId).single(),
        client.from("team_purse_balances").select("team_id, team_name, remaining_purse").eq("session_id", sessionId),
        client.from("team_squad_members").select("team_id, acquisition_type, player:players(pool)").eq("session_id", sessionId)
      ]);
      if (sessRes.data && balRes.data && squadRes.data) {
        const composition = {
          minSquadSize: Number(sessRes.data.min_squad_size ?? 1),
          minPoolAPlayers: sessRes.data.min_pool_a_players === null || sessRes.data.min_pool_a_players === void 0 ? null : Number(sessRes.data.min_pool_a_players),
          minPoolBPlayers: Number(sessRes.data.min_pool_b_players ?? 0)
        };
        const mappedMembers = squadRes.data.map((sm) => ({
          teamId: sm.team_id,
          isCaptain: sm.acquisition_type === "captain",
          isRetained: sm.acquisition_type === "retained",
          pool: sm.player?.pool === "Pool B" ? "Pool B" : "Pool A"
        }));
        for (const team of balRes.data) {
          const counts = computeTeamSquadCounts(team.team_id, mappedMembers);
          const reserved = calculateReservedPurse(composition, counts, poolBCfg.basePrice);
          const remaining = Number(team.remaining_purse);
          if (remaining < reserved) {
            return {
              status: 400,
              body: {
                error: `Pool B base price \u20B9${poolBCfg.basePrice.toLocaleString("en-IN")} rejected: Team ${team.team_name} has remaining purse \u20B9${remaining.toLocaleString("en-IN")}, below required reserve \u20B9${reserved.toLocaleString("en-IN")}.`
              }
            };
          }
        }
      }
    }
    const rows = configurations.map((c) => ({
      session_id: sessionId,
      pool_name: c.poolName,
      base_price: c.basePrice,
      min_bid_increment: c.minBidIncrement,
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    }));
    const { data: upserted, error: upsertErr } = await client.from("pool_configurations").upsert(rows, { onConflict: "session_id,pool_name" }).select();
    if (upsertErr) {
      return {
        status: 400,
        body: { error: upsertErr.message || "Failed to save pool configurations." }
      };
    }
    return {
      status: 200,
      body: {
        status: "success",
        configurations: upserted || []
      }
    };
  } catch (err) {
    console.error("[PoolRoutes] Unexpected error in handleUpdatePoolConfigurations:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error updating pool configurations." }
    };
  }
}

// src/server/routes/bootstrapRoutes.ts
async function handleGetBootstrap(authHeader) {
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
            initialPursePerTeam: 1e5,
            minSquadSize: 1,
            minPoolAPlayers: null,
            minPoolBPlayers: 0,
            exactPoolAAllocation: false
          }
        }
      };
    }
    if (sessionRes.status !== 200) {
      recordDbTiming(performance.now() - t0);
      return sessionRes;
    }
    const session = sessionRes.body.session;
    const sessionId = session.id;
    const [
      balancesRes,
      squadsRes,
      activeLotRes,
      playersRes,
      stagingRes,
      historyRes,
      poolConfigsRes,
      setupSettingsRes
    ] = await Promise.all([
      handleGetTeamPurseBalances(sessionId),
      handleGetSquadMembers(sessionId, null),
      handleGetActiveLot(sessionId).catch(() => ({ status: 200, body: { lot: null } })),
      handleGetPlayers(sessionId, null, authHeader),
      handleGetPlayers(sessionId, "staging", authHeader).catch(() => ({
        status: 200,
        body: { players: [] }
      })),
      handleGetLotHistory(sessionId),
      handleGetPoolConfigurations(sessionId),
      handleGetSetupSettings().catch(() => ({
        status: 200,
        body: {
          initialPursePerTeam: 1e5,
          minSquadSize: 1,
          minPoolAPlayers: null,
          minPoolBPlayers: 0,
          exactPoolAAllocation: false
        }
      }))
    ]);
    recordDbTiming(performance.now() - t0);
    const requiredChecks = [
      { name: "balances", res: balancesRes },
      { name: "squads", res: squadsRes },
      { name: "players", res: playersRes },
      { name: "history", res: historyRes },
      { name: "poolConfigs", res: poolConfigsRes }
    ];
    for (const check of requiredChecks) {
      if (check.res.status !== 200) {
        return {
          status: check.res.status || 500,
          body: {
            error: check.res.body?.error || `Failed to load required auction bootstrap section: ${check.name}.`
          }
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
        setupSettings: setupSettingsRes.status === 200 ? setupSettingsRes.body : {
          initialPursePerTeam: 1e5,
          minSquadSize: 1,
          minPoolAPlayers: null,
          minPoolBPlayers: 0,
          exactPoolAAllocation: false
        }
      }
    };
  } catch (err) {
    recordDbTiming(performance.now() - t0);
    console.error("[BootstrapRoutes] Unexpected error in handleGetBootstrap:", err);
    return {
      status: 500,
      body: { error: err.message || "Internal server error loading auction bootstrap state." }
    };
  }
}

// src/server/router.ts
function parseBody(req, maxBytes = 1e6) {
  const preParsed = req.body;
  if (req.readableEnded && preParsed !== void 0) {
    if (typeof preParsed === "string") {
      if (!preParsed.trim()) return Promise.resolve({});
      try {
        return Promise.resolve(JSON.parse(preParsed));
      } catch {
        return Promise.reject(new Error("Invalid JSON payload"));
      }
    }
    return Promise.resolve(preParsed ?? {});
  }
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
      if (body.length > maxBytes) {
        req.destroy();
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(new Error("Invalid JSON payload"));
      }
    });
    req.on("error", reject);
  });
}
var DEFAULT_ALLOWED_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];
function getAllowedCorsOrigins() {
  const raw = process.env.CORS_ALLOWED_ORIGINS;
  const vercelOrigins = [
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "",
    process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : ""
  ].filter(Boolean);
  if (!raw || !raw.trim()) {
    return Array.from(/* @__PURE__ */ new Set([...DEFAULT_ALLOWED_ORIGINS, ...vercelOrigins]));
  }
  const parsed = raw.split(",").map((o) => o.trim()).filter(Boolean);
  return parsed.length > 0 ? parsed : Array.from(/* @__PURE__ */ new Set([...DEFAULT_ALLOWED_ORIGINS, ...vercelOrigins]));
}
function buildCorsHeaders(origin) {
  const headers = {
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization"
  };
  if (origin && getAllowedCorsOrigins().includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}
function sendResponse(res, statusCode, data, origin, headers = {}, timings, reqMeta) {
  let normalizedData = data;
  if (statusCode >= 400 && data && typeof data === "object") {
    let updated = false;
    const nextData = { ...data };
    if (typeof data.error === "string") {
      const rawMsg = data.error;
      const friendlyMsg = sanitizeUserFacingError(rawMsg);
      if (friendlyMsg !== rawMsg) {
        console.warn(`[OSL API Sanitized Error ${statusCode}]`, rawMsg);
        nextData.error = friendlyMsg;
        updated = true;
      }
    }
    if (statusCode >= 500 && typeof data.message === "string") {
      console.warn(`[OSL API Sanitized 5xx Message ${statusCode}]`, data.message);
      nextData.message = "An unexpected server error occurred.";
      updated = true;
    }
    if (updated) {
      normalizedData = nextData;
    }
  }
  const payload = JSON.stringify(normalizedData);
  const byteLength = Buffer.byteLength(payload);
  const timingHeaders = {};
  if (timings) {
    timingHeaders["Server-Timing"] = buildServerTimingHeader(timings);
    const totalMs = Math.max(0, performance.now() - timings.startTime);
    if (reqMeta) {
      console.log(
        JSON.stringify({
          type: "osl_api_timing",
          method: reqMeta.method,
          path: reqMeta.pathname,
          status: statusCode,
          totalMs: Number(totalMs.toFixed(1)),
          authMs: Number(timings.authMs.toFixed(1)),
          authCacheHit: Boolean(timings.authCacheHit),
          dbMs: Number(timings.dbMs.toFixed(1)),
          bytes: byteLength
        })
      );
    }
  }
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Content-Length": byteLength,
    ...buildCorsHeaders(origin),
    ...timingHeaders,
    ...headers
  });
  res.end(payload);
}
async function handleApiRequest(req, res) {
  const { promise } = runWithRequestTiming(async () => {
    const host = req.headers.host || "localhost";
    const reqUrl = new URL(req.url || "/", `http://${host}`);
    const pathname = reqUrl.pathname.replace(/\/+$/, "") || "/";
    const method = (req.method || "GET").toUpperCase();
    const authHeader = req.headers.authorization;
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : void 0;
    const reply = (statusCode, data) => sendResponse(res, statusCode, data, origin, {}, getRequestTimings(), { method, pathname });
    console.log(`[OSL API] ${method} ${pathname}${reqUrl.search}`);
    if (method === "OPTIONS") {
      res.writeHead(204, {
        ...buildCorsHeaders(origin),
        "Access-Control-Max-Age": "86400"
      });
      res.end();
      return;
    }
    try {
      if (pathname === "/api/bootstrap" && method === "GET") {
        const result = await handleGetBootstrap(authHeader);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/health" && method === "GET") {
        reply(200, {
          status: "healthy",
          timestamp: (/* @__PURE__ */ new Date()).toISOString(),
          service: "OSL Auctioneer Backend API"
        });
        return;
      }
      if ((pathname === "/api/sessions/active" || pathname === "/api/auction/active-session") && method === "GET") {
        const result = await handleGetActiveSession();
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/teams/balances" && method === "GET") {
        const sessionId = reqUrl.searchParams.get("sessionId");
        const result = await handleGetTeamPurseBalances(sessionId);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/teams/squads" && method === "GET") {
        const sessionId = reqUrl.searchParams.get("sessionId");
        const teamId = reqUrl.searchParams.get("teamId");
        const result = await handleGetSquadMembers(sessionId, teamId);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/teams" && method === "GET") {
        const includeInactive = reqUrl.searchParams.get("includeInactive") === "true";
        const result = await handleGetTeams(includeInactive);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/teams" && method === "POST") {
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleCreateTeam(body, authHeader);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/lots/active" && method === "GET") {
        const sessionId = reqUrl.searchParams.get("sessionId");
        const result = await handleGetActiveLot(sessionId);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/lots/draw" && method === "POST") {
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const sessionId = body?.sessionId || reqUrl.searchParams.get("sessionId");
        const result = await handleDrawNextPlayer(sessionId, authHeader);
        reply(result.status, result.body);
        return;
      }
      const soldLotMatch = pathname.match(/^\/api\/lots\/([0-9a-fA-F-]+)\/sold$/);
      if (soldLotMatch && method === "POST") {
        const lotId = soldLotMatch[1];
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleMarkLotSold(lotId, body, authHeader);
        reply(result.status, result.body);
        return;
      }
      const unsoldLotMatch = pathname.match(/^\/api\/lots\/([0-9a-fA-F-]+)\/unsold$/);
      if (unsoldLotMatch && method === "POST") {
        const lotId = unsoldLotMatch[1];
        const result = await handleMarkLotUnsold(lotId, authHeader);
        reply(result.status, result.body);
        return;
      }
      const bidLotMatch = pathname.match(/^\/api\/lots\/([0-9a-fA-F-]+)\/bid$/);
      if (bidLotMatch && method === "POST") {
        const lotId = bidLotMatch[1];
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleRecordBid(lotId, body, authHeader);
        reply(result.status, result.body);
        return;
      }
      const undoBidLotMatch = pathname.match(/^\/api\/lots\/([0-9a-fA-F-]+)\/undo-bid$/);
      if (undoBidLotMatch && method === "POST") {
        const lotId = undoBidLotMatch[1];
        const result = await handleUndoLastBid(lotId, authHeader);
        reply(result.status, result.body);
        return;
      }
      const patchTeamMatch = pathname.match(/^\/api\/teams\/([0-9a-fA-F-]+)$/);
      if (patchTeamMatch && method === "PATCH") {
        const teamId = patchTeamMatch[1];
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleUpdateTeam(teamId, body, authHeader);
        reply(result.status, result.body);
        return;
      }
      if (patchTeamMatch && method === "DELETE") {
        const sessionId = reqUrl.searchParams.get("sessionId");
        const result = await handleRemoveTeam(patchTeamMatch[1], sessionId, authHeader);
        reply(result.status, result.body);
        return;
      }
      const restoreTeamMatch = pathname.match(/^\/api\/teams\/([0-9a-fA-F-]+)\/restore$/);
      if (restoreTeamMatch && method === "POST") {
        const sessionId = reqUrl.searchParams.get("sessionId");
        const result = await handleRestoreTeam(restoreTeamMatch[1], sessionId, authHeader);
        reply(result.status, result.body);
        return;
      }
      const addRetainedMatch = pathname.match(/^\/api\/teams\/([0-9a-fA-F-]+)\/retained$/);
      if (addRetainedMatch && method === "POST") {
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleAddRetainedPlayer(addRetainedMatch[1], body, authHeader);
        reply(result.status, result.body);
        return;
      }
      const removeRetainedMatch = pathname.match(
        /^\/api\/teams\/([0-9a-fA-F-]+)\/retained\/([0-9a-fA-F-]+)$/
      );
      if (removeRetainedMatch && method === "DELETE") {
        const sessionId = reqUrl.searchParams.get("sessionId");
        const result = await handleRemoveRetainedPlayer(
          removeRetainedMatch[1],
          removeRetainedMatch[2],
          sessionId,
          authHeader
        );
        reply(result.status, result.body);
        return;
      }
      const captainPhotoMatch = pathname.match(/^\/api\/teams\/([0-9a-fA-F-]+)\/captain-photo$/);
      if (captainPhotoMatch && method === "POST") {
        let body;
        try {
          body = await parseBody(req, 8 * 1024 * 1024);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleUploadCaptainPhoto(captainPhotoMatch[1], body, authHeader);
        reply(result.status, result.body);
        return;
      }
      const teamLogoMatch = pathname.match(/^\/api\/teams\/([0-9a-fA-F-]+)\/logo$/);
      if (teamLogoMatch && method === "POST") {
        let body;
        try {
          body = await parseBody(req, 8 * 1024 * 1024);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleUploadTeamLogo(teamLogoMatch[1], body, authHeader);
        reply(result.status, result.body);
        return;
      }
      if (teamLogoMatch && method === "DELETE") {
        const result = await handleRemoveTeamLogo(teamLogoMatch[1], authHeader);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/admin/captains" && method === "GET") {
        const result = await handleGetCaptains(authHeader);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/admin/captains" && method === "POST") {
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleProvisionCaptain(body, authHeader);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/lots/history" && method === "GET") {
        const sessionId = reqUrl.searchParams.get("sessionId");
        const result = await handleGetLotHistory(sessionId);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/players" && method === "GET") {
        const sessionId = reqUrl.searchParams.get("sessionId");
        const scope = reqUrl.searchParams.get("scope");
        const result = await handleGetPlayers(sessionId, scope, authHeader);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/players" && method === "POST") {
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleCreatePlayer(body, authHeader);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/players/emergency-reset" && method === "POST") {
        const result = await handleEmergencyRemoveStagedPlayers(authHeader);
        reply(result.status, result.body);
        return;
      }
      const playerMatch = pathname.match(/^\/api\/players\/([0-9a-fA-F-]+)$/);
      if (playerMatch && method === "PATCH") {
        const playerId = playerMatch[1];
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleUpdatePlayer(playerId, body, authHeader);
        reply(result.status, result.body);
        return;
      }
      if (playerMatch && method === "DELETE") {
        const playerId = playerMatch[1];
        const result = await handleDeletePlayer(playerId, authHeader);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/pool-configurations" && method === "GET") {
        const sessionId = reqUrl.searchParams.get("sessionId");
        const result = await handleGetPoolConfigurations(sessionId);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/pool-configurations" && method === "PUT") {
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleUpdatePoolConfigurations(body, authHeader);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/sessions/new" && method === "POST") {
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleCreateAndStartNewSession(body, authHeader);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/sessions/reset-all" && method === "POST") {
        const result = await handleResetEntireAuctionData(authHeader);
        reply(result.status, result.body);
        return;
      }
      const startSessionMatch = pathname.match(/^\/api\/sessions\/([0-9a-fA-F-]+)\/start$/);
      if (startSessionMatch && method === "POST") {
        const result = await handleStartSession(startSessionMatch[1], authHeader);
        reply(result.status, result.body);
        return;
      }
      const pauseSessionMatch = pathname.match(/^\/api\/sessions\/([0-9a-fA-F-]+)\/pause$/);
      if (pauseSessionMatch && method === "POST") {
        const result = await handlePauseSession(pauseSessionMatch[1], authHeader);
        reply(result.status, result.body);
        return;
      }
      const resumeSessionMatch = pathname.match(/^\/api\/sessions\/([0-9a-fA-F-]+)\/resume$/);
      if (resumeSessionMatch && method === "POST") {
        const result = await handleResumeSession(resumeSessionMatch[1], authHeader);
        reply(result.status, result.body);
        return;
      }
      const stopSessionMatch = pathname.match(/^\/api\/sessions\/([0-9a-fA-F-]+)\/stop$/);
      if (stopSessionMatch && method === "POST") {
        const result = await handleStopSession(stopSessionMatch[1], authHeader);
        reply(result.status, result.body);
        return;
      }
      const transitionSessionMatch = pathname.match(/^\/api\/sessions\/([0-9a-fA-F-]+)\/transition$/);
      if (transitionSessionMatch && method === "POST") {
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleTransitionStage(transitionSessionMatch[1], body, authHeader);
        reply(result.status, result.body);
        return;
      }
      const squadCompositionMatch = pathname.match(
        /^\/api\/sessions\/([0-9a-fA-F-]+)\/squad-composition$/
      );
      if (squadCompositionMatch && method === "PATCH") {
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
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
      if (pathname === "/api/setup/settings" && method === "GET") {
        const result = await handleGetSetupSettings();
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/setup/settings" && method === "PATCH") {
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleUpdateSetupSettings(body, authHeader);
        reply(result.status, result.body);
        return;
      }
      if (pathname === "/api/setup/squad-composition" && method === "PATCH") {
        let body;
        try {
          body = await parseBody(req);
        } catch (err) {
          reply(400, { error: err.message || "Invalid JSON body" });
          return;
        }
        const result = await handleUpdateSetupSquadComposition(body, authHeader);
        reply(result.status, result.body);
        return;
      }
      reply(404, {
        error: "Not Found",
        message: `API endpoint '${method} ${pathname}' does not exist on this server.`
      });
    } catch (err) {
      console.error(`[API Router Error] Unhandled exception on ${method} ${pathname}:`, err);
      reply(500, {
        error: "Internal Server Error",
        message: "An unexpected server error occurred."
      });
    }
  });
  await promise;
}

// src/server/vercelHandler.ts
var config = {
  api: {
    bodyParser: false
  }
};
function normalizeVercelRequestUrl(rawUrl) {
  const url = new URL(rawUrl || "/", "http://localhost");
  const rewrittenPath = url.searchParams.get("__path");
  url.searchParams.delete("__path");
  if (rewrittenPath !== null && (url.pathname === "/api/index.mjs" || url.pathname === "/api/index")) {
    const cleanSubpath = rewrittenPath.replace(/^\/+/, "");
    url.pathname = cleanSubpath ? `/api/${cleanSubpath}` : "/api";
  }
  const search = url.searchParams.toString();
  return search ? `${url.pathname}?${search}` : url.pathname;
}
async function handler(req, res) {
  req.url = normalizeVercelRequestUrl(req.url);
  await handleApiRequest(req, res);
}
export {
  config,
  handler as default
};
