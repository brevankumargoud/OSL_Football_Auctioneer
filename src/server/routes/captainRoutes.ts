import { z } from 'zod';
import {
  getServiceRoleSupabase,
  getAuthenticatedServerSupabase,
  isServiceRoleConfigured,
} from '../db.ts';
import { verifyUserAuth } from '../auth.ts';

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isDuplicateEmailError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toLowerCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    code === 'email_exists' ||
    err.status === 422 ||
    msg.includes('already been registered') ||
    msg.includes('already exists') ||
    msg.includes('duplicate key')
  );
}

async function findAuthUserIdByEmail(normalizedEmail: string): Promise<string | null> {
  const adminClient = getServiceRoleSupabase();
  // 1. Fast path: lookup in app_captain_users (indexed unique email)
  const { data: capRow } = await adminClient
    .from('app_captain_users')
    .select('user_id')
    .ilike('email', normalizedEmail)
    .maybeSingle();

  if (capRow?.user_id) {
    return capRow.user_id;
  }

  // 2. Fallback: scan Supabase Auth users for orphaned / previous-session accounts
  const perPage = 200;
  for (let page = 1; page <= 25; page++) {
    const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage });
    if (error || !data?.users?.length) {
      return null;
    }
    const matched = data.users.find(
      (u) => (u.email || '').trim().toLowerCase() === normalizedEmail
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

async function checkAdminUserConflict(userId: string): Promise<boolean> {
  const adminClient = getServiceRoleSupabase();
  const { data: adminConflict } = await adminClient
    .from('app_admin_users')
    .select('user_id')
    .eq('user_id', userId)
    .maybeSingle();
  return Boolean(adminConflict);
}

async function findActiveTeamConflict(
  userId: string,
  normalizedEmail: string,
  targetTeamId: string
): Promise<string | null> {
  const adminClient = getServiceRoleSupabase();
  const [{ data: byUser }, { data: byEmail }] = await Promise.all([
    adminClient
      .from('app_captain_users')
      .select('team_id, teams!inner(id, name, is_active)')
      .eq('user_id', userId)
      .neq('team_id', targetTeamId)
      .maybeSingle(),
    adminClient
      .from('app_captain_users')
      .select('team_id, teams!inner(id, name, is_active)')
      .ilike('email', normalizedEmail)
      .neq('team_id', targetTeamId)
      .maybeSingle(),
  ]);

  for (const row of [byUser, byEmail]) {
    const teamRel = Array.isArray((row as any)?.teams)
      ? (row as any).teams[0]
      : (row as any)?.teams;
    if (teamRel?.is_active === true) {
      return teamRel.name || 'another active team';
    }
  }

  return null;
}

const provisionCaptainSchema = z.object({
  teamId: z.string().regex(uuidRegex, 'Valid teamId UUID is required.'),
  email: z.string().trim().email('A valid email address is required.'),
  password: z
    .string()
    .min(8, 'Captain password must be at least 8 characters long.')
    .max(128, 'Password exceeds maximum length.'),
});

/**
 * GET /api/admin/captains
 * Administrator-only endpoint returning all active teams and their captain account provisioning status.
 * Never exposes passwords or auth secrets.
 */
export async function handleGetCaptains(
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: 'Unauthorized: Authentication required.' } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: 'Forbidden: Administrator privileges required.' } };
  }

  const token = authHeader!.replace(/^Bearer\s+/i, '').trim();
  const client = getAuthenticatedServerSupabase(token);

  try {
    const [teamsRes, capRes] = await Promise.all([
      client.from('teams').select('id, name, short_code, captain_name, captain_photo_path').order('name'),
      client.from('app_captain_users').select('user_id, team_id, email, captain_name, granted_at'),
    ]);

    if (teamsRes.error) {
      return { status: 500, body: { error: teamsRes.error.message } };
    }

    const capByTeam = new Map<string, any>();
    for (const row of capRes.data || []) {
      capByTeam.set(row.team_id, row);
    }

    const captains = (teamsRes.data || []).map((t: any) => {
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
        grantedAt: cap?.granted_at || null,
      };
    });

    return {
      status: 200,
      body: {
        captains,
        provisioningEnabled: isServiceRoleConfigured(),
      },
    };
  } catch (err: any) {
    return { status: 500, body: { error: err.message || 'Failed to load captain accounts.' } };
  }
}

/**
 * POST /api/admin/captains
 * Administrator-only endpoint to create or update a captain's Supabase Auth account
 * and bind it permanently to the specified franchise in `app_captain_users`.
 */
export async function handleProvisionCaptain(
  rawBody: any,
  authHeader?: string | null
): Promise<{ status: number; body: any }> {
  const auth = await verifyUserAuth(authHeader);
  if (!auth.authenticated || !auth.user) {
    return { status: 401, body: { error: 'Unauthorized: Authentication required.' } };
  }
  if (!auth.user.isAdmin) {
    return { status: 403, body: { error: 'Forbidden: Administrator privileges required.' } };
  }

  const parsed = provisionCaptainSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: { error: parsed.error.issues[0]?.message || 'Validation Error' },
    };
  }

  if (!isServiceRoleConfigured()) {
    return {
      status: 503,
      body: {
        error:
          'Server-side captain provisioning requires SUPABASE_SERVICE_ROLE_KEY to be configured in the server environment.',
      },
    };
  }

  const adminClient = getServiceRoleSupabase();
  const { teamId, email, password } = parsed.data;
  const normalizedEmail = email.toLowerCase();

  try {
    const { data: team, error: teamErr } = await adminClient
      .from('teams')
      .select('id, name, captain_name')
      .eq('id', teamId)
      .single();

    if (teamErr || !team) {
      return { status: 404, body: { error: 'Team not found.' } };
    }

    const { data: existingCap } = await adminClient
      .from('app_captain_users')
      .select('user_id, email')
      .eq('team_id', teamId)
      .maybeSingle();

    const captainAuthPayload = {
      email: normalizedEmail,
      password,
      email_confirm: true,
      app_metadata: { role: 'captain', team_id: team.id },
      user_metadata: { captain_name: team.captain_name, team_name: team.name },
    };

    const reusePreviousSessionUser = async (): Promise<{
      userId?: string;
      error?: { status: number; message: string };
    }> => {
      const existingUserId = await findAuthUserIdByEmail(normalizedEmail);
      if (!existingUserId) {
        return {
          error: {
            status: 400,
            message: 'An account with this email already exists, but could not be located for reassignment.',
          },
        };
      }

      // Never allow reassigning an administrator account as a captain
      if (await checkAdminUserConflict(existingUserId)) {
        return {
          error: {
            status: 409,
            message: 'Cannot assign an administrator account as a team captain.',
          },
        };
      }

      // Allow reusing emails from previous/inactive sessions, but guard against
      // colliding with another currently active team in the upcoming setup.
      const activeTeamName = await findActiveTeamConflict(
        existingUserId,
        normalizedEmail,
        team.id
      );
      if (activeTeamName) {
        return {
          error: {
            status: 409,
            message: `This email is already assigned to active team "${activeTeamName}" in the current setup.`,
          },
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
            message: reassignErr?.message || 'Failed to update existing captain Auth account.',
          },
        };
      }

      return { userId: reassigned.user.id };
    };

    let userId: string;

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
              body: { error: reused.error?.message || 'Failed to reuse captain Auth account.' },
            };
          }
          userId = reused.userId;
        } else {
          return {
            status: 400,
            body: { error: updateErr?.message || 'Failed to update captain Auth account.' },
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
              body: { error: reused.error?.message || 'Failed to reuse captain Auth account.' },
            };
          }
          userId = reused.userId;
        } else {
          return {
            status: 400,
            body: { error: createErr?.message || 'Failed to create captain Auth account.' },
          };
        }
      } else {
        userId = created.user.id;
      }
    }

    // Prevent an administrator account from ever being bound as a captain
    if (await checkAdminUserConflict(userId)) {
      return {
        status: 409,
        body: { error: 'Cannot assign an administrator account as a team captain.' },
      };
    }

    // Clear stale bindings from previous/inactive sessions so unique constraints
    // on `user_id` (PK) and `email` (UNIQUE) never block rebinding to the new team.
    await adminClient
      .from('app_captain_users')
      .delete()
      .eq('user_id', userId)
      .neq('team_id', team.id);

    await adminClient
      .from('app_captain_users')
      .delete()
      .ilike('email', normalizedEmail)
      .neq('team_id', team.id);

    const { error: upsertErr } = await adminClient
      .from('app_captain_users')
      .upsert(
        {
          user_id: userId,
          team_id: team.id,
          email: normalizedEmail,
          captain_name: team.captain_name,
        },
        { onConflict: 'team_id' }
      );

    if (upsertErr) {
      return {
        status: 400,
        body: { error: upsertErr.message || 'Failed to register captain team binding.' },
      };
    }

    return {
      status: 200,
      body: {
        status: 'success',
        captain: {
          userId,
          teamId: team.id,
          teamName: team.name,
          captainName: team.captain_name,
          email: normalizedEmail,
        },
      },
    };
  } catch (err: any) {
    return {
      status: 500,
      body: { error: err.message || 'Internal server error provisioning captain account.' },
    };
  }
}
