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

test('Migration 027 sets Pool B minimum bid increment to 200 without modifying Pool A', () => {
  const sql = fs.readFileSync(
    path.join(repoRoot, 'database/migrations/027_pool_b_bid_increment_200.sql'),
    'utf8'
  );

  assert.match(sql, /ALTER COLUMN pool_b_min_increment SET DEFAULT 200\.00/);
  assert.match(sql, /SET pool_b_min_increment = 200\.00/);
  assert.match(sql, /WHERE pool_name = 'Pool B'/);
  assert.match(sql, /SET min_bid_increment = 200\.00/);
  assert.doesNotMatch(sql, /WHERE pool_name = 'Pool A'/);
});

test('LiveAuctionRoom uses +₹200 / +₹500 for Pool B and +₹500 / +₹1,000 for Pool A', () => {
  const liveTsx = fs.readFileSync(path.join(repoRoot, 'src/screens/LiveAuctionRoom.tsx'), 'utf8');
  assert.match(liveTsx, /amount < state\.currentBid \+ 1/);
  assert.match(liveTsx, /const isPoolB = currentLot\?\.pool === 'Pool B';/);
  assert.match(liveTsx, /const primaryIncrement = isPoolB \? 200 : 500;/);
  assert.match(liveTsx, /const secondaryIncrement = isPoolB \? 500 : 1000;/);
  assert.match(liveTsx, /\+₹\{primaryIncrement\.toLocaleString\('en-IN'\)\}/);
  assert.match(liveTsx, /\+₹\{secondaryIncrement\.toLocaleString\('en-IN'\)\}/);
});

test('AuctionSetup defaults Pool B minBidIncrement fallback to 200', () => {
  const setupTsx = fs.readFileSync(path.join(repoRoot, 'src/screens/AuctionSetup.tsx'), 'utf8');
  assert.match(setupTsx, /minBidIncrement: cfgB \? Number\(cfgB\.min_bid_increment\) : 200/);
  assert.match(setupTsx, /minBidIncrement: cfgA \? Number\(cfgA\.min_bid_increment\) : 500/);
});

test('LiveAuctionRoom removes toast notifications while preserving confirmation modals and other pages keep toasts', () => {
  const liveTsx = fs.readFileSync(path.join(repoRoot, 'src/screens/LiveAuctionRoom.tsx'), 'utf8');
  assert.doesNotMatch(liveTsx, /useToast/);
  assert.doesNotMatch(liveTsx, /showSuccess/);
  assert.doesNotMatch(liveTsx, /showError/);
  assert.match(liveTsx, /Confirm Mark Sold/);
  assert.match(liveTsx, /Stop Current Auction\?/);

  for (const file of [
    'src/screens/AuctionDashboard.tsx',
    'src/screens/AuctionSetup.tsx',
    'src/screens/TeamsSquads.tsx',
  ]) {
    const content = fs.readFileSync(path.join(repoRoot, file), 'utf8');
    assert.match(content, /useToast/, `${file} should preserve toast notifications`);
  }
});
