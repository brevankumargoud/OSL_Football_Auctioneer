# OSL Operator User Guide

This guide explains how to configure and operate **OSL Auctioneer** on auction day.

---

## 1. Signing In & Portals

1. Open the application and sign in on the **Login** page (`/login`).
2. **Administrators** land on the **Auction Dashboard** with full access to **Auction Dashboard**, **Live Auction Room**, **Teams & Squads**, **History & Unsold**, and **Auction Setup**.
3. **Team Captains** (when provisioned) land on an isolated read-only **Captain Portal** (`/teams`) displaying their franchise roster, logo, captain photo, and purse balance.

---

## 2. Initial Auction Setup (`/setup`)

Changes made in **Auction Setup** are isolated from active and historical sessions thanks to `session_teams` snapshots and `staging_players`. **Auction Dashboard**, **Live Auction Room**, and **History & Unsold** remain in standby mode during `draft` sessions, while **Teams & Squads** (`/teams`) remains unlocked so retained players can be added before starting.

### A. Manage Participating Teams, Logos & Captains
1. Under **Participating Teams**, click **Add Team** to create a franchise, or use the inline **edit** icon on any team card.
2. Enter an active-unique **Team Name**, **Captain Name**, and **Captain Position** (`Forward`, `Midfielder`, `Defender`, or `Goalkeeper`). Deleting a historical team frees its name and short code for reuse in upcoming auctions.
3. Upload a dedicated **Team Logo** (`object-contain` crest) and a separate **Captain Photo** (JPEG, PNG, or WebP, max 5 MB).
4. Use **Remove** to exclude a team from the upcoming auction without affecting active or historical sessions.
5. Under **Captain Login Credentials**, optionally provision or update an email & password (min 8 chars) for each active team's captain portal login.

### B. Set Global Initial Purse, Pool Prices & Squad Composition
1. Under **Pool & Base Price Configuration**:
   - Set **Initial Purse Per Team (`₹`)** (default `₹1,00,000`) and save.
   - Set **Pool A** (default increment `₹500`) and **Pool B** (default increment `₹200`) base prices and save.
2. Under **Squad Composition & Reserve Rules**:
   - Configure **Minimum Squad Size**, optional **Minimum Players from Pool A**, **Minimum Players from Pool B**, and the **Exact Pool A Allocation** toggle.
   - These rules enforce phase-aware reserve protection during bidding so teams always keep enough purse to complete their required roster.

### C. Manage Staged Players
1. Click **Add Player**, enter a unique **Player Name** (cannot match another staged player, active team captain, or retained player), select **Position / Role** and **Assigned Pool** (`Pool A` or `Pool B`), and optionally upload a photo (JPEG, PNG, or WebP, max 5 MB).
2. Use the inline **Edit** or **Delete** buttons to modify or remove individual staged players.
3. To clear the entire staged roster, click **Emergency Reset: Remove All Staged Players** and confirm. This preserves historical auction sessions and captains/retained players.

### D. Name & Start the Auction Session
1. Enter a name in **Auction Session Name** (e.g., `OSL Season 2026`).
2. Click **Start Auction** and confirm. OSL snapshots your active teams (including logos & captain photos), staged players, captains (`₹0`), initial purse, squad composition rules, and pool prices into a new live session and navigates to the **Live Auction Room**.

---

## 3. Running the Live Auction (`/live`)

The Live Auction Room omits transient toast popups to keep bidding distraction-free; all critical actions use explicit confirmation modals and inline status feedback.

1. **Draw a Player:** Click **Draw Next Player** to randomly select the next eligible player from the active pool.
2. **Record Bids:**
   - Select the bidding team in **Auctioneer Controls** (adapts cleanly for 3, 4, 5, or 6+ teams).
   - Monitor **Franchise Budgets & Rosters** beside **Auctioneer Controls** to check each team's squad count, captain, total purse, spent amount, remaining purse, and reserved purse.
   - The unified bid card displays the current highest bid and the leading team's **TeamLogo**.
   - **Quick-Bid Buttons:**
     - **Pool A:** `+₹500` / `+₹1,000`
     - **Pool B:** `+₹200` / `+₹500`
   - **Manual Bid Entry:** Enter any amount ≥ `₹1` above the current highest bid (opening bids must meet the base price). Bids violating remaining purse, combined reserves, or Exact Pool A allocation are blocked.
   - Click **Record Bid**.
3. **Undo Last Bid:** Click **Undo Last Bid** to atomically reverse the most recent bid on the active lot if entered in error.
4. **Settle the Lot:**
   - **Mark Sold:** Opens **Confirm Mark Sold** modal, deducts the final price from the winning team's purse, and adds the player to their squad.
   - **Mark Unsold:** Places the player in the pool's unsold clearance queue.
5. **Inspect Recently Auctioned Players:** Click any card in **Recently Auctioned Players** to open their **Player Dossier Modal** with photo, final status, and full bid history.

### Pool & Unsold Progression
1. **Pool A** → when complete, click **Start Pool A Unsold** (if any Pool A unsold exist) or **Proceed to Pool B**.
2. **Pool A Unsold** → clears Pool A unsold players chronologically, then **Proceed to Pool B**.
3. **Pool B** → Pool A reserves are released (`₹0`); when complete, click **Start Pool B Unsold** or **Conclude Auction**.
4. **Pool B Unsold** → clears Pool B unsold players, then **Conclude Auction**.
5. **Completed View:** Displays a full-screen **`AUCTION COMPLETED`** summary with a **View Teams** shortcut to `/teams`.

### Stopping an Auction Early
- Click **Stop Auction** in the Live Auction Room header and confirm (**Stop Current Auction?**).
- Any active lot on the block is cancelled, all remaining unauctioned players are marked **Unsold**, and the session concludes while preserving all completed sales and purse balances.

---

## 4. Teams, Squads & Retained Players (`/teams`)

- Select any franchise to inspect **Start Purse**, **Total Spent**, **Remaining Purse**, **Squad Size**, team logo, and the full roster (captain, retained players, and auctioned players).
- Click any player row to open their **Player Dossier Modal**.
- **Add Retained Player:** Click **Add Retained Player**, enter a unique name, role, and optional photo, and save (`₹0` purse cost).
- **Remove Retained Player:** Click the delete icon next to a retained player and confirm.

---

## 5. Auction Dashboard (`/`) & History (`/history`)

- **Auction Dashboard:** Displays **Players Sold**, **Awaiting Auction**, and **Currently Unsold** (renamed **Final Unsold Players** once stopped/concluded), pool progress bars, team budget bars with logos, and recent sales.
- **History & Unsold Records (`/history`):** Filter by **All**, **Sold**, or **Unsold**, and search by player name, team, or position.

---

## 6. Complete Auction Data Wipe (Fresh Auction Day Reset)

> [!CAUTION]
> **Destructive Action — Cannot Be Undone**
> **Reset Auction Data** permanently deletes **all** auction sessions, teams/captains, staged players, session players, retained players, lots, bids, squad rosters, purse ledgers, audit logs, and uploaded player photos in Storage. Administrator login accounts are preserved.

1. On the **Auction Dashboard** (`/`), click **Reset Auction Data** at the top-right header.
2. Read the warning modal carefully.
3. Type **`RESET OSL`** into the confirmation field and click **Confirm Complete Reset**.
4. OSL Auctioneer wipes all auction data and photos and returns to a clean first-auction-day draft state ready for fresh setup.
