// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Generate a deterministic, idempotent synthetic dataset that makes the demo stand realistic and verifiable.
// SCOPE: Pure plan generation (createSeedPlan), transactional idempotent application (runSeed) and read-only verification
//        (verifySeed) for the approved LARGE stand volume: employees/rates/roles, clients and contacts, infrastructure,
//        contracts, projects and teams, RFCs, 720 tasks covering all twelve canonical statuses, releases, 24 months of
//        work entries with daily reports, business-calendar schedules and attendance, leave requests with signed
//        movements, LUVr timesheets with dated rates, 24 months of reconciled payslips, problems, internal/client
//        comments, notifications, job definitions/runs and ledger postings whose reversals net to zero.
//        Marker-only logging; no real personal data, credentials or amounts ever reach a log line.
// DEPENDS: M-060 schema tables and canonical seeds; M-002 PgExecutor/MigrationRunner; M-014/M-022/M-031/M-032 canonical
//          status constants; M-030 ledger registers; M-055 job definitions. Read-only imports, never re-declared.
// LINKS: docs/modules/M-064.xml; docs/verification/V-M-064.xml; M-060, M-061, M-062, M-063, M-067.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createSeedPlan -> frozen plan with ordered tables, deterministic ids/counts/totals, expectations and demo credentials
// runSeed -> idempotent upsert of the plan through an injected executor with inserted/updated/skipped per table
// verifySeed -> read-only checks: counts, status distribution, ledger balance/aggregates, finance reconciliation, payroll/leave reconciliation, isolation
// SEED_LOG_MARKERS -> [DemoSeedGenerator][SeedPlanner][BLOCK_BUILD_PLAN] and [DemoSeedGenerator][SeedVerifier][BLOCK_VERIFY_DATASET]
// SEED_PROFILES/DEFAULT_SEED_KEY/DEFAULT_SEED_CLOCK -> approved volume and fixed generation identity
// DemoSeedError/SEED_ERROR_CODES -> DEMOSEED_INVALID_INPUT / _EXECUTION_FAILED / _VERIFICATION_FAILED / _MISSING_DATABASE_URL
// TASK_STATUS_DISTRIBUTION -> deterministic mix covering all twelve canonical task statuses
// plan modules: contract (types), random (clock-free primitives), dataset (reference/delivery), finance (time/finance/platform)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-29 | M-064 initial implementation at the approved LARGE stand volume.
// - createSeedPlan is a pure function of (profile, seedKey, fixed instant): every id is a derived UUIDv5-style value and
//   every timestamp comes from the fixed instant, so identical runs produce an identical plan hash on any host timezone.
// - runSeed applies batches of 250 rows with `INSERT ... ON CONFLICT (id) DO UPDATE ... WHERE IS DISTINCT FROM`, so a
//   re-run reports inserted=0 and skipped=every row, never duplicating data; the tenant GUC is set before every batch and
//   one transaction is opened when a PgClient is supplied.
// - verifySeed re-derives the expected counts/status mix from the plan and compares SQL aggregates: table counts, status
//   buckets, per-register ledger nets, per-recorder reversal balance, payroll header/line/component reconciliation and
//   derivable leave balances; failures carry expected/actual diagnostics without row values.
// - Persisted money is written as exact decimal strings (never floats), minutes stay integers and bigint columns receive
//   integral values; billing dates follow the M-022 rule (only Сделано/Закрыто carry a billing instant).
// - Tenant proof: seeded rows are scoped with the app.tenant_id GUC per transaction and verification checks that the
//   deterministic first row of every table belongs to the seed tenant plus that an unrelated tenant observes zero rows;
//   a shared stand database may legitimately hold other tenants, so global exclusivity is not asserted.
// - Evidence (2026-11-29): 63 tables / 77,681 plan rows (77,682 applied with the isolation tenant), plan hash
//   e7112417aad61af6b005694620e5b67d67331b566aa334d7132d9381d56ffe3e for seed sup-stand-v1; live PostgreSQL 16 seed
//   verified with 110 checks / 0 failures, idempotent re-run inserted=0 updated=0 skipped=77,682.
// - Finance consistency fix (2026-11-29): ledger postings are now derived from the seeded billing/payroll documents instead
//   of a separate posting set. Every LUVr is posted and carries ПотериПоЛУВР (task-linked billed/earned), ПотериПоЛУВРДетали
//   (per-task groups reconciled to the header) and, when it carries RFC lines, conditional ОплатаПоRFC rows; every payslip
//   carries a РасчетныйЛист row whose Сумма/СуммаБонусная/СуммаФиксированная are the base/bonus/fixed components the M-033
//   cost view reads. Deliberate corrections: the conditional ОплатаПоRFC payment rows are always paired with their exact
//   compensating reversal, and every seventh payslip of the 2024 history is reversed and soft-deleted, so every reversed
//   (recorder, register, resource) nets to zero and the un-reversed totals equal the view totals. The 2025 LUVr period is
//   left intact, so its view totals stay exactly income=6,109,670.40 and expense=32,503,050.00. Period aggregates are
//   materialised only for the two registers M-033 accepts (ПотериПоЛУВР, РасчетныйЛист); the other registers stay
//   movement-only because the M-063 readTurnovers port returns every register and M-033 rejects an unknown register with
//   FINANCEVIEWS_INVALID_INPUT before comparing totals. verifySeed adds reconciliation:income and reconciliation:expense
//   (exact 0.00) plus an aggregate-vs-movements check; the plan's reconciliation target over 2024-01-01..2025-12-31 is
//   income=6,109,670.40 and expense=58,697,050.00.
// - Deferred and reported: authentication password hashes are synthetic placeholders (the stand wiring, M-067, must set
//   real argon2 hashes); client-hours cloud pricing, files, notes/reminders, history entries, search documents, audit
//   entries, outbox messages and workload snapshots are intentionally not seeded; the plan imports M-055 job definitions
//   across a package edge that is not declared in the M-064 dependency list (controller decision required).
// END_CHANGE_SUMMARY

export {
  DEFAULT_SEED_CLOCK,
  DEFAULT_SEED_KEY,
  DemoSeedError,
  LARGE_PROFILE,
  SEED_ERROR_CODES,
  SEED_LOG_MARKERS,
  SEED_PROFILES,
  SEED_PROFILE_NAMES,
  isDemoSeedError,
  isSeedProfileName,
} from "./contract";
export type {
  DemoCredentialAccount,
  DemoCredentials,
  RunSeedOptions,
  SeedCell,
  SeedCheck,
  SeedCheckStatus,
  SeedErrorCode,
  SeedExpectations,
  SeedLeaveExpectation,
  SeedLedgerExpectation,
  SeedLogger,
  SeedPayrollExpectation,
  SeedPlan,
  SeedProfile,
  SeedProfileName,
  SeedReconciliationExpectation,
  SeedReport,
  SeedRow,
  SeedStatusExpectation,
  SeedTableCounts,
  SeedTablePlan,
  SeedTenant,
  SeedVerificationReport,
  VerifySeedOptions,
} from "./contract";
export { createSeedBuilder, TASK_STATUS_DISTRIBUTION, taskStage, billingAtForStatus } from "./dataset";
export { runSeed } from "./execute";
export { createSeedPlan } from "./plan";
export { verifySeed } from "./verify";
