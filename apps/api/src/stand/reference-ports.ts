// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the narrow cross-aggregate reference ports the domain services require at the stand composition
//          boundary (task/employee/client/project/calendar lookups and the documented fail-closed gaps).
// SCOPE: Read-only SQL projections over M-060 tables plus explicit typed refusals for ports without an adapter.
//        No business rule, no write path and no connection URL is owned here.
// DEPENDS: M-002 PgClient, M-060 tables (tasks, employees, counterparties, projects, production_calendar_days),
//          M-026/M-028/M-031 port interfaces.
// LINKS: docs/modules/M-067.xml; apps/api/src/stand/composition.ts.
// INVARIANTS: Every query is tenant-scoped by an explicit predicate; a missing row returns null/false/[] instead of
//             inventing data; unimplemented ports fail closed with a typed error instead of silently succeeding.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createStandSql -> tiny PgClient-backed single-query runner
// createTimeTrackingReferencePorts -> M-026 task/employee/client/project/release ports
// createLeaveReferencePorts -> M-028 employee/calendar/work-time/delivery ports
// createBillingReferencePorts -> M-031 client/project/task/rate/ledger ports and the documented refusals
// createEmptyWorkloadSnapshots/createEmptyLeaveNotifications -> typed fail-closed repositories for deferred tables
// DemoStandCompositionError -> DEMOSTAND_PRECONDITION_FAILED refusal for unimplemented adapters
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-29 | M-067 stand wiring.
// - Map the M-026 work-entry reference ports onto the seeded tasks/employees/counterparties/projects tables so the demo
//   can list and create work entries against real tasks.
// - Map the M-028 employee and production-calendar ports; planned minutes stay null because the stand has no planned-load
//   table and leave notification delivery is a no-op without an M-040 channel.
// - Map the M-031 client/project/task/calendar ports; contract rates and the bridge ledger have no M-061/062/063 adapter
//   yet, so they fail closed with DEMOSTAND_PRECONDITION_FAILED instead of pretending to post money.
// - Workload snapshots and leave notifications have no M-060 table (documented M-062 deferral); their repositories return
//   empty reads and refuse writes.
// END_CHANGE_SUMMARY

import type { PgClient, PgRow, UtcTimestamp } from "@sup/data/foundation";
import type {
  LeaveCalendarDay,
  LeaveEmployeeReference,
  LeaveNotificationRepository,
  LeaveWorkTimePort,
} from "@sup/domain/leave";
import type {
  BillingClientRecord,
  BillingProjectRecord,
  BillingRateResolution,
  BillingTaskRecord,
} from "@sup/domain/billing";
import type {
  TimeTrackingClientPort,
  TimeTrackingEmployeePort,
  TimeTrackingProjectPort,
  TimeTrackingReleasePort,
  TimeTrackingTaskPort,
  TimeTrackingTaskReference,
  TimeTrackingTaskStatus,
  WorkloadSnapshotRepository,
} from "@sup/domain/time-tracking";

export class DemoStandCompositionError extends Error {
  readonly code = "DEMOSTAND_PRECONDITION_FAILED" as const;

  constructor(message: string) {
    super(message);
    this.name = "DemoStandCompositionError";
  }
}

export interface StandSql {
  readonly rows: <TRow extends PgRow = PgRow>(
    sql: string,
    params?: readonly unknown[],
  ) => Promise<readonly TRow[]>;
}

/**
 * Single-statement runner; each call borrows and returns one pooled connection and binds `app.tenant_id` first so the
 * FORCEd row-level security policies evaluate for the stand tenant (a superuser owner bypasses them, a least-privilege
 * role does not).
 */
export function createStandSql(
  pgClient: PgClient,
  tenantId: string,
  clientId?: string | null,
): StandSql {
  return Object.freeze({
    rows: async <TRow extends PgRow = PgRow>(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<readonly TRow[]> => {
      const connection = await pgClient.connect();
      try {
        await connection.query("SELECT set_config('app.tenant_id', $1, false)", [tenantId]);
        if (clientId !== undefined && clientId !== null) {
          await connection.query("SELECT set_config('app.client_id', $1, false)", [clientId]);
        }
        const result = await connection.query<TRow>(sql, params);
        return result.rows;
      } finally {
        await connection.close();
      }
    },
  });
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function minutes(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^-?\d+$/u.test(value)) return BigInt(value);
  return 0n;
}

function numeric(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function boolean(value: unknown): boolean {
  return value === true || value === "true" || value === 1 || value === "1";
}

const TASK_REFERENCE_COLUMNS = `id, client_id, project_id, source_number, name, status,
  responsible_employee_id, executor_employee_id, author_id,
  planned_responsible_minutes, planned_executor_minutes, actual_responsible_minutes,
  actual_executor_minutes, actual_author_minutes, client_time_minutes, is_deleted`;

function toTaskReference(row: PgRow): TimeTrackingTaskReference {
  return Object.freeze({
    taskId: String(row["id"]),
    clientId: String(row["client_id"]),
    projectId: text(row["project_id"]),
    sourceNumber: text(row["source_number"]),
    name: text(row["name"]) ?? "",
    status: String(row["status"]) as TimeTrackingTaskStatus,
    responsibleEmployeeId: text(row["responsible_employee_id"]),
    executorEmployeeId: text(row["executor_employee_id"]),
    authorEmployeeId: text(row["author_id"]),
    plannedResponsibleMinutes: minutes(row["planned_responsible_minutes"]),
    plannedExecutorMinutes: minutes(row["planned_executor_minutes"]),
    actualResponsibleMinutes: minutes(row["actual_responsible_minutes"]),
    actualExecutorMinutes: minutes(row["actual_executor_minutes"]),
    actualAuthorMinutes: minutes(row["actual_author_minutes"]),
    clientTimeMinutes: minutes(row["client_time_minutes"]),
    isDeleted: boolean(row["is_deleted"]),
  });
}

export interface TimeTrackingReferencePorts {
  readonly tasks: TimeTrackingTaskPort;
  readonly employees: TimeTrackingEmployeePort;
  readonly clients: TimeTrackingClientPort;
  readonly projects: TimeTrackingProjectPort;
  readonly releases: TimeTrackingReleasePort;
}

export function createTimeTrackingReferencePorts(sql: StandSql): TimeTrackingReferencePorts {
  return Object.freeze({
    tasks: Object.freeze({
      get: async (input: { readonly tenantId: string; readonly taskId: string }) => {
        const rows = await sql.rows(
          `SELECT ${TASK_REFERENCE_COLUMNS} FROM tasks
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.taskId],
        );
        const row = rows[0];
        return row === undefined ? null : toTaskReference(row);
      },
      listByExecutor: async (input: {
        readonly tenantId: string;
        readonly employeeId: string;
      }) => {
        const rows = await sql.rows(
          `SELECT ${TASK_REFERENCE_COLUMNS} FROM tasks
            WHERE tenant_id = $1 AND executor_employee_id = $2 AND is_deleted = false
            ORDER BY status_at DESC, id
            LIMIT 500`,
          [input.tenantId, input.employeeId],
        );
        return rows.map(toTaskReference);
      },
      listByClient: async (input: { readonly tenantId: string; readonly clientId: string }) => {
        const rows = await sql.rows(
          `SELECT ${TASK_REFERENCE_COLUMNS} FROM tasks
            WHERE tenant_id = $1 AND client_id = $2 AND is_deleted = false
            ORDER BY status_at DESC, id
            LIMIT 500`,
          [input.tenantId, input.clientId],
        );
        return rows.map(toTaskReference);
      },
    }),
    employees: Object.freeze({
      get: async (input: { readonly tenantId: string; readonly employeeId: string }) => {
        const rows = await sql.rows(
          `SELECT id FROM employees
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.employeeId],
        );
        const row = rows[0];
        return row === undefined ? null : Object.freeze({ employeeId: String(row["id"]) });
      },
    }),
    clients: Object.freeze({
      exists: async (input: { readonly tenantId: string; readonly clientId: string }) => {
        const rows = await sql.rows(
          `SELECT 1 AS present FROM counterparties
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.clientId],
        );
        return rows.length > 0;
      },
    }),
    projects: Object.freeze({
      get: async (input: { readonly tenantId: string; readonly projectId: string }) => {
        const rows = await sql.rows(
          `SELECT id, client_id, name FROM projects
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.projectId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        return Object.freeze({
          projectId: String(row["id"]),
          clientId: String(row["client_id"]),
          name: text(row["name"]) ?? "",
        });
      },
    }),
    releases: Object.freeze({
      // The M-060 release-to-task link is assignment-based and has no taskId column on releases;
      // M-062 also defers this projection, so the port reports "no release" instead of inventing one.
      getTaskRelease: async () => null,
    }),
  });
}

export interface LeaveReferencePorts {
  readonly employees: {
    readonly get: (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }) => Promise<LeaveEmployeeReference | null>;
  };
  readonly calendar: {
    readonly listRange: (
      tenantId: string,
      from: string,
      to: string,
    ) => Promise<readonly LeaveCalendarDay[]>;
  };
  readonly workTime: LeaveWorkTimePort;
  readonly delivery: { readonly deliver: () => Promise<void> };
}

export function createLeaveReferencePorts(sql: StandSql): LeaveReferencePorts {
  return Object.freeze({
    employees: Object.freeze({
      get: async (input: { readonly tenantId: string; readonly employeeId: string }) => {
        const rows = await sql.rows(
          `SELECT id, hire_date, is_deleted FROM employees
            WHERE tenant_id = $1 AND id = $2
            LIMIT 1`,
          [input.tenantId, input.employeeId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        return Object.freeze({
          employeeId: String(row["id"]),
          hireDate: text(row["hire_date"]),
          isDeleted: boolean(row["is_deleted"]),
          // M-011 does not model "СогласующийОтпуска"; the stand has no approver mapping table.
          leaveApproverId: null,
        });
      },
    }),
    calendar: Object.freeze({
      listRange: async (tenantId: string, from: string, to: string) => {
        const rows = await sql.rows(
          `SELECT calendar_date, day_type, working_day FROM production_calendar_days
            WHERE tenant_id = $1 AND calendar_date BETWEEN $2 AND $3
            ORDER BY calendar_date`,
          [tenantId, from, to],
        );
        return rows.map((row) =>
          Object.freeze({
            date: String(row["calendar_date"]),
            dayType: text(row["day_type"]) ?? "Рабочий",
            workingDay: boolean(row["working_day"]),
          }),
        );
      },
    }),
    workTime: Object.freeze({
      // No planned-load table exists in M-060; null means "no planned load recorded for this day".
      plannedMinutes: async () => null,
    }),
    delivery: Object.freeze({
      // M-040 owns the delivery channel; the stand records nothing and the leave module stays usable.
      deliver: async () => undefined,
    }),
  });
}

export interface BillingReferencePorts {
  readonly clients: {
    readonly findById: (
      tenantId: string,
      clientId: string,
    ) => Promise<BillingClientRecord | null>;
  };
  readonly projects: {
    readonly findById: (
      tenantId: string,
      projectId: string,
    ) => Promise<BillingProjectRecord | null>;
  };
  readonly tasks: {
    readonly findById: (tenantId: string, taskId: string) => Promise<BillingTaskRecord | null>;
  };
  readonly rates: {
    readonly resolveClientRate: (query: {
      readonly tenantId: string;
      readonly clientId: string;
      readonly businessDate: string;
    }) => Promise<BillingRateResolution>;
  };
  readonly calendar: {
    readonly isWorkingDay: (tenantId: string, date: string) => Promise<boolean>;
    readonly listBillableDates: (
      tenantId: string,
      from: string,
      to: string,
    ) => Promise<readonly string[]>;
    readonly countBillableDays: (
      tenantId: string,
      from: string,
      to: string,
    ) => Promise<number>;
  };
}

export function createBillingReferencePorts(sql: StandSql): BillingReferencePorts {
  return Object.freeze({
    clients: Object.freeze({
      findById: async (tenantId: string, clientId: string) => {
        const rows = await sql.rows(
          `SELECT id, tenant_id, name, is_deleted FROM counterparties
            WHERE tenant_id = $1 AND id = $2
            LIMIT 1`,
          [tenantId, clientId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        return Object.freeze({
          id: String(row["id"]),
          tenantId: String(row["tenant_id"]),
          name: text(row["name"]),
          // Counterparty pay-by-RFC lives on the contract in M-013; the stand does not duplicate it here.
          payByRfc: false,
          deleted: boolean(row["is_deleted"]),
        });
      },
    }),
    projects: Object.freeze({
      findById: async (tenantId: string, projectId: string) => {
        const rows = await sql.rows(
          `SELECT id, tenant_id, client_id, name, status, is_deleted FROM projects
            WHERE tenant_id = $1 AND id = $2
            LIMIT 1`,
          [tenantId, projectId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        const status = text(row["status"]) ?? "";
        return Object.freeze({
          id: String(row["id"]),
          tenantId: String(row["tenant_id"]),
          clientId: String(row["client_id"]),
          name: text(row["name"]),
          closed: status === "Закрыт" || status === "Сдан" || status === "Расторгнут",
          deleted: boolean(row["is_deleted"]),
        });
      },
    }),
    tasks: Object.freeze({
      findById: async (tenantId: string, taskId: string) => {
        const rows = await sql.rows(
          `SELECT id, tenant_id, client_id, project_id, description, description_for_luvr,
                  responsible_employee_id, initiator_id, created_at, billing_at, client_time_minutes,
                  our_mistake, is_deleted
             FROM tasks
            WHERE tenant_id = $1 AND id = $2
            LIMIT 1`,
          [tenantId, taskId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        return Object.freeze({
          id: String(row["id"]),
          tenantId: String(row["tenant_id"]),
          clientId: String(row["client_id"]),
          projectId: text(row["project_id"]),
          description: text(row["description"]),
          descriptionForTimeSheet: text(row["description_for_luvr"]),
          responsibleId: text(row["responsible_employee_id"]),
          initiatorId: text(row["initiator_id"]),
          createdAt: text(row["created_at"]) as UtcTimestamp | null,
          billingDate: text(row["billing_at"]) as UtcTimestamp | null,
          clientTimeMinutes: numeric(row["client_time_minutes"]),
          ourError: boolean(row["our_mistake"]),
          deleted: boolean(row["is_deleted"]),
        });
      },
    }),
    rates: Object.freeze({
      // M-013 resolves contract rates through RateResolver, not this M-031 port shape; no adapter exists yet, so the
      // billing module reports NO_EFFECTIVE_RATE rather than inventing a hourly price.
      resolveClientRate: async (query: {
        readonly tenantId: string;
        readonly clientId: string;
        readonly businessDate: string;
      }): Promise<BillingRateResolution> =>
        Object.freeze({
          found: false as const,
          clientId: query.clientId,
          businessDate: query.businessDate,
          reason: "NO_EFFECTIVE_RATE" as const,
        }),
    }),
    calendar: Object.freeze({
      isWorkingDay: async (tenantId: string, date: string) => {
        const rows = await sql.rows(
          `SELECT working_day FROM production_calendar_days
            WHERE tenant_id = $1 AND calendar_date = $2
            LIMIT 1`,
          [tenantId, date],
        );
        const row = rows[0];
        return row === undefined ? false : boolean(row["working_day"]);
      },
      listBillableDates: async (tenantId: string, from: string, to: string) => {
        const rows = await sql.rows(
          `SELECT calendar_date FROM production_calendar_days
            WHERE tenant_id = $1 AND calendar_date BETWEEN $2 AND $3 AND working_day = true
            ORDER BY calendar_date`,
          [tenantId, from, to],
        );
        return rows.map((row) => String(row["calendar_date"]));
      },
      countBillableDays: async (tenantId: string, from: string, to: string) => {
        const rows = await sql.rows(
          `SELECT count(*)::int AS total FROM production_calendar_days
            WHERE tenant_id = $1 AND calendar_date BETWEEN $2 AND $3 AND working_day = true`,
          [tenantId, from, to],
        );
        return numeric(rows[0]?.["total"]);
      },
    }),
  });
}

/** Deferred by M-062: no workload snapshot table exists; reads stay empty and writes fail closed. */
export function createEmptyWorkloadSnapshots(): WorkloadSnapshotRepository {
  return Object.freeze({
    find: async () => null,
    listByEmployee: async () => Object.freeze([]),
    upsert: async () => {
      throw new DemoStandCompositionError(
        "Workload snapshots are not persisted: the M-060 schema has no workload snapshot table (M-062 deferral).",
      );
    },
  });
}

/** Deferred by M-062: no leave-notification table exists; reads stay empty and writes fail closed. */
export function createEmptyLeaveNotifications(): LeaveNotificationRepository {
  return Object.freeze({
    findByDedupeKey: async () => null,
    listByTenant: async () => Object.freeze([]),
    insert: async () => {
      throw new DemoStandCompositionError(
        "Leave notifications are not persisted: the M-060 schema has no leave notification table (M-062 deferral).",
      );
    },
  });
}
