import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Behavioral harness modeling the desired vs. current auth session & role-cache
 * lifecycle to verify all 7 intermittent-denial scenarios deterministically.
 */
type VerificationOutcome =
  | { status: 'admin' }
  | { status: 'captain'; teamId: string }
  | { status: 'denied' }
  | { status: 'error'; reason: string };

type AuthEvent = 'INITIAL_SESSION' | 'SIGNED_IN' | 'TOKEN_REFRESHED' | 'SIGNED_OUT' | 'USER_UPDATED';

function createAuthStateMachine(
  verifyFn: (userId: string, event: AuthEvent) => Promise<VerificationOutcome>
) {
  let reqId = 0;
  let status:
    | 'loading'
    | 'unauthenticated'
    | 'authenticated_admin'
    | 'authenticated_captain'
    | 'authenticated_non_admin'
    | 'error' = 'loading';
  let isAdmin = false;
  let roleCache: { userId: string; isAdmin: boolean; teamId: string | null } | null = null;

  const applySession = async (userId: string | null, event: AuthEvent) => {
    const currentReqId = ++reqId;

    if (!userId || event === 'SIGNED_OUT') {
      roleCache = null;
      isAdmin = false;
      status = 'unauthenticated';
      return { status, isAdmin };
    }

    // Only reuse cached POSITIVE verification on TOKEN_REFRESHED (never cache transient errors or denials across refreshes)
    if (
      event === 'TOKEN_REFRESHED' &&
      roleCache &&
      roleCache.userId === userId &&
      (roleCache.isAdmin || roleCache.teamId !== null)
    ) {
      isAdmin = roleCache.isAdmin;
      status = roleCache.isAdmin ? 'authenticated_admin' : 'authenticated_captain';
      return { status, isAdmin };
    }

    const outcome = await verifyFn(userId, event);
    // Drop stale out-of-order responses
    if (currentReqId !== reqId) {
      return { status, isAdmin, superseded: true };
    }

    if (outcome.status === 'admin') {
      roleCache = { userId, isAdmin: true, teamId: null };
      isAdmin = true;
      status = 'authenticated_admin';
    } else if (outcome.status === 'captain') {
      roleCache = { userId, isAdmin: false, teamId: outcome.teamId };
      isAdmin = false;
      status = 'authenticated_captain';
    } else if (outcome.status === 'denied') {
      roleCache = null;
      isAdmin = false;
      status = 'authenticated_non_admin';
    } else {
      // Transient RPC/network error MUST NOT be cached as a denial
      roleCache = null;
      isAdmin = false;
      status = 'error';
    }

    return { status, isAdmin };
  };

  return {
    applySession,
    getState: () => ({ status, isAdmin, roleCache }),
  };
}

test('1. Initial session restoration with existing super_admin succeeds', async () => {
  const sm = createAuthStateMachine(async () => ({ status: 'admin' }));
  const res = await sm.applySession('uuid-super-admin', 'INITIAL_SESSION');
  assert.equal(res.status, 'authenticated_admin');
  assert.equal(res.isAdmin, true);
});

test('2. Administrator verification during session initialization settles to authenticated_admin', async () => {
  let calls = 0;
  const sm = createAuthStateMachine(async () => {
    calls += 1;
    return { status: 'admin' };
  });

  const res = await sm.applySession('uuid-super-admin', 'INITIAL_SESSION');
  assert.equal(calls, 1);
  assert.equal(res.status, 'authenticated_admin');
});

test('3. Successful TOKEN_REFRESHED preserves verified admin without redundant denial', async () => {
  let calls = 0;
  const sm = createAuthStateMachine(async () => {
    calls += 1;
    return { status: 'admin' };
  });

  await sm.applySession('uuid-super-admin', 'INITIAL_SESSION');
  assert.equal(calls, 1);

  const refreshed = await sm.applySession('uuid-super-admin', 'TOKEN_REFRESHED');
  assert.equal(calls, 1, 'Expected cached positive admin state to be reused on TOKEN_REFRESHED');
  assert.equal(refreshed.status, 'authenticated_admin');
  assert.equal(refreshed.isAdmin, true);
});

test('4. Concurrent verification requests ignore stale earlier response', async () => {
  let callIndex = 0;
  let resolveFirst!: (val: VerificationOutcome) => void;

  const sm = createAuthStateMachine(async () => {
    callIndex += 1;
    if (callIndex === 1) {
      return new Promise<VerificationOutcome>((resolve) => {
        resolveFirst = resolve;
      });
    }
    return { status: 'admin' };
  });

  const p1 = sm.applySession('uuid-super-admin', 'INITIAL_SESSION');
  const p2 = sm.applySession('uuid-super-admin', 'SIGNED_IN');

  const r2 = await p2;
  assert.equal(r2.status, 'authenticated_admin');

  // Stale first request finishes late with a failure/denial — MUST NOT overwrite newer admin state
  resolveFirst({ status: 'denied' });
  const r1 = await p1;
  assert.equal(r1.superseded, true);
  assert.equal(sm.getState().status, 'authenticated_admin');
  assert.equal(sm.getState().isAdmin, true);
});

test('5. Transient RPC failure produces error state instead of caching denial, and TOKEN_REFRESHED recovers', async () => {
  let attempt = 0;
  const sm = createAuthStateMachine(async () => {
    attempt += 1;
    if (attempt === 1) {
      return { status: 'error', reason: 'Temporary RPC timeout' };
    }
    return { status: 'admin' };
  });

  const first = await sm.applySession('uuid-super-admin', 'INITIAL_SESSION');
  assert.equal(first.status, 'error');
  assert.equal(first.isAdmin, false);
  assert.equal(sm.getState().roleCache, null);

  // Subsequent TOKEN_REFRESHED MUST re-verify and recover to authenticated_admin
  const second = await sm.applySession('uuid-super-admin', 'TOKEN_REFRESHED');
  assert.equal(second.status, 'authenticated_admin');
  assert.equal(second.isAdmin, true);
});

test('6. Re-login after an earlier verification failure restores admin access', async () => {
  let failOnce = true;
  const sm = createAuthStateMachine(async () => {
    if (failOnce) {
      failOnce = false;
      return { status: 'error', reason: 'JWT expired before refresh' };
    }
    return { status: 'admin' };
  });

  const initial = await sm.applySession('uuid-super-admin', 'INITIAL_SESSION');
  assert.equal(initial.status, 'error');

  await sm.applySession(null, 'SIGNED_OUT');
  assert.equal(sm.getState().status, 'unauthenticated');

  const reLogin = await sm.applySession('uuid-super-admin', 'SIGNED_IN');
  assert.equal(reLogin.status, 'authenticated_admin');
  assert.equal(reLogin.isAdmin, true);
});

test('7. Genuine unauthorized accounts remain blocked on both initial load and TOKEN_REFRESHED', async () => {
  const sm = createAuthStateMachine(async () => ({ status: 'denied' }));

  const first = await sm.applySession('uuid-random-user', 'INITIAL_SESSION');
  assert.equal(first.status, 'authenticated_non_admin');
  assert.equal(first.isAdmin, false);

  const refreshed = await sm.applySession('uuid-random-user', 'TOKEN_REFRESHED');
  assert.equal(refreshed.status, 'authenticated_non_admin');
  assert.equal(refreshed.isAdmin, false);
});
