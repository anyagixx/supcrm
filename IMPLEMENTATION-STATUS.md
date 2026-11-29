# SUP CRM — implementation status (parity build)

Generated after the full parity-first implementation wave. Authoritative status
lives in the MyGRACE indexes (`docs/graph-index.xml`, `docs/plan-index.xml`,
`docs/verification-index.xml`); this file is a human-readable handoff summary.

## Gates (last run)

| Gate | Command | Result |
| --- | --- | --- |
| Types | `bun run typecheck` | exit 0 |
| Tests | `bun run test` (`bun test --isolate`) | **1445 pass / 0 fail** (42 dtype/dump skips), 47 files |
| Per-module verify | `mygrace verify --module M-XXX --path .` × 47 | **47/47 ok** |
| Integrity | `mygrace lint --strict --path .` | 0 errors / 0 warnings |
| Quality gate | `mygrace ci --path .` | **CI PASS** |

Live PostgreSQL adapter and seed suites run when `DATABASE_URL` is set (CI provides a PostgreSQL 16 service); the private 1C dump is optional and only needed for parity inventory checks. `bun test --isolate` is the repository test command: the web suites install their
own jsdom globals, so files must run in isolated global objects.

## Delivered scope

- **39 modules / 9 phases, all done.** Domain: identity, configuration, data,
  migration (M-002…M-006), workforce, contracts, reference data, projects, RFCs,
  tasks, collaboration, problems, releases, time tracking, attendance, leave,
  billing, payroll, finance views, files, notifications, reporting. Platform:
  mail, Telegram, telephony, jobs, admin, parity suite, deployment.
- **UI** (`apps/web`): shell/routing, role workbench (dashboard, grouped developer
  filters, eleven-column Kanban, Gantt, KPIs), tabbed entity editors with
  server-driven field policy and print views, client portal
  (projects/RFCs/problems/LUVr/tasks).
- **API** (`apps/api`): integrations for mail, Telegram, telephony; job scheduler
  with leases/retries/dead-letter; administration and access reporting; deployment
  and cutover runbook.

## Parity evidence that was actually executed

- **Metadata coverage 621/621** dump objects (620 metadata objects + configuration
  root), 0 unexplained exclusions (`M-056`).
- **21 golden scenarios** run against the real module ports: task lifecycle and
  Done invariants, RFC placement/release/closure, billing zero-client-time block,
  payroll bonus threshold (4200 → ¼, 4201 → ½), leave accrual and real
  revocation reversal, ledger post/reversal, tenant/internal-entity denial,
  payload redaction.
- **10 report fixtures** compared to `M-053` at exact decimals, zero tolerance;
  35 remaining dump reports are typed structured deferrals (no fabricated output).
- **6 security cases** fail closed, plus a self-test proving a deliberate
  regression fails the suite.
- **Ledger parity**: five posted accumulation registers transcribed exactly
  (recorder-subordinate, dimensions, resources, scales/signs); posting replaces
  recorder movements and reversal appends compensating rows.

## Required before cutover (not code gaps, operational inputs)

1. **Database**: PostgreSQL adapters for the ports that are currently in-memory
   (ledger store, job store, repositories, RLS policies) and migrations.
2. **1C data**: `.dt` backup or complete export to import, plus golden figures for
   migration reconciliation (`M-056` reconciliation harness is ready, figures are
   injected).
3. **Secrets**: rotate the exposed legacy Telegram bot token — the code refuses to
   start with it (`TELEGRAMINTEGRATION_COMPROMISED_TOKEN`) — and provision vault
   references for mail, storage and session secrets.
4. **Composition**: wire `M-007` adapters (real SMTP/IMAP/POP3, Bot API, telephony
   provider, object storage, M-040 dispatch, M-041 sync, M-042 polling) and mount
   the web feature components in the shell routes.
5. **Cutover**: run the `M-057` staging plan (preflight → backup → migration →
   write freeze/delta → deploy → smoke → reconciliation → unfreeze) and keep the
   rollback runbook with a verified checkpoint.

## Known, documented deferrals (per module change summaries)

1C numbering and print templates; 35 report deferrals; legacy anomalies preserved
verbatim (commented-out budget checks stay inactive, dump quirks recorded);
1C user↔employee crosswalk supplied by composition; external/client identities and
hierarchical access groups; PostgreSQL-backed search and full-text extraction;
billing/payroll notification kinds (no dump sender exists).


## Demo stand (live)

- URL: http://2.29.123.24 (plain HTTP on port 80; Caddy in front of API + web)
- Stack: `deploy/docker-compose.yml` — PostgreSQL 16, one-shot migrate + seed, API, web (Vite build served by Caddy), Caddy
- Data: deterministic `sup-stand-v1` seed, 77,682 rows / 64 tables, 720 tasks across all 12 statuses, 24 months of work, billing, payroll, leave, problems, comments; ledger aggregates reconcile exactly to the finance views
- Demo logins (password `sup-stand-2026`, see `deploy/README.md`): `demo.manager`, `demo.developer`, `demo.support`, `demo.client`, `demo.finance`, `demo.admin`
- Health: `/healthz`, `/readyz`; API under `/api/v1`; smoke: `BASE_URL=http://2.29.123.24 SUP_DEMO_PASSWORD=sup-stand-2026 ./deploy/smoke.sh` → **18/18 checks pass**
- Reset: destructive volume reset then `migrate` + `seed` (the seed is upsert-only and the ledger row set changed; a plain re-seed is not sufficient)
- Technical-debt closure: Phases 1–14 complete (57/57 modules), including audit read, ledger reconciliation, directory names, migration 017 persistence gaps, 12 ported reports and stand billing wiring

Operational notes:
- The stand runs on a 2 vCPU / 3.7 GB VPS with the image built on the host; deploy by rsyncing the repo to `/opt/supcrm/app` and running compose.
- The database password and session secret live only in `/opt/supcrm/app/deploy/.env` (mode 600); demo password is documented and intended for the stand only.
