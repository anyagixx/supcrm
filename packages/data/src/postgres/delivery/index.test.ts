// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Prove the M-062 delivery adapters' statement shape, tenant scoping, versioning, history and ledger arithmetic, plus live PostgreSQL contract behaviour.
// SCOPE: Pure fake-executor unit tests always run; port contract tests run only when DATABASE_URL is present and otherwise skip with an explicit reason. Live runs use a private sup_test_<random> database from the shared harness.
// DEPENDS: M-062 adapters; the shared isolated-database harness (M-060 migrations via M-002); PostgreSQL 16 in CI.
// LINKS: docs/modules/M-062.xml; docs/verification/V-M-062.xml
// END_MODULE_CONTRACT

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PgClient, PgConnection, PgExecutor, PgQueryResult, PgRow, PgTransaction } from "../../foundation/index";
import { createDatabaseFoundation, parseDecimal } from "../../foundation/index";
import { Client } from "pg";
import {
  createLiveTestDatabase,
  isLiveDatabaseConfigured,
  type LiveTestDatabase,
} from "../testing/index";
import {
  DELIVERY_PORT_COVERAGE,
  DELIVERY_TASK_LOG_MARKERS,
  INSERT_PROJECT_SQL,
  LEDGER_STORE_SQL_CONTRACT,
  POSTGRES_LEDGER_LOG_MARKERS,
  PostgresDeliveryError,
  SCOPE_SQL,
  TASK_NUMBER_SQL_CONTRACT,
  UPDATE_PROJECT_SQL,
  createDeliveryRepositories,
  createLeaveRepositories,
  createPostgresLedgerStore,
  createProblemRepositories,
  createProjectRfcTaskRepositories,
  createReleaseRepositories,
  createWorkforceTimeRepositories,
  encodeScheduleTime,
  type DeliveryRepositories,
  type DeliveryRepositoryOptions,
} from "./index";
import type {
  Project,
  ProjectHistoryEntry,
  ProjectHistorySnapshot,
} from "../../../../domain/src/projects/index";
import { PROJECT_STATUS_NAMES } from "../../../../domain/src/projects/index";
import type { Rfc, RfcHistoryEntry } from "../../../../domain/src/rfc/index";
import { RFC_STATUS_NAMES } from "../../../../domain/src/rfc/index";
import type { Task, TaskDomainEvent, TaskHistoryEntry } from "../../../../domain/src/tasks/index";
import { TASK_STATUS_NAMES } from "../../../../domain/src/tasks/index";
import type { Problem, ProblemHistoryEntry } from "../../../../domain/src/problems/index";
import { PROBLEM_STATUS_NAMES } from "../../../../domain/src/problems/index";
import type {
  Release,
  ReleaseAssignment,
  ReleaseAssignmentHistoryEntry,
  ReleaseHistoryEntry,
} from "../../../../domain/src/releases/index";
import { RELEASE_STATUSES } from "../../../../domain/src/releases/index";
import type {
  DailyWorkReport,
  WorkEntry,
  WorkEntryHistoryEntry,
} from "../../../../domain/src/time-tracking/index";
import type {
  DailyAttendanceRecord,
  DailyWorkTimeRecord,
  ProductionCalendarDayRecord,
  WorkSchedule,
} from "../../../../domain/src/attendance/index";
import {
  PRESENCE_EVENT_TYPES,
  PRODUCTION_DAY_TYPES,
  SCHEDULE_PRESENCE_TYPES,
} from "../../../../domain/src/attendance/index";
import type {
  LeaveHistoryEntry,
  LeaveMovement,
  LeaveRequest,
} from "../../../../domain/src/leave/index";
import { LEAVE_KINDS, LEAVE_REQUEST_STATUSES } from "../../../../domain/src/leave/index";
import type {
  LedgerAggregate,
  LedgerMovement,
  LedgerTransaction,
} from "../../ledger/index";
import { createLedgerTransaction } from "../../ledger/index";

// ---------------------------------------------------------------------------
// Deterministic fixtures
// ---------------------------------------------------------------------------

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "99999999-9999-4999-8999-999999999999";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const CLIENT_TWO = "33333333-3333-4333-8333-333333333333";
const EMPLOYEE = "44444444-4444-4444-8444-444444444444";
const EMPLOYEE_TWO = "55555555-5555-4555-8555-555555555555";
const SYSTEM = "66666666-6666-4666-8666-666666666666";
const ACTOR = "77777777-7777-4777-8777-777777777777";
const NOW = "2026-01-15T09:00:00.000Z";
const TODAY = "2026-01-15";
const RECORDER = "88888888-8888-4888-8888-888888888888";

// Canonical enum values keep CHECK constraints valid in live runs.
const PROJECT_STATUS = PROJECT_STATUS_NAMES[0] as Project["status"];
const RFC_STATUS = RFC_STATUS_NAMES[0] as Rfc["status"];
const TASK_STATUS = TASK_STATUS_NAMES[0] as Task["status"];
const PROBLEM_STATUS = PROBLEM_STATUS_NAMES[0] as Problem["status"];
const RELEASE_STATUS = RELEASE_STATUSES[0]?.name as Release["status"];
const LEAVE_KIND = LEAVE_KINDS[0];
const LEAVE_STATUS = LEAVE_REQUEST_STATUSES[0] as LeaveRequest["status"];
const PRODUCTION_DAY = PRODUCTION_DAY_TYPES[0] as ProductionCalendarDayRecord["dayType"];
const SCHEDULE_PRESENCE = SCHEDULE_PRESENCE_TYPES[0] as NonNullable<WorkSchedule["days"][number]["presenceType"]>;
const PRESENCE_EVENT = PRESENCE_EVENT_TYPES[1] as DailyAttendanceRecord["events"][number]["presenceType"];

function projectFixture(overrides: Partial<Project> = {}): Project {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    tenantId: TENANT,
    version: 1n,
    clientId: CLIENT,
    name: "Project fixture",
    description: "description",
    status: PROJECT_STATUS,
    statusDate: TODAY,
    posted: false,
    budget: { agreedHours: parseDecimalForTest("12.00"), prepaidHours: parseDecimalForTest("0.00"), controlEnabled: true },
    financialApproval: { approved: false, approvedAt: null, finControllerEmployeeId: null },
    contractId: null,
    organizationId: null,
    contactPersonId: null,
    authorEmployeeId: EMPLOYEE,
    responsibleEmployeeId: EMPLOYEE,
    initiatorClientEmployeeId: null,
    executorEmployeeIds: [EMPLOYEE_TWO],
    systemIds: [SYSTEM],
    isInternal: false,
    requiredDate: "2026-02-01",
    initialRequiredDate: null,
    signingDate: null,
    nextContactDate: null,
    sourceDocumentId: null,
    sourceCode: "P-1",
    sourceUuid: null,
    comment: "fixture comment",
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: NOW as Project["createdAt"],
    updatedAt: NOW as Project["updatedAt"],
    ...overrides,
  };
}

function rfcFixture(overrides: Partial<Rfc> = {}): Rfc {
  return {
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
    tenantId: TENANT,
    version: 1n,
    clientId: CLIENT,
    projectId: null,
    basisDocumentId: null,
    systemId: SYSTEM,
    typeRfc: null,
    name: "RFC fixture",
    description: "rfc description",
    requiredDate: null,
    plannedDate: null,
    initialRequiredDate: null,
    responsibleEmployeeId: EMPLOYEE,
    authorId: EMPLOYEE,
    initiatorId: null,
    executorEmployeeIds: [EMPLOYEE_TWO],
    contractId: null,
    organizationId: null,
    comment: null,
    clientComment: null,
    descriptionForLuvr: null,
    descriptionForRelease: null,
    paymentByRfc: false,
    budgetControlEnabled: false,
    clientApproved: false,
    isInternal: false,
    useForSite: false,
    cause: null,
    dependency: null,
    bitrixTaskNumber: null,
    bitrixUrl: null,
    sourceUrl: null,
    userId: null,
    agreedHours: parseDecimalForTest("4.50"),
    prepaidHours: parseDecimalForTest("0.00"),
    executionTermDays: 5n,
    additionalAgreementNumber: null,
    additionalAgreementDate: null,
    billingCloseDate: null,
    workLines: [{ shortDescription: "line one" }],
    sourceCode: "R-1",
    sourceUuid: null,
    status: RFC_STATUS,
    statusDate: TODAY,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: NOW as Rfc["createdAt"],
    updatedAt: NOW as Rfc["updatedAt"],
    ...overrides,
  };
}

function taskFixture(overrides: Partial<Task> = {}): Task {
  return {
    id: "cccccccc-cccc-4ccc-8ccc-ccccccccccc1",
    tenantId: TENANT,
    version: 1n,
    clientId: CLIENT,
    rfcId: null,
    projectId: null,
    systemId: SYSTEM,
    databaseId: null,
    name: "Task fixture",
    description: "task description",
    descriptionForTask: null,
    finalComment: null,
    internalFinalComment: null,
    descriptionForLuvr: null,
    descriptionForRelease: null,
    type: null,
    consultationType: null,
    priority: null,
    authorId: EMPLOYEE,
    responsibleEmployeeId: EMPLOYEE,
    executorEmployeeId: EMPLOYEE_TWO,
    initiatorId: null,
    plannedResponsibleMinutes: 60n,
    plannedExecutorMinutes: 30n,
    actualAuthorMinutes: 0n,
    actualExecutorMinutes: 0n,
    actualResponsibleMinutes: 0n,
    clientTimeMinutes: 0n,
    onProduction: false,
    onTest: false,
    ourMistake: false,
    urgent: false,
    clientApproved: false,
    workAfterUpdate: false,
    useForSite: false,
    billingDate: null,
    requiredDate: null,
    requiredClientDate: null,
    initialRequiredDate: null,
    appealDate: null,
    cancellationReason: null,
    callLinks: [{ callId: "call-1", clientEmployeeId: null, startedAt: null, endedAt: null, durationMinutes: 5n }],
    workLines: [{ workTypeId: "setup", quantity: 1n, minutes: 30n }],
    sourceUrl: null,
    sourceNumber: null,
    sourceUuid: null,
    status: TASK_STATUS,
    previousStatus: null,
    statusDate: NOW as Task["statusDate"],
    executorHandoverDate: null,
    executionDate: null,
    acceptanceDate: null,
    testApprovalDate: null,
    clientHandoverDate: null,
    decisionDate: null,
    cancelDate: null,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: NOW as Task["createdAt"],
    updatedAt: NOW as Task["updatedAt"],
    ...overrides,
  };
}

function problemFixture(overrides: Partial<Problem> = {}): Problem {
  return {
    id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd1",
    tenantId: TENANT,
    number: "PR-1",
    sourceUuid: null,
    name: "Problem fixture",
    description: "problem",
    solutionDescription: "solution",
    comment: "comment",
    systemId: SYSTEM,
    ownerEmployeeId: EMPLOYEE,
    clientId: CLIENT,
    classId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
    status: PROBLEM_STATUS,
    source: { objectKind: "task", objectId: "cccccccc-cccc-4ccc-8ccc-ccccccccccc1", linkedAt: NOW as never, linkedBy: ACTOR },
    solution: null,
    version: 1n,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: NOW as Problem["createdAt"],
    updatedAt: NOW as Problem["updatedAt"],
    ...overrides,
  };
}

function releaseFixture(overrides: Partial<Release> = {}): Release {
  return {
    id: "ffffffff-ffff-4fff-8fff-fffffffffff1",
    tenantId: TENANT,
    clientId: CLIENT,
    systemId: SYSTEM,
    databaseId: null,
    releaseManagerEmployeeId: EMPLOYEE,
    name: "Release fixture",
    description: "release",
    status: RELEASE_STATUS,
    statusDates: { planned: NOW as never, analytics: null, inWork: null, integrationTesting: null, production: null },
    plannedDate: null,
    actualDate: null,
    posted: false,
    postedAt: null,
    sourceCode: "REL-1",
    sourceUuid: null,
    version: 1n,
    createdAt: NOW as Release["createdAt"],
    createdBy: EMPLOYEE,
    updatedAt: NOW as Release["updatedAt"],
    updatedBy: EMPLOYEE,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

function workEntryFixture(overrides: Partial<WorkEntry> = {}): WorkEntry {
  return {
    id: "10101010-1010-4010-8010-101010101010",
    tenantId: TENANT,
    period: NOW as WorkEntry["period"],
    authorEmployeeId: EMPLOYEE,
    taskId: null,
    clientId: CLIENT,
    initiatorId: null,
    minutes: 45n,
    name: "Work entry",
    description: "did the work",
    startTime: "09:00",
    endTime: "09:45",
    hidden: false,
    sourceIdentifier: "src-1",
    sourceCode: null,
    version: 1n,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: NOW as WorkEntry["createdAt"],
    updatedAt: NOW as WorkEntry["updatedAt"],
    ...overrides,
  };
}

function scheduleFixture(overrides: Partial<WorkSchedule> = {}): WorkSchedule {
  return {
    id: "20202020-2020-4020-8020-202020202020",
    tenantId: TENANT,
    employeeId: EMPLOYEE,
    periodMonth: "2026-01",
    sourceNumber: null,
    days: [
      {
        date: TODAY,
        plannedArrival: { kind: "time", time: "09:00" },
        plannedDeparture: { kind: "presence", presenceType: SCHEDULE_PRESENCE },
        actualArrival: null,
        actualDeparture: null,
        presenceType: SCHEDULE_PRESENCE,
        comment: "slot",
      },
    ],
    sourceKey: "schedule-key-1",
    version: 1n,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: NOW as WorkSchedule["createdAt"],
    updatedAt: NOW as WorkSchedule["updatedAt"],
    ...overrides,
  };
}

function leaveMovementFixture(overrides: Partial<LeaveMovement> = {}): LeaveMovement {
  return {
    id: "30303030-3030-4030-8030-303030303030",
    tenantId: TENANT,
    employeeId: EMPLOYEE,
    requestId: "40404040-4040-4040-8040-404040404040",
    kind: "leave",
    period: TODAY,
    days: 3,
    payableDays: 3,
    reversalOfId: null,
    recorderId: "recorder-1",
    recordedAt: NOW as LeaveMovement["recordedAt"],
    ...overrides,
  };
}

function leaveRequestFixture(overrides: Partial<LeaveRequest> = {}): LeaveRequest {
  return {
    id: "40404040-4040-4040-8040-404040404040",
    tenantId: TENANT,
    employeeId: EMPLOYEE,
    authorId: EMPLOYEE,
    approverId: EMPLOYEE_TWO,
    leaveKind: LEAVE_KIND,
    startDate: TODAY,
    endDate: "2026-01-17",
    dayCount: 3,
    status: LEAVE_STATUS,
    reason: null,
    organizationRef: null,
    acceptedDays: 3,
    sourceNumber: null,
    sourceUuid: null,
    sourceKey: "leave-key-1",
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    version: 1n,
    createdAt: NOW as LeaveRequest["createdAt"],
    updatedAt: NOW as LeaveRequest["updatedAt"],
    ...overrides,
  };
}

function ledgerMovementFixture(overrides: Partial<LedgerMovement> = {}): LedgerMovement {
  return {
    id: "50505050-5050-4050-8050-505050505050",
    register: "ОплатаПоRFC",
    recorder: { documentType: "ЛистУчета", id: RECORDER, tenantId: TENANT },
    lineNumber: 1,
    period: NOW as LedgerMovement["period"],
    dimensions: [
      { name: "Клиент", type: "catalog:Контрагенты", id: CLIENT },
      { name: "Сотрудник", type: "catalog:Сотрудники", id: EMPLOYEE },
    ],
    resources: { Часы: parseDecimalForTest("1.50") },
    attributes: { Комментарий: null },
    entryKind: "posting",
    reversalOf: null,
    recordedAt: NOW as LedgerMovement["recordedAt"],
    ...overrides,
  };
}

function ledgerAggregateFixture(overrides: Partial<LedgerAggregate> = {}): LedgerAggregate {
  return {
    tenantId: TENANT,
    register: "ОплатаПоRFC",
    period: NOW as LedgerAggregate["period"],
    dimensions: [
      { name: "Клиент", type: "catalog:Контрагенты", id: CLIENT },
      { name: "Сотрудник", type: "catalog:Сотрудники", id: EMPLOYEE },
    ],
    resources: { Часы: { receipt: parseDecimalForTest("1.50"), expense: parseDecimalForTest("0.00") } },
    netLineCount: 1,
    ...overrides,
  };
}

/** M-002 Decimal is branded; fixtures build it through the public parser. */
function parseDecimalForTest(value: string): Project["budget"]["agreedHours"] {
  return parseDecimal(value);
}

// ---------------------------------------------------------------------------
// Fake executor
// ---------------------------------------------------------------------------

interface FakeCall {
  readonly sql: string;
  readonly params: readonly unknown[];
}

interface FakeResult {
  readonly rows?: readonly PgRow[];
  readonly rowCount?: number | null;
}

type FakeHandler = (
  sql: string,
  params: readonly unknown[],
  index: number,
) => FakeResult | undefined;

class FakeExecutor implements PgExecutor {
  readonly calls: FakeCall[] = [];

  constructor(private readonly handler: FakeHandler = () => undefined) {}

  async query<TRow extends PgRow = PgRow>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<PgQueryResult<TRow>> {
    this.calls.push({ sql, params });
    const result = this.handler(sql, params, this.calls.length - 1) ?? {};
    const rows = (result.rows ?? []) as TRow[];
    const rowCount =
      result.rowCount === undefined
        ? sql.trimStart().toUpperCase().startsWith("SELECT")
          ? 0
          : rows.length === 0
            ? 1
            : rows.length
        : result.rowCount;
    return { rows, rowCount };
  }

  sqlCalls(pattern: RegExp): readonly FakeCall[] {
    return this.calls.filter((call) => pattern.test(call.sql));
  }
}

function captureLogger(): { readonly messages: readonly string[]; readonly logger: { info: (message: string) => void } } {
  const messages: string[] = [];
  return { messages, logger: { info: (message: string) => messages.push(message) } };
}

function optionsOf(overrides: Partial<DeliveryRepositoryOptions> = {}): DeliveryRepositoryOptions {
  return { tenantId: TENANT, ...overrides };
}

// ---------------------------------------------------------------------------
// Unit: tenant scope and statement shape
// ---------------------------------------------------------------------------

describe("M-062 tenant scope and statement shape", () => {
  test("every project read starts with the RLS scope statement", async () => {
    const executor = new FakeExecutor((sql) => {
      if (sql.includes("FROM projects")) {
        return { rows: [projectRow(projectFixture())] };
      }
      return undefined;
    });
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf());
    const project = await repositories.projects.findById(projectFixture().id);
    expect(project?.id).toBe(projectFixture().id);
    expect(executor.calls[0]?.sql).toBe(SCOPE_SQL);
    expect(executor.calls[0]?.params).toEqual([TENANT, null]);
    const select = executor.calls.find((call) => call.sql.includes("FROM projects"));
    expect(select?.sql).toContain("WHERE tenant_id = $1 AND id = $2");
    expect(select?.params[0]).toBe(TENANT);
  });

  test("client-scoped repositories add a fail-closed client predicate", async () => {
    const executor = new FakeExecutor((sql) => {
      if (sql.includes("FROM projects")) {
        return { rows: [] };
      }
      return undefined;
    });
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf({ clientId: CLIENT }));
    await repositories.projects.findById(projectFixture().id);
    const select = executor.calls.find((call) => call.sql.includes("FROM projects"));
    expect(select?.sql).toContain("AND client_id = $3");
    expect(select?.params[2]).toBe(CLIENT);
    expect(executor.calls[0]?.params).toEqual([TENANT, CLIENT]);
  });

  test("a tenant argument outside the repository scope fails before SQL execution", async () => {
    const executor = new FakeExecutor();
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf());
    await expect(repositories.projects.listByTenant(OTHER_TENANT)).rejects.toMatchObject({
      code: "POSTGRESDELIVERY_POLICY_VIOLATION",
    });
    expect(executor.calls).toHaveLength(0);
  });

  test("malformed identifiers raise typed invalid input", async () => {
    const executor = new FakeExecutor();
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf());
    await expect(repositories.projects.findById("not-a-uuid")).rejects.toMatchObject({
      code: "POSTGRESDELIVERY_INVALID_INPUT",
    });
  });

  test("factory options reject a malformed tenant scope", () => {
    expect(() => createProjectRfcTaskRepositories(new FakeExecutor(), { tenantId: "bad" })).toThrow(
      PostgresDeliveryError,
    );
  });
});

// ---------------------------------------------------------------------------
// Unit: optimistic versioning and history
// ---------------------------------------------------------------------------

describe("M-062 optimistic versioning and history", () => {
  test("project save guards tenant, id and version and raises a typed conflict on zero rows", async () => {
    const executor = new FakeExecutor((sql) => {
      if (sql.startsWith("UPDATE projects")) {
        return { rowCount: 0 };
      }
      return undefined;
    });
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf());
    await expect(repositories.projects.save(projectFixture({ version: 2n }), 1n)).rejects.toMatchObject({
      code: "POSTGRESDELIVERY_VERSION_CONFLICT",
    });
    const update = executor.sqlCalls(/^UPDATE projects/)[0];
    expect(update?.sql).toBe(UPDATE_PROJECT_SQL);
    expect(update?.sql).toContain("WHERE tenant_id = $1 AND id = $2 AND version = $35");
    expect(update?.params[0]).toBe(TENANT);
    expect(update?.params[1]).toBe(projectFixture().id);
    expect(update?.params[34]).toBe(1n);
    // The child replace must not run after the conflict.
    expect(executor.sqlCalls(/project_executors/)).toHaveLength(0);
  });

  test("project insert writes the aggregate and both link tables", async () => {
    const executor = new FakeExecutor();
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf());
    await repositories.projects.insert(projectFixture());
    expect(executor.sqlCalls(/^INSERT INTO projects/)[0]?.sql).toBe(INSERT_PROJECT_SQL);
    const childDeletes = executor.sqlCalls(/^DELETE FROM project_/);
    expect(childDeletes.length).toBe(2);
    expect(executor.sqlCalls(/^INSERT INTO project_executors/)).toHaveLength(1);
    expect(executor.sqlCalls(/^INSERT INTO project_systems/)).toHaveLength(1);
  });

  test("history append stores the before/after envelope once and rejects a duplicate revision", async () => {
    const executor = new FakeExecutor((sql) => (sql.includes("INSERT INTO history_entries") ? { rowCount: 1 } : undefined));
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf());
    const entry = projectHistoryFixture();
    await repositories.projectHistory.append(entry);
    const insert = executor.sqlCalls(/INSERT INTO history_entries/)[0];
    expect(insert?.sql).toContain("ON CONFLICT (tenant_id, entity_kind, entity_id, revision) DO NOTHING");
    expect(insert?.params[2]).toBe("project");
    expect(insert?.params[4]).toBe(1n);
    const envelope = JSON.parse(String(insert?.params[5])) as { beforeStatus: string | null; afterStatus: string; snapshot: { name: string } };
    expect(envelope.beforeStatus).toBeNull();
    expect(envelope.afterStatus).toBe(projectFixture().status);
    expect(envelope.snapshot.name).toBe("Project fixture");

    const duplicate = new FakeExecutor((sql) => (sql.includes("INSERT INTO history_entries") ? { rowCount: 0 } : undefined));
    const duplicateRepos = createProjectRfcTaskRepositories(duplicate, optionsOf());
    await expect(duplicateRepos.projectHistory.append(entry)).rejects.toMatchObject({
      code: "POSTGRESDELIVERY_POLICY_VIOLATION",
    });
  });

  test("history reads are ordered by revision and map the stored envelope", async () => {
    const executor = new FakeExecutor((sql) => {
      if (sql.includes("FROM history_entries")) {
        return {
          rows: [
            {
              id: projectHistoryFixture().id,
              revision: 1n,
              version: 1n,
              snapshot: {
                beforeStatus: null,
                afterStatus: PROJECT_STATUS_NAMES[0],
                snapshot: projectHistoryFixture().snapshot,
              },
              changed_by: ACTOR,
              changed_at: NOW,
              change_reason: "create",
            },
          ],
        };
      }
      return undefined;
    });
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf());
    const rows = await repositories.projectHistory.listByProject(TENANT, projectFixture().id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.revision).toBe(1);
    expect(rows[0]?.operation).toBe("create");
    expect(rows[0]?.snapshot.name).toBe("Project fixture");
    expect(executor.sqlCalls(/FROM history_entries/)[0]?.sql).toContain("ORDER BY revision ASC");
  });

  test("task save logs the required transition marker and replaces call links", async () => {
    const capture = captureLogger();
    const executor = new FakeExecutor();
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf({ logger: capture.logger }));
    await repositories.tasks.save(taskFixture({ version: 2n }), 1n);
    expect(capture.messages.some((message) => message.includes(DELIVERY_TASK_LOG_MARKERS.applyTransition))).toBe(true);
    expect(executor.sqlCalls(/^DELETE FROM task_call_links/)).toHaveLength(1);
    expect(executor.sqlCalls(/^INSERT INTO task_call_links/)).toHaveLength(1);
    expect(executor.sqlCalls(/^INSERT INTO task_work_lines/)).toHaveLength(1);
  });

  test("task call-link JSON keeps whole minutes as decimal text", async () => {
    const executor = new FakeExecutor();
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf());
    await repositories.tasks.save(taskFixture({ version: 2n }), 1n);
    const insert = executor.sqlCalls(/^INSERT INTO task_call_links/)[0];
    const payload = JSON.parse(String(insert?.params[2])) as { durationMinutes: string }[];
    expect(payload[0]?.durationMinutes).toBe("5");
  });

  test("release assignment removal distinguishes an absent assignment from a stale version", async () => {
    const absent = new FakeExecutor((sql) => {
      if (sql.startsWith("DELETE FROM release_assignments")) {
        return { rowCount: 0 };
      }
      if (sql.startsWith("SELECT 1 AS present")) {
        return { rows: [] };
      }
      return undefined;
    });
    await expect(
      createReleaseRepositories(absent, optionsOf()).assignments.remove(TENANT, "task", taskFixture().id, 1n),
    ).rejects.toMatchObject({ code: "POSTGRESDELIVERY_NOT_FOUND" });

    const stale = new FakeExecutor((sql) => {
      if (sql.startsWith("DELETE FROM release_assignments")) {
        return { rowCount: 0 };
      }
      if (sql.startsWith("SELECT 1 AS present")) {
        return { rows: [{ present: 1 }] };
      }
      return undefined;
    });
    await expect(
      createReleaseRepositories(stale, optionsOf()).assignments.remove(TENANT, "task", taskFixture().id, 1n),
    ).rejects.toMatchObject({ code: "POSTGRESDELIVERY_VERSION_CONFLICT" });
  });

  test("task history append persists derived payment eligibility", async () => {
    const executor = new FakeExecutor();
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf());
    await repositories.taskHistory.append(taskHistoryFixture());
    const insert = executor.sqlCalls(/INSERT INTO history_entries/)[0];
    const envelope = JSON.parse(String(insert?.params[5])) as { paymentEligibility: { eligible: boolean } };
    expect(envelope.paymentEligibility.eligible).toBe(false);
    expect(insert?.params[2]).toBe("task");
  });

  test("task events are deduplicated outbox rows", async () => {
    const executor = new FakeExecutor((sql) => (sql.includes("INSERT INTO outbox_messages") ? { rowCount: 1 } : undefined));
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf());
    await repositories.taskEvents.append(taskEventFixture());
    const insert = executor.sqlCalls(/INSERT INTO outbox_messages/)[0];
    expect(insert?.sql).toContain("ON CONFLICT (tenant_id, dedupe_key) DO NOTHING");
    expect(insert?.params[2]).toBe(`${taskFixture().id}:1:task.created`);
    expect(insert?.params[3]).toBe("task.created");
  });

  test("call-link owners are queried across the tenant with an exclusion", async () => {
    const executor = new FakeExecutor((sql) => {
      if (sql.includes("FROM task_call_links")) {
        return { rows: [{ task_id: taskFixture().id, call_id: "call-1" }] };
      }
      return undefined;
    });
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf());
    const owners = await repositories.tasks.findCallLinkOwners({
      tenantId: TENANT,
      excludeTaskId: taskFixture().id,
      callIds: ["call-1"],
    });
    expect(owners).toEqual([{ taskId: taskFixture().id, callId: "call-1" }]);
    const query = executor.sqlCalls(/FROM task_call_links/)[0];
    expect(query?.sql).toContain("ANY($2::text[])");
    expect(query?.params[1]).toEqual(["call-1"]);
  });

  test("task number allocation guards the numeric cast with CASE", async () => {
    expect(TASK_NUMBER_SQL_CONTRACT.max).toContain("CASE WHEN source_number ~");
    expect(TASK_NUMBER_SQL_CONTRACT.max).toContain("ELSE 0 END");
  });

  test("task number allocation locks the tenant and returns max plus one", async () => {
    const executor = new FakeExecutor((sql) => {
      if (sql.includes("CASE WHEN source_number ~")) {
        return { rows: [{ max_number: "41" }] };
      }
      return undefined;
    });
    const repositories = createProjectRfcTaskRepositories(executor, optionsOf());
    const number = await repositories.taskNumbers.allocate({ tenantId: TENANT });
    expect(number).toBe("42");
    expect(executor.calls.map((call) => call.sql)).toEqual([
      SCOPE_SQL,
      TASK_NUMBER_SQL_CONTRACT.lock,
      TASK_NUMBER_SQL_CONTRACT.max,
    ]);
  });
});

// ---------------------------------------------------------------------------
// Unit: problems, releases, time, attendance, leave
// ---------------------------------------------------------------------------

describe("M-062 delivery aggregate persistence", () => {
  test("problem insert writes one source link and leaves the absent solution unlinked", async () => {
    const executor = new FakeExecutor();
    const repositories = createProblemRepositories(executor, optionsOf());
    await repositories.problems.insert(problemFixture());
    expect(executor.sqlCalls(/^INSERT INTO problems/)).toHaveLength(1);
    const linkInserts = executor.sqlCalls(/^INSERT INTO problem_object_links/);
    expect(linkInserts).toHaveLength(1);
    expect(linkInserts[0]?.params.slice(2, 5)).toEqual(["source", "task", problemFixture().source?.objectId ?? ""]);
  });

  test("problem link history keeps the problem-scoped revision", async () => {
    const executor = new FakeExecutor();
    const repositories = createProblemRepositories(executor, optionsOf());
    await repositories.linkHistory.append(problemLinkHistoryFixture());
    const insert = executor.sqlCalls(/INSERT INTO history_entries/)[0];
    expect(insert?.params[2]).toBe("problemLink");
    expect(insert?.params[3]).toBe(problemFixture().id);
    expect(insert?.params[4]).toBe(2n);
  });

  test("release assignment history is appended per basis with its kind discriminator", async () => {
    const executor = new FakeExecutor();
    const repositories = createReleaseRepositories(executor, optionsOf());
    await repositories.assignmentHistory.append(assignmentHistoryFixture());
    const insert = executor.sqlCalls(/INSERT INTO history_entries/)[0];
    expect(insert?.params[2]).toBe("releaseAssignment");
    expect(insert?.params[3]).toBe(taskFixture().id);
    const envelope = JSON.parse(String(insert?.params[5])) as { basisKind: string; releaseId: string };
    expect(envelope.basisKind).toBe("task");
    expect(envelope.releaseId).toBe(releaseFixture().id);
  });

  test("production calendar upsert is idempotent per tenant date", async () => {
    const executor = new FakeExecutor();
    const repositories = createWorkforceTimeRepositories(executor, optionsOf());
    await repositories.productionCalendar.upsert(calendarFixture());
    const upsert = executor.sqlCalls(/INSERT INTO production_calendar_days/)[0];
    expect(upsert?.sql).toContain("ON CONFLICT (tenant_id, calendar_date) DO UPDATE");
    expect(upsert?.params[6]).toBe(PRODUCTION_DAY);
  });

  test("schedule slots encode time and presence values reversibly", async () => {
    const executor = new FakeExecutor();
    const repositories = createWorkforceTimeRepositories(executor, optionsOf());
    await repositories.schedules.insert(scheduleFixture());
    const insert = executor.sqlCalls(/^INSERT INTO work_schedule_days/)[0];
    const days = JSON.parse(String(insert?.params[2])) as { plannedArrival: string; plannedDeparture: string }[];
    expect(days[0]?.plannedArrival).toBe("09:00");
    expect(days[0]?.plannedDeparture).toBe(`presence:${SCHEDULE_PRESENCE_TYPES[0]}`);
    expect(encodeScheduleTime({ kind: "presence", presenceType: SCHEDULE_PRESENCE }, "slot")).toBe(
      `presence:${SCHEDULE_PRESENCE_TYPES[0]}`,
    );
  });

  test("leave movements keep their sign so reversals are append-only", async () => {
    const executor = new FakeExecutor();
    const repositories = createLeaveRepositories(executor, optionsOf());
    await repositories.movements.insert(leaveMovementFixture({ kind: "reversal", days: -3, payableDays: -3, reversalOfId: leaveMovementFixture().id }));
    const insert = executor.sqlCalls(/^INSERT INTO leave_movements/)[0];
    expect(insert?.params[9]).toBe("-3.00");
    expect(insert?.params[10]).toBe("-3.00");
    expect(insert?.params[11]).toBe(leaveMovementFixture().id);
  });

  test("daily attendance stores second-precision presence events", async () => {
    const executor = new FakeExecutor();
    const repositories = createWorkforceTimeRepositories(executor, optionsOf());
    await repositories.dailyAttendance.insert(attendanceFixture());
    const insert = executor.sqlCalls(/^INSERT INTO presence_events/)[0];
    const events = JSON.parse(String(insert?.params[2])) as { presenceType: string }[];
    expect(events[0]?.presenceType).toBe(PRESENCE_EVENT_TYPES[1]);
  });
});

// ---------------------------------------------------------------------------
// Unit: ledger store
// ---------------------------------------------------------------------------

describe("M-062 PostgreSQL ledger store", () => {
  const transaction: LedgerTransaction = createLedgerTransaction(new FakeExecutor(), "unit");

  test("replace-by-recorder deletes then inserts inside the caller transaction and logs the marker", async () => {
    const capture = captureLogger();
    const executor = new FakeExecutor();
    const store = createPostgresLedgerStore({ tenantId: TENANT, logger: capture.logger });
    const tx = createLedgerTransaction(executor, "unit");
    await store.replaceRecorderMovements(tx, "ОплатаПоRFC", ledgerMovementFixture().recorder, [
      ledgerMovementFixture(),
      ledgerMovementFixture({ id: "50505050-5050-4050-8050-505050505051", lineNumber: 2 }),
    ]);
    expect(executor.calls[0]?.sql).toBe(SCOPE_SQL);
    const deletes = executor.sqlCalls(/^DELETE FROM ledger_movements/);
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.params).toEqual([TENANT, "ОплатаПоRFC", "ЛистУчета", RECORDER]);
    const insert = executor.sqlCalls(/^INSERT INTO ledger_movements/)[0];
    expect(insert?.params).toHaveLength(30);
    const dimensions = JSON.parse(String(insert?.params[7])) as { name: string; id: string }[];
    expect(dimensions[0]?.name).toBe("Клиент");
    expect(insert?.params[8]).toBe(JSON.stringify({ Часы: "1.50" }));
    expect(capture.messages.some((message) => message.includes(POSTGRES_LEDGER_LOG_MARKERS.postMovements))).toBe(true);
  });

  test("read movements reconstructs exact decimals and reversal identity", async () => {
    const executor = new FakeExecutor((sql) => {
      if (sql.includes("FROM ledger_movements")) {
        return {
          rows: [
            movementRow(ledgerMovementFixture()),
            movementRow(
              ledgerMovementFixture({
                id: "50505050-5050-4050-8050-505050505051",
                entryKind: "reversal",
                reversalOf: ledgerMovementFixture().id,
                lineNumber: 2,
              }),
            ),
          ],
        };
      }
      return undefined;
    });
    const store = createPostgresLedgerStore({ tenantId: TENANT });
    const movements = await store.readMovements(createLedgerTransaction(executor, "unit"), "ОплатаПоRFC", ledgerMovementFixture().recorder);
    expect(movements).toHaveLength(2);
    expect(movements[1]?.entryKind).toBe("reversal");
    expect(movements[1]?.reversalOf).toBe(ledgerMovementFixture().id);
    expect(formatTestDecimal(movements[0]?.resources["Часы"])).toBe("1.50");
  });

  test("aggregate changes upsert totals exactly and delete the keyed row when empty", async () => {
    const executor = new FakeExecutor();
    const store = createPostgresLedgerStore({ tenantId: TENANT });
    const aggregate = ledgerAggregateFixture();
    const key = `${TENANT}|ОплатаПоRFC|${aggregate.period}|Клиент=catalog:Контрагенты:${CLIENT},Сотрудник=catalog:Сотрудники:${EMPLOYEE}`;
    await store.applyAggregateChanges(createLedgerTransaction(executor, "unit"), "ОплатаПоRFC", [
      { key, aggregate },
      { key, aggregate: null },
    ]);
    const upserts = executor.sqlCalls(/^INSERT INTO ledger_aggregates/);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]?.params[3]).toBe(
      `Клиент=catalog:Контрагенты:${CLIENT},Сотрудник=catalog:Сотрудники:${EMPLOYEE}`,
    );
    expect(upserts[0]?.params[5]).toBe(JSON.stringify({ Часы: { receipt: "1.50", expense: "0.00" } }));
    const deletes = executor.sqlCalls(/^DELETE FROM ledger_aggregates/);
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.params[3]).toBe(upserts[0]?.params[3]);
  });

  test("aggregate reads request a row lock when posting", async () => {
    const executor = new FakeExecutor((sql) => (sql.includes("FROM ledger_aggregates") ? { rows: [aggregateRow(ledgerAggregateFixture())] } : undefined));
    const store = createPostgresLedgerStore({ tenantId: TENANT });
    const aggregates = await store.readAggregates(createLedgerTransaction(executor, "unit"), "ОплатаПоRFC", {
      tenantId: TENANT,
      forUpdate: true,
    });
    expect(aggregates).toHaveLength(1);
    expect(formatTestDecimal(aggregates[0]?.resources["Часы"]?.receipt)).toBe("1.50");
    expect(executor.sqlCalls(/FROM ledger_aggregates/)[0]?.sql).toContain("FOR UPDATE");
  });

  test("movement and aggregate tenant scopes fail closed", async () => {
    const store = createPostgresLedgerStore({ tenantId: TENANT });
    const foreignRecorder = { ...ledgerMovementFixture().recorder, tenantId: OTHER_TENANT };
    await expect(
      store.replaceRecorderMovements(createLedgerTransaction(new FakeExecutor(), "unit"), "ОплатаПоRFC", foreignRecorder, []),
    ).rejects.toMatchObject({ code: "POSTGRESDELIVERY_POLICY_VIOLATION" });
    await expect(
      store.applyAggregateChanges(createLedgerTransaction(new FakeExecutor(), "unit"), "ОплатаПоRFC", [
        { key: `${OTHER_TENANT}|ОплатаПоRFC|${NOW}|Клиент=catalog:Контрагенты:${CLIENT}`, aggregate: null },
      ]),
    ).rejects.toMatchObject({ code: "POSTGRESDELIVERY_POLICY_VIOLATION" });
  });

  test("coverage inventory names every deferred port with a reason", () => {
    const deferred = DELIVERY_PORT_COVERAGE.filter((entry) => entry.status === "deferred");
    expect(deferred.length).toBeGreaterThanOrEqual(3);
    for (const entry of deferred) {
      expect(typeof entry.reason).toBe("string");
      expect((entry.reason ?? "").length).toBeGreaterThan(20);
    }
    expect(DELIVERY_PORT_COVERAGE.some((entry) => entry.port === "LedgerStore" && entry.status === "bound")).toBe(true);
  });

  test("ledger SQL contract keeps explicit column lists", () => {
    expect(LEDGER_STORE_SQL_CONTRACT.columns).not.toContain("*");
    expect(LEDGER_STORE_SQL_CONTRACT.aggregateColumns).not.toContain("*");
  });

  test("references the shared transaction for arithmetic fixtures", () => {
    expect(transaction.id).toBe("unit");
  });
});

// ---------------------------------------------------------------------------
// Live PostgreSQL contract tests
// ---------------------------------------------------------------------------

const hasDatabase = isLiveDatabaseConfigured();

if (!hasDatabase) {
  test.skip(
    "PostgreSQL delivery contract tests skipped: DATABASE_URL is not set (CI supplies PostgreSQL 16)",
    () => undefined,
  );
}

describe.skipIf(!hasDatabase)("M-062 PostgreSQL 16 port contracts", () => {
  let live: LiveTestDatabase | undefined;
  let pg: Client | undefined;
  let foundation: ReturnType<typeof createDatabaseFoundation>;
  const repositories = (
    uow: PgExecutor,
    overrides: Partial<DeliveryRepositoryOptions> = {},
  ): DeliveryRepositories => createDeliveryRepositories(uow, { tenantId: TENANT, ...overrides });

  beforeAll(async () => {
    live = await createLiveTestDatabase();
    pg = new Client({ connectionString: live.connectionString });
    await pg.connect();
    foundation = createDatabaseFoundation({ client: pgClientAdapter(pg) });
    await foundation.withTransaction(async (uow) => {
      // FORCE ROW LEVEL SECURITY is enabled by M-060; raw seed SQL needs the same scope as the adapters.
      await uow.query(SCOPE_SQL, [TENANT, null]);
      // Deterministic reruns: remove this fixture tenant's delivery rows children-first.
      for (const table of [
        "leave_movements", "leave_requests",
        "presence_events", "daily_attendance", "daily_work_time", "work_schedule_days", "work_schedules",
        "production_calendar_days",
        "daily_report_lines", "daily_work_reports", "work_entries",
        "task_call_links", "task_work_lines", "tasks",
        "rfc_work_lines", "rfc_executors", "rfc_payment_registrations", "rfcs",
        "project_executors", "project_systems", "projects",
        "problem_object_links", "problems",
        "release_assignments", "releases",
        "ledger_movements", "ledger_aggregates",
        "history_entries", "outbox_messages",
      ]) {
        await uow.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [TENANT]);
      }
      await uow.query(
        "INSERT INTO counterparties (id, tenant_id, name, is_folder, is_buyer, is_supplier, is_dealer) VALUES ($1,$2,$3,false,true,false,false) ON CONFLICT (id) DO NOTHING",
        [CLIENT, TENANT, "Client fixture"],
      );
      await uow.query(
        "INSERT INTO counterparties (id, tenant_id, name, is_folder, is_buyer, is_supplier, is_dealer) VALUES ($1,$2,$3,false,true,false,false) ON CONFLICT (id) DO NOTHING",
        [CLIENT_TWO, TENANT, "Client fixture two"],
      );
      for (const employee of [EMPLOYEE, EMPLOYEE_TWO]) {
        await uow.query(
          "INSERT INTO employees (id, tenant_id, last_name, first_name, access_version, is_trainee, is_group, employment_status) VALUES ($1,$2,$3,$4,1,false,false,'active') ON CONFLICT (id) DO NOTHING",
          [employee, TENANT, "Fixture", "Employee"],
        );
      }
      await uow.query(
        "INSERT INTO client_systems (id, tenant_id, client_id, is_folder, name, release_policy, storage_location) VALUES ($1,$2,$3,false,$4,false,$5) ON CONFLICT (id) DO NOTHING",
        [SYSTEM, TENANT, CLIENT, "System fixture", "ru"],
      );
      await uow.query(
        "INSERT INTO problem_classes (id, tenant_id, code, name) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING",
        ["eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1", TENANT, "CLS-1", "Class fixture"],
      );
    });
  }, 60_000);

  afterAll(async () => {
    await pg?.end();
    await live?.dispose();
  });

  test("projects round-trip lifecycle dates, links, versions and history", async () => {
    await foundation.withTransaction(async (uow) => {
      const repos = repositories(uow);
      const project = projectFixture();
      await repos.projects.projects.insert(project);
      const loaded = await repos.projects.projects.findById(project.id);
      expect(loaded?.name).toBe(project.name);
      expect(loaded?.budget.agreedHours.coefficient).toBe(1200n);
      expect(loaded?.executorEmployeeIds).toEqual([EMPLOYEE_TWO]);
      expect(loaded?.systemIds).toEqual([SYSTEM]);
      expect(loaded?.comment).toBe("fixture comment");
      expect(loaded?.statusDate).toBe(TODAY);

      await repos.projects.projects.save({ ...project, name: "Project updated", version: 2n }, 1n);
      const updated = await repos.projects.projects.findById(project.id);
      expect(updated?.version).toBe(2n);
      expect(updated?.name).toBe("Project updated");
      await expect(repos.projects.projects.save({ ...project, name: "stale", version: 2n }, 1n)).rejects.toMatchObject({
        code: "POSTGRESDELIVERY_VERSION_CONFLICT",
      });

      await repos.projects.projectHistory.append(projectHistoryFixture({ projectId: project.id }));
      const history = await repos.projects.projectHistory.listByProject(TENANT, project.id);
      expect(history).toHaveLength(1);
      expect(history[0]?.snapshot.name).toBe("Project fixture");
      expect(history[0]?.operation).toBe("create");

      const clientRepos = repositories(uow, { clientId: CLIENT });
      expect((await clientRepos.projects.projects.listByClient(CLIENT)).some((row) => row.id === project.id)).toBe(true);
      const otherClientRepos = repositories(uow, { clientId: CLIENT_TWO });
      expect(await otherClientRepos.projects.projects.findById(project.id)).toBeNull();
    });
  }, 30_000);

  test("RFC aggregates and payment registration round-trip", async () => {
    await foundation.withTransaction(async (uow) => {
      const repos = repositories(uow);
      const rfc = rfcFixture();
      await repos.projects.rfcs.insert(rfc);
      const loaded = await repos.projects.rfcs.findById(rfc.id);
      expect(loaded?.agreedHours.coefficient).toBe(450n);
      expect(loaded?.workLines).toEqual([{ shortDescription: "line one" }]);
      expect(loaded?.executorEmployeeIds).toEqual([EMPLOYEE_TWO]);
      expect(loaded?.executionTermDays).toBe(5n);

      await repos.projects.rfcPaymentRegistrations.upsert({
        tenantId: TENANT,
        rfcId: rfc.id,
        responsibleEmployeeId: EMPLOYEE,
        clientId: CLIENT,
        updatedAt: NOW as never,
        agreedHours: "4.50",
        responsibleTimeForRfcMinutes: "270",
        clientMinutes: "0",
        responsibleActualMinutes: "60",
        executorActualMinutes: "30",
        curatorActualMinutes: "0",
      });
      const payment = await repos.projects.rfcPaymentRegistrations.get(TENANT, rfc.id);
      expect(payment?.responsibleTimeForRfcMinutes).toBe("270");
      expect(payment?.agreedHours).toBe("4.50");

      await repos.projects.rfcHistory.append(rfcHistoryFixture({ rfcId: rfc.id }));
      expect(await repos.projects.rfcHistory.listByRfc(TENANT, rfc.id)).toHaveLength(1);
    });
  }, 30_000);

  test("tasks keep call links, allocate numbers, emit events and re-point work entries", async () => {
    await foundation.withTransaction(async (uow) => {
      const repos = repositories(uow);
      const task = taskFixture();
      await repos.projects.tasks.insert(task);
      const loaded = await repos.projects.tasks.findById(task.id);
      expect(loaded?.callLinks[0]?.callId).toBe("call-1");
      expect(loaded?.workLines[0]?.workTypeId).toBe("setup");
      expect(await repos.projects.tasks.findCallLinkOwners({ tenantId: TENANT, excludeTaskId: task.id, callIds: ["call-1"] })).toEqual([]);

      const first = await repos.projects.taskNumbers.allocate({ tenantId: TENANT });
      await repos.projects.tasks.insert(
        taskFixture({ id: "cccccccc-cccc-4ccc-8ccc-ccccccccccc2", sourceNumber: first }),
      );
      const second = await repos.projects.taskNumbers.allocate({ tenantId: TENANT });
      expect(BigInt(second)).toBe(BigInt(first) + 1n);

      await repos.projects.taskEvents.append(taskEventFixture({ taskId: task.id }));
      const events = await repos.projects.taskEvents.listByTask(TENANT, task.id);
      expect(events[0]?.type).toBe("task.created");
      expect(events[0]?.version).toBe(1n);

      const entry = workEntryFixture({ taskId: task.id, sourceIdentifier: `src-${task.id}` });
      await repos.workforceTime.workEntries.insert(entry);
      await repos.projects.tasks.save({ ...task, clientId: CLIENT_TWO, version: 2n }, 1n);
      await repos.workforceTime.workEntries.save({ ...entry, clientId: CLIENT_TWO, version: 2n }, 1n);
      const repointed = await repos.workforceTime.workEntries.findById(entry.id);
      expect(repointed?.clientId).toBe(CLIENT_TWO);
      await repos.workforceTime.workEntryHistory.append(workEntryHistoryFixture({ workEntryId: entry.id }));
      expect(await repos.workforceTime.workEntryHistory.listByWorkEntry(TENANT, entry.id)).toHaveLength(1);
    });
  }, 30_000);

  test("problems enforce one-to-one links and append link history", async () => {
    await foundation.withTransaction(async (uow) => {
      const repos = repositories(uow);
      const problem = problemFixture();
      await repos.problems.problems.insert(problem);
      const loaded = await repos.problems.problems.findById(problem.id);
      expect(loaded?.source?.objectId ?? null).toBe(problem.source?.objectId ?? null);
      expect(loaded?.solution).toBeNull();
      const owner = await repos.problems.problems.findLinkOwner({
        tenantId: TENANT,
        linkKind: "source",
        objectKind: "task",
        objectId: problem.source?.objectId ?? "",
      });
      expect(owner?.problemId).toBe(problem.id);
      await repos.problems.problems.save({ ...problem, solution: problem.source, version: 2n }, 1n);
      const replaced = await repos.problems.problems.findById(problem.id);
      expect(replaced?.solution?.objectId ?? null).toBe(problem.source?.objectId ?? null);
      await repos.problems.history.append(problemHistoryFixture({ problemId: problem.id }));
      expect(await repos.problems.history.listByProblem(TENANT, problem.id)).toHaveLength(1);
      await repos.problems.linkHistory.append(problemLinkHistoryFixture({ problemId: problem.id }));
      expect(await repos.problems.linkHistory.listByProblem(TENANT, problem.id)).toHaveLength(1);
      expect(await repos.problems.problems.countByClass(TENANT, problem.classId)).toBeGreaterThanOrEqual(1);
    });
  }, 30_000);

  test("releases keep status dates, assignments and append-only history", async () => {
    await foundation.withTransaction(async (uow) => {
      const repos = repositories(uow);
      const release = releaseFixture();
      await repos.releases.releases.insert(release);
      const loaded = await repos.releases.releases.findById(release.id);
      expect(loaded?.statusDates.planned).toBe(NOW as never);
      expect(loaded?.status).toBe(releaseFixture().status);
      const assignment: ReleaseAssignment = {
        id: "abababab-abab-4bab-8bab-abababababa1",
        tenantId: TENANT,
        basisKind: "task",
        basisId: taskFixture().id,
        clientId: CLIENT,
        systemId: SYSTEM,
        releaseId: release.id,
        assignedAt: NOW as never,
        assignedBy: ACTOR,
        version: 1n,
      };
      await repos.releases.assignments.insert(assignment);
      expect((await repos.releases.assignments.findCurrent(TENANT, "task", assignment.basisId))?.releaseId).toBe(release.id);
      await repos.releases.history.append(releaseHistoryFixture({ releaseId: release.id }));
      expect(await repos.releases.history.listByRelease(TENANT, release.id)).toHaveLength(1);
      await repos.releases.assignmentHistory.append(assignmentHistoryFixture({ basisId: assignment.basisId }));
      const assignmentHistory = await repos.releases.assignmentHistory.listByBasis(TENANT, "task", assignment.basisId);
      expect(assignmentHistory).toHaveLength(1);
      expect(assignmentHistory[0]?.releaseId).toBe(release.id);
    });
  }, 30_000);

  test("work entries, daily reports, schedules, attendance and the production calendar round-trip", async () => {
    await foundation.withTransaction(async (uow) => {
      const repos = repositories(uow);
      const entry = workEntryFixture({ id: "10101010-1010-4010-8010-101010101011", sourceIdentifier: `src-time-${Date.now()}` });
      await repos.workforceTime.workEntries.insert(entry);
      expect((await repos.workforceTime.workEntries.findBySourceKey(TENANT, entry.sourceIdentifier))?.minutes).toBe(45n);
      expect((await repos.workforceTime.workEntries.listByEmployeeWindow(TENANT, EMPLOYEE, NOW as never, "2026-01-16T00:00:00.000Z" as never)).length).toBeGreaterThanOrEqual(1);

      const reportId = "60606060-6060-4060-8060-606060606060";
      const report: DailyWorkReport = {
        id: reportId,
        tenantId: TENANT,
        employeeId: EMPLOYEE,
        reportDate: NOW as never,
        number: null,
        lines: [
          {
            lineNumber: 1,
            taskId: null,
            taskNumber: null,
            taskName: "Task line",
            status: null,
            projectId: null,
            executorEmployeeId: EMPLOYEE_TWO,
            responsibleEmployeeId: EMPLOYEE,
            spentMinutes: 45n,
            planMinutes: 60n,
            factMinutes: 45n,
            comment: null,
          },
        ],
        lineCount: 1,
        totalSpentMinutes: 45n,
        totalPlanMinutes: 60n,
        totalFactMinutes: 45n,
        version: 1n,
        createdAt: NOW as never,
        updatedAt: NOW as never,
      };
      await repos.workforceTime.dailyReports.insert(report);
      const loadedReport = await repos.workforceTime.dailyReports.findByEmployeeDay(TENANT, EMPLOYEE, NOW as never);
      expect(loadedReport?.lines[0]?.taskName).toBe("Task line");
      expect(loadedReport?.totalSpentMinutes).toBe(45n);

      await repos.workforceTime.schedules.insert(scheduleFixture());
      const schedule = await repos.workforceTime.schedules.findBySourceKey(TENANT, "schedule-key-1");
      expect(schedule?.days[0]?.plannedArrival).toEqual({ kind: "time", time: "09:00" });
      expect(schedule?.days[0]?.plannedDeparture).toEqual({
        kind: "presence",
        presenceType: SCHEDULE_PRESENCE_TYPES[0],
      });

      await repos.workforceTime.dailyWorkTime.insert(dailyWorkTimeFixture());
      expect((await repos.workforceTime.dailyWorkTime.findByEmployeeDay(TENANT, EMPLOYEE, TODAY))?.plannedDeparture.kind).toBe("presence");

      await repos.workforceTime.dailyAttendance.insert(attendanceFixture());
      const attendance: DailyAttendanceRecord | null = await repos.workforceTime.dailyAttendance.findByEmployeeDay(TENANT, EMPLOYEE, TODAY);
      expect(attendance?.events[0]?.presenceType).toBe(PRESENCE_EVENT_TYPES[1]);

      const calendar = calendarFixture();
      await repos.workforceTime.productionCalendar.upsert(calendar);
      await repos.workforceTime.productionCalendar.upsert({ ...calendar, dayType: PRODUCTION_DAY_TYPES[1] ?? calendar.dayType });
      const storedCalendar = await repos.workforceTime.productionCalendar.findByDate(TENANT, TODAY);
      expect(storedCalendar?.dayType).toBe(PRODUCTION_DAY_TYPES[1]);
      expect(storedCalendar?.version).toBe(2n);
      expect((await repos.workforceTime.productionCalendar.listRange(TENANT, TODAY, TODAY)).length).toBe(1);
    });
  }, 30_000);

  test("leave requests, signed movements and history round-trip", async () => {
    await foundation.withTransaction(async (uow) => {
      const repos = repositories(uow);
      const request = leaveRequestFixture();
      await repos.leave.requests.insert(request);
      const loaded = await repos.leave.requests.findById(request.id);
      expect(loaded?.dayCount).toBe(3);
      expect(loaded?.leaveKind).toBe(LEAVE_KINDS[0]);

      const leave = leaveMovementFixture();
      await repos.leave.movements.insert(leave);
      await repos.leave.movements.insert(
        leaveMovementFixture({
          id: "30303030-3030-4030-8030-303030303031",
          kind: "reversal",
          days: -3,
          payableDays: -3,
          reversalOfId: leave.id,
        }),
      );
      const movements = await repos.leave.movements.listByRequest(TENANT, request.id);
      expect(movements.map((movement) => movement.days)).toEqual([3, -3]);
      expect(movements[1]?.reversalOfId).toBe(leave.id);

      await repos.leave.history.append(leaveHistoryFixture({ recordId: request.id }));
      expect(await repos.leave.history.listByRecord(TENANT, request.id)).toHaveLength(1);
    });
  }, 30_000);

  test("ledger post/unpost replaces recorder movements and returns balances to the prior value", async () => {
    await foundation.withTransaction(async (uow) => {
      const store = createPostgresLedgerStore({ tenantId: TENANT });
      const tx = createLedgerTransaction(uow, "live");
      const movements = [ledgerMovementFixture({ id: "50505050-5050-4050-8050-505050505061" })];
      const aggregate = ledgerAggregateFixture();
      const key = `${TENANT}|ОплатаПоRFC|${aggregate.period}|Клиент=catalog:Контрагенты:${CLIENT},Сотрудник=catalog:Сотрудники:${EMPLOYEE}`;
      await store.replaceRecorderMovements(tx, "ОплатаПоRFC", movements[0]?.recorder ?? ledgerMovementFixture().recorder, movements);
      await store.applyAggregateChanges(tx, "ОплатаПоRFC", [{ key, aggregate }]);
      const stored = await store.readMovements(tx, "ОплатаПоRFC", movements[0]?.recorder);
      expect(stored).toHaveLength(1);
      expect(stored[0]?.resources["Часы"]?.coefficient).toBe(150n);
      const storedAggregates = await store.readAggregates(tx, "ОплатаПоRFC", { tenantId: TENANT, forUpdate: true });
      expect(storedAggregates[0]?.resources["Часы"]?.receipt.coefficient).toBe(150n);

      await store.appendMovements(tx, "ОплатаПоRFC", [
        ledgerMovementFixture({
          id: "50505050-5050-4050-8050-505050505062",
          entryKind: "reversal",
          reversalOf: movements[0]?.id ?? null,
          lineNumber: 2,
        }),
      ]);
      expect(await store.readMovements(tx, "ОплатаПоRFC", movements[0]?.recorder)).toHaveLength(2);

      // Unpost: remove recorder movements and drop the aggregate back to zero.
      await store.replaceRecorderMovements(tx, "ОплатаПоRFC", movements[0]?.recorder ?? ledgerMovementFixture().recorder, []);
      await store.applyAggregateChanges(tx, "ОплатаПоRFC", [{ key, aggregate: null }]);
      expect(await store.readMovements(tx, "ОплатаПоRFC", movements[0]?.recorder)).toHaveLength(0);
      expect(await store.readAggregates(tx, "ОплатаПоRFC", { tenantId: TENANT })).toHaveLength(0);
    });
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Fixture helpers used by both suites
// ---------------------------------------------------------------------------

function projectRow(project: Project): PgRow {
  return {
    id: project.id,
    tenant_id: project.tenantId,
    version: project.version,
    created_at: project.createdAt,
    updated_at: project.updatedAt,
    is_deleted: project.isDeleted,
    deleted_at: project.deletedAt,
    deleted_by: project.deletedBy,
    client_id: project.clientId,
    name: project.name,
    description: project.description,
    status: project.status,
    status_date: project.statusDate,
    posted: project.posted,
    agreed_hours: formatTestDecimal(project.budget.agreedHours),
    prepaid_hours: formatTestDecimal(project.budget.prepaidHours),
    budget_control_enabled: project.budget.controlEnabled,
    financial_approved: project.financialApproval.approved,
    approved_at: project.financialApproval.approvedAt,
    fin_controller_employee_id: project.financialApproval.finControllerEmployeeId,
    contract_id: project.contractId,
    organization_id: project.organizationId,
    contact_person_id: project.contactPersonId,
    author_employee_id: project.authorEmployeeId,
    responsible_employee_id: project.responsibleEmployeeId,
    initiator_client_employee_id: project.initiatorClientEmployeeId,
    basis_document_id: project.sourceDocumentId,
    is_internal: project.isInternal,
    required_date: project.requiredDate,
    initial_required_date: project.initialRequiredDate,
    signing_date: project.signingDate,
    next_contact_date: project.nextContactDate,
    source_ref: project.comment,
    source_uuid: project.sourceUuid,
    human_number: project.sourceCode,
  };
}

function formatTestDecimal(value: { coefficient: bigint; scale: number } | undefined): string {
  if (value === undefined) {
    return "";
  }
  const negative = value.coefficient < 0n;
  const digits = (negative ? -value.coefficient : value.coefficient).toString();
  const padded = digits.padStart(value.scale + 1, "0");
  if (value.scale === 0) {
    return `${negative ? "-" : ""}${digits}`;
  }
  return `${negative ? "-" : ""}${padded.slice(0, -value.scale)}.${padded.slice(-value.scale)}`;
}

function projectHistoryFixture(overrides: Partial<ProjectHistoryEntry> = {}): ProjectHistoryEntry {
  const project = projectFixture();
  const snapshot: ProjectHistorySnapshot = {
    status: project.status,
    statusDate: project.statusDate,
    posted: project.posted,
    name: project.name,
    description: project.description,
    clientId: project.clientId,
    contractId: project.contractId,
    organizationId: project.organizationId,
    contactPersonId: project.contactPersonId,
    authorEmployeeId: project.authorEmployeeId,
    responsibleEmployeeId: project.responsibleEmployeeId,
    finControllerEmployeeId: project.financialApproval.finControllerEmployeeId,
    initiatorClientEmployeeId: project.initiatorClientEmployeeId,
    executorEmployeeIds: project.executorEmployeeIds,
    systemIds: project.systemIds,
    isInternal: project.isInternal,
    financialApproved: project.financialApproval.approved,
    financialApprovalAt: project.financialApproval.approvedAt,
    agreedHours: formatTestDecimal(project.budget.agreedHours),
    prepaidHours: formatTestDecimal(project.budget.prepaidHours),
    budgetControlEnabled: project.budget.controlEnabled,
    requiredDate: project.requiredDate,
    initialRequiredDate: project.initialRequiredDate,
    signingDate: project.signingDate,
    nextContactDate: project.nextContactDate,
    sourceDocumentId: project.sourceDocumentId,
    sourceCode: project.sourceCode,
    sourceUuid: project.sourceUuid,
    comment: project.comment,
  };
  return {
    id: "a1a1a1a1-a1a1-41a1-81a1-a1a1a1a1a1a1",
    tenantId: TENANT,
    projectId: project.id,
    revision: 1,
    version: 1n,
    operation: "create",
    beforeStatus: null,
    afterStatus: project.status,
    actorId: ACTOR,
    occurredAt: NOW as never,
    snapshot,
    ...overrides,
  };
}

function rfcHistoryFixture(overrides: Partial<RfcHistoryEntry> = {}): RfcHistoryEntry {
  const rfc = rfcFixture();
  return {
    id: "b1b1b1b1-b1b1-41b1-81b1-b1b1b1b1b1b1",
    tenantId: TENANT,
    rfcId: rfc.id,
    revision: 1,
    version: 1n,
    operation: "create",
    beforeStatus: null,
    afterStatus: rfc.status,
    actorId: ACTOR,
    occurredAt: NOW as never,
    snapshot: {
      ...rfcFixture(),
      agreedHours: "4.50",
      prepaidHours: "0.00",
      executionTermDays: "5",
      status: rfc.status,
      statusDate: rfc.statusDate,
    } as RfcHistoryEntry["snapshot"],
    ...overrides,
  };
}

function taskHistoryFixture(overrides: Partial<TaskHistoryEntry> = {}): TaskHistoryEntry {
  const task = taskFixture();
  return {
    id: "c1c1c1c1-c1c1-41c1-81c1-c1c1c1c1c1c1",
    tenantId: TENANT,
    taskId: task.id,
    revision: 1,
    version: 1n,
    operation: "create-from-project",
    beforeStatus: null,
    afterStatus: task.status,
    actorId: ACTOR,
    occurredAt: NOW as never,
    snapshot: {
      ...task,
      plannedResponsibleMinutes: "60",
      plannedExecutorMinutes: "30",
      actualAuthorMinutes: "0",
      actualExecutorMinutes: "0",
      actualResponsibleMinutes: "0",
      clientTimeMinutes: "0",
      callLinks: [{ callId: "call-1", clientEmployeeId: null, startedAt: null, endedAt: null, durationMinutes: "5" }],
      workLines: [{ workTypeId: "setup", quantity: "1", minutes: "30" }],
    } as unknown as TaskHistoryEntry["snapshot"],
    paymentEligibility: {
      eligible: false,
      reason: "NOT_PAYABLE_STATUS",
      clientMinutes: "0",
      authorActualMinutes: "0",
      executorActualMinutes: "0",
      responsibleActualMinutes: "0",
      curatorActualMinutes: "0",
      updatedAt: NOW as never,
    },
    ...overrides,
  };
}

function taskEventFixture(overrides: Partial<TaskDomainEvent> = {}): TaskDomainEvent {
  return {
    id: "c2c2c2c2-c2c2-42c2-82c2-c2c2c2c2c2c2",
    tenantId: TENANT,
    taskId: taskFixture().id,
    type: "task.created",
    version: 1n,
    status: taskFixture().status,
    actorId: ACTOR,
    occurredAt: NOW as never,
    ...overrides,
  };
}

function problemLinkHistoryFixture(overrides: Partial<import("../../../../domain/src/problems/index").ProblemLinkHistoryEntry> = {}) {
  return {
    id: "d1d1d1d1-d1d1-41d1-81d1-d1d1d1d1d1d1",
    tenantId: TENANT,
    problemId: problemFixture().id,
    revision: 2,
    linkKind: "source" as const,
    change: "assigned" as const,
    previous: null,
    next: problemFixture().source,
    actorId: ACTOR,
    occurredAt: NOW as never,
    version: 2n,
    ...overrides,
  };
}

function problemHistoryFixture(overrides: Partial<ProblemHistoryEntry> = {}): ProblemHistoryEntry {
  const problem = problemFixture();
  return {
    id: "d2d2d2d2-d2d2-42d2-82d2-d2d2d2d2d2d2",
    tenantId: TENANT,
    problemId: problem.id,
    revision: 1,
    version: 1n,
    operation: "create",
    actorId: ACTOR,
    occurredAt: NOW as never,
    statusBefore: null,
    statusAfter: problem.status,
    before: null,
    after: { ...problem },
    ...overrides,
  };
}

function releaseHistoryFixture(overrides: Partial<ReleaseHistoryEntry> = {}): ReleaseHistoryEntry {
  const release = releaseFixture();
  const after = {
    ...release,
    version: "1",
    statusDates: release.statusDates,
  } as unknown as ReleaseHistoryEntry["after"];
  return {
    id: "f1f1f1f1-f1f1-41f1-81f1-f1f1f1f1f1f1",
    tenantId: TENANT,
    releaseId: release.id,
    revision: 1n,
    operation: "create",
    before: null,
    after,
    actorId: ACTOR,
    occurredAt: NOW as never,
    ...overrides,
  };
}

function assignmentHistoryFixture(overrides: Partial<ReleaseAssignmentHistoryEntry> = {}): ReleaseAssignmentHistoryEntry {
  return {
    id: "f2f2f2f2-f2f2-42f2-82f2-f2f2f2f2f2f2",
    tenantId: TENANT,
    basisKind: "task",
    basisId: taskFixture().id,
    clientId: CLIENT,
    systemId: SYSTEM,
    releaseId: releaseFixture().id,
    period: NOW as never,
    version: 1n,
    employeeId: EMPLOYEE,
    registrarId: releaseFixture().id,
    actorId: ACTOR,
    recordedAt: NOW as never,
    ...overrides,
  };
}

function workEntryHistoryFixture(overrides: Partial<WorkEntryHistoryEntry> = {}): WorkEntryHistoryEntry {
  const entry = workEntryFixture();
  return {
    id: "10101010-1010-4010-8010-101010101099",
    tenantId: TENANT,
    workEntryId: entry.id,
    sequence: 1,
    operation: "create",
    actorId: ACTOR,
    occurredAt: NOW as never,
    version: 1n,
    before: null,
    after: entry,
    ...overrides,
  };
}

function leaveHistoryFixture(overrides: Partial<LeaveHistoryEntry> = {}): LeaveHistoryEntry {
  return {
    id: "40404040-4040-4040-8040-404040404099",
    tenantId: TENANT,
    recordKind: "leave-request",
    recordId: leaveRequestFixture().id,
    sequence: 1,
    operation: "create",
    actorId: ACTOR,
    occurredAt: NOW as never,
    version: 1n,
    before: null,
    after: leaveRequestFixture(),
    ...overrides,
  };
}

function dailyWorkTimeFixture(): DailyWorkTimeRecord {
  return {
    id: "70707070-7070-4070-8070-707070707070",
    tenantId: TENANT,
    employeeId: EMPLOYEE,
    workDate: TODAY,
    plannedArrival: { kind: "time", time: "09:00" },
    plannedDeparture: { kind: "presence", presenceType: SCHEDULE_PRESENCE },
    recorderId: "recorder-1",
    sourceKey: "daily-time-key-1",
    recordedByActorId: ACTOR,
    version: 1n,
    createdAt: NOW as never,
    updatedAt: NOW as never,
  };
}

function attendanceFixture(): DailyAttendanceRecord {
  return {
    id: "80808080-8080-4080-8080-808080808080",
    tenantId: TENANT,
    employeeId: EMPLOYEE,
    workDate: TODAY,
    events: [{ at: NOW as never, presenceType: PRESENCE_EVENT, presencePlaceId: "office" }],
    recorderId: "recorder-1",
    sourceKey: "attendance-key-1",
    recordedByActorId: ACTOR,
    version: 1n,
    createdAt: NOW as never,
    updatedAt: NOW as never,
  };
}

function calendarFixture(): ProductionCalendarDayRecord {
  return {
    id: "90909090-9090-4090-8090-909090909090",
    tenantId: TENANT,
    date: TODAY,
    dayType: PRODUCTION_DAY,
    workingDay: true,
    week: "03",
    month: 1,
    quarter: 1,
    year: 2026,
    version: 1n,
    createdAt: NOW as never,
    updatedAt: NOW as never,
  };
}

function movementRow(movement: LedgerMovement): PgRow {
  const dimensions = movement.dimensions.map((dimension) => ({ name: dimension.name, type: dimension.type, id: dimension.id }));
  const resources: Record<string, string> = {};
  for (const [name, value] of Object.entries(movement.resources)) {
    resources[name] = formatTestDecimal(value);
  }
  const attributes: Record<string, string | null> = {};
  for (const [name, value] of Object.entries(movement.attributes)) {
    attributes[name] = value === null ? null : formatTestDecimal(value);
  }
  return {
    id: movement.id,
    tenant_id: movement.recorder.tenantId,
    register: movement.register,
    recorder_kind: movement.recorder.documentType,
    recorder_id: movement.recorder.id,
    line_number: movement.lineNumber,
    period: movement.period,
    dimensions: JSON.stringify(dimensions),
    resources: JSON.stringify(resources),
    attributes: JSON.stringify(attributes),
    entry_kind: movement.entryKind,
    reversal_of_id: movement.reversalOf,
    recorded_at: movement.recordedAt,
  };
}

function aggregateRow(aggregate: LedgerAggregate): PgRow {
  const dimensions = aggregate.dimensions.map((dimension) => ({ name: dimension.name, type: dimension.type, id: dimension.id }));
  const resources: Record<string, { receipt: string; expense: string }> = {};
  for (const [name, value] of Object.entries(aggregate.resources)) {
    resources[name] = { receipt: formatTestDecimal(value.receipt), expense: formatTestDecimal(value.expense) };
  }
  return {
    tenant_id: aggregate.tenantId,
    register: aggregate.register,
    period: aggregate.period,
    dimensions: JSON.stringify(dimensions),
    resources: JSON.stringify(resources),
    net_line_count: aggregate.netLineCount,
  };
}

function pgClientAdapter(client: Client): PgClient {
  const executor = (): PgExecutor => ({
    query: async <TRow extends PgRow = PgRow>(sql: string, params: readonly unknown[] = []) => {
      const result = await client.query(sql, params as unknown[]);
      return { rows: result.rows as TRow[], rowCount: result.rowCount };
    },
  });
  return {
    connect: async (): Promise<PgConnection> => ({
      ...executor(),
      begin: async (): Promise<PgTransaction> => {
        await client.query("BEGIN");
        return {
          ...executor(),
          commit: async () => {
            await client.query("COMMIT");
          },
          rollback: async () => {
            await client.query("ROLLBACK");
          },
        };
      },
      close: async () => undefined,
    }),
  };
}
