// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide PostgreSQL adapters that satisfy the existing M-020/M-021/M-022/M-024/M-025/M-026/M-027/M-028 ports,
//          the M-030 LedgerStore and the M-075 persistence-gap ports (workload snapshots, attendance history, leave notifications).
// SCOPE: Delivery-domain repositories, append-only history, task call links/number allocation, client-change propagation storage, recorder-subordinate ledger movements and aggregates. No HTTP, migrations, connection management, policy or value logging lives here.
// DEPENDS: M-002 PgClient/PgExecutor contracts; M-060 schema tables including migration 017;
//          M-020/M-021/M-022/M-024/M-025/M-026/M-027/M-028/M-030 ports.
// LINKS: docs/modules/M-062.xml; docs/modules/M-075.xml; docs/verification/V-M-062.xml; docs/verification/V-M-075.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// PostgresDeliveryError -> typed V-M-062 error surface (INVALID_INPUT/POLICY_VIOLATION/NOT_FOUND/VERSION_CONFLICT/TRANSACTION_FAILED)
// createProjectRfcTaskRepositories -> project/RFC/task repositories, histories, task events, call-link owners and number allocator
// createProblemRepositories -> problem, class, problem-history and link-history repositories
// createReleaseRepositories -> release, release-history, current-assignment and periodic assignment-history repositories
// createWorkforceTimeRepositories -> work-entry, daily-report, schedule, daily time/attendance, production-calendar repositories
// createGapRepositories -> M-075 workload-snapshot, attendance-history and leave-notification repositories
// createPostgresLedgerStore -> M-030 LedgerStore over ledger_movements/ledger_aggregates inside the caller transaction
// createDeliveryRepositories -> aggregate bag of every bound delivery adapter (including the M-075 gaps) plus the ledger store
// DELIVERY_PORT_COVERAGE -> bound/deferred port inventory with explicit deferral reasons
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add tenant-scoped PostgreSQL adapters for projects, RFCs, tasks, problems, releases, work entries, daily reports,
//   schedules, daily time/attendance, the production calendar, leave and the M-030 ledger store.
// - Every statement issues SET LOCAL app.tenant_id/app.client_id (RLS), filters tenant_id explicitly and writes
//   through the caller transaction; optimistic saves use WHERE tenant_id AND id AND version with typed conflicts.
// - Persist append-only history in platform.history_entries.
// - M-075 closes the three former deferrals: migration 017 adds workload_snapshots, attendance_history_entries and
//   leave_notifications, and the gaps adapters bind the ports idempotently by their natural keys.
// - Task client changes re-point work entries through the port transaction; task events use the deduplicated outbox;
//   task numbers are allocated under a per-tenant transaction advisory lock.
// - Ledger replace-by-recorder, reversal appends, aggregate upserts/deletes and FOR UPDATE reads preserve M-030 exact decimals.
// - project comment is stored in the projects.source_ref provenance text column because projects has no comment column.
// - Logs stay marker-only ([PostgresRepositoriesDelivery][TaskRepositories][BLOCK_APPLY_TRANSITION],
//   [PostgresRepositoriesDelivery][LedgerStore][BLOCK_POST_MOVEMENTS]) with no identifiers, amounts or personal data.
// END_CHANGE_SUMMARY

import type { PgExecutor } from "../../foundation/index";
import type { ProjectHistoryRepository, ProjectRepository } from "../../../../domain/src/projects/index";
import type {
  RfcHistoryRepository,
  RfcPaymentRegistrationRepository,
  RfcRepository,
} from "../../../../domain/src/rfc/index";
import type {
  TaskEventRepository,
  TaskHistoryRepository,
  TaskNumberAllocator,
  TaskRepository,
} from "../../../../domain/src/tasks/index";
import type {
  ProblemClassRepository,
  ProblemHistoryRepository,
  ProblemLinkHistoryRepository,
  ProblemRepository,
} from "../../../../domain/src/problems/index";
import type {
  ReleaseAssignmentHistoryRepository,
  ReleaseAssignmentRepository,
  ReleaseHistoryRepository,
  ReleaseRepository,
} from "../../../../domain/src/releases/index";
import type {
  DailyReportRepository,
  WorkEntryHistoryRepository,
  WorkEntryRepository,
  WorkloadSnapshotRepository,
} from "../../../../domain/src/time-tracking/index";
import type {
  AttendanceHistoryRepository,
  DailyAttendanceRepository,
  DailyWorkTimeRepository,
  ProductionCalendarRepository,
  WorkScheduleRepository,
} from "../../../../domain/src/attendance/index";
import type {
  LeaveHistoryRepository,
  LeaveMovementRepository,
  LeaveNotificationRepository,
  LeaveRequestRepository,
} from "../../../../domain/src/leave/index";
import type { LedgerStore } from "../../ledger/index";
import { createPostgresLedgerStore } from "./ledger";
import {
  createProjectHistoryRepository,
  createProjectRepository,
} from "./projects";
import {
  createRfcHistoryRepository,
  createRfcPaymentRegistrationRepository,
  createRfcRepository,
} from "./rfc";
import {
  createPostgresTaskNumberAllocator,
  createTaskEventRepository,
  createTaskHistoryRepository,
  createTaskRepository,
} from "./tasks";
import {
  createProblemClassRepository,
  createProblemHistoryRepository,
  createProblemLinkHistoryRepository,
  createProblemRepository,
} from "./problems";
import {
  createReleaseAssignmentHistoryRepository,
  createReleaseAssignmentRepository,
  createReleaseHistoryRepository,
  createReleaseRepository,
} from "./releases";
import {
  createDailyReportRepository,
  createWorkEntryHistoryRepository,
  createWorkEntryRepository,
} from "./time";
import {
  createDailyAttendanceRepository,
  createDailyWorkTimeRepository,
  createProductionCalendarRepository,
  createWorkScheduleRepository,
} from "./attendance";
import {
  createLeaveHistoryRepository,
  createLeaveMovementRepository,
  createLeaveRequestRepository,
} from "./leave";
import { createGapRepositories } from "./gaps";
import {
  PostgresDeliveryError,
  isPostgresDeliveryError,
  resolveOptions,
  type DeliveryRepositoryOptions,
  type PostgresDeliveryErrorCode,
  type ResolvedDeliveryOptions,
} from "./sql";

export { PostgresDeliveryError, isPostgresDeliveryError };
export type { DeliveryRepositoryOptions, PostgresDeliveryErrorCode };
export type {
  PostgresLedgerStoreOptions,
  PostgresLedgerStoreOptions as LedgerStoreOptions,
} from "./ledger";
export { createPostgresLedgerStore };
export { DELIVERY_TASK_LOG_MARKERS } from "./tasks";
export { POSTGRES_LEDGER_LOG_MARKERS } from "./ledger";
export {
  INSERT_PROJECT_SQL,
  PROJECT_COLUMN_LIST,
  UPDATE_PROJECT_SQL,
  updateProjectParams,
} from "./projects";
export { INSERT_RFC_SQL, RFC_COLUMNS, RFC_UPDATE_COLUMNS, UPDATE_RFC_SQL } from "./rfc";
export {
  INSERT_TASK_SQL,
  TASK_COLUMNS,
  TASK_UPDATE_COLUMNS,
  UPDATE_TASK_SQL,
  TASK_NUMBER_SQL_CONTRACT,
} from "./tasks";
export { INSERT_PROBLEM_SQL, PROBLEM_COLUMNS, UPDATE_PROBLEM_SQL } from "./problems";
export { INSERT_RELEASE_SQL, RELEASE_COLUMNS, UPDATE_RELEASE_SQL } from "./releases";
export {
  INSERT_WORK_ENTRY_SQL,
  TIME_TRACKING_SQL_CONTRACT,
  UPDATE_WORK_ENTRY_SQL,
  WORK_ENTRY_COLUMNS,
} from "./time";
export {
  ATTENDANCE_SQL_CONTRACT,
  decodeScheduleTime,
  encodeScheduleTime,
  WORK_SCHEDULE_COLUMNS,
} from "./attendance";
export {
  INSERT_LEAVE_MOVEMENT_SQL,
  INSERT_LEAVE_REQUEST_SQL,
  LEAVE_REQUEST_COLUMNS,
  dayQuantityText,
  readDayQuantity,
  UPDATE_LEAVE_REQUEST_SQL,
} from "./leave";
export { LEDGER_STORE_SQL_CONTRACT, ledgerAggregateKey, ledgerDimensionKey } from "./ledger";
export {
  ATTENDANCE_HISTORY_COLUMNS,
  LEAVE_NOTIFICATION_COLUMNS,
  PERSISTENCE_GAP_LOG_MARKERS,
  UPSERT_WORKLOAD_SNAPSHOT_SQL,
  WORKLOAD_SNAPSHOT_COLUMNS,
  createAttendanceHistoryRepository,
  createGapRepositories,
  createLeaveNotificationRepository,
  createWorkloadSnapshotRepository,
  type GapRepositories,
} from "./gaps";
export { SCOPE_SQL } from "./sql";

export interface ProjectRfcTaskRepositories {
  readonly projects: ProjectRepository;
  readonly projectHistory: ProjectHistoryRepository;
  readonly rfcs: RfcRepository;
  readonly rfcHistory: RfcHistoryRepository;
  readonly rfcPaymentRegistrations: RfcPaymentRegistrationRepository;
  readonly tasks: TaskRepository;
  readonly taskHistory: TaskHistoryRepository;
  readonly taskEvents: TaskEventRepository;
  readonly taskNumbers: TaskNumberAllocator;
}

export interface ProblemRepositories {
  readonly problems: ProblemRepository;
  readonly classes: ProblemClassRepository;
  readonly history: ProblemHistoryRepository;
  readonly linkHistory: ProblemLinkHistoryRepository;
}

export interface ReleaseRepositories {
  readonly releases: ReleaseRepository;
  readonly history: ReleaseHistoryRepository;
  readonly assignments: ReleaseAssignmentRepository;
  readonly assignmentHistory: ReleaseAssignmentHistoryRepository;
}

export interface WorkforceTimeRepositories {
  readonly workEntries: WorkEntryRepository;
  readonly workEntryHistory: WorkEntryHistoryRepository;
  readonly dailyReports: DailyReportRepository;
  readonly schedules: WorkScheduleRepository;
  readonly dailyWorkTime: DailyWorkTimeRepository;
  readonly dailyAttendance: DailyAttendanceRepository;
  readonly productionCalendar: ProductionCalendarRepository;
}

export interface DeliveryRepositories {
  readonly projects: ProjectRfcTaskRepositories;
  readonly problems: ProblemRepositories;
  readonly releases: ReleaseRepositories;
  readonly workforceTime: WorkforceTimeRepositories;
  readonly leave: {
    readonly requests: LeaveRequestRepository;
    readonly movements: LeaveMovementRepository;
    readonly history: LeaveHistoryRepository;
  };
  readonly ledger: LedgerStore;
  /** M-075: the previously deferred ports, bound by migration 017. */
  readonly gaps: {
    readonly workloadSnapshots: WorkloadSnapshotRepository;
    readonly attendanceHistory: AttendanceHistoryRepository;
    readonly leaveNotifications: LeaveNotificationRepository;
  };
}

export interface DeliveryPortCoverageEntry {
  readonly port: string;
  readonly status: "bound" | "deferred";
  readonly reason?: string;
}

/**
 * Port-by-port coverage of the M-062 adapter surface. Deferred entries name the fixed-schema reason;
 * nothing is silently dropped.
 */
export const DELIVERY_PORT_COVERAGE: readonly DeliveryPortCoverageEntry[] = Object.freeze([
  Object.freeze({ port: "ProjectRepository", status: "bound" as const }),
  Object.freeze({ port: "ProjectHistoryRepository", status: "bound" as const }),
  Object.freeze({ port: "RfcRepository", status: "bound" as const }),
  Object.freeze({ port: "RfcHistoryRepository", status: "bound" as const }),
  Object.freeze({ port: "RfcPaymentRegistrationRepository", status: "bound" as const }),
  Object.freeze({ port: "TaskRepository", status: "bound" as const }),
  Object.freeze({ port: "TaskHistoryRepository", status: "bound" as const }),
  Object.freeze({ port: "TaskEventRepository", status: "bound" as const }),
  Object.freeze({ port: "TaskNumberAllocator", status: "bound" as const }),
  Object.freeze({ port: "ProblemRepository", status: "bound" as const }),
  Object.freeze({ port: "ProblemClassRepository", status: "bound" as const }),
  Object.freeze({ port: "ProblemHistoryRepository", status: "bound" as const }),
  Object.freeze({ port: "ProblemLinkHistoryRepository", status: "bound" as const }),
  Object.freeze({ port: "ReleaseRepository", status: "bound" as const }),
  Object.freeze({ port: "ReleaseHistoryRepository", status: "bound" as const }),
  Object.freeze({ port: "ReleaseAssignmentRepository", status: "bound" as const }),
  Object.freeze({ port: "ReleaseAssignmentHistoryRepository", status: "bound" as const }),
  Object.freeze({ port: "WorkEntryRepository", status: "bound" as const }),
  Object.freeze({ port: "WorkEntryHistoryRepository", status: "bound" as const }),
  Object.freeze({ port: "DailyReportRepository", status: "bound" as const }),
  Object.freeze({ port: "WorkScheduleRepository", status: "bound" as const }),
  Object.freeze({ port: "DailyWorkTimeRepository", status: "bound" as const }),
  Object.freeze({ port: "DailyAttendanceRepository", status: "bound" as const }),
  Object.freeze({ port: "ProductionCalendarRepository", status: "bound" as const }),
  Object.freeze({ port: "LeaveRequestRepository", status: "bound" as const }),
  Object.freeze({ port: "LeaveMovementRepository", status: "bound" as const }),
  Object.freeze({ port: "LeaveHistoryRepository", status: "bound" as const }),
  Object.freeze({ port: "WorkloadSnapshotRepository", status: "bound" as const }),
  Object.freeze({ port: "AttendanceHistoryRepository", status: "bound" as const }),
  Object.freeze({ port: "LeaveNotificationRepository", status: "bound" as const }),
  Object.freeze({ port: "LedgerStore", status: "bound" as const }),
  Object.freeze({
    port: "Projects/Rfc/Task/Problem/Release/TimeTracking/Attendance/Leave TransactionManager",
    status: "deferred" as const,
    reason:
      "The composition root owns transaction managers: adapters are bound to one caller transaction so M-022 task writes and M-026 client-change propagation share it (M-002 withTransaction).",
  }),
]);

function resolveDeliveryOptions(options: DeliveryRepositoryOptions): ResolvedDeliveryOptions {
  return resolveOptions(options);
}

// START_CONTRACT: createProjectRfcTaskRepositories
// INPUTS: Transaction-bound M-002 PgExecutor and DeliveryRepositoryOptions (tenant/client scope, clock, ids, logger).
// OUTPUTS: Project, RFC and task repositories with append-only histories, outbox events, call-link owners and the number allocator.
// ERRORS: POSTGRESDELIVERY_* typed errors; tenant/client scope mismatches fail closed before SQL executes.
// END_CONTRACT: createProjectRfcTaskRepositories
export function createProjectRfcTaskRepositories(
  executor: PgExecutor,
  options: DeliveryRepositoryOptions,
): ProjectRfcTaskRepositories {
  const resolved = resolveDeliveryOptions(options);
  return Object.freeze({
    projects: createProjectRepository(executor, resolved),
    projectHistory: createProjectHistoryRepository(executor, resolved),
    rfcs: createRfcRepository(executor, resolved),
    rfcHistory: createRfcHistoryRepository(executor, resolved),
    rfcPaymentRegistrations: createRfcPaymentRegistrationRepository(executor, resolved),
    tasks: createTaskRepository(executor, resolved),
    taskHistory: createTaskHistoryRepository(executor, resolved),
    taskEvents: createTaskEventRepository(executor, resolved),
    taskNumbers: createPostgresTaskNumberAllocator(executor, resolved),
  });
}

// START_CONTRACT: createProblemRepositories
// INPUTS: Transaction-bound executor and repository options.
// OUTPUTS: Problem, class, problem-history and link-history repositories.
// ERRORS: POSTGRESDELIVERY_* typed errors.
// END_CONTRACT: createProblemRepositories
export function createProblemRepositories(
  executor: PgExecutor,
  options: DeliveryRepositoryOptions,
): ProblemRepositories {
  const resolved = resolveDeliveryOptions(options);
  return Object.freeze({
    problems: createProblemRepository(executor, resolved),
    classes: createProblemClassRepository(executor, resolved),
    history: createProblemHistoryRepository(executor, resolved),
    linkHistory: createProblemLinkHistoryRepository(executor, resolved),
  });
}

// START_CONTRACT: createReleaseRepositories
// INPUTS: Transaction-bound executor and repository options.
// OUTPUTS: Release, release-history, current-assignment and periodic assignment-history repositories.
// ERRORS: POSTGRESDELIVERY_* typed errors.
// END_CONTRACT: createReleaseRepositories
export function createReleaseRepositories(
  executor: PgExecutor,
  options: DeliveryRepositoryOptions,
): ReleaseRepositories {
  const resolved = resolveDeliveryOptions(options);
  return Object.freeze({
    releases: createReleaseRepository(executor, resolved),
    history: createReleaseHistoryRepository(executor, resolved),
    assignments: createReleaseAssignmentRepository(executor, resolved),
    assignmentHistory: createReleaseAssignmentHistoryRepository(executor, resolved),
  });
}

// START_CONTRACT: createWorkforceTimeRepositories
// INPUTS: Transaction-bound executor and repository options.
// OUTPUTS: Work-entry, daily-report, schedule, daily time/attendance and production-calendar repositories.
// ERRORS: POSTGRESDELIVERY_* typed errors; a malformed schedule slot is rejected before execution.
// END_CONTRACT: createWorkforceTimeRepositories
export function createWorkforceTimeRepositories(
  executor: PgExecutor,
  options: DeliveryRepositoryOptions,
): WorkforceTimeRepositories {
  const resolved = resolveDeliveryOptions(options);
  return Object.freeze({
    workEntries: createWorkEntryRepository(executor, resolved),
    workEntryHistory: createWorkEntryHistoryRepository(executor, resolved),
    dailyReports: createDailyReportRepository(executor, resolved),
    schedules: createWorkScheduleRepository(executor, resolved),
    dailyWorkTime: createDailyWorkTimeRepository(executor, resolved),
    dailyAttendance: createDailyAttendanceRepository(executor, resolved),
    productionCalendar: createProductionCalendarRepository(executor, resolved),
  });
}

// START_CONTRACT: createLeaveRepositories
// INPUTS: Transaction-bound executor and repository options.
// OUTPUTS: Leave request, signed movement and leave-history repositories.
// ERRORS: POSTGRESDELIVERY_* typed errors.
// END_CONTRACT: createLeaveRepositories
export function createLeaveRepositories(
  executor: PgExecutor,
  options: DeliveryRepositoryOptions,
): DeliveryRepositories["leave"] {
  const resolved = resolveDeliveryOptions(options);
  return Object.freeze({
    requests: createLeaveRequestRepository(executor, resolved),
    movements: createLeaveMovementRepository(executor, resolved),
    history: createLeaveHistoryRepository(executor, resolved),
  });
}

// START_CONTRACT: createDeliveryRepositories
// INPUTS: Transaction-bound executor and repository options.
// OUTPUTS: Every bound delivery adapter plus a tenant-scoped ledger store.
// ERRORS: POSTGRESDELIVERY_* typed errors.
// END_CONTRACT: createDeliveryRepositories
export function createDeliveryRepositories(
  executor: PgExecutor,
  options: DeliveryRepositoryOptions,
): DeliveryRepositories {
  const resolved = resolveDeliveryOptions(options);
  return Object.freeze({
    projects: createProjectRfcTaskRepositories(executor, options),
    problems: createProblemRepositories(executor, options),
    releases: createReleaseRepositories(executor, options),
    workforceTime: createWorkforceTimeRepositories(executor, options),
    leave: createLeaveRepositories(executor, options),
    gaps: createGapRepositories(executor, options),
    ledger: createPostgresLedgerStore({
      tenantId: resolved.tenantId,
      clientId: resolved.clientId,
      logger: resolved.logger,
    }),
  });
}
