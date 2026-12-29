# Production hosting runbook

How to run ALFA for real money: one server, HTTPS, backups on the server and off-site, and a tested way to
restore. The test site on Vercel stays a demo; nothing here touches it.

## What runs

| Part | What it does |
| --- | --- |
| **app** | The ALFA server and the four web apps (image `ghcr.io/judejbpb/prepaid-fuel`, built on every merge to `main`). The database is one SQLite file in the `alfa-data` volume. Every commit is written to disk before it is confirmed. |
| **caddy** | HTTPS on your domain. It gets and renews the certificate automatically, redirects http to https and adds security headers. |
| **litestream** | Copies every database change, about once a second, to object storage in another place. It keeps 30 days of history, so the database can be restored to any moment in that window. |
| **Local snapshots** | Every 6 hours the app writes a checked copy of the database to `/data/backups` and keeps the last 28 (7 days). |

`/api/health` answers 200 when the database works and the last snapshot is recent. It answers 503 otherwise,
so an uptime monitor can alert you.

## What you need

1. **A server.** Any Linux VPS with Docker works: 2 vCPU, 4 GB RAM and 40 GB disk is plenty for the pilot.
   Examples are Hetzner CX22 (around €5 a month) and DigitalOcean (around $12 a month). Check current prices
   and whether Bandari or its bank needs the data kept in a particular country.
2. **Object storage for the off-site copy.** Use a different provider or region from the server, for example
   Cloudflare R2 (the first 10 GB are free), Backblaze B2 or DigitalOcean Spaces. Create:
   - a private bucket;
   - an access key that can only read and write that bucket.
3. **A domain name**, for example `alfa.bandari.ht`, with an **A record** pointing at the server's IP address.
4. **An uptime monitor** on `https://<domain>/api/health`. UptimeRobot or Better Stack have free plans. Send
   the alerts to two people.

## Free tier (internal pilot, $0)

Before a contract is signed, the internal pilot (the distributor's own employees as the client company) can run
on free services with this same kit. When the contract is signed, move to a paid server with **Moving to a paid
server** below: the data comes along, nobody signs up again.

| Part | Free option | Limits that matter |
| --- | --- | --- |
| Server | **Oracle Cloud Always Free**, Ampere A1 (ARM), 2 OCPU / 12 GB RAM, Ubuntu 24.04 | A card is asked for identity checks but not charged while you stay on Always Free. Never click *Upgrade to Pay As You Go*. |
| Off-site copy | **Backblaze B2**, first 10 GB free | No card needed. Years of pilot data fit. |
| HTTPS | Let's Encrypt, built into Caddy | — |
| Domain | A subdomain of a domain you already own, e.g. `pilote.example.ht` | — |
| Uptime alerts | UptimeRobot free plan | — |

### 1. Oracle Cloud server

1. Sign up at cloud.oracle.com. Choose **US East (Ashburn)** as the *home region*: Always Free servers only run
   in the home region, and it can't be changed later.
2. *Compute → Instances → Create instance*:
   - Image: **Canonical Ubuntu 24.04**. Shape: **Ampere → VM.Standard.A1.Flex**, **2 OCPU, 12 GB** (Always Free
     allows up to 4 OCPU / 24 GB in total). Check the *Always Free-eligible* label is shown.
   - Networking: keep the new public subnet and **assign a public IPv4 address**.
   - Add your SSH public key. Boot volume: the default (about 47 GB) is enough.
   - "Out of host capacity" means Ashburn has no free ARM machines at that moment: try again later or the next day.
3. Open the web ports. *Networking → Virtual cloud networks → (your VCN) → Security Lists → Default Security
   List → Add Ingress Rules*: source `0.0.0.0/0`, TCP, destination ports `80,443`; and one more for UDP `443`.
4. Oracle's Ubuntu image also has its own firewall that blocks everything but SSH. On the server:
   ```bash
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp -m multiport --dports 80,443 -j ACCEPT
   sudo iptables -I INPUT 6 -p udp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   ```
5. Point the domain's A record at the instance's public IP.

### 2. Backblaze B2 bucket

1. Sign up at backblaze.com (B2 Cloud Storage). *Buckets → Create a Bucket*: a unique name, **Private**,
   encryption **Enabled**. Note the bucket's **Endpoint**, e.g. `s3.us-east-005.backblazeb2.com`.
2. *Application Keys → Add a New Application Key*: allow access to **this bucket only**, *Read and Write*.
   Copy the keyID and applicationKey now: the key is shown once.
3. In `.env`:
   ```bash
   LITESTREAM_BUCKET=<bucket name>
   LITESTREAM_ENDPOINT=https://s3.us-east-005.backblazeb2.com     # your bucket's endpoint, with https://
   LITESTREAM_REGION=us-east-005                                   # the part after "s3." in the endpoint
   LITESTREAM_ACCESS_KEY_ID=<keyID>
   LITESTREAM_SECRET_ACCESS_KEY=<applicationKey>
   ```

### 3. Install

Follow **First installation** below as written; the image picks the ARM version by itself. Then run the
**restore drill** once and add the UptimeRobot monitor on `https://<domain>/api/health` (alerts to two people).

### What to watch on the free tier

- **Idle reclaim.** Oracle may stop an Always Free server that stays nearly idle for 7 days, and emails the
  account first. Read those emails. If it happens, create a new instance (steps 1–4), copy the same `.env`,
  and use **Real restore** below (restore before the first `docker compose up`): the off-site copy brings everything back up to about the last second.
  This is what the monthly restore drill rehearses.
- **Money in the pilot.** The outside security test comes with the contract. Until then keep the pilot to the
  distributor's own employees, one or two stations and a small fuel budget.

## Moving to a paid server

When the contract is signed (any provider; the image runs on Intel/AMD and ARM):

1. On the free server: `docker compose stop app`, wait a few seconds so Litestream sends the last changes, then
   `docker compose down`.
2. On the new server: install Docker and the kit, copy **the same `.env`** (same bucket and keys), and follow
   **Real restore** below. Restore first: don't run `docker compose up` before the restore. Then check the
   ledger balance in the control center.
3. Change the domain's A record to the new server. Stations and phones keep working offline while DNS updates,
   then resync. Keep the free server off (not deleted) for a week, then delete it.
4. Book the outside security test before other client companies join.

## First installation

On the server:

```bash
# Docker (Ubuntu/Debian)
curl -fsSL https://get.docker.com | sh

# The deploy kit
git clone https://github.com/judejbPB/Prepaid-fuel.git alfa && cd alfa/deploy
cp .env.example .env && chmod 600 .env
nano .env        # DOMAIN, ACME_EMAIL, ADMIN_LOGIN/PASSWORD, LITESTREAM_* (and ANTHROPIC_API_KEY if wanted)

# The image is public (like the repository): no registry sign-in is needed. It runs on Intel/AMD and ARM servers.
docker compose up -d
docker compose ps          # app should be "healthy" within a minute
```

Then:

1. Open `https://<domain>`, sign in to the distributor control center with `ADMIN_LOGIN` /
   `ADMIN_PASSWORD`. You're asked to set up **two-step sign-in** first (an authenticator app on your phone;
   save the recovery codes away from the phone). Then **change the password**.
2. Remove `ADMIN_PASSWORD` from `.env`. It's only used to create the first account on an empty database.
3. Set up the rest from the control center: client companies, contract prices, stations, terminals and staff.
   Distributor staff set up two-step sign-in at their first sign-in. If one of them loses their phone and their
   recovery codes, another admin resets it under *Comptes du personnel*, which is also where you disable an
   account when someone leaves and set a temporary password when someone forgets theirs (check who is asking
   first). New staff choose their own password at their first sign-in. Have at least two distributor admins, so
   one can reset the other.
4. Run the **restore drill** below once. A backup you have never restored is not yet a backup.

The server refuses to start in production:
- on an empty database without `ADMIN_LOGIN` / `ADMIN_PASSWORD`;
- on a database that still holds the demo accounts. `npm run seed` also refuses to run there.

## Backups and restoring

**Restore drill: monthly, and after changing storage keys.** It restores the latest off-site copy to a scratch
file, checks SQLite integrity, the ledger's balance rules and the record counts, then deletes the scratch file.
It never touches the live database.

```bash
cd ~/alfa/deploy && ./restore-drill.sh      # ends with "Restore drill passed."
```

**Real restore.** Use it when the server is lost or the database is damaged, and to move servers. Use the
same `.env` (same bucket and keys).

**On a new server, restore before the first `docker compose up`.** Starting the stack first creates an empty
database, Litestream copies it to the bucket as the newest version, and a restore would then bring back that
empty database instead of your data.

```bash
cd ~/alfa/deploy
docker compose stop app litestream                                  # same server only; nothing to stop on a new one
docker compose run --rm --no-deps --entrypoint true app             # new server: prepares the data volume for the app user
docker compose run --rm --no-deps --entrypoint sh litestream -c \
  "rm -f /data/bousol.db /data/bousol.db-wal /data/bousol.db-shm && \
   litestream restore -config /etc/litestream.yml -o /data/bousol.db /data/bousol.db"
#   to a moment in time, add:  -timestamp 2026-11-03T14:00:00Z
docker compose up -d
docker compose exec app node_modules/.bin/tsx server/src/verify-db.ts /data/bousol.db
```

**From a local snapshot**, if the off-site copy can't be reached: stop the app, then copy a snapshot over the
database. Snapshots are named by UTC time, e.g. `/data/backups/alfa-20261103T120000Z.db`.

```bash
docker compose stop app
docker compose run --rm --no-deps --entrypoint sh app -c \
  "cp /data/backups/<snapshot>.db /data/bousol.db && rm -f /data/bousol.db-wal /data/bousol.db-shm"
docker compose up -d
```

After any restore, check in the control center that the ledger balance check is green and that the last
deposits and fuelings are there. Then tell the stations to resync their terminals.

## Updates and rolling back

Every merge to `main` publishes `:latest` and `:sha-<commit>`.

```bash
cd ~/alfa/deploy && docker compose pull app && docker compose up -d app
curl -s https://<domain>/api/health     # "version" shows the commit now running
```

The app finishes requests in progress and closes the database cleanly before it restarts. Update outside
fueling peaks; the restart takes a few seconds, and offline terminals keep selling during it.

To roll back, set `ALFA_IMAGE=ghcr.io/judejbpb/prepaid-fuel:sha-<previous commit>` in `.env`, then run
`docker compose up -d app`. Database changes are always additions (new tables and columns), so an older
version still opens a newer database.

## Day to day

- **Logs:** `docker compose logs -f app`. Logs are capped at 5 × 20 MB per service.
- **Disk:** keep at least 30 % free. `docker system prune` removes old images after updates.
- **Server updates:** apply OS security updates monthly (`unattended-upgrades` on Ubuntu). Restart Docker
  services after kernel updates.
- **Secrets:** `.env` holds the storage keys and the AI key. Keep it readable only by the admin
  (`chmod 600`), never commit it, and rotate the keys if someone with server access leaves.

## Not covered here (separate ClickUp items)

- **Security hardening and an external penetration test:** rate limiting, sign-in protection, firewall rules
  and a review of every role's access.
- **A second server for zero-downtime updates.** One server is enough for the pilot.
- **Google Play release** of the station and wallet apps. They need to point at the production domain.
