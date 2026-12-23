# Requirements — Final Pre-Auction Upgrade

## 1. Dedicated Team Logos
- Each team has a dedicated `logo_path` independent of the captain's player photograph (`captain_photo_path` / `players.photo_path`).
- Administrators can upload, replace, preview, and remove a team logo.
- Supported formats: JPEG, PNG, and WebP, up to 5 MB, validated by both MIME type and file signature (magic bytes) on the backend.
- Fallback: When a team has no logo (or the image fails to load), render team initials or a neutral emblem — **never** the captain's photograph.
- Display logos in team-oriented views: Auctioneer Controls team cards, Teams & Squads team cards and squad header, Auction Setup team cards, Auction Dashboard team budgets, Captain Portal team badge, and Auction History winning-team attribution.
- Preserve player/captain photographs in individual player-oriented views: captain row in Teams & Squads, individual player cards, Player Dossier modal, and active auction block candidate photo.

## 2. Dynamic Team Management
- Remove all assumptions of exactly five teams, fixed team IDs, or fixed team names.
- Administrators can view, add, edit (name, captain name, captain role, logo), remove (from upcoming participation), and restore teams.
- Minimum viable participating team count: **2 teams**.
- Team removal safety:
  - **Active auction (`live` / `paused`)**: Block removal with a clear explanation.
  - **Historically referenced teams** (referenced in `team_squad_members`, `auction_lots`, `bids`, `purse_ledger`, or `app_captain_users`): Soft-deactivate (`is_active = false`) and exclude from future sessions while preserving all historical records.
  - **Unused teams** (zero historical references): Safely remove from `session_teams` and delete.
- Session-specific participation (`public.session_teams`) ensures adding or removing teams for a future session never alters historical sessions, bids, squads, or purses.
- Non-participating or removed teams cannot place bids or win lots in the backend.

## 3. Live Auctioneer Controls Redesign
- Replace horizontal team bars with compact rectangular team cards inside the existing Auctioneer Controls panel width.
- Each card displays: Team logo (`object-contain`, uncropped), Team name, Captain name, Remaining purse, Squad count, Reserved purse, Selected status badge, Leading status badge, `+₹500` quick-bid button, and `+₹1,000` quick-bid button.
- Exact desktop arrangements based on actual participating team count:
  - **3 teams**: 2 on Row 1, 1 centered on Row 2 beneath the gap.
  - **4 teams**: 2 on Row 1, 2 on Row 2 (aligned).
  - **5 teams**: 3 on Row 1, 2 centered on Row 2 beneath the gaps between Row 1 cards.
  - **6 teams**: 3 on Row 1, 3 on Row 2 (aligned).
  - **Other counts**: Balanced centered wrapping rows with equal card widths.
- Quick-bid buttons call `e.stopPropagation()` so clicking never accidentally triggers card selection.
- Selected and Leading states are distinct, text-labeled (not color-only), and can coexist.
- Manual bid input, Place Bid, Undo Last Bid, Mark Sold, and Mark Unsold remain intact below the team cards.

## 4. Preserved Existing Behaviour
- Team-specific `+₹500` and `+₹1,000` quick bids and manual bid entry.
- Undo Last Bid, Mark Sold, and Mark Unsold.
- Configurable minimum squad size and optional minimum Pool A / Pool B requirements.
- Dynamic Pool B reserved purse calculations.
- Captain and retained-player exclusions from Pool A / Pool B counts.
- Per-session purse isolation, auction stop, and session history.
