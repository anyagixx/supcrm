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
// createStandAdminConsole -> in-memory M-054 admin console (no PG adapter exists; documented gap)
// StandComposition -> services + auth + repository bag handed to createDomainRoutes
// END_MODULE_MAP

// START_CHANGE_SUMMARY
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
  type Clock,
  type DatabaseFoundation,
  type DatabaseLogger,
  type PgClient,
  type UnitOfWork,
} from "@sup/data/foundation";
import { createLedgerTransaction } from "@sup/data/ledger";
import {
  createCoreRepositories,
  createIdentityRepositories,
  type CoreRepositories,
} from "@sup/data/postgres/core";
import {
  createLeaveRepositories,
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
  type TimeSheetBillingTransaction,
} from "@sup/domain/billing";
import { createFinanceViews } from "@sup/domain/finance-views";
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
  createInMemoryAdminAuditSink,
  createInMemoryAdminRepository,
  createInMemoryBackupRestorePort,
  createInMemoryEffectivePermissionResolver,
  createInMemoryImportOrchestrationPort,
  createInMemoryJobAdministrationPort,
} from "../admin/index";
import { DomainHttpError } from "../domain-http/errors";
import type { DomainHttpActor, DomainHttpAuthPort } from "../domain-http/contract";
import type { DomainServices } from "../domain-http/contract";
import {
  DemoStandCompositionError,
  createBillingReferencePorts,
  createEmptyLeaveNotifications,
  createEmptyWorkloadSnapshots,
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
        workloadSnapshots: createEmptyWorkloadSnapshots(),
      };
    },
  );
  const leaveTx = transactionManager<LeaveTransaction>(options.foundation, (unitOfWork) => {
    const repositories = createLeaveRepositories(unitOfWork, deliveryOptions);
    return {
      requests: repositories.requests,
      movements: repositories.movements,
      history: repositories.history,
      notifications: createEmptyLeaveNotifications(),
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
        repository: repositories.timeSheets,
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
  const billingPorts = createBillingReferencePorts(sql);
  const timeReferences = createTimeTrackingReferencePorts(sql);
  const leaveReferences = createLeaveReferencePorts(sql);
  const billingRepository = createBillingPayrollRepositories(financeOptions);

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
    rates: billingPorts.rates,
    clients: billingPorts.clients,
    projects: billingPorts.projects,
    tasks: billingPorts.tasks,
    rfcs: billingRepository.billingRfcs,
    time: billingRepository.billingTime,
    calendar: billingPorts.calendar,
    ledger: {
      postBridge: async () => {
        throw new DemoStandCompositionError(
          "Bridge ledger postings need the M-030 LedgerStore adapter, which no M-061/062/063 module provides yet.",
        );
      },
      unpost: async () => {
        throw new DemoStandCompositionError(
          "Bridge ledger unposting needs the M-030 LedgerStore adapter, which no M-061/062/063 module provides yet.",
        );
      },
    },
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

  const admin = createAdminConsole({
    clock,
    idGenerator,
    repository: createInMemoryAdminRepository(),
    audit: createInMemoryAdminAuditSink(),
    effectivePermissions: createInMemoryEffectivePermissionResolver(),
    jobs: createInMemoryJobAdministrationPort({ clock, idGenerator }),
    importOrchestrator: createInMemoryImportOrchestrationPort({ idGenerator }),
    backups: createInMemoryBackupRestorePort({ clock, idGenerator }),
    secretResolver: createInMemorySecretReferenceResolver(),
    ...(logger === undefined ? {} : { logger }),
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
  });
}
