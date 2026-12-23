import { z } from 'zod';
import { serverSupabase, getAuthenticatedServerSupabase } from '../db.ts';
import { verifyUserAuth } from '../auth.ts';

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
        provisioningEnabled: Boolean((process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()),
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

  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!serviceRoleKey) {
    return {
      status: 503,
      body: {
        error:
          'Server-side captain provisioning requires SUPABASE_SERVICE_ROLE_KEY to be configured in the server environment.',
      },
    };
  }

  const { teamId, email, password } = parsed.data;
  const normalizedEmail = email.toLowerCase();

  try {
    const { data: team, error: teamErr } = await serverSupabase
      .from('teams')
      .select('id, name, captain_name')
      .eq('id', teamId)
      .single();

    if (teamErr || !team) {
      return { status: 404, body: { error: 'Team not found.' } };
    }

    const { data: existingCap } = await serverSupabase
      .from('app_captain_users')
      .select('user_id, email')
      .eq('team_id', teamId)
      .maybeSingle();

    let userId: string;

    if (existingCap?.user_id) {
      const { data: updated, error: updateErr } = await serverSupabase.auth.admin.updateUserById(
        existingCap.user_id,
        {
          email: normalizedEmail,
          password,
          email_confirm: true,
          app_metadata: { role: 'captain', team_id: team.id },
          user_metadata: { captain_name: team.captain_name, team_name: team.name },
        }
      );

      if (updateErr || !updated?.user) {
        return {
          status: 400,
          body: { error: updateErr?.message || 'Failed to update captain Auth account.' },
        };
      }
      userId = updated.user.id;
    } else {
      const { data: created, error: createErr } = await serverSupabase.auth.admin.createUser({
        email: normalizedEmail,
        password,
        email_confirm: true,
        app_metadata: { role: 'captain', team_id: team.id },
        user_metadata: { captain_name: team.captain_name, team_name: team.name },
      });

      if (createErr || !created?.user) {
        return {
          status: 400,
          body: { error: createErr?.message || 'Failed to create captain Auth account.' },
        };
      }
      userId = created.user.id;
    }

    // Prevent an administrator account from ever being bound as a captain
    const { data: adminConflict } = await serverSupabase
      .from('app_admin_users')
      .select('user_id')
      .eq('user_id', userId)
      .maybeSingle();

    if (adminConflict) {
      return {
        status: 409,
        body: { error: 'Cannot assign an administrator account as a team captain.' },
      };
    }

    const { error: upsertErr } = await serverSupabase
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
