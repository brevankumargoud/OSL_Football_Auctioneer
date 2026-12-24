/**
 * Translates raw PostgreSQL / PostgREST / Supabase technical errors into clean,
 * domain-friendly messages so raw database internals are never exposed in the UI.
 */
export function sanitizeUserFacingError(
  rawError: unknown,
  fallback = 'An unexpected operation error occurred. Please try again.'
): string {
  const message =
    typeof rawError === 'string'
      ? rawError.trim()
      : rawError instanceof Error
      ? rawError.message.trim()
      : typeof (rawError as any)?.error === 'string'
      ? String((rawError as any).error).trim()
      : typeof (rawError as any)?.message === 'string'
      ? String((rawError as any).message).trim()
      : '';

  if (!message) {
    return fallback;
  }

  const lower = message.toLowerCase();

  if (lower.includes('uq_players_session_name_ci')) {
    return 'A player or captain with this name already exists in this auction session. Please enter a unique name for every player, captain, and retained player.';
  }

  if (lower.includes('uq_staging_players_name_ci')) {
    return 'A player with this name already exists in the staged list. Please enter a unique name.';
  }

  if (
    lower.includes('uq_teams_name') ||
    lower.includes('uq_teams_active_name_ci') ||
    lower.includes('uq_session_teams_session_name_ci')
  ) {
    return 'This team name is already used by another team in the current session. Please enter a unique team name.';
  }

  if (
    lower.includes('uq_teams_short_code') ||
    lower.includes('uq_teams_active_short_code_ci')
  ) {
    return 'This team short code is already used by another team in the current session. Please choose a different short code.';
  }

  if (lower.includes('duplicate key value violates unique constraint')) {
    return 'This entry duplicates an existing record. Please enter a unique name.';
  }

  if (lower.includes('requires a where clause')) {
    return 'This data operation could not be completed safely. Please contact the administrator.';
  }

  if (lower.includes('violates foreign key constraint')) {
    return 'This record is linked to active or historical auction data and cannot be removed or altered.';
  }

  if (lower.includes('violates check constraint')) {
    return 'One or more entered values are outside the permitted auction rules.';
  }

  if (lower.includes('null value in column')) {
    if (lower.includes('session_teams')) {
      return 'The application configuration is out of sync with the database. Please apply the latest database updates and try again.';
    }
    return 'A required field is missing. Please fill in all required details and try again.';
  }

  if (lower.includes('invalid input syntax for type uuid')) {
    return 'Invalid item reference. Please refresh the page and try again.';
  }

  if (lower.includes('schema cache') || lower.includes('does not exist') || lower.includes('pgrst')) {
    return 'The application configuration is out of sync with the database. Please refresh or apply the latest database updates.';
  }

  if (lower.includes('access denied') || lower.includes('permission denied for')) {
    return 'You do not have administrator authorization to perform this action.';
  }

  if (lower.includes('jwt expired') || lower.includes('invalid jwt')) {
    return 'Your authentication session has expired. Please sign in again.';
  }

  // Strip PostgreSQL SQLSTATE prefixes if present
  return message.replace(/^database error[^:]*:\s*/i, '');
}
