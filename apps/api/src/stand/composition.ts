// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Compose the M-065 domain services over the M-061/M-062/M-063 PostgreSQL repositories and provide the
//          M-065 read/CSRF authentication port backed by M-003 sessions.
// SCOPE: Composition-root wiring only: transaction managers, repository factories, domain service factories, the
//        demo crosswalk lookup and the documented fail-closed ports. No HTTP route, SQL statement or business rule
//        beyond the narrow reference projections lives here.
// DEPENDS: M-002 foundation, M-003 identity sessions, M-020..M-054 service factories, M-061/M-062/M-063 repositories,
//          M-060 schema, M-054 admin console, M-065 DomainHttpAuthPort.
// LINKS: docs/modules/M-067.xml; apps/api/src/stand/server.ts; apps/api/src/stand/reference-ports.ts.
// INVARIANTS: Request-fresh actor on every call; sessions are validated by hashed token, expiry, revocation, access
//             version and disabled flag; CSRF is verified for mutations through M-003; no token, hash or URL is logged.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createStandAuthPort -> read (session hash) + mutation (M-003 verifyCsrf) authentication with employee crosswalk
// createStandServices -> DomainServices built from PostgreSQL transaction managers and M-063 read ports
// createStandAdminAuditSink -> M-054 append-only sink persisted into platform.audit_entries (redacted evidence only)
// createStandAdminAuditQueryPort -> bounded, tenant-scoped audit_entries read (occurred_at DESC, id DESC)
// seedStandAdminAuditEvidence -> one real M-054-audited job toggle when the stand audit trail is empty
// createStandBillingRatePort -> M-031 rate port over the M-061 client-hour-rate resolver (document-date resolution)
// createStandBillingLedgerPort -> M-031 ledger port over the M-062 LedgerStore and the M-030 ledger service
// createStandDirectoryPorts -> M-074 employee/client/project display-name lookups over M-061 reads and one SQL read
// StandComposition -> services + repositories + directories + auditReady handed to createDomainRoutes
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-29 | M-077 billing wiring and directory names.
// - Replace the fail-closed rate stub with a BillingRatePort over the M-061 client-hour-rate resolver: the latest row
//   with effective_date <= the document business date (ORDER BY effective_date DESC, version DESC) and no zero
//   fallback (absence stays the typed NO_EFFECTIVE_RATE resolution that M-031 raises).
// - Replace the fail-closed bridge stub with a BillingLedgerPort over the M-062 LedgerStore and the M-030 ledger
//   service, so replace-by-recorder posting and unposting (movements plus aggregates) run in the caller transaction.
// - Build DomainHttpDirectoryPorts for employee/client/project display names and expose them on the composition.
// - Wrap the M-063 timesheet history writer so the JSONB snapshot carries the decimal-string version the HTTP layer
//   already emits; JSON.stringify cannot serialize the aggregate's bigint version.
// 2026-11-29 | M-072 administration audit read wiring.
// - Replace the in-memory M-054 audit sink with a PostgreSQL adapter that appends redacted evidence to
//   platform.audit_entries through the existing stand SQL runner (no new connections, no environment reads).
// - Seed one recognizable administration job plus a succeeded run, and add the injected M-072 audit query port
//   (action/outcome/target/actor/date filters, deterministic ordering, limit/offset) read from audit_entries.
// - Decorate the M-054 console with the M-072 read model (interface untouched) and expose `auditReady`, which resolves
//   after the empty-trail helper performs one real audited job toggle through the existing sink interface.
// 2026-11-29 | M-067 stand reference-port wiring.
// - Supply the SQL-backed task/project/RFC/problem/release reference ports from ./reference-ports instead of letting
//   the domain defaults (NO_SYSTEM_PORT, NO_RFC_PORT, ACCEPT_ALL_*) answer validation: a seeded task transition no
//   longer fails with an unknown systemId and creation/update paths see the seeded systems and rows.
// - Allocate task numbers in their own driver transaction instead of calling foundation.withTransaction() from inside
//   the task unit of work, which M-002 rejects as a nested independent transaction.
// 2026-11-29 | M-067 stand wiring.
// - Bind every delivery transaction manager to one M-002 unit of work so task/RFC/project/problem/release writes and
//   their histories commit atomically; task numbers allocate through their own scoped transaction.
// - Bind leave and time-tracking transactions to the M-062 repositories plus the documented empty repositories for the
//   deferred workload-snapshot/leave-notification tables.
// - Bind billing to the M-063 time-sheet repository and M-063 RFC/time ports; contract rates and the bridge ledger have
//   no adapter yet and stay fail-closed.
// - Bind finance views and reporting directly to the M-063 read projections, and the admin console to the M-054
//   in-memory administration ports (no PostgreSQL admin adapter exists).
// - Authenticate reads by hashed session lookup (M-003 has no bearer-only introspection port) and mutations through
//   identityAccess.verifyCsrf, then attach the M-011 employee / client-employee crosswalk.
// END_CHANGE_SUMMARY

import { createHash } from "node:crypto";
import {
  SYSTEM_CLOCK,
  formatDecimal,
  toUtcTimestamp,
  type Clock,
  type DatabaseFoundation,
  type DatabaseLogger,
  type IdGenerator,
  type PgClient,
  type UnitOfWork,
} from "@sup/data/foundation";
import {
  createLedgerService,
  createLedgerTransaction,
  type BridgePostingResult,
  type BridgeRegisterPosting,
  type LedgerActor,
  type LedgerPermission,
  type LedgerRecorderRef,
  type LedgerRegisterName,
  type LedgerStore,
  type LedgerTransaction,
  type UnpostResult,
} from "@sup/data/ledger";
import type { CounterpartyRepository } from "@sup/data/clients";
import {
  createContractRateRepositories,
  createCoreRepositories,
  createIdentityRepositories,
  type CoreRepositories,
} from "@sup/data/postgres/core";
import {
  createGapRepositories,
  createLeaveRepositories,
  createPostgresLedgerStore,
  createProblemRepositories,
  createProjectRfcTaskRepositories,
  createReleaseRepositories,
  createWorkforceTimeRepositories,
  type DeliveryRepositoryOptions,
} from "@sup/data/postgres/delivery";
import {
  createBillingPayrollRepositories,
  createReportingFinanceReadPorts,
  type FinanceRepositoryOptions,
} from "@sup/data/postgres/finance";
import {
  createTimeSheetBilling,
  type BillingLedgerPort,
  type BillingRatePort,
  type BillingRateResolution,
  type TimeSheetBillingActor,
  type TimeSheetBillingTransaction,
  type TimeSheetHistoryEntry,
  type TimeSheetRepository,
  type TimeSheetView,
} from "@sup/domain/billing";
import type { ClientHourRate, RateResolution } from "@sup/domain/contracts";
import { createFinanceViews } from "@sup/domain/finance-views";
import type { EmployeeRepository } from "@sup/domain/workforce";
import {
  IdentityAccessError,
  type IdentityAccess,
  type IdentityActor,
  type IdentityRepository,
} from "@sup/domain/identity";
import { createLeaveManagement, type LeaveTransaction } from "@sup/domain/leave";
import { createProblemManagement, type ProblemTransaction } from "@sup/domain/problems";
import { createProjectManagement, type ProjectsTransaction } from "@sup/domain/projects";
import { createReleaseManagement, type ReleaseTransaction } from "@sup/domain/releases";
import { createReportingAnalytics } from "@sup/domain/reporting";
import { createRfcManagement, type RfcTransaction } from "@sup/domain/rfc";
import {
  createTaskManagement,
  type TaskNumberAllocator,
  type TaskTransaction,
} from "@sup/domain/tasks";
import {
  createTimeTracking,
  type TimeTrackingTransaction,
} from "@sup/domain/time-tracking";
import {
  createAdminConsole,
  createInMemoryAdminRepository,
  createInMemoryBackupRestorePort,
  createInMemoryEffectivePermissionResolver,
  createInMemoryImportOrchestrationPort,
  createInMemoryJobAdministrationPort,
  type AdminAuditEntry,
  type AdminAuditSink,
  type AdminConsoleApi,
} from "../admin/index";
import { DomainHttpError } from "../domain-http/errors";
import type {
  DomainHttpActor,
  DomainHttpAuthPort,
  DomainHttpDirectoryPorts,
} from "../domain-http/contract";
import type { DomainServices } from "../domain-http/contract";
import { DemoStandError } from "./index";
import {
  createAuditReadModel,
  type AdminAuditReadModel,
} from "../domain-http/routes/admin";
import type {
  AdminAuditQueryPort,
  AdminAuditReadFilter,
  AdminAuditStoredRow,
} from "../domain-http/dto";
import {
  createBillingReferencePorts,
  createLeaveReferencePorts,
  createProblemReferencePorts,
  createProjectReferencePorts,
  createReleaseReferencePorts,
  createRfcReferencePorts,
  createStandSql,
  createTaskReferencePorts,
  createTimeTrackingReferencePorts,
  type StandSql,
} from "./reference-ports";
import { createInMemorySecretReferenceResolver } from "@sup/domain/infrastructure";

const TOKEN_HASH_PATTERN = /^[a-f0-9]{64}$/u;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function isExpired(expiresAt: string, now: Date): boolean {
  const parsed = Date.parse(expiresAt);
  return !Number.isFinite(parsed) || parsed <= now.getTime();
}

function toDomainActor(actor: IdentityActor): DomainHttpActor {
  return {
    id: actor.id,
    kind: actor.kind,
    employerId: actor.employerId,
    roles: [...actor.roles],
    permissions: [...actor.permissions],
    projectAssignments: actor.projectAssignments.map((assignment) => ({
      projectId: assignment.projectId,
      scopes: [...assignment.scopes],
    })),
  };
}

export interface CreateStandAuthPortOptions {
  readonly identityAccess: IdentityAccess;
  readonly identityRepository: IdentityRepository;
  readonly sql: StandSql;
  readonly tenantId: string;
  readonly now?: (() => Date) | undefined;
}

// START_CONTRACT: createStandAuthPort
// INPUTS: Composed M-003 IdentityAccess, the tenant-scoped identity repository, a SQL runner and the stand tenant.
// OUTPUTS: DomainHttpAuthPort returning a request-fresh actor with the M-011 employee / client-employee crosswalk.
// ERRORS: DOMAINHTTP_UNAUTHENTICATED for missing/expired/revoked/disabled/stale sessions; DOMAINHTTP_POLICY_VIOLATION
//         for a failed CSRF check on a mutation.
// END_CONTRACT: createStandAuthPort
export function createStandAuthPort(options: CreateStandAuthPortOptions): DomainHttpAuthPort {
  const now = options.now ?? (() => new Date());
  const resolveCrosswalk = async (actor: IdentityActor): Promise<DomainHttpActor> => {
    const base = toDomainActor(actor);
    if (actor.kind === "client") {
      const rows = await options.sql.rows(
        `SELECT id FROM client_employees
          WHERE tenant_id = $1 AND user_id = $2 AND is_deleted = false
          LIMIT 1`,
        [options.tenantId, actor.id],
      );
      const employeeId = typeof rows[0]?.["id"] === "string" ? (rows[0]["id"] as string) : null;
      return { ...base, employeeId: null, clientEmployeeId: employeeId };
    }
    const rows = await options.sql.rows(
      `SELECT id FROM employees
        WHERE tenant_id = $1 AND user_id = $2 AND is_deleted = false
        LIMIT 1`,
      [options.tenantId, actor.id],
    );
    const employeeId = typeof rows[0]?.["id"] === "string" ? (rows[0]["id"] as string) : null;
    return { ...base, employeeId, clientEmployeeId: null };
  };

  return Object.freeze({
    authenticate: async (token: string, _csrfToken: string): Promise<DomainHttpActor> => {
      if (!TOKEN_PATTERN.test(token)) {
        throw new DomainHttpError("DOMAINHTTP_UNAUTHENTICATED");
      }
      const tokenHash = hashToken(token);
      if (!TOKEN_HASH_PATTERN.test(tokenHash)) {
        throw new DomainHttpError("DOMAINHTTP_UNAUTHENTICATED");
      }
      const session = await options.identityRepository.findSessionByTokenHash(tokenHash);
      if (session === null || session.revokedAt !== null || isExpired(session.expiresAt, now())) {
        throw new DomainHttpError("DOMAINHTTP_UNAUTHENTICATED");
      }
      const user = await options.identityRepository.findUserById(session.userId);
      if (user === null || user.disabled || user.accessVersion !== session.accessVersion) {
        throw new DomainHttpError("DOMAINHTTP_UNAUTHENTICATED");
      }
      return resolveCrosswalk({
        id: user.id,
        kind: user.kind,
        employerId: user.employerId,
        roles: [...user.roles],
        permissions: [...user.permissions],
        projectAssignments: user.projectAssignments.map((assignment) => ({
          projectId: assignment.projectId,
          scopes: [...assignment.scopes],
        })),
      });
    },
    authenticateMutation: async (
      token: string,
      csrfToken: string,
    ): Promise<DomainHttpActor> => {
      if (!TOKEN_PATTERN.test(token)) {
        throw new DomainHttpError("DOMAINHTTP_UNAUTHENTICATED");
      }
      try {
        const actor = await options.identityAccess.verifyCsrf({ token, csrfToken });
        return await resolveCrosswalk(actor);
      } catch (error) {
        if (error instanceof IdentityAccessError) {
          if (error.code === "IDENTITYACCESS_CSRF_INVALID") {
            throw new DomainHttpError("DOMAINHTTP_POLICY_VIOLATION");
          }
          throw new DomainHttpError("DOMAINHTTP_UNAUTHENTICATED");
        }
        throw error;
      }
    },
  });
}

/**
 * Transaction manager adapter: each `run` opens one M-002 unit of work and hands the transaction-bound
 * repositories to the domain service, so aggregate writes, history and events commit atomically.
 */
function transactionManager<TTransaction extends { readonly id: string }>(
  foundation: DatabaseFoundation,
  build: (unitOfWork: UnitOfWork) => Omit<TTransaction, "id">,
): {
  readonly run: <TResult>(
    operation: (transaction: TTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
} {
  return Object.freeze({
    run: async <TResult>(
      operation: (transaction: TTransaction) => Promise<TResult>,
    ): Promise<TResult> =>
      foundation.withTransaction(async (unitOfWork) => {
        const transaction = Object.freeze({
          ...build(unitOfWork),
          id: unitOfWork.id,
        }) as TTransaction;
        return operation(transaction);
      }),
  });
}

/* ------------------------------------------------------------------------------------------------
 * M-072 administration audit read/write adapters
 * ---------------------------------------------------------------------------------------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const STAND_ADMIN_AUDIT_AT = toUtcTimestamp("2026-01-01T00:00:00.000Z");
const STAND_ADMIN_AUDIT_JOB_ID = "11111111-1111-4111-8111-111111111111";
const STAND_ADMIN_AUDIT_RUN_ID = "22222222-2222-4222-8222-222222222222";
const STAND_ADMIN_AUDIT_ACTOR_ID = "33333333-3333-4333-8333-333333333333";

function asUuidOrNull(value: string): string | null {
  return UUID_PATTERN.test(value) ? value : null;
}

function auditActorKindOf(actorKind: AdminAuditEntry["actorKind"]): "user" | "client" {
  return actorKind === "client" ? "client" : "user";
}

function auditOutcomeOf(outcome: AdminAuditEntry["outcome"]): "success" | "failure" {
  return outcome === "failure" ? "failure" : "success";
}

// START_CONTRACT: createStandAdminAuditSink
// INPUTS: The stand single-statement SQL runner and the stand tenant.
// OUTPUTS: The M-054 append-only sink writing one redacted audit_entries row per audited administration action.
// ERRORS: Cross-tenant or malformed entries are rejected; storage failures propagate to the audited operation.
// END_CONTRACT: createStandAdminAuditSink
export function createStandAdminAuditSink(sql: StandSql, tenantId: string): AdminAuditSink {
  return Object.freeze({
    append: async (entry: AdminAuditEntry): Promise<void> => {
      if (entry.tenantId !== tenantId) {
        throw new Error("The administrative audit entry belongs to another tenant.");
      }
      const id = asUuidOrNull(entry.id);
      if (id === null) {
        throw new Error("The administrative audit entry id must be a UUID.");
      }
      const entityId = asUuidOrNull(entry.targetId);
      // Redacted evidence only: reason presence, a bounded error code and (when the uuid column cannot hold
      // a non-UUID target) the target id. Before/after snapshots and reason text never reach the table.
      const redactedPayload = Object.freeze({
        reasonPresent: entry.reason.trim().length > 0,
        adminOutcome: entry.outcome,
        ...(entry.errorCode === null ? {} : { errorCode: entry.errorCode }),
        ...(entityId === null ? { targetId: entry.targetId } : {}),
      });
      await sql.rows(
        `INSERT INTO audit_entries
          (id, tenant_id, version, created_at, updated_at, actor_id, actor_kind, action, entity_kind,
           entity_id, correlation_id, outcome, redacted_payload, occurred_at)
         VALUES ($1,$2,1,$3,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
         ON CONFLICT (id) DO NOTHING`,
        [
          id,
          tenantId,
          entry.at,
          asUuidOrNull(entry.actorId),
          auditActorKindOf(entry.actorKind),
          entry.action,
          entry.targetKind,
          entityId,
          entry.correlationId,
          auditOutcomeOf(entry.outcome),
          JSON.stringify(redactedPayload),
          entry.at,
        ],
      );
    },
  });
}
// END_CONTRACT: createStandAdminAuditSink

const ADMIN_AUDIT_WHERE = `tenant_id = $1
  AND ($2::text IS NULL OR action = $2::text)
  AND ($3::text IS NULL OR outcome = $3::text)
  AND ($4::text IS NULL OR entity_kind = $4::text)
  AND ($5::text IS NULL OR entity_id::text = $5::text OR redacted_payload->>'targetId' = $5::text)
  AND ($6::text IS NULL OR actor_id::text = $6::text)
  AND ($7::date IS NULL OR occurred_at >= $7::date)
  AND ($8::date IS NULL OR occurred_at < ($8::date + INTERVAL '1 day'))`;

// START_CONTRACT: createStandAdminAuditQueryPort
// INPUTS: The stand SQL runner; the port receives an already validated, bounded tenant-scoped filter.
// OUTPUTS: Persisted, payload-free audit rows ordered by occurred_at DESC, id DESC plus the filtered total.
// ERRORS: SQL/storage failures propagate; no connection or environment access happens here.
// END_CONTRACT: createStandAdminAuditQueryPort
export function createStandAdminAuditQueryPort(sql: StandSql): AdminAuditQueryPort {
  return Object.freeze({
    list: async (input: {
      readonly tenantId: string;
      readonly filter: AdminAuditReadFilter;
    }) => {
      const filter = input.filter;
      const params = [
        input.tenantId,
        filter.action ?? null,
        filter.outcome ?? null,
        filter.targetKind ?? null,
        filter.targetId ?? null,
        filter.actorId ?? null,
        filter.from ?? null,
        filter.to ?? null,
      ];
      const rows = await sql.rows<Record<string, unknown>>(
        `SELECT id::text AS id,
                occurred_at,
                actor_id::text AS actor_id,
                action,
                outcome,
                entity_kind,
                COALESCE(entity_id::text, redacted_payload->>'targetId') AS target_id,
                COALESCE((redacted_payload->>'reasonPresent') = 'true', false) AS reason_present
           FROM audit_entries
          WHERE ${ADMIN_AUDIT_WHERE}
          ORDER BY occurred_at DESC, id DESC
          LIMIT $9 OFFSET $10`,
        [...params, filter.limit, filter.offset],
      );
      const totals = await sql.rows<Record<string, unknown>>(
        `SELECT COUNT(*)::int AS total FROM audit_entries WHERE ${ADMIN_AUDIT_WHERE}`,
        params,
      );
      const total = Number(totals[0]?.["total"] ?? 0);
      return Object.freeze({
        rows: Object.freeze(rows as readonly AdminAuditStoredRow[]),
        total: Number.isFinite(total) && total >= 0 ? total : 0,
      });
    },
  });
}
// END_CONTRACT: createStandAdminAuditQueryPort

export interface StandAdminAuditSeedOptions {
  readonly admin: AdminConsoleApi;
  readonly sql: StandSql;
  readonly tenantId: string;
  readonly logger?: DatabaseLogger | undefined;
}

// START_CONTRACT: seedStandAdminAuditEvidence
// INPUTS: The composed M-054 console, the stand SQL runner, the tenant and an optional logger.
// OUTPUTS: true when the empty audit trail received one real M-054-audited job toggle; false when rows already exist.
// ERRORS: Storage/service failures propagate to the caller, which logs only a bounded marker.
// END_CONTRACT: seedStandAdminAuditEvidence
export async function seedStandAdminAuditEvidence(
  options: StandAdminAuditSeedOptions,
): Promise<boolean> {
  const rows = await options.sql.rows<Record<string, unknown>>(
    "SELECT COUNT(*)::int AS total FROM audit_entries WHERE tenant_id = $1",
    [options.tenantId],
  );
  const total = Number(rows[0]?.["total"] ?? 0);
  if (Number.isFinite(total) && total > 0) return false;
  await options.admin.jobs.enableJob(
    {
      id: STAND_ADMIN_AUDIT_ACTOR_ID,
      kind: "internal",
      tenantId: options.tenantId,
      roles: ["administrator"],
      permissions: ["user:manage"],
    },
    STAND_ADMIN_AUDIT_JOB_ID,
    { correlationId: "stand-admin-audit-seed", reason: "stand-audit-demonstration" },
  );
  return true;
}
// END_CONTRACT: seedStandAdminAuditEvidence

/* ------------------------------------------------------------------------------------------------
 * M-077 billing ports (contract rates + bridge ledger)
 * ---------------------------------------------------------------------------------------------- */

const TIMESHEET_LEDGER_REGISTERS: readonly LedgerRegisterName[] = Object.freeze([
  "ОплатаПоRFC",
  "ПотериПоЛУВР",
  "ПотериПоЛУВРДетали",
]);

function standInvalidInput(message: string, field?: string): DemoStandError {
  return new DemoStandError("DEMOSTAND_INVALID_INPUT", message, field);
}

function requireStandText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.trim() !== value) {
    throw standInvalidInput(`${field} must be a non-empty trimmed string.`, field);
  }
  return value;
}

/** Narrow M-061 resolver seam: the production adapter reads client_hour_rates, tests inject a deterministic fake. */
export interface StandClientHourRateResolver {
  readonly resolveClientHourRate: (
    clientId: string,
    businessDate: string,
  ) => Promise<RateResolution<"clientHour", ClientHourRate>>;
}

export interface CreateStandBillingRatePortOptions {
  readonly tenantId: string;
  readonly pgClient?: PgClient | undefined;
  readonly rateResolver?: StandClientHourRateResolver | undefined;
  readonly clock?: Clock | undefined;
  readonly logger?: DatabaseLogger | undefined;
}

// START_CONTRACT: createStandBillingRatePort
// INPUTS: The stand tenant, a PgClient (M-061 client-hour-rate repository) or an injected resolver, clock and logger.
// OUTPUTS: BillingRatePort resolving the latest client-hour rate with effective_date <= the document business date.
// ERRORS: DEMOSTAND_INVALID_INPUT for a missing tenant/client/executor; a missing rate stays the typed
//         NO_EFFECTIVE_RATE resolution consumed by M-031 (never a zero fallback).
// END_CONTRACT: createStandBillingRatePort
export function createStandBillingRatePort(
  options: CreateStandBillingRatePortOptions,
): BillingRatePort {
  const tenantId = requireStandText(options.tenantId, "tenantId");
  const resolver: StandClientHourRateResolver =
    options.rateResolver ??
    (() => {
      const pgClient = options.pgClient;
      if (pgClient === undefined || pgClient === null) {
        throw standInvalidInput(
          "createStandBillingRatePort requires a PgClient or an M-061 client-hour-rate resolver.",
          "pgClient",
        );
      }
      const repositories = createContractRateRepositories(pgClient, {
        tenantId,
        ...(options.clock === undefined ? {} : { clock: options.clock }),
        ...(options.logger === undefined ? {} : { logger: options.logger }),
      });
      return Object.freeze({
        resolveClientHourRate: (clientId: string, businessDate: string) =>
          repositories.resolve.clientHourRate(clientId, businessDate),
      });
    })();

  return Object.freeze({
    resolveClientRate: async (query: {
      readonly tenantId: string;
      readonly clientId: string;
      readonly businessDate: string;
    }): Promise<BillingRateResolution> => {
      if (query.tenantId !== tenantId) {
        throw standInvalidInput("The rate query belongs to another tenant.", "tenantId");
      }
      const clientId = requireStandText(query.clientId, "clientId");
      const businessDate = requireStandText(query.businessDate, "businessDate");
      const resolution = await resolver.resolveClientHourRate(clientId, businessDate);
      if (!resolution.found) {
        return Object.freeze({
          found: false as const,
          clientId,
          businessDate,
          reason: "NO_EFFECTIVE_RATE" as const,
        });
      }
      const row = resolution.rate;
      return Object.freeze({
        found: true as const,
        rate: Object.freeze({
          clientId: row.clientId,
          businessDate,
          effectiveDate: row.effectiveDate,
          contractId: row.contractId,
          rate: formatDecimal(row.hourRate),
          cloudUserCost: row.cloudUserCost === null ? null : formatDecimal(row.cloudUserCost),
          cloudWithinLimitCost:
            row.cloudWithinLimitCost === null ? null : formatDecimal(row.cloudWithinLimitCost),
          cloudOverLimitCost:
            row.cloudOverLimitCost === null ? null : formatDecimal(row.cloudOverLimitCost),
        }),
      });
    },
  });
}

export interface CreateStandBillingLedgerPortOptions {
  readonly tenantId: string;
  /** Defaults to the M-062 PostgreSQL LedgerStore bound to the stand tenant. */
  readonly store?: LedgerStore | undefined;
  readonly clock?: Clock | undefined;
  readonly idGenerator?: IdGenerator | undefined;
  readonly logger?: DatabaseLogger | undefined;
}

function toStandLedgerActor(actor: TimeSheetBillingActor): LedgerActor {
  return Object.freeze({
    id: actor.id,
    employerId: actor.employerId,
    kind: actor.kind,
    roles: Object.freeze([...actor.roles]),
    permissions: Object.freeze([...actor.permissions]) as readonly LedgerPermission[],
  });
}

// START_CONTRACT: createStandBillingLedgerPort
// INPUTS: The stand tenant plus an optional injected M-030 LedgerStore, clock, id generator and logger.
// OUTPUTS: BillingLedgerPort posting/unposting the three timesheet registers through the M-030 ledger service.
// ERRORS: DEMOSTAND_INVALID_INPUT for a missing tenant or a cross-tenant recorder;
//         DEMOSTAND_PRECONDITION_FAILED when the billing unit of work carries no M-030 ledger transaction.
// END_CONTRACT: createStandBillingLedgerPort
export function createStandBillingLedgerPort(
  options: CreateStandBillingLedgerPortOptions,
): BillingLedgerPort {
  const tenantId = requireStandText(options.tenantId, "tenantId");
  const store =
    options.store ??
    createPostgresLedgerStore({
      tenantId,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      ...(options.logger === undefined ? {} : { logger: options.logger }),
    });
  const service = createLedgerService({
    store,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.idGenerator === undefined ? {} : { idGenerator: options.idGenerator }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });
  const requireLedger = (transaction: TimeSheetBillingTransaction): LedgerTransaction => {
    const ledger = transaction.ledger;
    if (ledger === null) {
      throw new DemoStandError(
        "DEMOSTAND_PRECONDITION_FAILED",
        "The billing unit of work did not supply the M-030 ledger transaction.",
        "transactions",
      );
    }
    return ledger;
  };

  // START_BLOCK_POST
  const postBridge = async (
    transaction: TimeSheetBillingTransaction,
    postings: readonly BridgeRegisterPosting[],
  ): Promise<BridgePostingResult> => {
    const result = await service.postBridge(postings, requireLedger(transaction));
    try {
      options.logger?.info(
        "[BillingWiring][StandBillingLedgerPort][BLOCK_POST] Bridge movements and aggregates were written inside the caller transaction.",
      );
    } catch {
      // Observability must never fail posting.
    }
    return result;
  };
  // END_BLOCK_POST

  const unpost = async (
    transaction: TimeSheetBillingTransaction,
    recorder: LedgerRecorderRef,
    actor: TimeSheetBillingActor,
  ): Promise<readonly UnpostResult[]> => {
    if (recorder.tenantId !== tenantId) {
      throw standInvalidInput("The ledger recorder belongs to another tenant.", "recorder.tenantId");
    }
    const ledger = requireLedger(transaction);
    const ledgerActor = toStandLedgerActor(actor);
    const results: UnpostResult[] = [];
    for (const register of TIMESHEET_LEDGER_REGISTERS) {
      results.push(
        await service.unpost({ register, recorder, actor: ledgerActor }, ledger),
      );
    }
    return Object.freeze(results);
  };

  return Object.freeze({ postBridge, unpost });
}

/* ------------------------------------------------------------------------------------------------
 * M-074 directory display-name ports
 * ---------------------------------------------------------------------------------------------- */

export interface CreateStandDirectoryPortsOptions {
  readonly tenantId: string;
  readonly sql: StandSql;
  readonly employees: Pick<EmployeeRepository, "findById">;
  readonly counterparties: Pick<CounterpartyRepository, "findById">;
}

const PROJECT_DISPLAY_NAME_SQL = `SELECT name FROM projects
  WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
  LIMIT 1`;

function employeeDisplayName(record: {
  readonly name: string | null;
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName: string | null;
}): string | null {
  const explicit = record.name?.trim() ?? "";
  if (explicit.length > 0) return explicit;
  const composed = [record.lastName, record.firstName, record.middleName]
    .map((part) => (part === null ? "" : part.trim()))
    .filter((part) => part.length > 0)
    .join(" ");
  return composed.length === 0 ? null : composed;
}

// START_CONTRACT: createStandDirectoryPorts
// INPUTS: The stand tenant, the SQL runner, the M-061 employee repository and the M-010 counterparty repository.
// OUTPUTS: DomainHttpDirectoryPorts resolving employee/client display names through M-061 and project names by SQL.
// ERRORS: DEMOSTAND_INVALID_INPUT for a malformed tenant; unknown rows resolve to null instead of inventing a name.
// END_CONTRACT: createStandDirectoryPorts
export function createStandDirectoryPorts(
  options: CreateStandDirectoryPortsOptions,
): DomainHttpDirectoryPorts {
  const tenantId = requireStandText(options.tenantId, "tenantId");
  return Object.freeze({
    employees: Object.freeze({
      findDisplayNameById: async (id: string): Promise<string | null> => {
        const record = await options.employees.findById(id);
        return record === null ? null : employeeDisplayName(record);
      },
    }),
    clients: Object.freeze({
      findDisplayNameById: async (id: string): Promise<string | null> => {
        const record = await options.counterparties.findById(id);
        if (record === null) return null;
        const name = record.name.trim();
        return name.length === 0 ? null : name;
      },
    }),
    projects: Object.freeze({
      findDisplayNameById: async (id: string): Promise<string | null> => {
        const rows = await options.sql.rows<Record<string, unknown>>(PROJECT_DISPLAY_NAME_SQL, [
          tenantId,
          id,
        ]);
        const name = rows[0]?.["name"];
        if (typeof name !== "string") return null;
        const trimmed = name.trim();
        return trimmed.length === 0 ? null : trimmed;
      },
    }),
  });
}
// END_CONTRACT: createStandDirectoryPorts

/**
 * M-063 `appendHistory` serializes the before/after views with `JSON.stringify`, which cannot encode the bigint
 * `version` field. The snapshot therefore carries the same decimal-string version the HTTP layer already emits, while
 * the history row's own `revision` column keeps the bigint written by M-063.
 */
function createStandTimeSheetRepository(repository: TimeSheetRepository): TimeSheetRepository {
  const safeView = (view: TimeSheetView): TimeSheetView =>
    Object.freeze({
      ...view,
      toJSON: () => Object.freeze({ ...view, version: view.version.toString() }),
    }) as unknown as TimeSheetView;
  return Object.freeze({
    ...repository,
    appendHistory: async (entry: TimeSheetHistoryEntry) => {
      await repository.appendHistory(
        Object.freeze({
          ...entry,
          before: entry.before === null ? null : safeView(entry.before),
          after: safeView(entry.after),
        }),
      );
    },
  });
}

export interface StandRepositories {
  readonly core: CoreRepositories;
  readonly identity: IdentityRepository;
}

export interface CreateStandServicesOptions {
  readonly pgClient: PgClient;
  readonly foundation: DatabaseFoundation;
  readonly tenantId: string;
  readonly clock?: Clock | undefined;
  readonly logger?: DatabaseLogger | undefined;
  readonly businessTimeZone?: string | undefined;
}

export interface StandComposition {
  readonly services: DomainServices;
  readonly repositories: StandRepositories;
  /** M-074 employee/client/project display-name lookups for the domain HTTP layer. */
  readonly directories: DomainHttpDirectoryPorts;
  /** Resolves after the empty-stand audit evidence seed; callers may await it before serving traffic. */
  readonly auditReady: Promise<boolean>;
}

// START_CONTRACT: createStandServices
// INPUTS: PgClient, M-002 foundation, the stand tenant and the shared clock/logger.
// OUTPUTS: DomainServices for the M-065 route modules plus the identity repository used by the auth port.
// ERRORS: Construction-time port validation from the domain modules and the M-061/062/063 factories.
// END_CONTRACT: createStandServices
export function createStandServices(options: CreateStandServicesOptions): StandComposition {
  const clock = options.clock ?? SYSTEM_CLOCK;
  const logger = options.logger;
  const tenantId = options.tenantId;
  const idGenerator = (): string => crypto.randomUUID();
  const sql = createStandSql(options.pgClient, options.tenantId);
  const deliveryOptions: DeliveryRepositoryOptions = {
    tenantId,
    clock,
    ...(logger === undefined ? {} : { logger }),
  };
  const financeOptions: FinanceRepositoryOptions = {
    client: options.pgClient,
    tenantId,
    clock,
    ...(logger === undefined ? {} : { logger }),
  };

  const core = createCoreRepositories(options.pgClient, {
    tenantId,
    clock,
    ...(logger === undefined ? {} : { logger }),
  });
  const identity = createIdentityRepositories(options.pgClient, {
    tenantId,
    clock,
    ...(logger === undefined ? {} : { logger }),
  });
  const directories = createStandDirectoryPorts({
    tenantId,
    sql,
    employees: core.workforce.employees,
    counterparties: core.clients.counterparties,
  });

  const deliveryTaskTx = transactionManager<TaskTransaction>(options.foundation, (unitOfWork) => {
    const repositories = createProjectRfcTaskRepositories(unitOfWork, deliveryOptions);
    return {
      tasks: repositories.tasks,
      history: repositories.taskHistory,
      events: repositories.taskEvents,
    };
  });
  const projectsTx = transactionManager<ProjectsTransaction>(
    options.foundation,
    (unitOfWork) => {
      const repositories = createProjectRfcTaskRepositories(unitOfWork, deliveryOptions);
      return { projects: repositories.projects, history: repositories.projectHistory };
    },
  );
  const rfcsTx = transactionManager<RfcTransaction>(options.foundation, (unitOfWork) => {
    const repositories = createProjectRfcTaskRepositories(unitOfWork, deliveryOptions);
    return {
      rfcs: repositories.rfcs,
      history: repositories.rfcHistory,
      paymentRegistrations: repositories.rfcPaymentRegistrations,
    };
  });
  const problemsTx = transactionManager<ProblemTransaction>(options.foundation, (unitOfWork) => {
    const repositories = createProblemRepositories(unitOfWork, deliveryOptions);
    return {
      problems: repositories.problems,
      classes: repositories.classes,
      history: repositories.history,
      linkHistory: repositories.linkHistory,
    };
  });
  const releasesTx = transactionManager<ReleaseTransaction>(
    options.foundation,
    (unitOfWork) => {
      const repositories = createReleaseRepositories(unitOfWork, deliveryOptions);
      return {
        releases: repositories.releases,
        history: repositories.history,
        assignments: repositories.assignments,
        assignmentHistory: repositories.assignmentHistory,
      };
    },
  );
  const timeTrackingTx = transactionManager<TimeTrackingTransaction>(
    options.foundation,
    (unitOfWork) => {
      const repositories = createWorkforceTimeRepositories(unitOfWork, deliveryOptions);
      return {
        workEntries: repositories.workEntries,
        workEntryHistory: repositories.workEntryHistory,
        dailyReports: repositories.dailyReports,
        workloadSnapshots: createGapRepositories(unitOfWork, deliveryOptions).workloadSnapshots,
      };
    },
  );
  const leaveTx = transactionManager<LeaveTransaction>(options.foundation, (unitOfWork) => {
    const repositories = createLeaveRepositories(unitOfWork, deliveryOptions);
    return {
      requests: repositories.requests,
      movements: repositories.movements,
      history: repositories.history,
      notifications: createGapRepositories(unitOfWork, deliveryOptions).leaveNotifications,
    };
  });
  const billingTx = transactionManager<TimeSheetBillingTransaction>(
    options.foundation,
    (unitOfWork) => {
      const repositories = createBillingPayrollRepositories({
        client: options.pgClient,
        executor: unitOfWork,
        tenantId,
        clock,
        ...(logger === undefined ? {} : { logger }),
      });
      return {
        repository: createStandTimeSheetRepository(repositories.timeSheets),
        ledger: createLedgerTransaction(unitOfWork),
      };
    },
  );

  const taskNumbers: TaskNumberAllocator = Object.freeze({
    allocate: async (input: { readonly tenantId: string }): Promise<string> => {
      // Task creation calls allocate() from inside its unit of work. M-002 rejects a nested
      // foundation.withTransaction(), so the allocator opens its own driver transaction instead; the advisory lock
      // still serializes numbers per tenant and a failed task write leaves only a harmless number gap.
      const connection = await options.pgClient.connect();
      try {
        const transaction = await connection.begin();
        try {
          const number = await createProjectRfcTaskRepositories(
            transaction,
            deliveryOptions,
          ).taskNumbers.allocate(input);
          await transaction.commit();
          return number;
        } catch (error) {
          await transaction.rollback();
          throw error;
        }
      } finally {
        await connection.close();
      }
    },
  });

  const readPorts = createReportingFinanceReadPorts(financeOptions);
  const taskReferences = createTaskReferencePorts(sql);
  const projectReferences = createProjectReferencePorts(sql);
  const rfcReferences = createRfcReferencePorts(sql);
  const problemReferences = createProblemReferencePorts(sql);
  const releaseReferences = createReleaseReferencePorts(sql);
  const billingReferences = createBillingReferencePorts(sql);
  const timeReferences = createTimeTrackingReferencePorts(sql);
  const leaveReferences = createLeaveReferencePorts(sql);
  const billingRepository = createBillingPayrollRepositories(financeOptions);
  const billingRatePort = createStandBillingRatePort({
    pgClient: options.pgClient,
    tenantId,
    clock,
    ...(logger === undefined ? {} : { logger }),
  });
  const billingLedgerPort = createStandBillingLedgerPort({
    tenantId,
    clock,
    idGenerator,
    ...(logger === undefined ? {} : { logger }),
  });

  const tasks = createTaskManagement({
    transactions: deliveryTaskTx,
    clock,
    numbers: taskNumbers,
    rfcs: taskReferences.rfcs,
    projects: taskReferences.projects,
    clients: taskReferences.clients,
    employees: taskReferences.employees,
    clientEmployees: taskReferences.clientEmployees,
    systems: taskReferences.systems,
    references: taskReferences.references,
    ...(logger === undefined ? {} : { logger }),
  });
  const projects = createProjectManagement({
    transactions: projectsTx,
    clock,
    counterparties: projectReferences.counterparties,
    employees: projectReferences.employees,
    clientEmployees: projectReferences.clientEmployees,
    contracts: projectReferences.contracts,
    organizations: projectReferences.organizations,
    systems: projectReferences.systems,
    ...(logger === undefined ? {} : { logger }),
  });
  const rfcs = createRfcManagement({
    transactions: rfcsTx,
    clock,
    projects: rfcReferences.projects,
    counterparties: rfcReferences.counterparties,
    employees: rfcReferences.employees,
    references: rfcReferences.references,
    tasks: rfcReferences.tasks,
    ...(logger === undefined ? {} : { logger }),
  });
  const problems = createProblemManagement({
    transactions: problemsTx,
    clock,
    tasks: problemReferences.tasks,
    rfcs: problemReferences.rfcs,
    projects: problemReferences.projects,
    references: problemReferences.references,
    employees: problemReferences.employees,
    ...(logger === undefined ? {} : { logger }),
  });
  const releases = createReleaseManagement({
    transactions: releasesTx,
    clock,
    systems: releaseReferences.systems,
    tasks: releaseReferences.tasks,
    rfcs: releaseReferences.rfcs,
    projects: releaseReferences.projects,
    references: releaseReferences.references,
    ...(logger === undefined ? {} : { logger }),
  });
  const timeTracking = createTimeTracking({
    transactions: timeTrackingTx,
    clock,
    logger: logger ?? { info: () => undefined },
    ids: idGenerator,
    tasks: timeReferences.tasks,
    employees: timeReferences.employees,
    clients: timeReferences.clients,
    projects: timeReferences.projects,
    releases: timeReferences.releases,
  });
  const leave = createLeaveManagement({
    transactions: leaveTx,
    clock,
    logger: logger ?? { info: () => undefined },
    ids: idGenerator,
    employees: leaveReferences.employees,
    calendar: leaveReferences.calendar,
    workTime: leaveReferences.workTime,
    delivery: leaveReferences.delivery,
    settings: { annualLeaveDays: 28 },
  });
  const billing = createTimeSheetBilling({
    transactions: billingTx,
    idGenerator,
    rates: billingRatePort,
    clients: billingReferences.clients,
    projects: billingReferences.projects,
    tasks: billingReferences.tasks,
    rfcs: billingRepository.billingRfcs,
    time: billingRepository.billingTime,
    calendar: billingReferences.calendar,
    ledger: billingLedgerPort,
    ...(logger === undefined ? {} : { logger }),
  });
  const finance = createFinanceViews({
    billing: readPorts.finance.billing,
    payroll: readPorts.finance.payroll,
    rates: readPorts.finance.rates,
    ledger: readPorts.finance.ledger,
    ...(logger === undefined ? {} : { logger }),
  });
  const reporting = createReportingAnalytics({
    ports: readPorts.reporting,
    businessTimeZone: options.businessTimeZone ?? "Europe/Moscow",
    ...(logger === undefined ? {} : { logger }),
  });

  const adminJobs = createInMemoryJobAdministrationPort({
    clock,
    idGenerator,
    jobs: [
      {
        jobId: STAND_ADMIN_AUDIT_JOB_ID,
        displayName: "Контроль журнала регистрации",
        enabled: true,
        dumpEnabled: true,
        cadenceLabel: "ежедневно 00:00",
        nextRuns: [],
      },
    ],
    runs: [
      {
        runId: STAND_ADMIN_AUDIT_RUN_ID,
        jobId: STAND_ADMIN_AUDIT_JOB_ID,
        state: "succeeded",
        trigger: "scheduled",
        attempt: 1,
        maxAttempts: 4,
        scheduledInstant: STAND_ADMIN_AUDIT_AT,
        startedAt: STAND_ADMIN_AUDIT_AT,
        finishedAt: STAND_ADMIN_AUDIT_AT,
        errorCode: null,
        createdAt: STAND_ADMIN_AUDIT_AT,
        updatedAt: STAND_ADMIN_AUDIT_AT,
      },
    ],
  });
  const adminConsole = createAdminConsole({
    clock,
    idGenerator,
    repository: createInMemoryAdminRepository(),
    // M-072: the append-only M-054 sink persists into platform.audit_entries through the stand SQL runner.
    audit: createStandAdminAuditSink(sql, tenantId),
    effectivePermissions: createInMemoryEffectivePermissionResolver(),
    jobs: adminJobs,
    importOrchestrator: createInMemoryImportOrchestrationPort({ idGenerator }),
    backups: createInMemoryBackupRestorePort({ clock, idGenerator }),
    secretResolver: createInMemorySecretReferenceResolver(),
    ...(logger === undefined ? {} : { logger }),
  });
  const auditRead: AdminAuditReadModel = createAuditReadModel(
    createStandAdminAuditQueryPort(sql),
  );
  // Decorate the M-054 console with the injected M-072 read model without changing the M-054 interface.
  const admin = Object.freeze({ ...adminConsole, auditRead });
  const auditReady = seedStandAdminAuditEvidence({
    admin: adminConsole,
    sql,
    tenantId,
    ...(logger === undefined ? {} : { logger }),
  }).catch((error: unknown) => {
    try {
      logger?.info(
        `[AdminAuditRead][StandComposition][BLOCK_SEED] audit evidence seed skipped (${
          error instanceof Error ? error.name : "unknown"
        }).`,
      );
    } catch {
      // Observability must never fail composition.
    }
    return false;
  });

  return Object.freeze({
    services: Object.freeze({
      tasks,
      projects,
      rfcs,
      problems,
      releases,
      timeTracking,
      leave,
      billing,
      finance,
      reporting,
      admin,
    }),
    repositories: Object.freeze({ core, identity }),
    directories,
    auditReady,
  });
}
