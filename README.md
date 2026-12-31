# ALFA Prepaid Fuel Platform, powered by BOUSOL

A closed-loop fuel entitlement system that digitizes the corporate fuel voucher program.
Balances are held in **currency (HTG)**; gallons are shown for reference at each company's contract price.
The distributor sells **diesel and gasoline** only. Every gourde stays traceable to the bank deposit that funded it.

```
01 Fund → 02 Activate → 03 Allocate → 04 Redeem → 05 Reconcile
```

| Surface | Path | Who |
|---|---|---|
| Distributor control center | `/distributor` | Treasury, approvers, admin |
| Corporate client portal | `/corporate` | Company preparer and approver |
| Station app (terminal + manager) | `/station` | Attendants on the station's registered device, station managers |
| Employee wallet (mobile web) | `/employee` | Employees, on their own phone |

## Quick start

Requires Node 22+.

```bash
npm install
npm run seed        # resets server/data/bousol.db with sample data
npm run dev         # API on :8787, web on :5173 (proxied)
```

Production-style: `npm run build && npm start` serves the API and the built web app on port 8787.

### Demo logins (password `demo1234`)

| Role | Login |
|---|---|
| Distributor admin / treasury / approver | `admin@bousol`, `treasury@bousol`, `approver@bousol` |
| Entreprise A preparer / approver | `prep@companya`, `approve@companya` |
| Station attendants (need the terminal activated first) | `attendant1@bousol` … `attendant4@bousol` |
| Station managers | `manager1@bousol` … `manager4@bousol` |
| Employees (phone number; choose a PIN on first sign-in) | `50937000001` (Jean P.), `50937000002` (Marie L.) |

Terminal activation codes: `STATION1` … `STATION4` (reusable in the demo so a device stays registered when the demo resets; single use on a real deployment). Each code registers the device for that station, so sign in with the matching attendant (`STATION2` → `attendant2@bousol`).

**Try the whole loop:** open `/station`, activate with `STATION2`, sign in as `attendant2@bousol`, open a
shift and create a 2,000 HTG diesel request. In another browser profile open `/employee`, sign in as
`50937000001` and set up the phone with a PIN (e.g. `1234`). You can now switch that profile offline.
Tap **Pay at pump**, scan the terminal QR, enter the PIN, and scan the phone's approval code with the
terminal (both screens also have "Enter code manually" for testing without cameras). Confirm the sale. Close the shift with pump totals that don't match to see the variance flow through
the station manager to the distributor.

## How it works

### Screens: dashboard first, then drill down
Each portal opens on its dashboard and keeps the menu short; related pages are tabs inside one menu section.
- **Bandari (7 sections):** Dashboard · Money (funding, bank statements, refunds, station settlement, ledger,
  Sage export) · Fuel operations (shifts, fuel alerts, exceptions, monitoring, offline limits) · Reports
  (reporting, company usage, station performance, map, ask the figures) · Notifications · Setup (clients &
  stations, fuel prices, staff, audit log) · Pilot (readiness, results).
- **Companies (3 sections):** Dashboard · Drivers & allocations (allocations, employees, messages) ·
  Reports (fuel usage, statement, station map, ask the figures).
- **Station managers (3 sections):** Dashboard · Activity (fuelings, shifts) · Reports (station performance,
  map). The dashboard shows today's sales, gallons, open shifts and shifts awaiting Bandari, plus what waits on
  the manager (fuel corrections, exceptions, silent terminal). A shift opens with its totals by fuel (ALFA vs
  pump meter vs POS) and its fuelings; a fueling opens with its price, correction and settlement status;
  *Fuelings* filters by day, fuel and company (`?day=&grade=&companyId=`).
- **Sales charts** (Bandari and station dashboards), built to judge performance: sales trend (by hour today, up
  to now; by day otherwise), by fuel, by station (Bandari only) and by company, for today, 7, 30 or 90 days, in
  HTG or gallons, net of fuel corrections. Each bar shows this period (solid), the period just before (thin grey
  bar; today is compared with yesterday until the same hour) and the change in %; the trend draws the previous
  period as a dashed line. Bars are ranked, and every station is listed even with no sales.
  - **Targets:** Bandari's admin sets each station's monthly ALFA-sales target in gallons (*Set targets* on the
    station chart); in gallons, station bars show a target tick and "% of target", prorated to the period. The
    manager's dashboard shows the month so far against target next to how much of the month has gone.
  - **Drill-down:** clicking a bar narrows the whole panel to that fuel, station or company (combinable, shown as
    removable chips); *Open details* goes to the matching page (station performance, company usage, or the
    station's fuelings). A trend point opens that day.
  - `GET /api/sales/summary?days=&stationId=&grade=&companyId=` (a manager only ever sees their own station),
    `POST /api/stations/targets` (Bandari admin, audited).
- **Drill-downs:** each headline figure opens the page behind it; a station in *Fuel sales today* opens its
  performance, and a company in *Corporate clients* opens its fuel usage (`?station=` / `?company=` links
  can be bookmarked). *Needs attention* lists everything waiting on Bandari (deposits to approve, unmatched
  bank lines, refunds, shifts to reconcile, fuel alerts, exceptions, silent terminals, pending fuel
  corrections), each linking to its page. The same counts show as red badges on the menu and tabs
  (`GET /api/distributor/attention`, refreshed every 30 s).

### Money model
- Company funding, company pool, employee allocations, refunds, reversals and expirations are all in
  **HTG** (integer minor units).
- Each company has a **contract price per gallon** for diesel and gasoline. At the pump the attendant asks
  for either an **amount** ("2,000 gourdes") or a **quantity** (pump preset in gallons). When the employee
  approves, the price is **locked** and the other figure is derived. The wallet is charged in HTG; gallons
  are recorded on the redemption and receipt for reference and for pump-meter reconciliation.
- A contract price change applies to fuelings approved afterwards. Balances are unaffected.

### Ledger (`server/src/ledger.ts`)
One append-only double-entry journal is the source of truth. Balances are computed from journal lines and
never stored or edited. SQLite triggers reject any update or delete on journal tables; corrections post as
reversing entries.

- Every line carries its **lot** (one cleared bank deposit), and each entry must balance **per lot**, so
  every gourde traces back to the deposit that funded it. Allocation and redemption consume lots FIFO by
  expiry.
- Holding accounts (`unallocated`, `available`, `reserved`, station sales) can never go negative per lot.

| Event | Debit | Credit |
|---|---|---|
| Funding activated | Verified bank funds | Company unallocated |
| Employee allocation | Company unallocated | Employee available |
| Redemption reserved (price locked) | Employee available | Employee reserved |
| Fuel confirmed | Employee reserved | Station fuel sales (+ unused remainder back to available) |
| Reversal approved | Station fuel sales | Employee available |
| Return to company | Employee available | Company unallocated |
| Expiration | Unallocated / employee available | Company expired (breakage) |
| Refund approved | Company unallocated | Refunds payable |
| Refund paid | Refunds payable | Verified bank funds |

**Daily balance rule** (checked on the dashboard and at `GET /api/ledger/check`), per lot:
cleared funds = unallocated + employee available + reserved + redeemed + expired + refunded.

### Paying at the pump: works offline, screenshot-proof
The employee's phone does **not** need a connection at the station. The station terminal stays online.

```
Terminal (online)                                  Employee phone (offline OK)
1. Attendant enters fuel, pump, amount or gallons
2. Shows CHALLENGE QR ──────── phone scans ────►   3. Shows station, pump, amount (≈ gallons at the
   (nonce rotates every 30 s)                         synced contract price). Employee enters PIN.
                                                   4. Shows APPROVAL QR, valid 60 s
5. Scans approval QR ◄──────── terminal scans ───
6. Server verifies, locks the price, reserves the amount → attendant dispenses → confirms the sale
```

The approval code contains an **ECDSA P-256 signature** made with a private key generated on the phone at
enrollment and stored as **non-extractable** (WebCrypto + IndexedDB), plus a **PIN proof**
(`HMAC(PBKDF2(PIN), message)`). It is bound to the request, the current challenge nonce, the maximum amount
shown to the employee and a **counter that never repeats**.

| Fraud attempt | Why it fails |
|---|---|
| Screenshot of an approval code reused later or at another pump | Bound to one request and one challenge; counter already consumed → rejected |
| Photo of the station QR sent to someone elsewhere | Challenge rotates every 30 s (previous one accepted for 30 s more) and the request expires in 3 min |
| Approval code edited to a different amount | Signature no longer verifies |
| Copying the wallet to another phone | Private key can't be exported; only the enrolled phone's key is accepted |
| Stolen phone | No PIN → invalid PIN proof; 5 wrong PINs lock the wallet. The phone stores no PIN verifier, so PINs can't be guessed offline |
| Fake "station" QR showing a lower amount | Server checks the code against the real request; the employee's signed maximum must cover the real amount |
| Remote approval by a colluding employee | Employee must physically present the code to the terminal camera within 60 s; the terminal shows the employee's name; a moving bar on the phone exposes static photos |

Enrollment happens once, online, after the employee signs in (and again after assisted recovery, which
revokes the old key). The app shell is cached by a service worker and the last synced wallet is stored on
the phone, so the app opens and pays with no connection. Approvals made offline show as "not yet synced"
and are subtracted from the displayed balance until the phone reconnects. If a contract price rose after
the phone last synced, the terminal refuses the code and asks the employee to connect once.

### Station terminal offline mode
When the connection drops, the terminal keeps selling. While online it downloads an **offline pack** every
minute: each eligible employee's phone public key, a PIN *verifier* (derived from the PIN key, never the
PIN key itself), their balance at download time, company contract prices and limits. Offline, the terminal:

- shows the same rotating challenge QR and checks the phone's answer locally: ECDSA signature, PIN proof,
  single-use counter, request code and nonce, price, and the employee's signed maximum;
- applies **Bandari's offline limits** for that station (see below), never above the employee's balance in
  the pack;
- locks an employee locally after 5 wrong PINs and queues each completed sale on the device.

On reconnect, queued sales sync automatically and idempotently (a resend never double-posts). The server
re-verifies everything. Each phone approval counter is accepted once across all terminals, so a code
reused at two stations is rejected. If an employee spent the same balance offline at two stations, the
gap is charged to the company's unallocated funds; anything still uncovered opens an `offline_shortfall`
exception. Sales that fail verification open an `offline_rejected` exception. A manager acknowledges these
offline reviews with a note, and a second person approves. Shift close is blocked until the queue is synced, so reconciliation always includes
offline sales.

### Offline limits (set by Bandari)
Bandari sets the offline risk it accepts in Distributor → *Offline limits*:
- whether offline mode is on;
- the most per offline sale;
- the most per driver, and how many sales per driver, between syncs;
- the most per terminal between syncs;
- how long an offline pack stays valid.

The pilot starts at **one offline sale per driver**, **5,000 HTG per sale and per driver**, **100,000 HTG per
terminal** and a **24-hour pack**. These are the network limits. Each station can override any of them; for
example, give a poorly connected station more room, or turn offline off for a station under review.

- **Lowering** a limit (or turning offline off) applies at once, so Bandari can react to fraud straight away.
  **Raising** one (or turning offline back on) waits for a second person, an admin or approver who did not
  propose it. Every change, with its reason, is in the history and the audit log.
- Terminals get new limits with their next offline pack, within a minute of being online. A station with
  offline turned off loses its pack and can't sell offline.
- Synced sales are checked against the limits in the pack the terminal sold with. A sale over the limit per
  sale, beyond the driver's sales or amount, beyond the terminal total, or made after the pack expired is
  still posted (the fuel is in the tank). It also opens an `offline_restriction` exception for review.

### Driver restrictions
A company approver sets, per driver (Employees → *Restrictions*): the fuel types allowed (diesel, premium
diesel, gasoline), the stations allowed, caps per fill-up, per day and per month (Haiti calendar) in HTG, in
gallons or both (whichever is reached first applies), and the vehicle: plate, type, make and model, color and a
short description. A company can
also require a plate for every driver. The rules are checked:

- **online**, when the station submits the phone's approval: a refused fueling never reserves money;
- **offline**, by the terminal from its pack (the rules narrowed to that station, plus what the driver used
  that day and month at download time, plus the terminal's own offline sales);
- **at sync**, again on the server. A sale that broke a rule changed after the download is still posted (the
  fuel is in the tank) and opens an `offline_restriction` exception for review.

The attendant sees the plate and the vehicle before fueling, and it is stored on each fueling and its receipt. The driver's
phone shows the rules and what is left today and this month, and refuses to sign a request it knows breaks
them. Every change is in the audit log with the rules before and after.

### Allocation by fuel (HTG or gallons)
Each line of an allocation batch is for **any fuel** (an amount in HTG) or for **one fuel** (diesel, premium
diesel or gasoline), as an amount or as **gallons**. Gallons are valued at the company's contract price for that
fuel when the batch is prepared (a recurring benefit in gallons is revalued at each month's price). The money
goes into the driver's wallet as usual and is **set aside for that fuel** (`server/src/earmarks.ts`): a fueling
can use the driver's any-fuel balance and its own fuel's set-aside, never another fuel's. The ledger is
unchanged; set-asides only limit how the wallet balance is spent, are given back when less is dispensed, on a
cancel or a refunded dispute, and shrink to fit when money is returned to the company or expires. The wallet,
the company roster and the station's offline pack show what each fuel can spend.

Premium diesel is a third fuel with its own contract price per company (Distributor → prices). Older databases
are upgraded on start. Station monthly sales (station performance) still count premium diesel with diesel.

### Notifications (distributor and clients)
In-app notices, shown at the top of the driver's wallet, the company portal and the station apps (no SMS or
push, so no cost per message; `server/src/services/notifications.ts`).
- **Bandari** (Distributor → *Notifications*) sends announcements, promotions (optionally between two
  dates) and **station closed / open again**, to drivers, company staff and/or station staff, for all or
  chosen companies or stations. Closing a station marks it *closed* with the reason on every map until it
  is reopened; reopening ends the "closed" notice. Drivers whose company limits them to other stations are
  not told about that station.
- **Client companies** (Corporate → *Messages to drivers*) write to all their drivers or chosen ones.
- Each person marks notices *Got it*; the sender sees how many read it and can withdraw a notice.
- **SMS to drivers:** any notice to drivers can also go by SMS (*Also send by SMS*), Bandari's and the
  companies' alike. Before sending, the screen shows how many drivers and messages it is and the exact
  text (`ALFA: <title> - <message>`, or the company's name for its own messages; two SMS parts at most).
  Recipients follow the same rules as the in-app notice; drivers who turned SMS off in their wallet, or with
  no usable number, are skipped. A worker sends the queue (right away and every minute), retries a failure
  up to three times, and the sent list shows sent / failed per notice. A promotion set for later goes out
  when it starts; withdrawing a notice stops SMS not yet sent (`server/src/services/sms-outbox.ts`).
  **No SMS provider is set by default: messages are only recorded, nothing is sent and nothing is paid.**
  To go live, set on the server:

  | Variable | Effect |
  |---|---|
  | `SMS_PROVIDER=twilio` + `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | Sends through Twilio. |
  | `SMS_PROVIDER=http` + `SMS_HTTP_URL` (+ `SMS_HTTP_TOKEN`) | POSTs `{"to": "+509…", "text": "…"}` as JSON (Bearer token if set) to a local aggregator or operator gateway (Digicel, Natcom, …). |

- **Terminal alerts:** when a station terminal has not checked in for 30 minutes during an open shift,
  Bandari (top of the console) and that station's manager are alerted; it clears by itself with a
  "back online" notice when the terminal reconnects (`server/src/services/terminal-alerts.ts`). Drivers are
  not told automatically, since a quiet terminal usually means the internet is down while the station keeps
  selling offline: Bandari calls the station and, if it is really closed, tells drivers in one click (and
  reopens it the same way).

### Fuel corrections (vehicle could not take all the fuel)
When a tank fills before the amount approved and the fueling was confirmed for more than went in, the
attendant taps *Did not all go in?* on the fueling (within 24 hours) and enters the gallons that actually
went in and why. The **station manager authorizes it**: on the terminal by typing their own login and
password (supervisor override, same lockout as sign-in), or later from the manager view. The attendant can
never approve their own correction. Once approved, the difference goes back to the driver's wallet (and to
the fuel's set-aside), the shift's recorded totals drop by it so the pump meter reconciles, and settlement
deducts it from what the station is owed. A shift cannot close while a correction waits
(`server/src/services/fuel-corrections.ts`).

### Fuel price changes
Bandari changes the price per gallon of one fuel for every company at once, or for chosen companies
(Distributor → *Fuel prices*): either **to a new price** or **up or down by an amount**, which keeps each
company's negotiated difference. The screen shows every company's price now and after. A second distributor
person approves; the change applies at once or at a chosen time (e.g. the official change at 06:00), and a
scheduled one can be cancelled before it starts (`server/src/services/price-changes.ts`; scheduled changes
apply before each request and every minute on the server).

Rolled out to everyone: contract prices change for the next fueling and for allocations in gallons (a draft
batch in gallons is valued when it posts); station terminals refresh their offline pack within a minute when
online; a driver's phone gets the new price at its next sync, and an approval signed at the old price is
refused with "connect once and try again". Fuelings already approved keep their price. Every app shows a
notice of upcoming and recent changes; drivers and companies see their own price before and after.

### Station settlement
What Bandari owes each station for the fuel drivers redeemed there is settled in its own record
(Distributor → *Station settlement*), separate from the ledger: the station's fuel sales (`stn:N:clearing`)
stay as the reports read them, and the payment itself happens at the bank.

- **Treasury prepares** a settlement for a station up to a date (Haiti calendar). It takes every confirmed
  fueling not yet settled, with refunds already made on it deducted beside it, and deducts refunds approved
  since on fuelings settled earlier. Each fueling is settled exactly once.
- **Held back automatically**: a fueling with an open dispute or offline review, or on a shift that is still
  open or has an unexplained variance. It waits for the next settlement once cleared.
- **Overrides**: the preparer can include a held fueling on purpose, with a note; the approver sees it flagged.
- **A second person approves** (not the preparer). The holds are checked again first: if a dispute, review or
  refund changed anything since it was prepared, approval is refused and the settlement is cancelled and
  prepared again.
- **Treasury records the payment reference** (not the approver). A settlement can be cancelled, with a
  reason, until it is paid; its fuelings can then be settled again.
- The driver's receipt shows **Reconciled** once the fueling is in an approved settlement (a sale still on the
  phone shows *Not yet synced*, a synced one *Recorded, not reconciled yet*). Every step is in the audit log.

### Console monitoring
Distributor → *Monitoring* is read-only and has four tabs:

- **Transactions**: every fueling, with filters for dates (Haiti calendar), station, status, online or offline, and search by
  code, driver, plate or company. Each one is checked against its own records:
  - **Mismatches**: no ledger entry; the ledger amount differs from the receipt (an offline shortfall is
    accounted for); gallons × price doesn't match the amount; charged more than the driver approved; an online
    fueling with no phone signature.
  - **To check**: approved but never completed after 30 minutes; an offline sale synced more than 24 hours late.
- **Terminals**: each terminal reports every minute while online (`POST /api/station/heartbeat`). It sends the
  sales still saved offline (how many, how much, the oldest), and its offline pack download and last sync are
  recorded. A terminal that goes quiet during a shift, or with sales still on it, is marked *Act now*.
- **Driver phones**: when each phone was set up, its last approval and how many approvals in 30 days. Drivers
  with no phone, a phone changed 3 or more times in 30 days (a shared or stolen wallet shows up this way) or a
  wallet locked by wrong PINs are flagged.
- **Check a receipt**: enter the code from a driver's phone or a slip, and the amount and gallons shown on it.
  The console says whether it matches the record, and a code that isn't on record is reported as not genuine.
  Each check is in the audit log. The driver's receipt now shows its code.

### Controls
- **Maker-checker** wherever money moves: the person who matches a deposit can't activate it;
  batches over the company threshold need a second approver; whoever proposes a reversal or adjustment
  can't approve it.
- **Single-use, rotating QR** requests with a 3-minute expiry; a conditional update guarantees only one approval wins.
- **The employee confirms the exact amount, fuel, station and pump** with a PIN before anything is reserved.
  The wallet is only charged when the attendant confirms what was dispensed; any unused remainder is released.
- **PIN lockout** after 5 wrong attempts; **device binding** of each employee wallet to one phone with a
  non-extractable signing key; **assisted recovery** (revoke key, unbind phone, temporary password) by the
  company approver.
- **One terminal per station**, activated with a one-time code; attendants can only sign in on their own
  station's terminal, under a named shift.
- **Freeze** any company, employee, station, terminal or lot.
- **Duplicate phone numbers** in a batch are held for review until an approver releases them.
- **Recurring monthly benefits** pause themselves when the funded balance can't cover the run.
- **Shift close** compares what was charged (HTG) with POS program sales, and recorded gallons with pump
  meters; variance over either tolerance holds the shift → manager explanation → distributor decision.
- **Bank statement import** (CSV): credits whose description carries the funding reference (`TR-xxxx`) and
  the exact amount are matched automatically; others wait in a queue for manual matching or "ignore".
  Bank references can never fund two requests. The importer counts as the matcher, so a different person
  still activates the lot.
- **Refunds** of unallocated funds: company approver requests →
  distributor approver approves (the amount leaves the pool and becomes a payable) → treasury records the
  outgoing transfer (must be a different person from the approver).
- Full **audit log** of every action.

## Project layout

```
server/            Fastify API + SQLite (node:sqlite)
  src/ledger.ts    double-entry journal, FIFO lot picking, balance rule
  src/services/    funding, allocation, redemption (shifts), exceptions, admin, reports
  src/app.ts       HTTP routes and validation
  test/            service-level and HTTP tests (vitest)
web/               React + Vite single-page app for all four surfaces
```

`npm test` runs the server test suite. Configuration (lot validity, QR expiry, variance tolerance, PIN
attempts) lives in `server/src/context.ts`.

## Deploying

Production runs on one server with Docker: the app, Caddy for HTTPS and Litestream for a continuous off-site
copy of the database, plus checked local snapshots every 6 hours. **[deploy/README.md](deploy/README.md)** is
the runbook: what to rent, first installation, the monthly restore drill, real restores, updates and rollback.
Every merge to `main` publishes the image `ghcr.io/judejbpb/prepaid-fuel` (`.github/workflows/docker.yml`).

In production (`NODE_ENV=production`) the server:
- refuses to start on an empty database without `ADMIN_LOGIN` / `ADMIN_PASSWORD`, or on a database that holds
  the demo accounts;
- writes every commit to disk before confirming it;
- shuts down cleanly on `docker stop`;
- reports database and backup health at `/api/health`.

`npm run seed` refuses to run there. `npm run verify-db -w server -- <file>` checks any database file:
integrity, ledger balances and record counts.

## Languages
The apps are in **French by default**, with English available from the FR | EN switch on every sign-in
screen and app header (the choice is remembered on the device). UI text is written in English in the code
and wrapped in `t('…')` (`web/src/i18n.ts`); the French lives in `web/src/i18n/fr/*.ts`, keyed by the English
text. `npm test` runs `scripts/check-i18n.mjs`, which fails if any `t()` text has no French. Amounts and dates
use French formatting (1 500,00 HTG, 15 oct.). The API answers error messages in the language the app sends
in the `x-lang` header (`server/src/i18n.ts`), French when it is missing.

## Hosted demo (Vercel)
`scripts/build-vercel.mjs` builds the web app plus one serverless function for the API, seeded with demo data.
Serverless instances start and stop on their own, so connect a **Vercel Blob** store to the project
(Storage → Create → Blob, private, connected to this project; it adds `BLOB_READ_WRITE_TOKEN`). The API then
keeps its database there (`server/src/demo-persist.ts`): sign-ins, enrolled phones and sales survive cold
starts, redeploys and requests that reach different instances. Without a store the demo lives in memory
and resets whenever an instance restarts. To start the demo over, delete `demo/bousol-demo.db` from the store.

## Android apps
`mobile/` wraps the web app in two Android apps (Capacitor), built from one project as product flavors:

| App | Package | Opens |
|---|---|---|
| ALFA Station | `ht.bousol.station` | `/station` (tablet or phone at the pump) |
| ALFA Wallet (driver app) | `ht.bousol.wallet` | `/employee` |

Both block screenshots, screen recording and the recent-apps preview (`FLAG_SECURE`), ask for the camera
for QR scanning, and keep working offline after the first launch (the web app's service worker). The
GitHub Actions workflow `Android test build` builds both on every change under `mobile/` and publishes
them as the `android-test` pre-release; run it by hand to point the apps at another server (`app_url`).

Test builds are signed with `mobile/android/app/test-builds.keystore`, a public key that exists only so a
new test APK installs over the previous one. It is never used for releases.

### Releases (signed, for drivers and Google Play)
The workflow `Android release` (run by hand, input `version_name` such as `1.0.0`) builds both apps signed
with the private upload key: an `.aab` per app for Google Play (in the run's artifact) and a signed APK per app,
published as the GitHub release `android-v<version>`. Release build numbers are 10000 + the run number, so
they are always above test builds. It stops with a clear error if a secret is missing. Make the upload key
once, keep it (and its password) somewhere safe offline, and add it as repository secrets:
```bash
keytool -genkeypair -v -keystore alfa-upload.jks -alias alfa-upload -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 alfa-upload.jks   # → secret ANDROID_KEYSTORE_BASE64
# secrets ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS (alfa-upload), ANDROID_KEY_PASSWORD (if different)
```
With Play App Signing, Google holds the app signing key and this is only the upload key, which Google can
reset if it is lost. Listing text, the privacy-policy link and the Data safety answers are in
`mobile/store/README.md`.

### Getting drivers on the app
- `/app` is the public download page: the Android download button, install steps (French and English), a QR
  code to open it on the driver's phone, and a link to use the wallet in the browser (iPhone).
- Companies get the link from **Employees → Driver app** in the corporate portal: QR code, a ready message to
  copy, and a WhatsApp button.
- `/privacy` is the privacy policy (camera, location, what is kept and who sees it), required by Google Play.

### Retiring old builds
Each app adds `ALFA-Wallet/<build>` or `ALFA-Station/<build>` to its user agent. Server settings:

| Variable | Effect |
|---|---|
| `MIN_WALLET_BUILD`, `MIN_STATION_BUILD` | Older builds get `426 update_required` on every API call and show a full-screen "Update required" with the download button. Unset or 0: every build is allowed. Browsers are never affected. |
| `WALLET_APK_URL`, `STATION_APK_URL` | Download links used by `/app` and the update screen. Default: the `android-test` pre-release; after the first signed release use `https://github.com/judejbPB/Prepaid-fuel/releases/latest/download/ALFA-Wallet.apk` (and `ALFA-Station.apk`). |

To build locally (Android Studio or the Android SDK required):
```bash
cd mobile && npm ci && npx cap sync android && node scripts/flavor-configs.mjs
cd android && ./gradlew assembleStationDebug assembleWalletDebug
```

## Pilot rollout kit
- **Roster import** (corporate portal, Employees → Import from Excel): one row per driver with a name and phone,
  optional department and plate; French or English headers, first and last name in one or two columns, Haiti numbers
  with or without 509. A preview checks every row (missing name, bad phone, duplicate in the file, phone already
  with another company's wallet, bad plate; drivers already on the roster are left out), then the valid rows are
  created in one go. Each new driver gets a temporary password, shown once, to download (CSV) or print. Plates are
  saved only when an approver imports (restrictions stay with approvers). `POST /api/companies/:id/employees/import`.
- **Pilot readiness** (distributor, Pilot readiness): each company's and station's set-up steps, worked out from the
  live data (contract prices, approver, drivers, wallets set up, first deposit, first allocation, first fueling;
  station location, hours, manager, attendants, terminal activated and online, first shift, first sale).
  `GET /api/pilot/readiness`.
- **Quick-start guides** at `/guides` (driver, attendant, station manager, company administrator), French and
  English, one printed sheet per role, naming the buttons exactly as the screens do.

## Pilot review kit

What the distributor brings to the contract meeting at the end of the pilot.

- **Ratings (1–5 stars plus an optional comment).** Drivers rate a fueling on their receipt. Attendants rate their shift once it is closed. Everyone signed in to a console (distributor, company, station manager) and drivers in the wallet can use **Give feedback**. A fueling or shift is rated once per person.
- **Pilot results** (`/distributor/pilot-results`, distributor staff). Covers the pilot period, or any dates and client company you pick:
  - fuelings completed, fuel paid from wallets, median time from request to driver approval, share approved offline;
  - disputes per 100 fuelings and the median time to settle them;
  - shifts checked automatically and held for a difference;
  - wallets set up out of drivers enrolled;
  - fuelings per week;
  - satisfaction by group, and comments shown without names.

  **Print or save as PDF** prints the page without the menu.
- **Before and after ALFA.** Under **Pilot settings** the distributor admin enters:
  - the pilot's name, dates and client company;
  - the voucher programme's monthly figures: vouchers used, vouchers lost, stolen or disputed, staff hours reconciling, and minutes per fueling at the pump.

  The results page sets those figures next to the pilot's, scaled to 30 days. Saving the settings is audited.
- **Feedback inbox.** On the same page, every rating with the person's name, to read and mark as read.

API: `POST /api/feedback`, `GET /api/feedback/rated`, `GET /api/feedback`, `POST /api/feedback/:id/read`, `GET|POST /api/pilot/settings`, `GET /api/pilot/results?from&to&companyId`.

## Not yet built (pilot follow-ups)
- Hardware-backed keys (Android Keystore) with biometric unlock alongside the PIN. (Signed release builds and
  the Play listing are ready; publishing on Google Play needs the upload key and a Play Console account.)
- Direct bank API feed (statement import is CSV upload today).
- SMS/WhatsApp notifications, report exports.
- Production hardening: Postgres, rate limiting, secrets management, monitoring.
