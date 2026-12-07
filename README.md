# 💎 Finance Tracker

A state-of-the-art, highly intuitive user-scoped financial analytics platform built with **Next.js 16 (Turbopack)**, **React 19**, Redux-Observable, RxJS, **Ant Design v6**, and **Tailwind CSS v4**. Features real-time financial health forecasting, OAuth 2.0 authentication, interactive chart click drill-downs, Bank Statement Excel reconciliation, yearly audit scanning, and a relational SQL Server backend with automatic retry. Works on **every device**: phones, tablets, laptops and desktops, in the browser or installed as a PWA.

---

## 🌟 Key Highlights & Major Features

### 🔐 1. User-Based Scoping & OAuth 2.0 Authentication
- **Multi-Tenant User Data Isolation**: Every transaction, category, and report is automatically scoped to the logged-in user context.
- **OAuth 2.0 Engine**: Supports real GitHub OAuth 2.0 with PKCE. It requests no scopes: sign-in only reads the public profile (numeric id and login).
 **Input Validation**: All expense payloads and query parameters are validated server-side (month format, amount range, allow-listed types, GUID ids) and SQL errors are never returned to the browser.

### 📋 2. Copy Month Expense Template
- **Template Cloner**: Select any historical month as a template, preview all entries, adjust individual amounts inline, select/deselect items, and save directly to a target month. The copy is saved in one transaction, and it needs an unlocked tab: hidden or demo amounts are never copied as real ones.
- **Maximize / Minimize Modal**: Toggle between standard width and full-screen preview to audit large monthly templates with ease.

### 📊 3. Income Tracking & Overlaid Comparison Charts
- **Income Support**: Track incoming funds (`Salary`, `Bonus`, `Dividends`, etc.) alongside `Expense`, `EMI`, and `Saving` allocations.
- **Overlaid Income vs Outflow Chart**: Displays an emerald green **Income Line** running over stacked monthly spending bars.
- **Smart Outflow Fallback**: If a month's income isn't explicitly defined, the system dynamically treats the total monthly allocation as the income baseline to maintain accurate net-balance comparisons without artificial deficits.

### 🔍 4. Yearly Missing Expenses & Gap Scanner
- **Missing Month Detector**: Scans all 12 calendar months (`Jan`–`Dec`) for a selected year and flags months with zero recorded entries.
- **Recurring Category Audit**: Identifies recurring items (e.g. Room Rent, Electricity, LIC) present in some months but missing in others.
- **Quick Fill Shortcuts**: One-click actions to launch template cloning or entry creation for detected gaps.

### 📑 5. Smart Bank Statement Reconciliation Wizard
- **Excel & CSV Parsing**: Drag and drop bank statements (`.xlsx`, `.xls`, `.csv`) directly into the app. Powered by SheetJS (`xlsx` 0.20.x, installed from the official SheetJS CDN because the npm registry copy stopped at 0.18.5 and carries known advisories).
- **AI-Like Normalization**: Automatically detects date, narration, and debit/credit columns, normalizes dates to `YYYY-MM`, and maps raw bank descriptions to existing expense categories via keyword fuzzy matching and NLP hints. Numeric dates are read day-first as Indian banks print them (05/09/2026 is 5 September), and footer lines without a date, such as totals and balances, are skipped.
- **One entry per category per month**: transactions that map to the same category, month and type are added together, so five food-delivery debits in September become one September Food entry with their total and all five narrations in its note.
- **Import rules**: a line that matches none of your category names is filed under its first three words, so `UPI-SWIGGY-...` needs fixing by hand. Save a rule instead, either from the **Rules** button or from the tag button on a row: "a line containing `swiggy` goes to Food". Rules are applied to every statement read afterwards, and to the one that is open; the longest matching text wins, and a category column in the file still takes precedence. Deleting a category deletes its rules, and merging categories moves them to the target. Rules are read and changed only in an unlocked tab. Needs migration `009_import_rules.sql`: until it is applied, the reconciler still works but reports that saved rules could not be loaded, saving a rule fails, and merging categories fails with a server error (nothing is changed).
- **Reconciliation Engine**: Compares against every month the statement covers, not just the page open in the Data Table, and classifies rows into 🟢 **New Records**, 🟡 **Amount Mismatches**, and ⚪ **Synced** entries. Statuses update as you edit a row inline, and one click bulk-syncs the ticked rows. Reconciling needs an unlocked tab, since matching compares real amounts.

### 🗑️ 6. Bulk Operations & Data Table Filtering
- **Multi-Row Checkbox Selection**: Select multiple records and delete them in a single batch operation (`Delete Selected (N)`).
- **Descending Index Splicing**: Splicing algorithms sort indices descending to preserve data integrity and prevent mid-operation index shifting.
- **Specific Year & Month Controls**: Control bar dropdowns for filtering table records by exact Year and Month.
- **Financial years**: the period filter in the top bar has an April-to-March option for every financial year with entries (for example **FY 2026-27**), next to the calendar years. It applies to every tab, like the other periods.
- **Chart Click Drill-Downs**: Click any slice on the Category Doughnut chart or any bar on the Monthly Overview chart to instantly filter the Data Table and jump to those specific entries.
- **Entry history**: the clock button on a row lists everything recorded about that entry, newest first: when it was created, each change with the old and new value (amount, category, month, type, notes, paid state), deletion and restore. It reads the `Expenses_Audit` table that the database trigger has always filled, so it also covers changes made before this view existed. Saves that changed nothing are left out.
- **Deleted entries**: the **Deleted** button lists entries you deleted (the latest 200) and puts one back with **Restore**, exactly as it was, with its old id and paid state. Restore is refused when the month and category have an entry again. Not listed: years moved out by the archive script, and entries whose category was deleted or merged away. Both views show real amounts, so they need an unlocked tab.

### 🗄️ 7. Relational SQL Server Backend
- **Schema**: `Users`, `Types`, `Categories` (per user), `Expenses`, and an `Expenses_Audit` table populated by a trigger on every insert, update, and delete. Schema lives in `scripts/migrate.sql` and migrates the legacy flat `Expenses` table automatically.
- **Connection Pooling Optimization**: The `DATABASE_URL` connection string is parsed and opened with an explicit pool (`min: 1`, `max: 10`, 30 s idle timeout), so one connection stays warm and cold-start delays are eliminated.
- **Retries**: A transient database fault (deadlock, throttling, a dropped connection) is retried three times (after 1s and 2s). When no connection can be had at all, as while a paused Azure SQL serverless database wakes up, the request keeps trying for up to 2.5 minutes (after 5s, 10s, then every 20s) instead of failing; the app shows a "still waiting" notice meanwhile, and a try-again screen rather than the sign-in page if the session check cannot be answered. Writes run inside transactions so category and type lookups roll back together with the expense rows.
- **Notes**: Every expense can carry a free-text note (bank statement narration is stored here when reconciling), which is searchable from the data table.

### ⚡ 8. High-Performance Architecture (v16 Upgrade)
- **Next.js 16 & React 19**: Powered by Turbopack and React 19's concurrent features.
- **Server-Side Aggregation**: All chart generation, monthly totals, and complex statistics are pre-computed on the backend (`/api/expenses/analytics`), eliminating heavy client-side processing bottlenecks.
- **Server-Paginated Data**: The Data Table integrates tightly with SQL `OFFSET/FETCH` to ensure minimal payload sizes when handling tens of thousands of rows.
- **Tailwind CSS v4**: Features the new PostCSS `@tailwindcss/postcss` rendering pipeline for blazing fast styling.

### 📱 9. Works on Every Device: Responsive Layout & PWA
- **Mobile, tablet, laptop, desktop**: one codebase adapts to the viewport through a shared breakpoint contract (`src/hooks/useViewport.js`, mirrored in `src/index.css`):

  | Viewport | Width | Layout |
  |---|---|---|
  | Mobile | < 768 px | Sidebar in a slide-out drawer, single-column cards, icon-only buttons, smart filter opens as an overlay |
  | Tablet | 768–1023 px | Collapsed 72 px icon sidebar, 1–2 column grids, compact top bar |
  | Laptop | 1024–1439 px | Full sidebar, multi-column dashboard |
  | Desktop | ≥ 1440 px | Full sidebar, widest grids and charts |

- **Touch-friendly**: Ant Design controls, drawers and modals are sized for touch; tables scroll horizontally on small screens; charts stay interactive (tap a bar or slice to drill down).
- **iOS safe areas**: `viewport-fit=cover` plus `env(safe-area-inset-*)` padding, so content clears the notch and home indicator in standalone mode.
- **Installable via Browser**: Users can "Add to Home Screen" on iOS, Android, and Desktop browsers to run the app in a standalone window, removing browser UI for a native application feel. Icons ship as real 192 px and 512 px PNGs.
- **Privacy-safe service worker**: `@ducanh2912/next-pwa` generates the worker at build time, but its default rules are replaced with a static-only allowlist. Every `/api/*` request is **network-only**, so amounts are never written to Cache Storage; only the app shell, hashed `/_next/static` bundles, icons and fonts are cached. Logout also clears every cache. The worker is only emitted by the webpack build, which is why `npm run build` runs `next build --webpack` (Turbopack skips the plugin entirely); `npm run dev` still uses Turbopack.


### ⚡ 10. Monthly Routine Accelerators
- **This Month checklist** on the Dashboard: your usual categories (recurring, or recorded in 4 of the last 6 months) with recorded vs missing, pre-filled suggested amounts, per-row **Add** and one-click **Fill all missing**.
- **Category manager** (sidebar → Categories): rename, icon, type, recurring flag, default amount, budget, archive, and **merge duplicates** (case/punctuation variants are detected automatically). When both categories have an entry for the same month, the merge adds them into one entry, so category totals don't change.
- **Smart filter** in the top bar works server-side across the table, charts and export: `>5000`, `1000-5000`, `2k-1.5l`, `type:emi`, `cat:loan`, `notes:swiggy`, `sheet:july`, plus free text.
- **Inline editing** in the Data Table: click an amount, category, type or note to change it in place; Undo is one click away.
- **Command palette** with `Ctrl/⌘+K`; hotkeys `N` (new expense), `/` (smart filter), `G` then `D/T/A/B/I/S/R/C/X/L/O/N/E` (jump to a tab), `Ctrl+Z` (undo).
- **Remembered view**: theme, filters, sort, page size and last tab persist across reloads; the Data Table opens on the current month by default.
- **Top movers** card and real per-category charts in Trends and Breakdown, powered by a month × category matrix in the analytics response.

### 🔒 11. Privacy by Default, Demo Data, Loans, Goals & Reminders
- **Locked by default, enforced in the API.** Each user's saved setting decides what every response contains: `hidden` (amounts removed, charts keep only their shape), `demo` (plausible fake numbers, consistent across the whole app, seeded per user), or `real`. Nothing the browser sends can widen it.
- **No side channels while locked.** Amount filters such as `>5000` and sorting by amount need an unlock, since they would otherwise reveal hidden values; locking a tab drops any amount filter. Demo numbers are keyed with a server secret (`DEMO_SECRET`), and the demo seed is only sent to an unlocked tab, so fake amounts cannot be converted back into real ones.
- **Unlock per tab.** The lock icon requests a short-lived, server-signed grant (optionally PIN-protected) that lives in the tab's session storage; other tabs stay locked and the tab re-locks after the configured idle window. Locking revokes the grant in the `RevokedUnlockGrants` table, so it is refused by every app instance, not just the one that issued it.
- **PIN brute-force protection.** After 5 incorrect PINs, unlocking pauses for 15 minutes, doubling with each further lockout up to 24 hours. Attempts are counted atomically in the `UnlockAttempts` table, so parallel requests cannot bypass the limit, and a correct PIN resets it.
- **Two-step sign-in.** Once a PIN is set, GitHub alone no longer opens the app. After the GitHub sign-in a **One more step** screen asks for the PIN, or for a registered fingerprint, face or screen lock, and until that is given the server answers every request with `401` (`secondStep: true`): no names, no entries, no settings. The same proof also unlocks the tab, so you are not asked twice in a row. A sign-in lasts 30 days on a device; **Log out** and **Sign out other devices** end it sooner. Things to know: without a PIN there is no second step; setting a PIN puts every other signed-in device behind the second step at once; wrong PINs here count against the same limit as unlocking; and if the PIN is forgotten and no registered device is at hand, the way back in is `node scripts/reset-pin.js --github-id <number>`, which removes the PIN and signs every device out (it needs the database admin login in `.env`).
- **Fingerprint or face unlock.** With a PIN set, Settings → **Fingerprint or face unlock** → **Add this device** registers the device in hand (a passkey, through the browser's WebAuthn API). The unlock dialog then offers **Use fingerprint, face or screen lock** next to the PIN field. The device signs a one-time challenge with a key that never leaves it; the server stores only the public key, requires that the fingerprint, face or screen lock was really asked for, and accepts each answer once. The PIN keeps working and is the way in on a device that is not registered. Things to know: anyone who can get past the device's screen lock can unlock with it; phones and browsers often keep the passkey in a password manager (iCloud Keychain, Google Password Manager) that copies it to your other devices, and such registrations are marked in the list; it works while PIN entry is paused after wrong PINs; a registration is tied to the site's address (the host name in `APP_BASE_URL`, or the address the request came to when that is not set), so after a change of address the devices have to be added again; it needs HTTPS (or `localhost`); and registrations are not part of a backup, and a restore leaves them as they are. Needs migration `013_unlock_passkeys.sql`; until it has run, the card says so and PIN unlock is unaffected.
- **Safe writes.** While hidden you can still add entries you type yourself, but existing rows are never touched: creating an entry for a month and category that already has one is refused with `409`, and **Fill all missing** skips those rows and tells you how many it skipped. Editing, deleting, bulk sync and undo need an unlock. In demo mode every change is refused with `423 Locked`.
- **Settings tab**: default mode, mask category names, unlock window, PIN, fingerprint or face unlock, push reminders, demo-seed reshuffle, backup and restore.
- **Loans**: principal, rate, tenure and start month give outstanding balance, payoff date, interest paid, an amortisation chart, recorded prepayments, a what-if prepayment slider and a "which loan to prepay first" ranking.
- **Rate changes**: for a floating-rate loan, open **Rate changes** on the loan and record the new rate from the month it applies, with what the bank did: **Same EMI** (the loan runs longer or shorter) or **Reset EMI** (the EMI is worked out again for the months that remain). The balance, payoff date, interest and the prepayment what-if all follow. The loan warns you when the EMI no longer covers the interest. Needs migration `010_loan_rate_changes` (`node scripts/migrate-to-sql.js`); until it has run, loans work as before and recording a rate change is refused with a message saying so.
- **Goals**: link a savings target to a category; progress, six-month average contribution, projected completion and the monthly amount needed to hit a target month.
- **Net Worth** (its own tab, `G` then `N`): what you own minus what you owe. Add an account for each thing you own (bank account, mutual funds, PF, property, gold) or owe (credit card dues, a loan from a friend), and record its balance for a month whenever it changes; months in between keep the last balance. Loans from the Loans tab are counted on their own, from their schedules, so do not add them again. The tab shows net worth, assets and liabilities now, the change since last month, and a chart over 1, 2 or 5 years. Balances are what you type: nothing is fetched from a bank or the market, and savings entries are not added up into it. Recording a balance and deleting an account need an unlocked tab; a locked tab shows the accounts without amounts. Deleting an account removes its balances from the history, so set a closed account's balance to 0 instead. Needs migration `012_net_worth.sql` (`node scripts/migrate-to-sql.js`); until it has run, the tab says so and the rest of the app is unaffected.
- **Budgets & Upcoming** on the dashboard: spent vs budget per category with 80%/100% alerts, yearly items detected from your history, credit-card due dates, and an income nudge when no salary has been recorded.
- **Push reminders** (optional): Settings → **Reminders on your devices** → **Turn on for this device** makes the device show a notification when a card bill is 3 days away, 1 day away and due; when a yearly payment is due next month and again in its month; when a category reaches 80% of its budget and when it goes over; and from the 15th, and again in the last three days of the month, while entries are still unpaid. Each of those moments is announced once, and everything new on a day arrives as one notification. A notification never contains an amount, and contains no names either while **mask category names** is on, because it can be read on a locked screen. Each device is turned on by itself; **Send a test** shows that notifications arrive. Things to know: reminders are checked once a day by a scheduled job, not at the moment something changes; an iPhone or iPad only gets them when the app has been added to the Home Screen and is opened from there (iOS 16.4 or later); a device that stops accepting notifications is taken off the list the next time something is sent to it; and nothing is sent until the server has its keys and the daily job is switched on, see [Push reminders](#-push-reminders-optional). Needs migration `014_push_reminders.sql`; until it has run, the card says so.
- **Budget history** (Categories → **Budget history**, or **History** on the dashboard's budget card): what each category spent against the budget it had in each of the last 6, 12 or 24 months, with how many finished months went over. A budget changed in Categories applies from the current month on; earlier months keep the budget they had. Click a month in the history to set the budget from that month on, or to remove a change. **Add a budget** under the table gives a category its first budget, from any of the months shown; it does the same as the Budget column of Categories, which is hidden on narrow screens. It needs an unlocked tab and migration `011_category_budgets.sql`. Budgets that already existed when the migration ran are shown from the category's first entry, because their earlier values were never recorded. Merging a category into another keeps the target's budget history and drops the source's. There is no rollover of unspent budget.

### ✅ 12. Mark as Paid
Recording an entry and paying it are separate steps. An EMI created at the start of the month shows as **Pending** until you mark it paid, so the dashboard tells you what has actually gone out.

- **One tap, everywhere.** Every recorded entry has a paid / pending tag: in the **This Month** card (pending first, with **Mark all paid** and a "Paid N of M" count), in a **Paid** column in the Data Table (plus bulk **Paid** / **Pending** for selected rows), and in the **Due and unpaid** list on the Upcoming card. **Ctrl+Z** undoes it.
- **Wording follows the type.**

  | Type | Done | Not yet |
  |---|---|---|
  | Expense, EMI | Paid | Pending |
  | Income | Received | Expected |
  | Saving | Transferred | Planned |

- **Sensible defaults.** New entries for a past month are saved as paid; entries for this month or later start pending. The expense form has a switch to override it. When the feature was installed, every existing entry before the current month was marked paid.
- **Bank statements settle it.** Rows synced from the reconciler are saved as paid, and statement lines that match an entry you already recorded can mark that entry paid in the same step.
- **Card bills.** Once a card's bill for the month is marked paid, the Upcoming card shows it as paid instead of counting down to the due date.
- **Works while locked.** Paid state reveals no amount, so it can be changed while amounts are hidden, without the PIN. Demo mode refuses it like every other change.
- **Smart filter.** `status:pending` (or `unpaid`) and `status:paid` (or `paid`) combine with the other filters, for example `status:pending type:emi`.
- **Export and audit.** The Excel export has **Paid** and **Paid on** columns, and every change is recorded in `Expenses_Audit`.

---

## 🚀 Getting Started

### 1. Prerequisites & Installation
Requires Node.js 24 LTS. Clone the repository and install from the lockfile (the same command CI uses):
```bash
git clone https://github.com/crazilazi/finance-tracker.git
cd finance-tracker
npm ci
```
Use `npm install` instead only when you are intentionally changing dependencies; commit the updated `package-lock.json` with that change so `npm ci` keeps working in CI.

### 2. Environment Configuration (`.env`)
Create a `.env` file in the root project directory:
```env
# ----------------------------------------
# 🗄️ Database Configuration
# ----------------------------------------
# Your full Microsoft SQL Server connection string (required)
# Format: "Server=your-server.database.windows.net;Database=tracker;User Id=user;Password=pass;Encrypt=true;TrustServerCertificate=false;"
DATABASE_URL=

# ----------------------------------------
# 🔐 Security & Authentication
# ----------------------------------------
# A long, random string used to sign authentication cookies AND per-tab unlock grants (required)
JWT_SECRET=

# Public origin of the app, used to build the OAuth redirect URI and as the
# address that fingerprint/face unlock registrations are tied to.
# Recommended in production so the Host header is never trusted, e.g. https://tracker.azurewebsites.net
APP_BASE_URL=

# ----------------------------------------
# 🐙 GitHub OAuth 2.0 Integration
# ----------------------------------------
# Your GitHub OAuth App Client ID (Leave blank to bypass real auth and use interactive Mock Auth locally)
GITHUB_CLIENT_ID=

# Your GitHub OAuth App Client Secret (Leave blank if Mock Auth is used)
GITHUB_CLIENT_SECRET=

# Numeric GitHub user ids allowed to use the app, comma separated.
# Empty = the owner only (crazilazi, 24241036). "*" = any GitHub account.
# Find an id at https://api.github.com/users/<login>; refused sign-ins are logged with it.
ALLOWED_GITHUB_IDS=

# ----------------------------------------
# 🎭 Demo data
# ----------------------------------------
# A long, random string that keys the fake numbers shown in demo mode.
# Falls back to JWT_SECRET when empty. Changing it reshuffles every user's demo numbers.
DEMO_SECRET=

# ----------------------------------------
# 🔔 Push reminders (optional)
# ----------------------------------------
# The key pair that identifies this server to the browsers' push services.
# Create one with: npx web-push generate-vapid-keys
# Keep the pair: with a new one, every device has to be removed and turned on again.
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=

# Who a push service can contact about this sender: an https: or mailto: address.
# Defaults to APP_BASE_URL.
VAPID_SUBJECT=

# A long random string, at least 32 characters. The daily job presents it to
# POST /api/cron/reminders. Without it that address answers 404.
CRON_SECRET=

# Extra push service hosts to allow, comma separated. Only needed for a browser
# whose push service is not one of Google's, Apple's, Mozilla's or Microsoft's.
PUSH_ENDPOINT_HOSTS=
```

### 3. Database Initialization
Apply the relational schema in `scripts/migrate.sql` (idempotent; also migrates a legacy flat `Expenses` table if one exists), followed by the numbered feature migrations in `scripts/migrations/` (each recorded once in `SchemaMigrations`):
```bash
node scripts/migrate-to-sql.js
```
Re-run this after every pull that adds a file under `scripts/migrations/`. `004_unlock_revocations.sql` makes privacy locks durable across app instances, and `005_unlock_attempts.sql` adds the PIN attempt limit. The app requires both: without 004 an unlock is not honoured and amounts stay locked, and without 005 unlocking with a PIN fails. The server logs the database error in each case.

`006_expense_unique_month_category.sql` makes the database enforce one entry per month and category. If older data already has two rows for the same month and category, the migration stops without changing anything. Review and resolve those rows, then run the migration again:
```bash
node scripts/undo-legacy-reimport.js         # rows you deleted that an old migration run brought back
node scripts/undo-legacy-reimport.js --fix   # per row: delete again, or keep
node scripts/dedupe-expenses.js              # list duplicates, change nothing
node scripts/dedupe-expenses.js --fix        # per group: add together, keep one, or skip
```

`007_paid_status.sql` adds the paid state. It marks every existing entry from before the current month (Indian time) as paid, and leaves this month and later as pending for you to mark.

`008_sessions.sql` makes sessions revocable. The app requires it: until it is applied, every signed-in request and sign-in itself fail with a server error. Apply migrations before deploying the code that needs them.

**Archiving old years.** To stop older entries counting anywhere in the app, move them to an `Expenses_Archive` table. Run it with the admin connection:
```bash
node scripts/archive-old-expenses.js --before 2025-01           # show what would move, change nothing
node scripts/archive-old-expenses.js --before 2025-01 --apply   # move them, after a typed confirmation
node scripts/archive-old-expenses.js --restore --apply          # put every archived row back
```
Totals, charts and the opening balance then start from zero at the cut-off month. Savings goals linked to a category absorb its archived total into their starting amount, so their progress does not change. The move is one transaction, rows keep their ids, and a restore reverses it exactly. A restore refuses if you have since added an entry for an archived month and category, or deleted a category that archived rows use; archive unused categories instead of deleting them.

**Backup.** Settings > **Download backup** saves one JSON file with everything you have entered: categories with their budgets, budget history and card days, every entry, goals, loans with their prepayments and rate changes, net worth accounts with their balances, statement import rules, archived years and your settings. It needs an unlocked tab, because the file holds real amounts. The file is not encrypted, and the PIN is never in it.

**Restore in the app.** Settings > **Restore from a backup** takes a backup file and puts the account back to what the file holds. It needs an unlocked tab.

- Choosing a file changes nothing. The file is checked, and the server carries out the whole restore inside a transaction that it then rolls back, so a file that would fail is refused here with the reason. A dialog then shows what the file holds next to what the account holds now.
- Nothing is restored until you type `restore` in that dialog. When the account already has data, everything in it is deleted and replaced by the file: anything entered after the backup was made is lost. The dialog offers to download a backup of the current data first, and that is ticked by default.
- The restore is one transaction, rows keep their ids, and at the end the database is counted and compared with the file, including the total of all entries; any difference rolls everything back.
- The privacy settings in the file replace the current ones (default mode, masked names, unlock window, demo seed). Your PIN is kept. Signed-in devices, fingerprint registrations and reminder devices are not touched.
- An entry added after the backup, in a category the backup has, is listed under **Deleted** in the Data Table after a restore and can be put back from there. An entry whose category the restore removed is not.
- Other open tabs and devices show what they had loaded until they are reloaded.
- Limits: a file up to 10 MB (a test backup of 18,000 entries with notes was about 5 MB). A file with archived years is refused when the database has no `Expenses_Archive` table, because the app's database login may not create tables; use the script below for it.

**Restore with the script.** For a new database, a file the app refuses, or when the app cannot be opened, run the script with the admin connection:
```bash
node scripts/restore-backup.js --file finance-tracker-backup-2026-12-05.json                     # check the file, show what would be restored, change nothing
node scripts/restore-backup.js --file finance-tracker-backup-2026-12-05.json --apply             # restore into an account with no data
node scripts/restore-backup.js --file finance-tracker-backup-2026-12-05.json --apply --replace   # delete the account's data first, then restore
```
A restore is one transaction. Rows keep their ids, the account's current PIN is kept, and at the end the script counts what is in the database and compares it with the file, including the total of all entries; any difference rolls everything back. Without `--replace` it refuses to touch an account that already has data. On a new database, apply the migrations and sign in once first, so the account exists. Sessions, the audit trail and the devices registered for fingerprint or face unlock are not part of a backup, and paid dates are restored to the millisecond. A backup made before budget history existed has budgets but no history; restoring it gives each budget one history row dated the category's first entry, as the migration does.

**A least-privilege login for the app.** The app only reads and writes rows, so it should not connect as the server admin. With the admin `DATABASE_URL` in your local `.env`, run:
```bash
node scripts/create-app-db-user.js
```
It creates a `tracker_app` database user with a random password and read/write rights only, signs in as it to prove it cannot alter tables, and prints the connection string to use as the App Service `DATABASE_URL`. Keep the admin connection string locally for migrations.

**The one-time legacy import.** `scripts/migrate.sql` also imports an old flat `Expenses_Legacy` table, if one exists. It now runs at most once, only into an empty `Expenses` table, and records itself in `SchemaMigrations` as `migrate.sql:legacy-import`. Before this guard it ran on every migration and re-inserted legacy rows that had been deleted in the app; `undo-legacy-reimport.js` finds and removes those.

**Legacy and seeded accounts.** Users created by the legacy migration or by `--seed` have no GitHub identity, and sign-in never links them automatically by username. Link one explicitly:
```bash
node scripts/link-legacy-user.js --user-id <guid> --github-id <numeric id>
```
The script shows what the row owns and asks for confirmation. If that GitHub account already signed in and received a new, empty user, the empty row is replaced; if it already holds data, the script refuses.
To additionally import sample data from `public/expense_data.json` into the relational tables:
```bash
node scripts/migrate-to-sql.js --seed
```
You can also run `scripts/migrate.sql` directly from SQL Server Management Studio or Azure Data Studio.

---

## 🛠️ Running & Deploying Locally

### Development Mode
Runs the Next.js dev server with hot module replacement and integrated API routes:
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) in your browser.

### Tests
Unit tests for the calculation code (anomalies, alerts, health score, insights, the quick-add parser) run on Node's built-in test runner, with no extra dependency:
```bash
npm test
```
Every pull request to `develop` runs the install, lint, build and these tests (`.github/workflows/pr-checks.yml`), and checks that the build produced the service worker. It only reports: to make a merge wait for it, require the **Lint, build and test** check under Settings > Branches for `develop`. The deploy workflow runs the same steps again after the merge.

---

## ☁️ Deploying to Azure App Service

The application is specifically optimized for **Azure App Service Linux** using a **Next.js Standalone** build.

1. **Azure Web App Setup**: Create an App Service running Node.js 24 LTS (`NODE|24-lts`). Set the **Startup Command** to `node server.js` and add `PORT=8080` to your Application Settings, along with `DATABASE_URL` (the least-privilege `tracker_app` login, not the admin), `JWT_SECRET`, `APP_BASE_URL`, the GitHub OAuth settings and `DEMO_SECRET`. `ALLOWED_GITHUB_IDS` is optional: without it only the owner can sign in.
2. **GitHub Actions**: The repository includes a ready-to-go `.github/workflows/develop_tracker.yml` CI/CD pipeline. Pull requests are checked by `.github/workflows/pr-checks.yml` before they are merged; it uses no secrets and deploys nothing.
3. **Artifact Zipping**: The workflow installs with `npm ci` on Node 24, builds the highly optimized `.next/standalone` directory, zips it locally on the build server to bypass Azure hidden-file strictness, and uses OIDC to deploy directly to your App Service.
4. **Time zone**: Add the Application Setting `TZ=Asia/Kolkata`. App Service runs in UTC by default, which would make budgets, reminders and the This Month checklist switch months at 05:30 IST instead of midnight. Check it from the Kudu SSH console with `date`.


### 🔔 Push reminders (optional)

Reminders stay off until all four of these are done. Until then the Settings card says what is missing and nothing is sent.

1. **Database**: run `node scripts/migrate-to-sql.js` (migration `014_push_reminders.sql`).
2. **Keys**: run `npx web-push generate-vapid-keys` once and add the two values as the Application Settings `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`. The private key is a secret. `APP_BASE_URL` must be set to the site's `https://` address (or set `VAPID_SUBJECT`): push services want to know who is sending, and Apple's may refuse a `localhost` address.
3. **Secret for the daily job**: add the Application Setting `CRON_SECRET`, a random string of at least 32 characters (`openssl rand -hex 32`).
4. **Schedule**: in the GitHub repository, under Settings → Secrets and variables → Actions, add the secrets `REMINDERS_URL` (`https://<your app>/api/cron/reminders`) and `CRON_SECRET` (the same value as in step 3). `.github/workflows/reminders.yml` then calls the app once a day at about 08:07 Indian time, trying up to four times when the app or the database is slow to wake. Run it by hand from the Actions tab (**Reminders** → **Run workflow**) to try it. Any other scheduler works as well: it is one `POST` with the header `Authorization: Bearer <CRON_SECRET>`, and calling it more than once a day announces nothing twice.

Then turn reminders on in Settings on each device, and use **Send a test**.

Things to know:

- **The daily call wakes the database.** On Azure SQL serverless the database then runs until it pauses again. On the free offer that is at least 15 minutes a day counted against the monthly allowance of 100,000 vCore seconds, and with the offer's *auto-pause until next month* setting the database, and with it the app, is unavailable for the rest of the month once the allowance is used up. On the database this was written for, one wake used about 700 vCore seconds, so a daily run is roughly a fifth of the allowance. Check what is left under the database's metrics (**Free amount remaining**) after the first weeks, and do not add more runs per day without doing that sum.
- **GitHub's schedule is best effort.** A run can start late, runs only from the default branch, and in a public repository the schedule is switched off after 60 days without repository activity (GitHub sends an email; re-enable it on the Actions tab). A reminder whose day was missed is sent on the next run if it still applies.
- **The address that sends is fixed to known push services.** A device's subscription is an address at its browser maker's push service, and the server only ever sends to Google's, Apple's, Mozilla's and Microsoft's (`src/utils/pushSubscription.mjs`). A browser that uses another service is refused with a message naming the host, which can then be added with `PUSH_ENDPOINT_HOSTS`.
- **What the push services see.** The message is encrypted for the device; the push service sees that this server sent something to that device, and when, not what it says.
- **Not in a backup.** Subscriptions belong to a device and a site address, so a restore leaves them as they are.

---

## 📄 License
This project is open-source and licensed under the [MIT License](LICENSE).

