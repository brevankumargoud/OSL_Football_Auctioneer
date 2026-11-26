import { PlayerRole } from '../types';

export function normalizePosition(raw?: string | null): PlayerRole {
  if (!raw) return 'Midfielder';
  const lower = raw.toLowerCase().trim();

  if (
    lower.includes('forward') ||
    lower.includes('striker') ||
    lower.includes('wing') ||
    lower === 'cf' ||
    lower === 'st' ||
    lower === 'rw' ||
    lower === 'lw' ||
    lower === 'fwd'
  ) {
    return 'Forward';
  }

  if (
    lower.includes('defen') ||
    lower.includes('back') ||
    lower === 'cb' ||
    lower === 'rb' ||
    lower === 'lb' ||
    lower === 'rwb' ||
    lower === 'lwb' ||
    lower === 'def'
  ) {
    return 'Defender';
  }

  if (lower.includes('goal') || lower.includes('keeper') || lower === 'gk') {
    return 'Goalkeeper';
  }

  return 'Midfielder';
}

export function getPositionBadgeClass(role?: string | null): string {
  const norm = normalizePosition(role);
  switch (norm) {
    case 'Forward':
      return 'bg-red-500/15 text-red-400 border border-red-500/30';
    case 'Midfielder':
      return 'bg-blue-500/15 text-blue-400 border border-blue-500/30';
    case 'Defender':
      return 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30';
    case 'Goalkeeper':
      return 'bg-amber-500/15 text-amber-400 border border-amber-500/30';
    default:
      return 'bg-surface-border text-on-surface-muted border border-surface-border';
  }
}
