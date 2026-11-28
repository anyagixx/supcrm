import { describe, expect, test } from "bun:test";
import { toUtcTimestamp, type Clock } from "../../../data/src/foundation/index";
import {
  PLAN_FACT_STATUS_GROUPS,
  TIME_TRACKING_LOG_MARKERS,
  TIME_TRACKING_PARITY_NOTES,
  TIME_TRACKING_PERMISSIONS,
  TimeTrackingError,
  WORK_ENTRY_MAX_MINUTES,
  WORKLOAD_STATUS_FACTORS,
  computePlanFact,
  computePlannedExecutorUnits,
  computeWorkload,
  createInMemoryTimeTrackingClientPort,
  createInMemoryTimeTrackingEmployeePort,
  createInMemoryTimeTrackingProjectPort,
  createInMemoryTimeTrackingReleasePort,
  createInMemoryTimeTrackingStore,
  createInMemoryTimeTrackingTaskPort,
  createSequentialTimeTrackingIdGenerator,
  createTimeTracking,
  isTimeTrackingError,
  projectWorkEntry,
  resolveWorkloadFactor,
  type CreateWorkEntryInput,
  type InMemoryTimeTrackingStore,
  type ListWorkEntriesFilter,
  type TimeTrackingActor,
  type TimeTrackingDependencies,
  type TimeTrackingTaskPort,
  type TimeTrackingTaskReference,
  type TimeTrackingTransaction,
  type TimeTrackingTransactionManager,
  type UpsertWorkEntryInput,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TENANT = "tenant-1";
const CP1 = "client-1";
const CP2 = "client-2";
const PROJECT1 = "project-1";
const PROJECT2 = "project-2";
const REL1 = "release-1";
const EMP1 = "emp-author";
const EMP2 = "emp-manager";
const EMP_ADMIN = "emp-admin";
const NOW = "2026-11-28T09:00:00.000Z";
const DAY = "2026-11-28T00:00:00.000Z";
const DAY_END = "2026-11-29T00:00:00.000Z";

function uuid(sequence: number): string {
  return `11111111-1111-4111-8111-${String(sequence).padStart(12, "0")}`;
}

function task(
  overrides: Partial<TimeTrackingTaskReference> &
    Pick<TimeTrackingTaskReference, "taskId" | "clientId" | "status">,
): TimeTrackingTaskReference {
  return Object.freeze({
    projectId: null,
    sourceNumber: null,
    name: overrides.taskId,
    responsibleEmployeeId: EMP1,
    executorEmployeeId: EMP1,
    authorEmployeeId: EMP1,
    plannedResponsibleMinutes: 0n,
    plannedExecutorMinutes: 0n,
    actualResponsibleMinutes: 0n,
    actualExecutorMinutes: 0n,
    actualAuthorMinutes: 0n,
    clientTimeMinutes: 0n,
    isDeleted: false,
    ...overrides,
  });
}

const BASE_TASKS: readonly TimeTrackingTaskReference[] = Object.freeze([
  task({
    taskId: "task-in-work",
    clientId: CP1,
    projectId: PROJECT1,
    sourceNumber: "Р-2026-0001",
    name: "Work entry task",
    status: "ВРаботе",
    plannedResponsibleMinutes: 120n,
    plannedExecutorMinutes: 300n,
    actualAuthorMinutes: 5n,
  }),
  task({
    taskId: "task-testing",
    clientId: CP1,
    projectId: PROJECT1,
    sourceNumber: "Р-2026-0002",
    name: "Testing task",
    status: "Тестирование",
    plannedResponsibleMinutes: 150n,
    plannedExecutorMinutes: 150n,
    actualResponsibleMinutes: 0n,
    actualExecutorMinutes: 90n,
    actualAuthorMinutes: 10n,
  }),
  task({
    taskId: "task-done",
    clientId: CP2,
    sourceNumber: "Р-2026-0003",
    name: "Done task",
    status: "Сделано",
    responsibleEmployeeId: EMP2,
    executorEmployeeId: EMP2,
    authorEmployeeId: EMP2,
    plannedExecutorMinutes: 60n,
    actualResponsibleMinutes: 60n,
    actualExecutorMinutes: 120n,
    actualAuthorMinutes: 10n,
    clientTimeMinutes: 200n,
  }),
  task({
    taskId: "task-draft",
    clientId: CP1,
    projectId: PROJECT2,
    name: "Draft task",
    status: "Черновик",
    plannedExecutorMinutes: 999n,
  }),
  task({
    taskId: "task-approved",
    clientId: CP1,
    name: "Approved task",
    status: "ОдобреннаНаТесте",
    responsibleEmployeeId: EMP2,
    executorEmployeeId: EMP2,
    authorEmployeeId: EMP2,
    plannedExecutorMinutes: 30n,
    actualResponsibleMinutes: 15n,
    actualExecutorMinutes: 45n,
    actualAuthorMinutes: 5n,
  }),
  task({
    taskId: "task-at-client",
    clientId: CP1,
    name: "At-client task",
    status: "УКлиента",
    responsibleEmployeeId: EMP2,
    executorEmployeeId: EMP2,
    authorEmployeeId: EMP2,
    plannedExecutorMinutes: 30n,
    actualResponsibleMinutes: 30n,
    actualExecutorMinutes: 60n,
    actualAuthorMinutes: 5n,
  }),
  task({
    taskId: "task-deleted",
    clientId: CP1,
    name: "Deleted task",
    status: "ВРаботе",
    responsibleEmployeeId: EMP2,
    executorEmployeeId: EMP2,
    authorEmployeeId: EMP2,
    plannedExecutorMinutes: 60n,
    isDeleted: true,
  }),
]);

const CLIENT_IDS = Object.freeze([CP1, CP2]);
const EMPLOYEE_IDS = Object.freeze([
  EMP1,
  EMP2,
  EMP_ADMIN,
]);
const PROJECTS = Object.freeze([
  Object.freeze({ projectId: PROJECT1, clientId: CP1, name: "Project One" }),
  Object.freeze({ projectId: PROJECT2, clientId: CP1, name: "Project Two" }),
]);
const RELEASES = Object.freeze([
  Object.freeze({ releaseId: REL1, clientId: CP1, taskId: "task-in-work" }),
]);

// ---------------------------------------------------------------------------
// Actors
// ---------------------------------------------------------------------------

function internalActor(
  employeeId: string,
  roles: readonly string[],
  permissions: readonly string[] = [],
): TimeTrackingActor {
  return Object.freeze({
    id: `user-${employeeId}`,
    kind: "internal" as const,
    employerId: TENANT,
    employeeId,
    roles: Object.freeze([...roles]),
    permissions: Object.freeze([...permissions]),
  });
}

function clientActor(clientId: string): TimeTrackingActor {
  return Object.freeze({
    id: `client-user-${clientId}`,
    kind: "client" as const,
    employerId: clientId,
    employeeId: null,
    roles: Object.freeze(["client_viewer"]),
    permissions: Object.freeze([]),
  });
}

const AUTHOR = internalActor(EMP1, ["executor"]);
const MANAGER = internalActor(EMP2, ["manager"]);
const AUDITOR = internalActor(EMP1, ["auditor"]);
const ADMIN = internalActor(EMP_ADMIN, ["administrator"]);
const VIEWER = internalActor(EMP1, ["viewer"]);

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface MutableTaskPort extends TimeTrackingTaskPort {
  readonly setClient: (taskId: string, clientId: string) => void;
  readonly setStatus: (taskId: string, status: TimeTrackingTaskReference["status"]) => void;
  readonly setPlannedExecutorMinutes: (
    taskId: string,
    minutes: bigint,
  ) => void;
}

function createMutableTaskPort(
  tasks: readonly TimeTrackingTaskReference[],
): MutableTaskPort {
  const records = tasks.map((record) => ({ ...record }));
  const byId = (taskId: string) => records.find((record) => record.taskId === taskId);
  return Object.freeze({
    get: async (input: { readonly tenantId: string; readonly taskId: string }) => {
      void input.tenantId;
      const record = byId(input.taskId);
      return record === undefined ? null : Object.freeze({ ...record });
    },
    listByExecutor: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }) => {
      void input.tenantId;
      return Object.freeze(
        records
          .filter((record) => record.executorEmployeeId === input.employeeId)
          .map((record) => Object.freeze({ ...record })),
      );
    },
    listByClient: async (input: {
      readonly tenantId: string;
      readonly clientId: string;
    }) => {
      void input.tenantId;
      return Object.freeze(
        records
          .filter((record) => record.clientId === input.clientId)
          .map((record) => Object.freeze({ ...record })),
      );
    },
    setClient: (taskId: string, clientId: string) => {
      const record = byId(taskId);
      if (record !== undefined) {
        record.clientId = clientId;
      }
    },
    setStatus: (
      taskId: string,
      status: TimeTrackingTaskReference["status"],
    ) => {
      const record = byId(taskId);
      if (record !== undefined) {
        record.status = status;
      }
    },
    setPlannedExecutorMinutes: (taskId: string, minutes: bigint) => {
      const record = byId(taskId);
      if (record !== undefined) {
        record.plannedExecutorMinutes = minutes;
      }
    },
  });
}

interface Harness {
  readonly store: InMemoryTimeTrackingStore;
  readonly logs: string[];
  readonly tasks: MutableTaskPort;
  readonly service: ReturnType<typeof createTimeTracking>;
  readonly clock: Clock;
  readonly setNow: (iso: string) => void;
}

interface HarnessOptions {
  readonly tasks?: readonly TimeTrackingTaskReference[];
  readonly transactions?: TimeTrackingTransactionManager;
  readonly now?: string;
}

function createHarness(options: HarnessOptions = {}): Harness {
  const logs: string[] = [];
  let nowIso = options.now ?? NOW;
  const clock: Clock = Object.freeze({
    now: () => new Date(nowIso),
  });
  const store = createInMemoryTimeTrackingStore({
    logger: Object.freeze({
      info: (message: string) => {
        logs.push(message);
      },
    }),
  });
  const tasks = createMutableTaskPort(options.tasks ?? BASE_TASKS);
  const dependencies: TimeTrackingDependencies = {
    transactions: options.transactions ?? store,
    clock,
    logger: Object.freeze({
      info: (message: string) => {
        logs.push(message);
      },
    }),
    ids: createSequentialTimeTrackingIdGenerator("ttw"),
    tasks,
    employees: createInMemoryTimeTrackingEmployeePort(
      EMPLOYEE_IDS.map((employeeId) => ({ employeeId })),
    ),
    clients: createInMemoryTimeTrackingClientPort(CLIENT_IDS),
    projects: createInMemoryTimeTrackingProjectPort(PROJECTS),
    releases: createInMemoryTimeTrackingReleasePort(RELEASES),
  };
  return {
    store,
    logs,
    tasks,
    service: createTimeTracking(dependencies),
    clock,
    setNow: (iso: string) => {
      nowIso = iso;
    },
  };
}

function entryInput(
  overrides: Partial<CreateWorkEntryInput> = {},
): CreateWorkEntryInput {
  return {
    period: toUtcTimestamp(NOW),
    taskId: "task-in-work",
    clientId: CP1,
    minutes: 30n,
    name: "Work entry",
    description: "Secret description",
    sourceIdentifier: uuid(1),
    ...overrides,
  };
}

async function expectError(
  promise: Promise<unknown>,
  code: TimeTrackingError["code"],
): Promise<TimeTrackingError> {
  try {
    await promise;
  } catch (error) {
    expect(isTimeTrackingError(error)).toBe(true);
    const typed = error as TimeTrackingError;
    expect(typed.code).toBe(code);
    return typed;
  }
  throw new Error(`Expected ${code}, but the promise resolved.`);
}

// ---------------------------------------------------------------------------
// Work entry aggregate
// ---------------------------------------------------------------------------

describe("work entries", () => {
  test("create stores periodic UTC timestamp, author, task, client and version", async () => {
    const harness = createHarness();
    const result = await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      period: toUtcTimestamp("2026-11-28T09:15:30.789Z"),
      minutes: 45n,
      hidden: true,
    });

    expect(result.changed).toBe(true);
    expect(result.workEntry.period).toBe(toUtcTimestamp("2026-11-28T09:15:30.000Z"));
    expect(result.workEntry.authorEmployeeId).toBe(EMP1);
    expect(result.workEntry.taskId).toBe("task-in-work");
    expect(result.workEntry.clientId).toBe(CP1);
    expect(result.workEntry.minutes).toBe(45n);
    expect(result.workEntry.hidden).toBe(true);
    expect(result.workEntry.version).toBe(1n);
    expect(result.workEntry.isDeleted).toBe(false);
    expect(result.workEntry.redactedFields).toEqual([]);
    expect(result.history?.sequence).toBe(1);
    expect(result.history?.operation).toBe("create");
    expect(result.history?.before).toBeNull();
    expect(result.history?.after.minutes).toBe(45n);
    expect(harness.store.snapshot().workEntries).toHaveLength(1);
  });

  test("create defaults period to the clock and minutes to one", async () => {
    const harness = createHarness({ now: "2026-11-28T12:34:56.700Z" });
    const result = await harness.service.workEntries.create(AUTHOR, {
      taskId: "task-in-work",
      clientId: CP1,
      description: "Default work",
    });
    expect(result.workEntry.period).toBe(toUtcTimestamp("2026-11-28T12:34:56.000Z"));
    expect(result.workEntry.minutes).toBe(1n);
    expect(result.workEntry.hidden).toBe(false);
    expect(result.workEntry.sourceIdentifier).toBe(
      "00000000-0000-4000-8000-000000000001",
    );
  });

  test("create rejects non-whole and out-of-range minutes", async () => {
    const harness = createHarness();
    await expectError(
      harness.service.workEntries.create(AUTHOR, {
        ...entryInput(),
        minutes: 1.5,
      }),
      "TIMEWORKTRACKING_INVALID_INPUT",
    );
    await expectError(
      harness.service.workEntries.create(AUTHOR, {
        ...entryInput(),
        minutes: -1,
      }),
      "TIMEWORKTRACKING_INVALID_INPUT",
    );
    await expectError(
      harness.service.workEntries.create(AUTHOR, {
        ...entryInput(),
        minutes: WORK_ENTRY_MAX_MINUTES + 1n,
      }),
      "TIMEWORKTRACKING_INVALID_INPUT",
    );
  });

  test("create rejects invalid time-of-day and cannot write for another employee", async () => {
    const harness = createHarness();
    await expectError(
      harness.service.workEntries.create(AUTHOR, {
        ...entryInput(),
        startTime: "25:00",
      }),
      "TIMEWORKTRACKING_INVALID_INPUT",
    );
    const actorWithoutEmployee = Object.freeze({
      ...internalActor(EMP2, ["executor"]),
      employeeId: null,
    });
    await expectError(
      harness.service.workEntries.create(actorWithoutEmployee, entryInput()),
      "TIMEWORKTRACKING_INVALID_INPUT",
    );
  });

  test("task-linked entry refuses a client that differs from the task client", async () => {
    const harness = createHarness();
    await expectError(
      harness.service.workEntries.create(AUTHOR, {
        ...entryInput(),
        clientId: CP2,
      }),
      "TIMEWORKTRACKING_INVALID_INPUT",
    );
  });

  test("unknown task, client and employee references are typed", async () => {
    const harness = createHarness();
    await expectError(
      harness.service.workEntries.create(AUTHOR, {
        ...entryInput(),
        taskId: "missing-task",
      }),
      "TIMEWORKTRACKING_UNKNOWN_REFERENCE",
    );
    await expectError(
      harness.service.workEntries.create(AUTHOR, {
        ...entryInput(),
        taskId: null,
        clientId: "missing-client",
      }),
      "TIMEWORKTRACKING_UNKNOWN_REFERENCE",
    );
    await expectError(
      harness.service.workEntries.create(
        internalActor("missing-employee", ["executor"]),
        entryInput(),
      ),
      "TIMEWORKTRACKING_UNKNOWN_REFERENCE",
    );
  });

  test("update increments version, keeps author/source and appends a snapshot", async () => {
    const harness = createHarness();
    const created = await harness.service.workEntries.create(AUTHOR, entryInput());
    const updated = await harness.service.workEntries.update(AUTHOR, {
      workEntryId: created.workEntry.id,
      expectedVersion: 1n,
      patch: {
        minutes: 90n,
        comment: undefined,
      } as never,
    });
    expect(updated.changed).toBe(true);
    expect(updated.workEntry.version).toBe(2n);
    expect(updated.workEntry.minutes).toBe(90n);
    expect(updated.workEntry.authorEmployeeId).toBe(EMP1);
    expect(updated.workEntry.sourceIdentifier).toBe(uuid(1));
    expect(updated.history?.sequence).toBe(2);
    expect(updated.history?.operation).toBe("update");
    expect(updated.history?.before?.minutes).toBe(30n);
    expect(updated.history?.after.minutes).toBe(90n);
    const history = await harness.service.workEntries.history(
      AUTHOR,
      created.workEntry.id,
    );
    expect(history).toHaveLength(2);
    expect(history[0]?.version).toBe(1n);
    expect(history[1]?.version).toBe(2n);
  });

  test("update is a no-op when the patch changes nothing", async () => {
    const harness = createHarness();
    const created = await harness.service.workEntries.create(AUTHOR, entryInput());
    const replay = await harness.service.workEntries.update(AUTHOR, {
      workEntryId: created.workEntry.id,
      expectedVersion: 1n,
      patch: { minutes: 30n },
    });
    expect(replay.changed).toBe(false);
    expect(replay.history).toBeNull();
    expect(replay.workEntry.version).toBe(1n);
  });

  test("update enforces the dump's two-day period guard", async () => {
    const harness = createHarness({
      now: "2026-11-01T10:00:00.000Z",
    });
    const created = await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      period: toUtcTimestamp("2026-11-01T10:00:00.000Z"),
    });
    const within = await harness.service.workEntries.update(AUTHOR, {
      workEntryId: created.workEntry.id,
      expectedVersion: 1n,
      patch: { period: toUtcTimestamp("2026-11-03T10:00:00.000Z") },
    });
    expect(within.workEntry.period).toBe(toUtcTimestamp("2026-11-03T10:00:00.000Z"));
    await expectError(
      harness.service.workEntries.update(AUTHOR, {
        workEntryId: created.workEntry.id,
        expectedVersion: 2n,
        patch: { period: toUtcTimestamp("2026-11-05T10:00:01.000Z") },
      }),
      "TIMEWORKTRACKING_INVALID_INPUT",
    );
  });

  test("only the author (or user:manage) may update", async () => {
    const harness = createHarness();
    const created = await harness.service.workEntries.create(AUTHOR, entryInput());
    const denial = await expectError(
      harness.service.workEntries.update(MANAGER, {
        workEntryId: created.workEntry.id,
        expectedVersion: 1n,
        patch: { minutes: 60n },
      }),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
    expect(denial.cause).toBe("author-only");
    const adminUpdate = await harness.service.workEntries.update(ADMIN, {
      workEntryId: created.workEntry.id,
      expectedVersion: 1n,
      patch: { minutes: 60n },
    });
    expect(adminUpdate.workEntry.minutes).toBe(60n);
  });

  test("a task in status Сделано locks its work entries unless user:manage", async () => {
    const harness = createHarness();
    const created = await harness.service.workEntries.create(
      internalActor(EMP2, ["executor"]),
      {
        ...entryInput(),
        taskId: "task-done",
        clientId: CP2,
        sourceIdentifier: uuid(2),
      },
    );
    const denial = await expectError(
      harness.service.workEntries.update(
        internalActor(EMP2, ["executor"]),
        {
          workEntryId: created.workEntry.id,
          expectedVersion: 1n,
          patch: { minutes: 90n },
        },
      ),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
    expect(denial.cause).toBe("task-locked");
    const adminUpdate = await harness.service.workEntries.update(ADMIN, {
      workEntryId: created.workEntry.id,
      expectedVersion: 1n,
      patch: { minutes: 90n },
    });
    expect(adminUpdate.workEntry.minutes).toBe(90n);
  });

  test("soft delete removes the entry from reads, lists and aggregates but keeps history", async () => {
    const harness = createHarness();
    const created = await harness.service.workEntries.create(AUTHOR, entryInput());
    const deleted = await harness.service.workEntries.softDelete(AUTHOR, {
      workEntryId: created.workEntry.id,
      expectedVersion: 1n,
    });
    expect(deleted.workEntry.isDeleted).toBe(true);
    expect(deleted.workEntry.version).toBe(2n);
    expect(deleted.history?.operation).toBe("soft-delete");
    await expectError(
      harness.service.workEntries.get(AUTHOR, created.workEntry.id),
      "TIMEWORKTRACKING_NOT_FOUND",
    );
    const visible = await harness.service.workEntries.list(AUTHOR);
    expect(visible).toHaveLength(0);
    const all = await harness.service.workEntries.list(AUTHOR, {
      includeDeleted: true,
    });
    expect(all).toHaveLength(1);
    const history = await harness.service.workEntries.history(
      AUTHOR,
      created.workEntry.id,
    );
    expect(history.map((entry) => entry.operation)).toEqual([
      "create",
      "soft-delete",
    ]);
  });

  test("version conflicts are typed for update and delete", async () => {
    const harness = createHarness();
    const created = await harness.service.workEntries.create(AUTHOR, entryInput());
    await harness.service.workEntries.update(AUTHOR, {
      workEntryId: created.workEntry.id,
      expectedVersion: 1n,
      patch: { minutes: 60n },
    });
    await expectError(
      harness.service.workEntries.update(AUTHOR, {
        workEntryId: created.workEntry.id,
        expectedVersion: 1n,
        patch: { minutes: 10n },
      }),
      "TIMEWORKTRACKING_VERSION_CONFLICT",
    );
    await expectError(
      harness.service.workEntries.softDelete(AUTHOR, {
        workEntryId: created.workEntry.id,
        expectedVersion: 1n,
      }),
      "TIMEWORKTRACKING_VERSION_CONFLICT",
    );
  });

  test("history is append-only and rejects duplicate sequences", async () => {
    const harness = createHarness();
    const created = await harness.service.workEntries.create(AUTHOR, entryInput());
    const history = await harness.service.workEntries.history(
      AUTHOR,
      created.workEntry.id,
    );
    const first = history[0];
    expect(first).toBeDefined();
    await expectError(
      harness.store.run(async (transaction: TimeTrackingTransaction) => {
        await transaction.workEntryHistory.append(
          Object.freeze({
            ...first!,
            id: "history-duplicate",
          }),
        );
      }),
      "TIMEWORKTRACKING_VERSION_CONFLICT",
    );
  });
});

// ---------------------------------------------------------------------------
// Hidden-record semantics
// ---------------------------------------------------------------------------

describe("hidden records", () => {
  test("hidden entries stay visible only to their author", async () => {
    const harness = createHarness();
    const hidden = await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      hidden: true,
    });
    const authorView = await harness.service.workEntries.get(
      AUTHOR,
      hidden.workEntry.id,
    );
    expect(authorView.hidden).toBe(true);
    await expectError(
      harness.service.workEntries.get(MANAGER, hidden.workEntry.id),
      "TIMEWORKTRACKING_NOT_FOUND",
    );
    const managerList = await harness.service.workEntries.list(MANAGER);
    expect(managerList).toHaveLength(0);
    const authorList = await harness.service.workEntries.list(AUTHOR);
    expect(authorList).toHaveLength(1);

    const visible = await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      sourceIdentifier: uuid(2),
    });
    const managerListWithVisible = await harness.service.workEntries.list(
      MANAGER,
    );
    expect(managerListWithVisible.map((entry) => entry.id)).toEqual([
      visible.workEntry.id,
    ]);
    await expectError(
      harness.service.workEntries.update(MANAGER, {
        workEntryId: hidden.workEntry.id,
        expectedVersion: 1n,
        patch: { hidden: false },
      }),
      "TIMEWORKTRACKING_NOT_FOUND",
    );
  });

  test("hidden entries never reach client views or daily totals", async () => {
    const harness = createHarness();
    await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      hidden: true,
      minutes: 50n,
    });
    await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      sourceIdentifier: uuid(2),
      minutes: 20n,
    });
    const clientList = await harness.service.workEntries.list(clientActor(CP1));
    expect(clientList).toHaveLength(1);
    expect(clientList[0]?.minutes).toBeNull();
    const report = await harness.service.dailyReports.generate(AUTHOR, {
      reportDate: toUtcTimestamp(DAY),
    });
    expect(report.report.totalSpentMinutes).toBe(20n);
  });
});

// ---------------------------------------------------------------------------
// Daily reports
// ---------------------------------------------------------------------------

describe("daily reports", () => {
  test("generates one line per task with whole-minute totals", async () => {
    const harness = createHarness();
    await harness.service.workEntries.create(AUTHOR, entryInput({ minutes: 30n }));
    await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      sourceIdentifier: uuid(2),
      minutes: 45n,
    });
    await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      sourceIdentifier: uuid(3),
      taskId: "task-testing",
      minutes: 60n,
    });

    const result = await harness.service.dailyReports.generate(AUTHOR, {
      reportDate: toUtcTimestamp(DAY),
    });
    expect(result.created).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.report.reportDate).toBe(toUtcTimestamp(DAY));
    expect(result.report.lineCount).toBe(2);
    expect(result.report.totalSpentMinutes).toBe(135n);
    expect(result.report.totalPlanMinutes).toBe(570n);
    expect(result.report.totalFactMinutes).toBe(105n);
    const line = result.report.lines.find(
      (candidate) => candidate.taskId === "task-in-work",
    );
    expect(line?.spentMinutes).toBe(75n);
    expect(line?.taskNumber).toBe("Р-2026-0001");
    expect(line?.taskName).toBe("Work entry task");
    expect(line?.planMinutes).toBe(420n);
    expect(line?.factMinutes).toBe(5n);
    expect(line?.comment).toBe("Secret description");
  });

  test("replay is idempotent and regeneration replaces lines without duplicates", async () => {
    const harness = createHarness();
    const first = await harness.service.workEntries.create(AUTHOR, entryInput());
    const initial = await harness.service.dailyReports.generate(AUTHOR, {
      reportDate: toUtcTimestamp(DAY),
    });
    const replay = await harness.service.dailyReports.generate(AUTHOR, {
      reportDate: toUtcTimestamp(DAY),
    });
    expect(replay.created).toBe(false);
    expect(replay.changed).toBe(false);
    expect(replay.report.id).toBe(initial.report.id);
    expect(replay.report.version).toBe(1n);
    expect(harness.store.snapshot().dailyReports).toHaveLength(1);

    await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      sourceIdentifier: uuid(2),
      minutes: 30n,
      period: toUtcTimestamp("2026-11-28T15:00:00.000Z"),
    });
    const regenerated = await harness.service.dailyReports.generate(AUTHOR, {
      reportDate: toUtcTimestamp(DAY),
    });
    expect(regenerated.created).toBe(false);
    expect(regenerated.changed).toBe(true);
    expect(regenerated.report.id).toBe(initial.report.id);
    expect(regenerated.report.version).toBe(2n);
    expect(regenerated.report.lineCount).toBe(1);
    expect(regenerated.report.totalSpentMinutes).toBe(60n);
    expect(harness.store.snapshot().dailyReports).toHaveLength(1);
    void first;
  });

  test("keys reports by employee and UTC day", async () => {
    const harness = createHarness();
    await harness.service.workEntries.create(AUTHOR, entryInput());
    await harness.service.workEntries.create(
      internalActor(EMP2, ["executor"]),
      {
        ...entryInput(),
        clientId: CP2,
        taskId: "task-done",
        sourceIdentifier: uuid(2),
        minutes: 60n,
        period: toUtcTimestamp("2026-11-29T01:00:00.000Z"),
      },
    );
    const first = await harness.service.dailyReports.generate(AUTHOR, {
      reportDate: toUtcTimestamp(DAY),
    });
    const nextDay = await harness.service.dailyReports.generate(AUTHOR, {
      reportDate: toUtcTimestamp(DAY_END),
    });
    const secondEmployee = await harness.service.dailyReports.generate(
      internalActor(EMP2, ["executor"]),
      { reportDate: toUtcTimestamp(DAY_END) },
    );
    expect(first.report.totalSpentMinutes).toBe(30n);
    expect(nextDay.report.totalSpentMinutes).toBe(0n);
    expect(secondEmployee.report.totalSpentMinutes).toBe(60n);
    expect(first.report.id).not.toBe(nextDay.report.id);
    expect(first.report.id).not.toBe(secondEmployee.report.id);
  });

  test("includes task-less entries as a separate line", async () => {
    const harness = createHarness();
    await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      taskId: null,
      name: "No task work",
      minutes: 15n,
    });
    const report = await harness.service.dailyReports.generate(AUTHOR, {
      reportDate: toUtcTimestamp(DAY),
    });
    expect(report.report.lineCount).toBe(1);
    expect(report.report.lines[0]?.taskId).toBeNull();
    expect(report.report.lines[0]?.taskName).toBe("No task work");
    expect(report.report.lines[0]?.planMinutes).toBe(0n);
    expect(report.report.lines[0]?.factMinutes).toBe(0n);
    expect(report.report.totalSpentMinutes).toBe(15n);
  });

  test("other employees' reports require payroll:read", async () => {
    const harness = createHarness();
    await harness.service.workEntries.create(AUTHOR, entryInput());
    await expectError(
      harness.service.dailyReports.generate(MANAGER, {
        employeeId: EMP1,
        reportDate: toUtcTimestamp(DAY),
      }),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
    const audit = await harness.service.dailyReports.generate(AUDITOR, {
      employeeId: EMP1,
      reportDate: toUtcTimestamp(DAY),
    });
    expect(audit.report.employeeId).toBe(EMP1);
    await expectError(
      harness.service.dailyReports.list(MANAGER),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
    const auditList = await harness.service.dailyReports.list(AUDITOR);
    expect(auditList).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Plan/fact formulas and workload
// ---------------------------------------------------------------------------

describe("confirmed formulas", () => {
  test("exposes the exact status-specific factor table", () => {
    expect(WORKLOAD_STATUS_FACTORS).toEqual({
      Черновик: null,
      ПостановкаЗадачи: null,
      ТребуютсяУточнения: 300,
      ВРаботе: 60,
      Тестирование: 300,
      Выполняется: null,
      Проверена: null,
      УКлиента: 300,
      ОдобреннаНаТесте: null,
      Сделано: null,
      Закрыто: null,
      Аннулирована: null,
    });
    const inWork = resolveWorkloadFactor("ВРаботе");
    expect(inWork.ok).toBe(true);
    if (inWork.ok) {
      expect(inWork.factor).toBe(60);
    }
    const testing = resolveWorkloadFactor("Тестирование");
    expect(testing.ok).toBe(true);
    if (testing.ok) {
      expect(testing.factor).toBe(300);
    }
  });

  test("missing factors are typed results, never silent fallbacks", () => {
    const missing = resolveWorkloadFactor("Черновик");
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.code).toBe("TIMEWORKTRACKING_MISSING_FACTOR");
      expect(missing.factor).toBeNull();
      expect(missing.includedInWorkload).toBe(false);
    }
    expect(() => resolveWorkloadFactor("Неизвестный")).toThrow(
      TimeTrackingError,
    );
  });

  test("workload divides by 60/300 then by 15 and rounds to five decimals", () => {
    const computation = computeWorkload([
      {
        taskId: "task-in-work",
        status: "ВРаботе",
        plannedExecutorMinutes: 300n,
      },
      {
        taskId: "task-testing",
        status: "Тестирование",
        plannedExecutorMinutes: 150n,
      },
      {
        taskId: "task-draft",
        status: "Черновик",
        plannedExecutorMinutes: 999n,
      },
    ]);
    expect(computation.weightedUnits).toBe(1650n);
    expect(computation.denominator).toBe(4500n);
    expect(computation.workload).toBe("0.36667");
    expect(computation.taskCount).toBe(2);
    expect(computation.plannedMinutes).toBe(450n);
    expect(computation.skipped).toHaveLength(1);
    expect(computation.skipped[0]?.ok).toBe(false);
    expect(computation.skipped[0]?.status).toBe("Черновик");

    const single = computeWorkload([
      {
        taskId: "one-hour",
        status: "ВРаботе",
        plannedExecutorMinutes: 60n,
      },
    ]);
    expect(single.workload).toBe("0.06667");
    expect(
      computeWorkload([
        { taskId: "zero", status: "УКлиента", plannedExecutorMinutes: 0n },
      ]).workload,
    ).toBe("0.00000");
  });

  test("plan/fact projection divides planned executor time by the confirmed factor", async () => {
    const pure = computePlannedExecutorUnits([
      {
        taskId: "task-in-work",
        status: "ВРаботе",
        plannedExecutorMinutes: 300n,
      },
      {
        taskId: "task-testing",
        status: "Тестирование",
        plannedExecutorMinutes: 150n,
      },
      {
        taskId: "task-draft",
        status: "Черновик",
        plannedExecutorMinutes: 999n,
      },
    ]);
    expect(pure.contributions.map((entry) => entry.normalizedUnits)).toEqual([
      "5.00000",
      "0.50000",
      null,
    ]);
    expect(pure.contributions[2]?.missingFactor).toBe(true);
    expect(pure.plannedExecutorUnits).toBe("5.50000");
    expect(pure.workload).toBe("0.36667");
    expect(pure.taskCount).toBe(2);
    expect(pure.missingFactorCount).toBe(1);

    const harness = createHarness();
    const projection = await harness.service.planFact.projectPlannedExecutor(
      AUTHOR,
      { taskIds: ["task-in-work", "task-testing", "task-draft"] },
    );
    expect(projection.plannedExecutorUnits).toBe("5.50000");
    expect(projection.missingFactorCount).toBe(1);
    await expectError(
      harness.service.planFact.projectPlannedExecutor(clientActor(CP1), {
        taskIds: ["task-in-work"],
      }),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
  });

  test("plan/fact uses the exact status groups and /60 hour conversion", () => {
    expect(PLAN_FACT_STATUS_GROUPS.planResponsible).toEqual([
      "ВРаботе",
      "ПостановкаЗадачи",
      "ТребуютсяУточнения",
      "Тестирование",
    ]);
    expect(PLAN_FACT_STATUS_GROUPS.planExecutor).toEqual([
      "ВРаботе",
      "ПостановкаЗадачи",
      "ТребуютсяУточнения",
    ]);
    expect(PLAN_FACT_STATUS_GROUPS.factResponsible).toEqual([
      "ОдобреннаНаТесте",
      "Проверена",
      "УКлиента",
    ]);
    expect(PLAN_FACT_STATUS_GROUPS.factExecutor).toEqual([
      "Тестирование",
      "ОдобреннаНаТесте",
      "Проверена",
      "УКлиента",
    ]);

    const totals = computePlanFact([
      BASE_TASKS[0]!,
      BASE_TASKS[1]!,
      BASE_TASKS[2]!,
      task({
        taskId: "deleted",
        clientId: CP1,
        status: "ВРаботе",
        plannedExecutorMinutes: 999n,
        isDeleted: true,
      }),
    ]);
    expect(totals.taskCount).toBe(3);
    expect(totals.planResponsibleMinutes).toBe(270n);
    expect(totals.planExecutorMinutes).toBe(300n);
    expect(totals.planMinutes).toBe(570n);
    expect(totals.factResponsibleMinutes).toBe(0n);
    expect(totals.factExecutorMinutes).toBe(90n);
    expect(totals.factAuthorMinutes).toBe(15n);
    expect(totals.clientTimeMinutes).toBe(200n);
    expect(totals.factMinutes).toBe(305n);
    expect(totals.closedMinutes).toBe(200n);
    expect(totals.planHours).toBe("9.50");
    expect(totals.factHours).toBe("5.08");
    expect(totals.closedHours).toBe("3.33");

    const oneMinute = computePlanFact([
      task({
        taskId: "rounding",
        clientId: CP1,
        status: "ВРаботе",
        actualAuthorMinutes: 1n,
      }),
    ]);
    expect(oneMinute.factMinutes).toBe(1n);
    expect(oneMinute.factHours).toBe("0.02");
  });

  test("projects plan/fact per selected task with project and release annotations", async () => {
    const harness = createHarness();
    const projection = await harness.service.planFact.project(AUTHOR, {
      taskIds: ["task-in-work", "task-testing", "task-done"],
    });
    expect(projection.tasks).toHaveLength(3);
    expect(projection.totals.planMinutes).toBe(570n);
    expect(projection.totals.factMinutes).toBe(305n);
    expect(projection.totals.planHours).toBe("9.50");
    const workTask = projection.tasks.find(
      (candidate) => candidate.taskId === "task-in-work",
    );
    expect(workTask?.projectName).toBe("Project One");
    expect(workTask?.releaseId).toBe(REL1);
    const filtered = await harness.service.planFact.project(AUTHOR, {
      clientId: CP1,
      releaseId: REL1,
    });
    expect(filtered.tasks.map((candidate) => candidate.taskId)).toEqual([
      "task-in-work",
    ]);
    await expectError(
      harness.service.planFact.project(AUTHOR, { taskIds: ["missing"] }),
      "TIMEWORKTRACKING_UNKNOWN_REFERENCE",
    );
    await expectError(
      harness.service.planFact.project(AUTHOR, {}),
      "TIMEWORKTRACKING_INVALID_INPUT",
    );
    await expectError(
      harness.service.planFact.project(clientActor(CP1), {
        taskIds: ["task-in-work"],
      }),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
  });

  test("workload aggregates only the confirmed statuses and stays internal", async () => {
    const harness = createHarness();
    const workload = await harness.service.workload.calculate(AUTHOR, {
      employeeId: EMP1,
      periodStart: toUtcTimestamp(DAY),
      periodEnd: toUtcTimestamp(DAY_END),
    });
    expect(workload.workload).toBe("0.36667");
    expect(workload.taskCount).toBe(2);
    expect(workload.plannedMinutes).toBe(450n);
    expect(workload.skipped).toHaveLength(1);
    expect(workload.skipped[0]?.status).toBe("Черновик");
    expect(workload.periodWorkEntryMinutes).toBe(0n);
    expect(workload.snapshot).toBeNull();

    await expectError(
      harness.service.workload.calculate(MANAGER, {
        employeeId: EMP1,
        periodStart: toUtcTimestamp(DAY),
        periodEnd: toUtcTimestamp(DAY_END),
      }),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
    const audit = await harness.service.workload.calculate(AUDITOR, {
      employeeId: EMP1,
      periodStart: toUtcTimestamp(DAY),
      periodEnd: toUtcTimestamp(DAY_END),
    });
    expect(audit.workload).toBe("0.36667");
    await expectError(
      harness.service.workload.calculate(clientActor(CP1), {
        employeeId: EMP1,
        periodStart: toUtcTimestamp(DAY),
        periodEnd: toUtcTimestamp(DAY_END),
      }),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
  });

  test("period work-entry minutes are a separate metric and snapshots stay separate", async () => {
    const harness = createHarness();
    await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      minutes: 25n,
    });
    await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      sourceIdentifier: uuid(2),
      minutes: 35n,
      period: toUtcTimestamp("2026-11-28T12:00:00.000Z"),
    });
    await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      sourceIdentifier: uuid(3),
      minutes: 100n,
      period: toUtcTimestamp("2026-11-30T12:00:00.000Z"),
    });
    const refreshed = await harness.service.workload.refresh(AUTHOR, {
      employeeId: EMP1,
      periodStart: toUtcTimestamp(DAY),
      periodEnd: toUtcTimestamp(DAY_END),
    });
    expect(refreshed.periodWorkEntryMinutes).toBe(60n);
    expect(refreshed.snapshot).not.toBeNull();
    expect(refreshed.snapshot?.workload).toBe("0.36667");
    const entries = harness.store.snapshot().workEntries;
    expect(entries.every((entry) => entry.minutes !== 60n || entry.taskId === "task-testing")).toBe(
      true,
    );
    const again = await harness.service.workload.refresh(AUTHOR, {
      employeeId: EMP1,
      periodStart: toUtcTimestamp(DAY),
      periodEnd: toUtcTimestamp(DAY_END),
    });
    expect(again.snapshot?.version).toBe(1n);
    expect(harness.store.snapshot().workloadSnapshots).toHaveLength(1);

    harness.tasks.setPlannedExecutorMinutes("task-in-work", 600n);
    const recomputed = await harness.service.workload.refresh(AUTHOR, {
      employeeId: EMP1,
      periodStart: toUtcTimestamp(DAY),
      periodEnd: toUtcTimestamp(DAY_END),
    });
    expect(recomputed.snapshot?.version).toBe(2n);
    const snapshot = await harness.service.workload.getSnapshot(AUTHOR, {
      employeeId: EMP1,
      periodStart: toUtcTimestamp(DAY),
      periodEnd: toUtcTimestamp(DAY_END),
    });
    expect(snapshot?.workload).toBe("0.70000");
  });
});

// ---------------------------------------------------------------------------
// Client-change propagation
// ---------------------------------------------------------------------------

interface FailingTransactionManagerOptions {
  readonly store: InMemoryTimeTrackingStore;
  readonly failAtSave: number;
  readonly counter?: { count: number };
}

function createFailingTransactionManager(
  options: FailingTransactionManagerOptions,
): TimeTrackingTransactionManager {
  const counter = options.counter ?? { count: 0 };
  return Object.freeze({
    run: async <TResult>(
      operation: (transaction: TimeTrackingTransaction) => Promise<TResult>,
    ): Promise<TResult> =>
      options.store.run(async (transaction) => {
        const workEntries = transaction.workEntries;
        return operation(
          Object.freeze({
            ...transaction,
            workEntries: Object.freeze({
              ...workEntries,
              save: async (record: Parameters<typeof workEntries.save>[0], expectedVersion: bigint) => {
                counter.count += 1;
                if (counter.count === options.failAtSave) {
                  throw new Error("injected persistence failure");
                }
                return workEntries.save(record, expectedVersion);
              },
            }),
          }),
        );
      }),
  });
}

describe("task-client propagation", () => {
  async function seedTwoEntries(
    harness: Harness,
  ): Promise<readonly string[]> {
    const first = await harness.service.workEntries.create(AUTHOR, entryInput());
    const second = await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      sourceIdentifier: uuid(2),
      minutes: 45n,
    });
    return [first.workEntry.id, second.workEntry.id];
  }

  test("re-points every linked entry and appends one snapshot per entry", async () => {
    const harness = createHarness();
    const ids = await seedTwoEntries(harness);
    harness.tasks.setClient("task-in-work", CP2);
    const result = await harness.service.clientChange.apply({
      actor: AUTHOR,
      taskId: "task-in-work",
      previousClientId: CP1,
      newClientId: CP2,
    });
    expect([...result.updatedWorkEntryIds].sort()).toEqual([...ids].sort());
    expect(result.unchangedWorkEntryIds).toHaveLength(0);
    expect(result.historyEntryIds).toHaveLength(2);
    for (const id of ids) {
      const entry = await harness.service.workEntries.get(AUTHOR, id);
      expect(entry.clientId).toBe(CP2);
      expect(entry.version).toBe(2n);
      const history = await harness.service.workEntries.history(AUTHOR, id);
      expect(history).toHaveLength(2);
      expect(history[1]?.operation).toBe("client-propagation");
      expect(history[1]?.before?.clientId).toBe(CP1);
      expect(history[1]?.after.clientId).toBe(CP2);
    }
  });

  test("reports already-updated entries as unchanged", async () => {
    const harness = createHarness();
    const ids = await seedTwoEntries(harness);
    harness.tasks.setClient("task-in-work", CP2);
    await harness.service.clientChange.apply({
      actor: AUTHOR,
      taskId: "task-in-work",
      previousClientId: CP1,
      newClientId: CP2,
    });
    const replay = await harness.service.clientChange.apply({
      actor: AUTHOR,
      taskId: "task-in-work",
      previousClientId: CP1,
      newClientId: CP2,
    });
    expect(replay.updatedWorkEntryIds).toHaveLength(0);
    expect([...replay.unchangedWorkEntryIds].sort()).toEqual([...ids].sort());
  });

  test("refuses to run before the task client change is committed", async () => {
    const harness = createHarness();
    await seedTwoEntries(harness);
    await expectError(
      harness.service.clientChange.apply({
        actor: AUTHOR,
        taskId: "task-in-work",
        previousClientId: CP1,
        newClientId: CP2,
      }),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
  });

  test("rolls back every entry and snapshot when one write fails", async () => {
    const logs: string[] = [];
    const store = createInMemoryTimeTrackingStore({
      logger: {
        info: (message: string) => {
          logs.push(message);
        },
      },
    });
    const failing = createFailingTransactionManager({
      store,
      failAtSave: 2,
    });
    const tasks = createMutableTaskPort(BASE_TASKS);
    const service = createTimeTracking({
      transactions: failing,
      clock: { now: () => new Date(NOW) },
      logger: {
        info: (message: string) => {
          logs.push(message);
        },
      },
      ids: createSequentialTimeTrackingIdGenerator("ttw"),
      tasks,
      employees: createInMemoryTimeTrackingEmployeePort(
        EMPLOYEE_IDS.map((employeeId) => ({ employeeId })),
      ),
      clients: createInMemoryTimeTrackingClientPort(CLIENT_IDS),
      projects: createInMemoryTimeTrackingProjectPort(PROJECTS),
      releases: createInMemoryTimeTrackingReleasePort(RELEASES),
    });
    await service.workEntries.create(AUTHOR, entryInput());
    await service.workEntries.create(AUTHOR, {
      ...entryInput(),
      sourceIdentifier: uuid(2),
    });
    tasks.setClient("task-in-work", CP2);
    await expectError(
      service.clientChange.apply({
        actor: AUTHOR,
        taskId: "task-in-work",
        previousClientId: CP1,
        newClientId: CP2,
      }),
      "TIMEWORKTRACKING_TRANSACTION_FAILED",
    );
    const state = store.snapshot();
    expect(state.workEntries).toHaveLength(2);
    expect(state.workEntries.every((entry) => entry.clientId === CP1)).toBe(true);
    expect(state.workEntries.every((entry) => entry.version === 1n)).toBe(true);
    expect(state.workEntryHistory).toHaveLength(2);
    expect(logs).toContain(`${TIME_TRACKING_LOG_MARKERS.rollback} Transaction rolled back.`);
  });
});

// ---------------------------------------------------------------------------
// Client isolation/redaction, permissions, markers
// ---------------------------------------------------------------------------

describe("authorization and isolation", () => {
  test("clients only see their own client's entries with redacted payroll-adjacent fields", async () => {
    const harness = createHarness();
    const own = await harness.service.workEntries.create(AUTHOR, entryInput());
    const other = await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      sourceIdentifier: uuid(2),
      taskId: "task-done",
      clientId: CP2,
    });
    const client = clientActor(CP1);
    const list = await harness.service.workEntries.list(client);
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe(own.workEntry.id);
    expect(list[0]?.clientId).toBe(CP1);
    expect(list[0]?.minutes).toBeNull();
    expect(list[0]?.description).toBeNull();
    expect(list[0]?.authorEmployeeId).toBeNull();
    expect(list[0]?.initiatorId).toBeNull();
    expect(list[0]?.hidden).toBe(false);
    expect(list[0]?.sourceIdentifier).toBeNull();
    expect(list[0]?.redactedFields).toContain("minutes");
    await expectError(
      harness.service.workEntries.get(client, other.workEntry.id),
      "TIMEWORKTRACKING_NOT_FOUND",
    );
    await expectError(
      harness.service.workEntries.create(client, entryInput()),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
    await expectError(
      harness.service.workEntries.list(client, {
        includeDeleted: true,
      } as ListWorkEntriesFilter),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
  });

  test("rejects ad-hoc permissions and missing canonical permissions", async () => {
    const harness = createHarness();
    const adHoc = internalActor(EMP1, [], ["time:write"]);
    const denial = await expectError(
      harness.service.workEntries.create(adHoc, entryInput()),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
    expect(denial.field).toBe("actor.permissions");
    await expectError(
      harness.service.workEntries.create(VIEWER, entryInput()),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
    await expectError(
      harness.service.workEntries.create(AUDITOR, entryInput()),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
  });

  test("idempotent upsert by source key never duplicates or bumps an unchanged replay", async () => {
    const harness = createHarness();
    const input: UpsertWorkEntryInput = {
      period: toUtcTimestamp(NOW),
      taskId: "task-in-work",
      clientId: CP1,
      minutes: 30n,
      description: "Imported work",
      sourceIdentifier: uuid(20),
      sourceCode: "SRC-1",
    };
    const created = await harness.service.workEntries.upsert(AUTHOR, input);
    expect(created.created).toBe(true);
    expect(created.changed).toBe(true);
    expect(created.workEntry.version).toBe(1n);
    const replay = await harness.service.workEntries.upsert(AUTHOR, input);
    expect(replay.created).toBe(false);
    expect(replay.changed).toBe(false);
    expect(replay.history).toBeNull();
    expect(replay.workEntry.version).toBe(1n);
    expect(harness.store.snapshot().workEntries).toHaveLength(1);
    expect(harness.store.snapshot().workEntryHistory).toHaveLength(1);

    const changed = await harness.service.workEntries.upsert(AUTHOR, {
      ...input,
      minutes: 45n,
    });
    expect(changed.changed).toBe(true);
    expect(changed.workEntry.version).toBe(2n);
    expect(changed.history?.operation).toBe("upsert");
    expect(harness.store.snapshot().workEntryHistory).toHaveLength(2);
  });

  test("upsert cannot change the author and resurrects a soft-deleted entry", async () => {
    const harness = createHarness();
    const input: UpsertWorkEntryInput = {
      period: toUtcTimestamp(NOW),
      taskId: "task-in-work",
      clientId: CP1,
      minutes: 30n,
      description: "Imported work",
      sourceIdentifier: uuid(21),
    };
    const created = await harness.service.workEntries.upsert(AUTHOR, input);
    await expectError(
      harness.service.workEntries.upsert(MANAGER, {
        ...input,
        authorEmployeeId: EMP1,
      }),
      "TIMEWORKTRACKING_POLICY_VIOLATION",
    );
    await harness.service.workEntries.softDelete(AUTHOR, {
      workEntryId: created.workEntry.id,
      expectedVersion: 1n,
    });
    const resurrected = await harness.service.workEntries.upsert(AUTHOR, input);
    expect(resurrected.workEntry.isDeleted).toBe(false);
    expect(resurrected.workEntry.version).toBe(3n);
    expect(resurrected.history?.operation).toBe("upsert");
  });

  test("in-memory task adapter lists by executor and client", async () => {
    const port = createInMemoryTimeTrackingTaskPort(BASE_TASKS);
    const byExecutor = await port.listByExecutor({
      tenantId: TENANT,
      employeeId: EMP2,
    });
    expect(byExecutor.map((record) => record.taskId).sort()).toEqual([
      "task-approved",
      "task-at-client",
      "task-deleted",
      "task-done",
    ]);
    const byClient = await port.listByClient({
      tenantId: TENANT,
      clientId: CP2,
    });
    expect(byClient.map((record) => record.taskId)).toEqual(["task-done"]);
  });

  test("emits the required markers and never logs payloads", async () => {
    const harness = createHarness();
    const created = await harness.service.workEntries.create(AUTHOR, {
      ...entryInput(),
      description: "TOP-SECRET-PAYLOAD",
      minutes: 77n,
      sourceIdentifier: uuid(30),
    });
    await harness.service.workEntries.update(AUTHOR, {
      workEntryId: created.workEntry.id,
      expectedVersion: 1n,
      patch: { minutes: 78n },
    });
    await harness.service.workEntries.softDelete(AUTHOR, {
      workEntryId: created.workEntry.id,
      expectedVersion: 2n,
    });
    await harness.service.workload.calculate(AUTHOR, {
      employeeId: EMP1,
      periodStart: toUtcTimestamp(DAY),
      periodEnd: toUtcTimestamp(DAY_END),
    });
    await harness.service.planFact.project(AUTHOR, {
      taskIds: ["task-in-work"],
    });
    await harness.service.dailyReports.generate(AUTHOR, {
      reportDate: toUtcTimestamp(DAY),
    });

    const joined = harness.logs.join("\n");
    expect(joined).toContain(
      "[TimeWorkTracking][WorkloadCalculator][BLOCK_CALCULATE_LOAD]",
    );
    expect(joined).toContain(
      "[TimeWorkTracking][TimeProjectionService][BLOCK_AGGREGATE_TIME]",
    );
    expect(joined).toContain(
      "[TimeWorkTracking][DailyReportService][BLOCK_GENERATE_DAILY_REPORT]",
    );
    expect(joined).toContain(
      "[TimeWorkTracking][WorkEntryService][BLOCK_CREATE_WORK_ENTRY]",
    );
    for (const forbidden of [
      "TOP-SECRET-PAYLOAD",
      "77",
      "78",
      "2026-11-28",
      EMP1,
      uuid(30),
      "user-emp-author",
    ]) {
      expect(joined).not.toContain(forbidden);
    }
    expect(TIME_TRACKING_PERMISSIONS).toHaveLength(13);
    expect(TIME_TRACKING_PARITY_NOTES.length).toBeGreaterThan(0);
  });

  test("projects a client view without payroll-adjacent minutes", () => {
    const entry = Object.freeze({
      id: "entry-1",
      tenantId: TENANT,
      period: toUtcTimestamp(NOW),
      authorEmployeeId: EMP1,
      taskId: "task-in-work",
      clientId: CP1,
      initiatorId: null,
      minutes: 30n,
      name: "Work",
      description: "Description",
      startTime: null,
      endTime: null,
      hidden: false,
      sourceIdentifier: uuid(40),
      sourceCode: null,
      version: 1n,
      isDeleted: false,
      deletedAt: null,
      deletedBy: null,
      createdAt: toUtcTimestamp(NOW),
      updatedAt: toUtcTimestamp(NOW),
    });
    const view = projectWorkEntry(entry, clientActor(CP1));
    expect(view.minutes).toBeNull();
    expect(view.description).toBeNull();
    expect(view.redactedFields).toContain("minutes");
    const internal = projectWorkEntry(entry, AUTHOR);
    expect(internal.minutes).toBe(30n);
    expect(internal.redactedFields).toHaveLength(0);
  });
});
