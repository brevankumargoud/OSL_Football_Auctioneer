import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = process.cwd();

test('Migration 025 allows ₹1 minimum increment and preserves row-level locking', () => {
  const sql = fs.readFileSync(
    path.join(repoRoot, 'database/migrations/025_allow_one_rupee_manual_bid_increment.sql'),
    'utf8'
  );

  // Must enforce current_bid + 1.00 instead of min_bid_increment
  assert.match(sql, /p_amount < \(v_lot\.current_bid \+ 1\.00\)/);
  assert.doesNotMatch(sql, /v_pool_config\.min_bid_increment/);

  // Must preserve FOR UPDATE locking for concurrent bids
  assert.match(sql, /FROM public\.auction_lots[\s\S]*FOR UPDATE/);
  assert.match(sql, /FROM public\.auction_sessions[\s\S]*FOR UPDATE/);

  // Must preserve 8-arg phase-aware reserve call
  assert.match(sql, /v_session\.active_stage::TEXT/);
});

test('LiveAuctionRoom validates ₹1 minimum increment and keeps +₹500 / +₹1,000 quick bids', () => {
  const liveTsx = fs.readFileSync(path.join(repoRoot, 'src/screens/LiveAuctionRoom.tsx'), 'utf8');
  assert.match(liveTsx, /amount < state\.currentBid \+ 1/);
  assert.match(liveTsx, /\+₹500/);
  assert.match(liveTsx, /\+₹1,000/);
});
