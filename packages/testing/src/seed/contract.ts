// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Declare the typed vocabulary of the demo seed: profiles, plan/tables/rows, expectations, reports and markers.
// SCOPE: Types and frozen constants only; no generation, no SQL, no I/O.
// DEPENDS: M-002 PgExecutor/DatabaseLogger types.
// LINKS: docs/modules/M-064.xml; docs/verification/V-M-064.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// SEED_LOG_MARKERS -> the two verification-contract markers plus the runner marker
// DEFAULT_SEED_KEY / DEFAULT_SEED_CLOCK / SEED_PROFILES -> deterministic seed identity and the approved LARGE volumes
// SeedProfile/SeedPlan/SeedTablePlan/SeedRow/SeedCell -> pure plan data model
// SeedExpectations -> table counts, status distributions, ledger and payroll reconciliation targets
// SeedReport/SeedTableCounts -> inserted/updated/skipped idempotency accounting
// SeedVerificationReport/SeedCheck -> verifier diagnostics
// DemoSeedError / SEED_ERROR_CODES -> DEMOSEED_* typed failures
// END_MODULE_MAP

import type { DatabaseLogger, PgExecutor } from "../../../data/src/foundation/index";

export const SEED_LOG_MARKERS = Object.freeze({
  planner: "[DemoSeedGenerator][SeedPlanner][BLOCK_BUILD_PLAN]",
  runner: "[DemoSeedGenerator][SeedRunner][BLOCK_APPLY_PLAN]",
  verifier: "[DemoSeedGenerator][SeedVerifier][BLOCK_VERIFY_DATASET]",
});

export const DEFAULT_SEED_KEY = "sup-stand-v1";

/**
 * Fixed generation instant. The seed never reads the wall clock: the 24-month history window is anchored here,
 * so the same key always produces byte-identical timestamps on any host and in any timezone.
 */
export const DEFAULT_SEED_CLOCK = "2026-01-01T00:00:00.000Z";

export const SEED_PROFILE_NAMES = Object.freeze(["large"] as const);

export type SeedProfileName = (typeof SEED_PROFILE_NAMES)[number];

export interface SeedProfile {
  readonly name: SeedProfileName;
  readonly employees: number;
  readonly departments: number;
  readonly positions: number;
  readonly clients: number;
  readonly contactsPerClient: number;
  readonly clientEmployeesPerClient: number;
  readonly systems: number;
  readonly databases: number;
  readonly servers: number;
  readonly services: number;
  readonly cloudAccounts: number;
  readonly contracts: number;
  readonly projects: number;
  readonly rfcs: number;
  readonly tasks: number;
  readonly releases: number;
  readonly problems: number;
  readonly comments: number;
  readonly notifications: number;
  readonly jobRunsPerDefinition: number;
  readonly historyMonths: number;
  readonly timesheetMonths: number;
  readonly timesheetClients: number;
  readonly workEntryTargetMin: number;
  readonly workEntryTargetMax: number;
}

/** Approved LARGE stand volume: hundreds of tasks, 24 months of history, 600-900 tasks. */
export const LARGE_PROFILE: SeedProfile = Object.freeze({
  name: "large",
  employees: 20,
  departments: 6,
  positions: 8,
  clients: 30,
  contactsPerClient: 2,
  clientEmployeesPerClient: 2,
  systems: 15,
  databases: 18,
  servers: 8,
  services: 10,
  cloudAccounts: 12,
  contracts: 30,
  projects: 40,
  rfcs: 120,
  tasks: 720,
  releases: 12,
  problems: 30,
  comments: 720,
  notifications: 420,
  jobRunsPerDefinition: 5,
  historyMonths: 24,
  timesheetMonths: 12,
  timesheetClients: 12,
  workEntryTargetMin: 15_000,
  workEntryTargetMax: 25_000,
});

export const SEED_PROFILES: Readonly<Record<SeedProfileName, SeedProfile>> = Object.freeze({
  large: LARGE_PROFILE,
});

export type SeedCell =
  | string
  | number
  | boolean
  | null
  | readonly unknown[]
  | Readonly<Record<string, unknown>>;

/** One persisted row: column name -> already-validated SQL value (jsonb columns carry objects/arrays). */
export type SeedRow = Readonly<Record<string, SeedCell>>;

export interface SeedTablePlan {
  /** PostgreSQL table name in the `public` schema. */
  readonly table: string;
  /** Insert order; rows must only reference identifiers from earlier tables. */
  readonly columns: readonly string[];
  /** Columns serialised with JSON.stringify and cast to jsonb. */
  readonly jsonColumns: readonly string[];
  /** Conflict target, always the deterministic primary key `id`. */
  readonly conflictTarget: readonly string[];
  readonly rows: readonly SeedRow[];
}

export interface SeedTenant {
  readonly tenantId: string;
  readonly slug: string;
  readonly name: string;
  readonly businessTimezone: string;
}

export interface SeedStatusExpectation {
  readonly table: string;
  readonly column: string;
  readonly counts: Readonly<Record<string, number>>;
}

export interface SeedLedgerExpectation {
  readonly registers: readonly string[];
  readonly reversedRecorderCount: number;
  readonly postingMovementCount: number;
  readonly reversalMovementCount: number;
  /** Exact net (`posting + reversal`) of the `Сумма` resource per register. */
  readonly netByRegister: Readonly<Record<string, string>>;
  /** Every (recorder, register, resource) that carries a reversal must net to exactly zero. */
  readonly reversedRecordersNetToZero: boolean;
}

export interface SeedReconciliationExpectation {
  /** Inclusive business dates covering every seeded finance document. */
  readonly periodFrom: string;
  readonly periodTo: string;
  /** M-033 revenue view total: task-linked LUVr line amounts of live documents. */
  readonly income: string;
  /** M-033 cost view total: base + bonus + fixed of live task-linked payslip lines. */
  readonly expense: string;
}

export interface SeedPayrollExpectation {
  readonly payslips: number;
  readonly lines: number;
  readonly totalAmount: string;
  readonly totalMinutes: number;
  readonly totalLineAmount: string;
}

export interface SeedLeaveExpectation {
  /** Signed movement sum per employee; balances are derivable from the movements, never from a stored counter. */
  readonly balanceByEmployee: Readonly<Record<string, string>>;
  readonly movementCount: number;
}

export interface SeedExpectations {
  readonly counts: Readonly<Record<string, number>>;
  readonly statuses: readonly SeedStatusExpectation[];
  readonly statusDistribution: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly ledger: SeedLedgerExpectation;
  readonly payroll: SeedPayrollExpectation;
  readonly leave: SeedLeaveExpectation;
  readonly reconciliation: SeedReconciliationExpectation;
  readonly reversedPayslipAmount: string;
}

export interface DemoCredentialAccount {
  readonly login: string;
  readonly role: string;
  readonly kind: "internal" | "client";
  readonly employeeNumber: string | null;
}

export interface DemoCredentials {
  /** Printed once by the CLI; never written to a log line and never part of the plan hash. */
  readonly demoPassword: string;
  readonly accounts: readonly DemoCredentialAccount[];
}

export interface SeedPlan {
  readonly seedKey: string;
  readonly profile: SeedProfile;
  readonly generatedAt: string;
  readonly hash: string;
  readonly mainTenant: SeedTenant;
  readonly isolationTenant: SeedTenant;
  /** An additional empty tenant used only by the isolation check. */
  readonly isolationTenantRow: SeedRow;
  readonly tables: readonly SeedTablePlan[];
  readonly rowCounts: Readonly<Record<string, number>>;
  readonly totalRows: number;
  readonly expectations: SeedExpectations;
  readonly credentials: DemoCredentials;
}

export interface SeedTableCounts {
  readonly inserted: number;
  readonly updated: number;
  readonly skipped: number;
}

export interface SeedReport {
  readonly seedKey: string;
  readonly profile: SeedProfileName;
  readonly generatedAt: string;
  readonly planHash: string;
  readonly tenantId: string;
  readonly tables: Readonly<Record<string, SeedTableCounts>>;
  readonly totals: SeedTableCounts & { readonly planned: number };
  readonly resumedFrom: string | null;
}

export type SeedCheckStatus = "pass" | "fail";

export interface SeedCheck {
  readonly name: string;
  readonly status: SeedCheckStatus;
  readonly expected: string;
  readonly actual: string;
  readonly detail: string | null;
}

export interface SeedVerificationReport {
  readonly ok: boolean;
  readonly seedKey: string;
  readonly planHash: string;
  readonly tenantId: string;
  readonly checks: readonly SeedCheck[];
  readonly failures: readonly SeedCheck[];
  readonly totals: Readonly<Record<string, number>>;
}

export interface SeedClockOptions {
  /** Explicit generation instant; defaults to DEFAULT_SEED_CLOCK. Values are normalised to UTC ISO. */
  readonly generatedAt?: string;
}

export interface RunSeedOptions {
  /** A transaction-bound executor, or a PgClient whose connection is opened and committed by runSeed. */
  readonly executor: PgExecutor | SeedClientLike;
  readonly plan: SeedPlan;
  readonly logger?: SeedLogger | undefined;
  readonly batchSize?: number;
  /** Resume a partially applied plan: tables before this name are reported as skipped. */
  readonly resumeFrom?: string | null;
  /** Only these tables are applied (used for targeted repair); order is preserved. */
  readonly onlyTables?: readonly string[];
}

export interface VerifySeedOptions {
  readonly executor: PgExecutor | SeedClientLike;
  readonly plan: SeedPlan;
  readonly logger?: SeedLogger | undefined;
  /** Throw DEMOSEED_VERIFICATION_FAILED instead of returning a failing report. */
  readonly throwOnFailure?: boolean;
  /** Override expectations (used by negative tests that tamper an expected count). */
  readonly expectations?: SeedExpectations;
}

export interface SeedLogger extends DatabaseLogger {
  readonly info: (message: string) => void;
}

/** Minimal PgClient shape so callers may pass either an executor or a client without a new dependency. */
export interface SeedClientLike {
  readonly connect: () => Promise<SeedConnectionLike>;
}

export interface SeedConnectionLike extends PgExecutor {
  readonly begin: () => Promise<SeedTransactionLike>;
  readonly close: () => Promise<void>;
}

export interface SeedTransactionLike extends PgExecutor {
  readonly commit: () => Promise<void>;
  readonly rollback: () => Promise<void>;
}

export const SEED_ERROR_CODES = Object.freeze([
  "DEMOSEED_INVALID_INPUT",
  "DEMOSEED_ALREADY_SEEDED",
  "DEMOSEED_VERIFICATION_FAILED",
  "DEMOSEED_EXECUTION_FAILED",
  "DEMOSEED_MISSING_DATABASE_URL",
] as const);

export type SeedErrorCode = (typeof SEED_ERROR_CODES)[number];

export class DemoSeedError extends Error {
  readonly code: SeedErrorCode;
  readonly field: string | undefined;

  constructor(code: SeedErrorCode, message: string, field?: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = field;
  }
}

export function isDemoSeedError(value: unknown): value is DemoSeedError {
  return value instanceof DemoSeedError;
}

export function isSeedClient(value: unknown): value is SeedClientLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "connect" in value &&
    typeof (value as SeedClientLike).connect === "function"
  );
}

export function isSeedProfileName(value: unknown): value is SeedProfileName {
  return typeof value === "string" && (SEED_PROFILE_NAMES as readonly string[]).includes(value);
}
