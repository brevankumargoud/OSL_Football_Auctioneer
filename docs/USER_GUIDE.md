# OSL Operator User Guide

This guide explains how to configure and operate the **OSL Auction Engine** on auction day.

---

## 1. Signing In

1. Open the application and sign in on the **Login** page using your administrator credentials.
2. Once verified, you will land on the **Auction Dashboard** with access to **Auction Dashboard**, **Live Auction Room**, **Teams & Squads**, **History & Unsold**, and **Auction Setup**.

---

## 2. Initial Auction Setup (`/setup`)

Before an auction session is started, **Auction Dashboard**, **Live Auction Room**, and **History & Unsold** remain in standby mode so unfinished setup edits never appear as live auction data. **Teams & Squads** (`/teams`) remains unlocked before the auction starts so you can add or remove retained players during pre-auction setup.

### A. Configure Participating Teams & Captains
1. Under **Participating Teams**, click the **pencil (`edit`)** icon on any of the 5 team cards.
2. Enter a unique **Team Name**, unique **Captain Name**, and **Captain Position** (`Forward`, `Midfielder`, `Defender`, or `Goalkeeper`).
3. The team's short-code badge (e.g., `GP` for *Guntur Players*) updates automatically from the team name.
4. Click **Save Changes**.

### B. Set Global Initial Purse & Pool Base Prices
1. Under **Pool & Base Price Configuration**:
   - Set **Initial Purse Per Team (`₹`)** (default `₹1,00,000`) and click **Save**. This applies uniformly to all 5 teams when you start a new session and never alters an already running session.
   - Set **Pool A** and **Pool B** base prices and click **Save Pool Prices**.

### C. Manage Staged Players
1. Click **Add Player**, enter a unique **Player Name** (cannot match another staged player, team captain, or retained player), select **Position / Role** and **Assigned Pool** (`Pool A` or `Pool B`), and optionally upload a photo (JPEG, PNG, or WebP, max 5 MB).
2. Use the inline **Edit** (`edit`) or **Delete** (`delete`) buttons to modify or remove individual staged players.
3. To clear the entire staged roster and re-enter players from scratch, click **Emergency Reset: Remove All Staged Players** and confirm. This clears all staged players across all pools while preserving historical auction sessions and captains/retained players.

### D. Name & Start the Auction Session
1. Enter a name in **Auction Session Name** (e.g., `OSL Season 2026`).
2. Click **Start Auction** and confirm. OSL snapshots your staged players, teams, captains (`₹0`), initial purses, and pool prices into a new live session and navigates to the **Live Auction Room**.

---

## 3. Running the Live Auction (`/live`)

1. **Draw a Player:** Click **Draw Next Player** to randomly select the next eligible player from the active pool.
2. **Record Bids:**
   - Select the bidding team in **Auctioneer Controls** (middle panel on wide desktop screens).
   - Monitor **Franchise Budgets & Rosters** immediately beside **Auctioneer Controls** on wide desktop screens (or stacked below on narrower screens) to check each team's squad count, captain, total purse, spent amount, and remaining purse without scrolling.
   - Use quick-increment buttons or enter a bid amount (must meet base price for opening bids, or `current bid + minimum increment` for subsequent bids, within the team's remaining purse).
   - Click **Record Bid**.
3. **Settle the Lot:**
   - **Mark Sold:** Confirms the sale to the leading team, deducts the final price from their purse, and adds the player to their squad.
   - **Mark Unsold:** Marks the player unsold and places them in the pool's unsold clearance queue.
4. **Inspect Recently Auctioned Players:** Click any card in **Recently Auctioned Players** to open their **Player Dossier Modal** with photo, final status, and full bid history.

### Pool & Unsold Progression
OSL enforces the following sequence:
1. **Pool A** → when all Pool A players are drawn, if any were marked unsold, click **Start Pool A Unsold** (otherwise **Proceed to Pool B**).
2. **Pool A Unsold** → clears Pool A unsold players in chronological order, then **Proceed to Pool B**.
3. **Pool B** → when all Pool B players are drawn, if any were marked unsold, click **Start Pool B Unsold** (otherwise **Conclude Auction**).
4. **Pool B Unsold** → clears Pool B unsold players, then **Conclude Auction**.

### Stopping an Auction Early
- Click **Stop Auction** in the Live Auction Room header and confirm.
- Any active lot currently on the block is cancelled, **all remaining unauctioned players** (along with previously unsold players) are marked **Unsold**, and the session moves to **Completed / Concluded**. Completed sales, squads, and purse balances are preserved.

---

## 4. Teams, Squads & Retained Players (`/teams`)

- Select any of the 5 teams to inspect **Start Purse**, **Total Spent**, **Remaining Purse**, **Squad Size**, and the full roster (captains, retained players, and auctioned players).
- Click any player row to open their **Player Dossier Modal**.
- **Add Retained Player:** Click **Add Retained Player** on the right side of the team metrics header, enter a unique name, role, and optional photo, and save (`₹0` purse cost).
- **Remove Retained Player:** Click the delete icon next to a retained player and confirm to remove them from the session's squad.

---

## 5. Auction Dashboard (`/`) & History (`/history`)

- **Auction Dashboard:** Displays **Players Sold**, **Awaiting Auction**, and **Currently Unsold** (which automatically renames to **Final Unsold Players** once the session is stopped or concluded), pool progress bars, team budget bars, and recent sales.
- **History & Unsold Records (`/history`):** Filter by **All**, **Sold**, or **Unsold**, and search by player name, team, or position.

---

## 6. Complete Auction Data Wipe (Fresh Auction Day Reset)

> [!CAUTION]
> **Destructive Action — Cannot Be Undone**
> **Reset Auction Data** permanently deletes **all** auction sessions, teams/captains (resetting to `Team 1`–`Team 5`), staged players, session players, retained players, lots, bids, squad rosters, purse ledgers, audit logs, and uploaded player photos in Storage. Administrator login accounts are preserved.

1. On the **Auction Dashboard** (`/`), click **Reset Auction Data** at the top-right header.
2. Read the warning modal carefully.
3. Type **`RESET OSL`** into the confirmation field and click **Confirm Complete Reset**.
4. OSL wipes all auction data and photos and returns to a clean first-auction-day draft state ready for fresh setup.
