import { z } from 'zod';

export const createSessionSchema = z.object({
  season_label: z.string().min(1, 'Season label is required'),
  title: z.string().min(1, 'Title is required'),
});

export const poolConfigSchema = z.object({
  pool_name: z.enum(['Pool A', 'Pool B', 'Unsold Final']),
  base_price: z.number().nonnegative('Base price must be non-negative'),
  min_bid_increment: z.number().positive('Bid increment must be positive'),
});

export const updatePoolConfigsSchema = z.object({
  configurations: z.array(poolConfigSchema),
});

export const createPlayerSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  role: z.enum(['Forward', 'Midfielder', 'Defender', 'Goalkeeper']),
  role_detail: z.string().optional().nullable(),
  pool: z.enum(['Pool A', 'Pool B']),
  dept: z.string().optional().nullable(),
  photo_url: z.string().url().optional().nullable(),
  is_captain: z.boolean().default(false),
  is_retained: z.boolean().default(false),
  notes: z.string().optional().nullable(),
});

export const updatePlayerSchema = createPlayerSchema.partial();

export const recordBidSchema = z.object({
  team_id: z.string().uuid('Valid team UUID is required'),
  amount: z.number().positive('Bid amount must be positive'),
});

export const sellLotSchema = z.object({
  winning_team_id: z.string().uuid('Valid winning team UUID is required'),
  final_price: z.number().positive('Final price must be positive'),
});

export const assignSquadSchema = z.object({
  team_id: z.string().uuid('Valid team UUID is required'),
  player_id: z.string().uuid('Valid player UUID is required'),
  acquisition_type: z.enum(['captain', 'retained']),
});

export const transitionStageSchema = z.object({
  next_stage: z.enum(['pool_a', 'pool_b', 'unsold_final', 'concluded']),
});
