# SUP — демонстрационный стенд (M-067)

Docker Compose policy for the SUP demo stand: PostgreSQL 16, M-060 migrations, the deterministic M-064 dataset, the
Hono API (M-007 + M-065), the built web bundle (M-008 + M-066) and one Caddy front door.

The stand is a **demo environment**, not a production cutover: production runbook, backup and rollback logic belong to
M-057. TLS terminates at Caddy and the stand stays reachable by IP for review.

---

## 1. What runs

| Service | Image | Purpose | Health gate |
|---|---|---|---|
| `postgres` | `postgres:16-alpine` | durable demo database, named volume `sup-stand_pgdata` | `pg_isready` |
| `migrate` | `sup-api:stand` | one-shot: 16 forward M-060 migrations (`--migrate-only`) | exit code 0 |
| `seed` | `sup-api:stand` | one-shot: M-064 `large` / `sup-stand-v1` dataset + 101 verification checks (`--seed-only`) | exit code 0 |
| `api` | `sup-api:stand` | M-007 session/probes + M-065 `/api/v1` routes over PostgreSQL | HTTP `/readyz` |
| `web` | `sup-web:stand` | static Vite bundle (`apps/web/dist`) served by Caddy | HTTP `/index.html` |
| `caddy` | `caddy:2.10-alpine` | public entrypoint: reverse proxy, TLS-or-HTTP, security headers | HTTP `/healthz` |

Order enforced by compose `depends_on` conditions: `postgres healthy → migrate completed → seed completed → api healthy → caddy`.

## 2. Ports

| Port | Owner | Notes |
|---|---|---|
| 80/tcp | `caddy` | public HTTP (default `SUP_SITE_ADDRESS=:80`) |
| 443/tcp | `caddy` | public HTTPS once `SUP_SITE_ADDRESS` is a DNS name |
| 3000/tcp | `api` (internal only) | reachable through Caddy at `/api/*`, `/healthz`, `/readyz` |
| 80/tcp | `web` (internal only) | static bundle behind Caddy |
| 5432/tcp | `postgres` (internal only) | never published |

The controller's VPS (`2.29.123.24`, 2 vCPU / 3.7 GB) needs ports 80/443 free.

## 3. First boot

```bash
cd /home/truffle/Downloads/SUP
cp deploy/.env.example deploy/.env
# edit deploy/.env: POSTGRES_PASSWORD, SESSION_SECRET, SUP_PUBLIC_HOST if you want a DNS name
docker compose -f deploy/docker-compose.yml up -d --build
docker compose -f deploy/docker-compose.yml ps
```

Published web entrypoint: `http://2.29.123.24/` (or `SUP_SITE_ADDRESS` when a domain is set).

### Demo credentials

All six accounts share one password, `SUP_DEMO_PASSWORD`:

| Role | Login | Kind | Notes |
|---|---|---|---|
| manager | `demo.manager` | employee | workbench, board, transitions, reports |
| developer | `demo.developer` | employee | workbench + editors |
| support | `demo.support` | employee | first-line queues and editors |
| client | `demo.client` | client | client portal (`employerId` = counterparty UUID) |
| finance | `demo.finance` | employee | finance reads, payroll/rate permissions |
| admin | `demo.admin` | employee | administration reads (in-memory admin console) |

- **Default password: `sup-stand-2026`** (documented value). Override it in `deploy/.env` **before first boot**; the
  stand prints only a warning naming the variable, never the value.
- Password hashes are real Argon2id hashes (19 MiB, 2 iterations, single lane — the same work factors M-003 verifies).
- The login form asks for **three** fields: account kind (`internal`/`client`), **employer id** and login. For internal
  accounts the employer id is the demo **tenant UUID**; for the client account it is the counterparty UUID.
  Both are published (no secret) at `GET /api/v1/stand/demo` and shown in the collapsible "Демо-доступы" panel in the
  bottom-right corner of the web UI. The same response carries each account's `userId` and `employeeId`, which is the
  M-003 actor → M-011 employee (and M-020 client-employee) crosswalk the API resolves on every request.
- The stand prints the demo logins once on boot:
  `[DemoStandDeployment][StandServer][BLOCK_DEMO_USERS] demo logins: demo.manager, ...`
- The account ids are deterministic UUIDs derived from tenant + login, so restart and reseed are idempotent.

## 4. Health and smoke

```bash
curl -fsS http://127.0.0.1/healthz
curl -fsS http://127.0.0.1/readyz
BASE_URL=http://2.29.123.24 SUP_DEMO_PASSWORD=sup-stand-2026 ./deploy/smoke.sh
```

`smoke.sh` needs `curl` and `python3` (JSON parsing, no `jq`). It checks health/readiness, logs in as every role, lists
tasks, opens the Kanban board, transitions one task, reads KPIs, lists client-portal projects, runs a report query and
reads the admin user list. Every failure prints `FAIL: <check>: expected …, got …` and the script exits non-zero.

Compose-level checks:

```bash
docker compose -f deploy/docker-compose.yml config     # syntax validation
docker compose -f deploy/docker-compose.yml ps
docker compose -f deploy/docker-compose.yml logs --tail=120 api seed migrate
```

## 5. Reset (drop schema → migrate → seed → verify)

The seed is idempotent (`ON CONFLICT (id) DO UPDATE … WHERE IS DISTINCT FROM`), so a re-run inserts nothing and reports
`inserted=0`. There are two reset paths:

```bash
# A. reseed an existing database (safe, idempotent, keeps the schema)
docker compose -f deploy/docker-compose.yml run --rm seed

# B. full destructive reset (drop the volume, then migrate + seed from scratch)
docker compose -f deploy/docker-compose.yml stop api
docker compose -f deploy/docker-compose.yml down
docker volume rm sup-stand_pgdata          # DESTROYS demo data; never the production volume
docker compose -f deploy/docker-compose.yml up -d --build
```

Both paths end with the same deterministic dataset (`sup-stand-v1`, 77,682 rows), the same plan hash and the same
110 seed-verification checks; the seeded ledger aggregates reconcile exactly to the finance view totals. `apps/api/src/stand/index.ts` exposes the same procedure as `resetStandData` (drop →
migrate → seed → verify) for an operator-injected runtime; it refuses `NODE_ENV=production` and refuses to continue when
a step fails, so the database is never left half-seeded.

## 6. Backup and restore of the PostgreSQL volume

The `postgres` container mounts `./backups` at `/backups`.

```bash
# logical backup (portable, recommended before any reset); credentials come from the container environment
docker compose -f deploy/docker-compose.yml exec -T postgres \
  sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "backups/sup-$(date +%Y%m%dT%H%M%S).dump"

# restore into a fresh volume
docker compose -f deploy/docker-compose.yml stop api
docker compose -f deploy/docker-compose.yml exec -T postgres \
  sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < backups/<file>.dump
docker compose -f deploy/docker-compose.yml up -d
```

Volume-level copy (cold backup) — stop writers first:

```bash
docker compose -f deploy/docker-compose.yml stop api
docker run --rm -v "${SUP_PG_VOLUME:-sup-stand_pgdata}:/data" -v "$PWD/backups:/backup" alpine \
  tar czf "/backup/sup-pgdata-$(date +%Y%m%d).tar.gz" -C /data .
docker compose -f deploy/docker-compose.yml start api
```

## 7. Web build

The repository has no root `build` script (a manifest outside this phase's write scope), so the documented command is:

```bash
bun x vite build apps/web        # -> apps/web/dist (index.html + assets)
# equivalent from the package directory:
cd apps/web && bun run build
```

The `Dockerfile.web` stage runs exactly `bun x vite build apps/web` and copies `apps/web/dist` into the static image.
The bundle talks to the same origin: `POST /api/v1/session/login` and `/api/v1/*` are proxied by Caddy, so no API URL is
compiled into the bundle.

## 8. Configuration

| Variable | Default | Meaning |
|---|---|---|
| `NODE_ENV` | `staging` | M-001 environment (`production` requires a TLS `DATABASE_URL`) |
| `LOG_LEVEL` | `info` | marker-only logging level |
| `BUSINESS_TIME_ZONE` | `Europe/Moscow` | M-001 business timezone |
| `DATABASE_URL` | composed from `POSTGRES_*` | PostgreSQL DSN; password must be URL-safe |
| `SESSION_SECRET` | — (required) | API session secret reference |
| `SUP_DEMO_PASSWORD` | `sup-stand-2026` | password for all six demo accounts |
| `SUP_DEMO_TENANT` | seeded tenant | optional tenant UUID override |
| `SUP_SEED_PROFILE` | `large` | the only approved volume profile |
| `SUP_SEED_KEY` | `sup-stand-v1` | deterministic dataset identity |
| `SUP_MIGRATE_ON_BOOT` | `1` (api) | apply forward migrations on boot |
| `SUP_SEED_ON_BOOT` | `0` (api), `1` (seed) | load the demo dataset |
| `SUP_DB_WAIT_ATTEMPTS` / `SUP_DB_WAIT_DELAY_MS` | `30` / `2000` | bounded database wait; the API then serves degraded probes instead of crash-looping |
| `SUP_SITE_ADDRESS` | `:80` | public site address; a DNS name enables automatic Caddy TLS |
| `SUP_ACME_EMAIL` | placeholder | ACME account e-mail when TLS is enabled |

## 9. Security notes

- **`sup_conf_xml/` is never copied into an image.** Both Dockerfiles copy only `apps/`, `packages/` and the workspace
  manifests; the front Caddy and the web image contain no configuration dump. Keep it that way.
- No password, token, hash, connection URL or payroll payload is logged; the API logs fixed markers only.
- `deploy/.env` is local state: never commit it, and never reuse the placeholder passwords on a reachable host.
- The admin console of the stand (M-054) runs on in-memory administration ports because no PostgreSQL admin adapter
  exists yet: administration reads work, mutations do not persist across restarts.
- The compose database user is the cluster owner created by the `postgres` image (superuser). M-060 installs
  `FORCE ROW LEVEL SECURITY` policies on every table; the repositories and the stand's own projections bind
  `app.tenant_id` on every connection, but a least-privilege deployment must provide the schema/seed bootstrap through a
  `BYPASSRLS` role and work as a separate, non-superuser API role.

## 10. Known gaps (reported, not hidden)

- **Timesheet posting**: M-063 provides the LUVr repository and RFC/time ports, but no adapter exists for the M-031
  bridge ledger port or the M-013 contract-rate port shape. Timesheet documents can be listed; posting returns a typed
  error instead of writing ledger movements.
- **Workload snapshots and leave notifications** have no M-060 table (documented M-062 deferral): reads are empty and
  writes fail closed.
- **Admin console** is in-memory (see above).
- **Release → task projection** is not derivable from the fixed schema; M-026 falls back to "no release".
- **Planned leave minutes** return null (no planned-load table).
- **Docker/compose is not available in the implementation environment**; `docker compose config` must be run on the
  stand host. The YAML is validated with a parser locally.

## 11. Troubleshooting

| Symptom | Action |
|---|---|
| `api` unhealthy, `/readyz` 503 | `docker compose logs api`; check `DATABASE_URL`, `POSTGRES_PASSWORD` URL-safety, migrations |
| `seed` exits non-zero | `docker compose logs seed`; run the destructive reset above |
| login returns 401 | confirm the employer id from `/api/v1/stand/demo`, the login name and `SUP_DEMO_PASSWORD` |
| login returns 403 on mutations | CSRF token missing/expired — sign in again (the UI rotates on 401) |
| 502 from Caddy | `docker compose ps`; Caddy waits for `api`/`web` health |
| port 80/443 busy | stop the conflicting service or change `SUP_HTTP_PORT`/`SUP_HTTPS_PORT` |


### Seed semantics on redeploy

`migrate` and `seed` are one-shot services. The API waits only for migrations, so
routine redeploys (`docker compose ... up -d --force-rebuild api`) never re-run the
seed and never fight data changed by a demo run. Seed explicitly when you want the
documented dataset back:

```sh
docker compose -f deploy/docker-compose.yml run --rm seed
```

The seed is deterministic and idempotent for an untouched dataset; if demo use has
changed seeded rows, reset the volume (`docker compose ... down -v`) and bring the
stack up again.
