// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the narrow cross-aggregate reference ports the domain services require at the stand composition
//          boundary (task/project/RFC/problem/release, employee/client/project/calendar lookups and the documented
//          fail-closed gaps).
// SCOPE: Read-only SQL projections over M-060 tables plus explicit typed refusals for ports without an adapter.
//        No business rule, no write path and no connection URL is owned here.
// DEPENDS: M-002 PgClient/Decimal, M-060 tables (tasks, employees, counterparties, projects, client_systems,
//          system_team_members, project_systems, project_executors, rfcs, releases, databases,
//          production_calendar_days), M-020/M-021/M-022/M-024/M-025/M-026/M-028/M-031 port interfaces.
// LINKS: docs/modules/M-067.xml; apps/api/src/stand/composition.ts.
// INVARIANTS: Every query is tenant-scoped by an explicit predicate; a missing row returns null/false/[] instead of
//             inventing data; unimplemented ports fail closed with a typed error instead of silently succeeding;
//             unmodelled columns return a documented typed default instead of throwing.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createStandSql -> tiny PgClient-backed single-query runner
// createTaskReferencePorts -> M-022 RFC/project/client/employee/client-employee/system/reference ports
// createProjectReferencePorts -> M-020 counterparty/employee/client-employee/contract/organization/system ports
// createRfcReferencePorts -> M-021 project/counterparty/employee/reference/child-task ports
// createProblemReferencePorts -> M-024 task/RFC/project/reference/employee ports
// createReleaseReferencePorts -> M-025 system/task/RFC/project/reference ports
// createTimeTrackingReferencePorts -> M-026 task/employee/client/project/release ports
// createLeaveReferencePorts -> M-028 employee/calendar/work-time/delivery ports
// createBillingReferencePorts -> M-031 client/project/task/rate/ledger ports and the documented refusals
// createEmptyWorkloadSnapshots/createEmptyLeaveNotifications -> typed fail-closed repositories for deferred tables
// DemoStandCompositionError -> DEMOSTAND_PRECONDITION_FAILED refusal for unimplemented adapters
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-29 | M-067 stand reference-port completion.
// - Add SQL-backed M-022 ports for systems (manager/executor roles), RFCs, projects, clients, employees,
//   client employees and the database/user reference kinds; call/work-type have no M-060 table and stay accepted with
//   a documented default instead of blocking seeded writes.
// - Add M-020/M-021/M-024/M-025 reference ports so task, project, RFC, problem and release composition stop falling back
//   to NO_* and ACCEPT_ALL_* defaults that made seeded transitions fail with an unknown systemId.
// - Map only seeded columns: client_systems has no manager/programmer/analyst/curator/initiator columns, so manager and
//   executor come from system_team_members and the remaining team slots return null; counterparties has no
//   payment-by-RFC flag and employees has no organization link, so those return false/null with the gap documented.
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

import {
  parseDecimal,
  type Decimal,
  type PgClient,
  type PgRow,
  type UtcTimestamp,
} from "@sup/data/foundation";
import type {
  LeaveCalendarDay,
  LeaveEmployeeReference,
  LeaveNotificationRepository,
  LeaveWorkTimePort,
} from "@sup/domain/leave";
import type {
  ProblemEmployeePort,
  ProblemEmployeeReference,
  ProblemProjectPort,
  ProblemProjectReference,
  ProblemReferenceKind,
  ProblemReferencePort,
  ProblemRfcPort,
  ProblemRfcReference,
  ProblemTaskPort,
  ProblemTaskReference,
} from "@sup/domain/problems";
import type {
  ClientEmployeeReferencePort,
  ContractReferencePort,
  CounterpartyReferencePort,
  EmployeeReferencePort,
  OrganizationReferencePort,
  SystemReferencePort,
  SystemTeamReference,
} from "@sup/domain/projects";
import type {
  ReleaseProjectPort,
  ReleaseProjectReference,
  ReleaseReferenceKind,
  ReleaseReferencePort,
  ReleaseRfcPort,
  ReleaseRfcReference,
  ReleaseSystemPort,
  ReleaseSystemReference,
  ReleaseTaskPort,
  ReleaseTaskReference,
} from "@sup/domain/releases";
import type {
  RfcChildTask,
  RfcCounterpartyPort,
  RfcCounterpartyReference,
  RfcEmployeePort,
  RfcProjectPort,
  RfcProjectReference,
  RfcReferenceKind,
  RfcReferencePort,
  RfcTaskPort,
} from "@sup/domain/rfc";
import type {
  TaskClientEmployeePort,
  TaskClientPort,
  TaskEmployeePort,
  TaskEmployeeReference,
  TaskProjectPort,
  TaskProjectReference,
  TaskReferenceKind,
  TaskReferencePort,
  TaskRfcPort,
  TaskRfcReference,
  TaskSystemPort,
  TaskSystemTeamReference,
} from "@sup/domain/tasks";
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

/** Numeric columns arrive as PostgreSQL strings; a missing/odd value becomes an exact 0.00, never a throw. */
function decimalOrZero(value: unknown): Decimal {
  if (typeof value === "string" && value.trim().length > 0) {
    try {
      return parseDecimal(value);
    } catch {
      return parseDecimal("0.00");
    }
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return parseDecimal(String(value));
  }
  return parseDecimal("0.00");
}

function stringArray(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? Object.freeze(value.map((item) => String(item)))
    : Object.freeze([]);
}

const SYSTEM_TEAM_SELECT = `SELECT s.id AS system_id, m.role AS role, m.employee_id AS employee_id
  FROM client_systems s
  LEFT JOIN system_team_members m
    ON m.tenant_id = s.tenant_id AND m.system_id = s.id`;

/**
 * M-060 stores the system team as (system_id, employee_id, role) rows, not as five columns on
 * Catalog.Системы. The seeded roles are only `manager` and `executor`: manager maps to
 * managerEmployeeId, executor maps to programmerEmployeeId (the delivery engineer slot), and
 * analyst/curator/initiator have no seeded column or role, so they return null instead of being invented.
 */
function systemTeamsOf(rows: readonly PgRow[]): readonly TaskSystemTeamReference[] {
  const order: string[] = [];
  const managers = new Map<string, string | null>();
  const programmers = new Map<string, string | null>();
  for (const row of rows) {
    const systemId = text(row["system_id"]);
    if (systemId === null) continue;
    if (!managers.has(systemId)) {
      order.push(systemId);
      managers.set(systemId, null);
      programmers.set(systemId, null);
    }
    const employeeId = text(row["employee_id"]);
    if (employeeId === null) continue;
    if (row["role"] === "manager") managers.set(systemId, employeeId);
    else if (row["role"] === "executor") programmers.set(systemId, employeeId);
  }
  return Object.freeze(
    [...order].sort().map((systemId) =>
      Object.freeze({
        systemId,
        managerEmployeeId: managers.get(systemId) ?? null,
        programmerEmployeeId: programmers.get(systemId) ?? null,
        analystEmployeeId: null,
        curatorEmployeeId: null,
        initiatorEmployeeId: null,
      } satisfies TaskSystemTeamReference),
    ),
  );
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

// ---------------------------------------------------------------------------
// Delivery reference ports (M-020/M-021/M-022/M-024/M-025)
// ---------------------------------------------------------------------------

export interface TaskReferencePorts {
  readonly rfcs: TaskRfcPort;
  readonly projects: TaskProjectPort;
  readonly clients: TaskClientPort;
  readonly employees: TaskEmployeePort;
  readonly clientEmployees: TaskClientEmployeePort;
  readonly systems: TaskSystemPort;
  readonly references: TaskReferencePort;
}

export function createTaskReferencePorts(sql: StandSql): TaskReferencePorts {
  return Object.freeze({
    rfcs: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly rfcId: string;
      }): Promise<TaskRfcReference | null> => {
        const rows = await sql.rows(
          `SELECT id, client_id, project_id, system_id, status
             FROM rfcs
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.rfcId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        const clientId = text(row["client_id"]);
        const systemId = text(row["system_id"]);
        const status = text(row["status"]);
        // RFC columns are NOT NULL in M-060; a malformed row is reported as "no reference", not invented.
        if (clientId === null || systemId === null || status === null) return null;
        return Object.freeze({
          rfcId: String(row["id"]),
          clientId,
          projectId: text(row["project_id"]),
          systemId,
          status,
        } satisfies TaskRfcReference);
      },
    }),
    projects: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly projectId: string;
      }): Promise<TaskProjectReference | null> => {
        const rows = await sql.rows(
          `SELECT id, client_id, responsible_employee_id, status, financial_approved
             FROM projects
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.projectId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        const clientId = text(row["client_id"]);
        const status = text(row["status"]);
        if (clientId === null || status === null) return null;
        return Object.freeze({
          projectId: String(row["id"]),
          clientId,
          responsibleEmployeeId: text(row["responsible_employee_id"]),
          status,
          financialApproved: boolean(row["financial_approved"]),
        } satisfies TaskProjectReference);
      },
    }),
    clients: Object.freeze({
      exists: async (input: {
        readonly tenantId: string;
        readonly clientId: string;
      }): Promise<boolean> => {
        const rows = await sql.rows(
          `SELECT 1 AS present
             FROM counterparties
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.clientId],
        );
        return rows.length > 0;
      },
    }),
    employees: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly employeeId: string;
      }): Promise<TaskEmployeeReference | null> => {
        const rows = await sql.rows(
          `SELECT id, is_trainee
             FROM employees
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.employeeId],
        );
        const row = rows[0];
        return row === undefined
          ? null
          : Object.freeze({
              employeeId: String(row["id"]),
              isTrainee: boolean(row["is_trainee"]),
            } satisfies TaskEmployeeReference);
      },
    }),
    clientEmployees: Object.freeze({
      exists: async (input: {
        readonly tenantId: string;
        readonly clientEmployeeId: string;
      }): Promise<boolean> => {
        const rows = await sql.rows(
          `SELECT 1 AS present
             FROM client_employees
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.clientEmployeeId],
        );
        return rows.length > 0;
      },
    }),
    systems: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly systemId: string;
      }): Promise<TaskSystemTeamReference | null> => {
        const rows = await sql.rows(
          `${SYSTEM_TEAM_SELECT}
            WHERE s.tenant_id = $1 AND s.id = $2 AND s.is_deleted = false
            ORDER BY m.role`,
          [input.tenantId, input.systemId],
        );
        const team = systemTeamsOf(rows)[0];
        return team ?? null;
      },
    }),
    references: Object.freeze({
      exists: async (input: {
        readonly tenantId: string;
        readonly kind: TaskReferenceKind;
        readonly id: string;
      }): Promise<boolean> => {
        if (input.kind === "call" || input.kind === "workType") {
          // M-060 has task_call_links.call_id (text) and task_work_lines.work_type_ref (text) but no call/work-type
          // dictionary to validate against. Returning true keeps seeded task writes editable instead of rejecting ids
          // the schema cannot check; this is the documented typed default for the two unmodelled kinds.
          return true;
        }
        const table = input.kind === "database" ? "databases" : "identity_users";
        const activity = input.kind === "database" ? " AND is_deleted = false" : "";
        const rows = await sql.rows(
          `SELECT 1 AS present
             FROM ${table}
            WHERE tenant_id = $1 AND id = $2${activity}
            LIMIT 1`,
          [input.tenantId, input.id],
        );
        return rows.length > 0;
      },
    }),
  });
}

export interface ProjectReferencePorts {
  readonly counterparties: CounterpartyReferencePort;
  readonly employees: EmployeeReferencePort;
  readonly clientEmployees: ClientEmployeeReferencePort;
  readonly contracts: ContractReferencePort;
  readonly organizations: OrganizationReferencePort;
  readonly systems: SystemReferencePort;
}

export function createProjectReferencePorts(sql: StandSql): ProjectReferencePorts {
  const existsIn = (table: string) =>
    async (input: { readonly tenantId: string; readonly id: string }): Promise<boolean> => {
      const rows = await sql.rows(
        `SELECT 1 AS present
           FROM ${table}
          WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
          LIMIT 1`,
        [input.tenantId, input.id],
      );
      return rows.length > 0;
    };
  const counterpartyExists = existsIn("counterparties");
  const employeeExists = existsIn("employees");
  const clientEmployeeExists = existsIn("client_employees");
  const contractExists = existsIn("contracts");
  const organizationExists = existsIn("organizations");

  return Object.freeze({
    counterparties: Object.freeze({
      exists: async (input: { readonly tenantId: string; readonly counterpartyId: string }) =>
        counterpartyExists({ tenantId: input.tenantId, id: input.counterpartyId }),
    }),
    employees: Object.freeze({
      exists: async (input: { readonly tenantId: string; readonly employeeId: string }) =>
        employeeExists({ tenantId: input.tenantId, id: input.employeeId }),
    }),
    clientEmployees: Object.freeze({
      exists: async (input: {
        readonly tenantId: string;
        readonly clientEmployeeId: string;
      }) => clientEmployeeExists({ tenantId: input.tenantId, id: input.clientEmployeeId }),
    }),
    contracts: Object.freeze({
      exists: async (input: { readonly tenantId: string; readonly contractId: string }) =>
        contractExists({ tenantId: input.tenantId, id: input.contractId }),
    }),
    organizations: Object.freeze({
      exists: async (input: { readonly tenantId: string; readonly organizationId: string }) =>
        organizationExists({ tenantId: input.tenantId, id: input.organizationId }),
    }),
    systems: Object.freeze({
      exists: async (input: {
        readonly tenantId: string;
        readonly systemId: string;
      }): Promise<boolean> => {
        const rows = await sql.rows(
          `SELECT 1 AS present
             FROM client_systems
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.systemId],
        );
        return rows.length > 0;
      },
      describe: async (input: {
        readonly tenantId: string;
        readonly systemIds: readonly string[];
      }): Promise<readonly SystemTeamReference[]> => {
        if (input.systemIds.length === 0) return Object.freeze([]);
        const rows = await sql.rows(
          `${SYSTEM_TEAM_SELECT}
            WHERE s.tenant_id = $1 AND s.id = ANY($2::uuid[]) AND s.is_deleted = false
            ORDER BY s.id, m.role`,
          [input.tenantId, input.systemIds],
        );
        return systemTeamsOf(rows);
      },
    }),
  });
}

export interface RfcReferencePorts {
  readonly projects: RfcProjectPort;
  readonly counterparties: RfcCounterpartyPort;
  readonly employees: RfcEmployeePort;
  readonly references: RfcReferencePort;
  readonly tasks: RfcTaskPort;
}

export function createRfcReferencePorts(sql: StandSql): RfcReferencePorts {
  return Object.freeze({
    projects: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly projectId: string;
      }): Promise<RfcProjectReference | null> => {
        const rows = await sql.rows(
          `SELECT p.id, p.client_id, p.contract_id, p.is_internal, p.financial_approved, p.agreed_hours,
                  COALESCE(
                    (SELECT array_agg(pe.employee_id::text ORDER BY pe.employee_id)
                       FROM project_executors pe
                      WHERE pe.tenant_id = p.tenant_id AND pe.project_id = p.id),
                    ARRAY[]::text[]
                  ) AS executor_ids
             FROM projects p
            WHERE p.tenant_id = $1 AND p.id = $2 AND p.is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.projectId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        const clientId = text(row["client_id"]);
        if (clientId === null) return null;
        return Object.freeze({
          projectId: String(row["id"]),
          clientId,
          contractId: text(row["contract_id"]),
          isInternal: boolean(row["is_internal"]),
          financialApproved: boolean(row["financial_approved"]),
          agreedHours: decimalOrZero(row["agreed_hours"]),
          executorEmployeeIds: stringArray(row["executor_ids"]),
        } satisfies RfcProjectReference);
      },
    }),
    counterparties: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly counterpartyId: string;
      }): Promise<RfcCounterpartyReference | null> => {
        const rows = await sql.rows(
          `SELECT id
             FROM counterparties
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.counterpartyId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        return Object.freeze({
          counterpartyId: String(row["id"]),
          // M-060 counterparties has no payment-by-RFC column (the flag is on rfcs.payment_by_rfc); false is the
          // documented typed default, so RFC creation is not blocked by a flag the schema cannot supply.
          paymentByRfc: false,
        } satisfies RfcCounterpartyReference);
      },
    }),
    employees: Object.freeze({
      exists: async (input: {
        readonly tenantId: string;
        readonly employeeId: string;
      }): Promise<boolean> => {
        const rows = await sql.rows(
          `SELECT 1 AS present
             FROM employees
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.employeeId],
        );
        return rows.length > 0;
      },
    }),
    references: Object.freeze({
      exists: async (input: {
        readonly tenantId: string;
        readonly kind: RfcReferenceKind;
        readonly id: string;
      }): Promise<boolean> => {
        const table =
          input.kind === "system"
            ? "client_systems"
            : input.kind === "contract"
              ? "contracts"
              : input.kind === "organization"
                ? "organizations"
                : "identity_users";
        const activity = input.kind === "user" ? "" : " AND is_deleted = false";
        const rows = await sql.rows(
          `SELECT 1 AS present
             FROM ${table}
            WHERE tenant_id = $1 AND id = $2${activity}
            LIMIT 1`,
          [input.tenantId, input.id],
        );
        return rows.length > 0;
      },
    }),
    tasks: Object.freeze({
      listByRfc: async (input: {
        readonly tenantId: string;
        readonly rfcId: string;
      }): Promise<readonly RfcChildTask[]> => {
        const rows = await sql.rows(
          `SELECT id, rfc_id, status, is_deleted, client_time_minutes,
                  actual_responsible_minutes, actual_executor_minutes
             FROM tasks
            WHERE tenant_id = $1 AND rfc_id = $2
            ORDER BY id`,
          [input.tenantId, input.rfcId],
        );
        const tasks: RfcChildTask[] = [];
        for (const row of rows) {
          const rfcId = text(row["rfc_id"]);
          const status = text(row["status"]);
          if (rfcId === null || status === null) continue;
          tasks.push(
            Object.freeze({
              taskId: String(row["id"]),
              rfcId,
              status,
              isDeleted: boolean(row["is_deleted"]),
              // All seeded task links use tasks.rfc_id (the Основание link); M-060 has no separate
              // subproject-link flag, so every row is reported as "basis" rather than guessing.
              linkedBy: "basis" as const,
              clientMinutes: minutes(row["client_time_minutes"]),
              responsibleActualMinutes: minutes(row["actual_responsible_minutes"]),
              executorActualMinutes: minutes(row["actual_executor_minutes"]),
              // M-060 tasks has no curator-minutes column; 0n is the documented typed default.
              curatorActualMinutes: 0n,
            } satisfies RfcChildTask),
          );
        }
        return Object.freeze(tasks);
      },
    }),
  });
}

export interface ProblemReferencePorts {
  readonly tasks: ProblemTaskPort;
  readonly rfcs: ProblemRfcPort;
  readonly projects: ProblemProjectPort;
  readonly references: ProblemReferencePort;
  readonly employees: ProblemEmployeePort;
}

export function createProblemReferencePorts(sql: StandSql): ProblemReferencePorts {
  return Object.freeze({
    tasks: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly taskId: string;
      }): Promise<ProblemTaskReference | null> => {
        const rows = await sql.rows(
          `SELECT id, client_id, system_id, project_id
             FROM tasks
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.taskId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        const clientId = text(row["client_id"]);
        if (clientId === null) return null;
        return Object.freeze({
          taskId: String(row["id"]),
          clientId,
          systemId: text(row["system_id"]),
          projectId: text(row["project_id"]),
        } satisfies ProblemTaskReference);
      },
    }),
    rfcs: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly rfcId: string;
      }): Promise<ProblemRfcReference | null> => {
        const rows = await sql.rows(
          `SELECT id, client_id, system_id, project_id
             FROM rfcs
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.rfcId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        const clientId = text(row["client_id"]);
        if (clientId === null) return null;
        return Object.freeze({
          rfcId: String(row["id"]),
          clientId,
          systemId: text(row["system_id"]),
          projectId: text(row["project_id"]),
        } satisfies ProblemRfcReference);
      },
    }),
    projects: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly projectId: string;
      }): Promise<ProblemProjectReference | null> => {
        const rows = await sql.rows(
          `SELECT p.id, p.client_id,
                  (SELECT ps.system_id
                     FROM project_systems ps
                    WHERE ps.tenant_id = p.tenant_id AND ps.project_id = p.id
                    ORDER BY ps.system_id
                    LIMIT 1) AS system_id
             FROM projects p
            WHERE p.tenant_id = $1 AND p.id = $2 AND p.is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.projectId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        const clientId = text(row["client_id"]);
        if (clientId === null) return null;
        return Object.freeze({
          projectId: String(row["id"]),
          clientId,
          // A project may link several systems; M-024 needs one, so the lowest system id wins deterministically.
          systemId: text(row["system_id"]),
        } satisfies ProblemProjectReference);
      },
    }),
    references: Object.freeze({
      exists: async (input: {
        readonly tenantId: string;
        readonly kind: ProblemReferenceKind;
        readonly id: string;
      }): Promise<boolean> => {
        const table = input.kind === "counterparty" ? "counterparties" : "client_systems";
        const rows = await sql.rows(
          `SELECT 1 AS present
             FROM ${table}
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.id],
        );
        return rows.length > 0;
      },
    }),
    employees: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly employeeId: string;
      }): Promise<ProblemEmployeeReference | null> => {
        const rows = await sql.rows(
          `SELECT id, employment_status
             FROM employees
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.employeeId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        return Object.freeze({
          employeeId: String(row["id"]),
          // M-060 employees has no organization link (organizations hang off counterparties); null is the documented
          // typed default, and the captured owner organization is simply absent from the stand projection.
          organizationId: null,
          isActive: text(row["employment_status"]) === "active",
        } satisfies ProblemEmployeeReference);
      },
    }),
  });
}

export interface ReleaseReferencePorts {
  readonly systems: ReleaseSystemPort;
  readonly tasks: ReleaseTaskPort;
  readonly rfcs: ReleaseRfcPort;
  readonly projects: ReleaseProjectPort;
  readonly references: ReleaseReferencePort;
}

export function createReleaseReferencePorts(sql: StandSql): ReleaseReferencePorts {
  return Object.freeze({
    systems: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly systemId: string;
      }): Promise<ReleaseSystemReference | null> => {
        const rows = await sql.rows(
          `SELECT id, client_id, release_policy
             FROM client_systems
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.systemId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        const clientId = text(row["client_id"]);
        if (clientId === null) return null;
        return Object.freeze({
          systemId: String(row["id"]),
          clientId,
          releasePolicy: boolean(row["release_policy"]),
        } satisfies ReleaseSystemReference);
      },
    }),
    tasks: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly taskId: string;
      }): Promise<ReleaseTaskReference | null> => {
        const rows = await sql.rows(
          `SELECT id, client_id, system_id, project_id, type, status
             FROM tasks
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.taskId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        const clientId = text(row["client_id"]);
        const status = text(row["status"]);
        if (clientId === null || status === null) return null;
        return Object.freeze({
          taskId: String(row["id"]),
          clientId,
          systemId: text(row["system_id"]),
          projectId: text(row["project_id"]),
          // tasks.type is nullable in M-060; the release policy treats "" as "no mirrored type rule".
          type: text(row["type"]) ?? "",
          status,
        } satisfies ReleaseTaskReference);
      },
    }),
    rfcs: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly rfcId: string;
      }): Promise<ReleaseRfcReference | null> => {
        const rows = await sql.rows(
          `SELECT id, client_id, system_id, project_id
             FROM rfcs
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.rfcId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        const clientId = text(row["client_id"]);
        if (clientId === null) return null;
        return Object.freeze({
          rfcId: String(row["id"]),
          clientId,
          systemId: text(row["system_id"]),
          projectId: text(row["project_id"]),
        } satisfies ReleaseRfcReference);
      },
    }),
    projects: Object.freeze({
      get: async (input: {
        readonly tenantId: string;
        readonly projectId: string;
      }): Promise<ReleaseProjectReference | null> => {
        const rows = await sql.rows(
          `SELECT p.id, p.client_id,
                  (SELECT ps.system_id
                     FROM project_systems ps
                    WHERE ps.tenant_id = p.tenant_id AND ps.project_id = p.id
                    ORDER BY ps.system_id
                    LIMIT 1) AS system_id
             FROM projects p
            WHERE p.tenant_id = $1 AND p.id = $2 AND p.is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.projectId],
        );
        const row = rows[0];
        if (row === undefined) return null;
        const clientId = text(row["client_id"]);
        const systemId = text(row["system_id"]);
        // ReleaseProjectReference.systemId is required; a project without a project_systems row cannot satisfy the
        // release contract, so it is reported as "no reference" instead of inventing an empty uuid.
        if (clientId === null || systemId === null) return null;
        return Object.freeze({
          projectId: String(row["id"]),
          clientId,
          systemId,
        } satisfies ReleaseProjectReference);
      },
    }),
    references: Object.freeze({
      exists: async (input: {
        readonly tenantId: string;
        readonly kind: ReleaseReferenceKind;
        readonly id: string;
      }): Promise<boolean> => {
        const table =
          input.kind === "client"
            ? "counterparties"
            : input.kind === "employee"
              ? "employees"
              : "databases";
        const rows = await sql.rows(
          `SELECT 1 AS present
             FROM ${table}
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
            LIMIT 1`,
          [input.tenantId, input.id],
        );
        return rows.length > 0;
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
