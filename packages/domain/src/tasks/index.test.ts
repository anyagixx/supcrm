import { describe, expect, test } from "bun:test";
import {
  toUtcTimestamp,
  type Clock,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";
import { IDENTITY_PERMISSIONS } from "../identity/index";
import {
  createEnumCatalog,
  createStatusDictionaryService,
} from "../reference-data/index";
import {
  TASK_CANCELLATION_REASONS,
  TASK_CONSULTATION_TYPES,
  TASK_LOG_MARKERS,
  TASK_PARITY_NOTES,
  TASK_PERMISSIONS,
  TASK_PRIORITIES,
  TASK_STATUS_DONE,
  TASK_STATUSES,
  TASK_STATUS_NAMES,
  TASK_TYPES,
  TaskManagementError,
  buildTaskFromApi,
  buildTaskCopy,
  buildTaskFromProject,
  buildTaskFromRfc,
  createInMemoryTaskClientEmployeePort,
  createInMemoryTaskClientPort,
  createInMemoryTaskEmployeePort,
  createInMemoryTaskProjectPort,
  createInMemoryTaskReferencePort,
  createInMemoryTaskRfcPort,
  createInMemoryTaskStore,
  createInMemoryTaskSystemPort,
  createSequentialTaskNumberAllocator,
  createTaskManagement,
  createTaskStatusPolicy,
  createTaskValidationPolicy,
  type ChangeTaskStatusInput,
  type CreateTaskFromProjectInput,
  type CreateTaskFromRfcInput,
  type CreateTaskInput,
  type TaskActor,
  type TaskEmployeeReference,
  type TaskManagementErrorCode,
  type TaskPriority,
  type TaskProjectReference,
  type TaskRfcReference,
  type TaskStatus,
  type TaskSystemTeamReference,
  type TaskView,
  type UpsertTaskInput,
  type UpdateTaskInput,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const FIXED_NOW = "2026-11-28T09:00:00.000Z";
const NOW_PLUS_TWO_DAYS = "2026-11-30T09:00:00.000Z";
const NOW_PLUS_THREE_DAYS = "2026-12-01T09:00:00.000Z";
const FIXED_TS: UtcTimestamp = toUtcTimestamp(FIXED_NOW);
const TWO_DAYS_TS: UtcTimestamp = toUtcTimestamp(NOW_PLUS_TWO_DAYS);
const THREE_DAYS_TS: UtcTimestamp = toUtcTimestamp(NOW_PLUS_THREE_DAYS);

const RFCS: readonly TaskRfcReference[] = Object.freeze([
  Object.freeze({
    rfcId: "rfc-1",
    clientId: "cp-1",
    projectId: "project-1",
    systemId: "system-1",
    status: "ВРаботе",
  }),
  Object.freeze({
    rfcId: "rfc-closed",
    clientId: "cp-1",
    projectId: "project-1",
    systemId: "system-1",
    status: "Закрыт",
  }),
  Object.freeze({
    rfcId: "rfc-placement",
    clientId: "cp-1",
    projectId: "project-1",
    systemId: "system-1",
    status: "ВПостановке",
  }),
]);

const PROJECTS: readonly TaskProjectReference[] = Object.freeze([
  Object.freeze({
    projectId: "project-1",
    clientId: "cp-1",
    responsibleEmployeeId: "emp-responsible",
    status: "ВРаботе",
    financialApproved: true,
  }),
  Object.freeze({
    projectId: "project-unapproved",
    clientId: "cp-1",
    responsibleEmployeeId: "emp-responsible",
    status: "ВРаботе",
    financialApproved: false,
  }),
  Object.freeze({
    projectId: "project-closed",
    clientId: "cp-1",
    responsibleEmployeeId: "emp-responsible",
    status: "Закрыт",
    financialApproved: true,
  }),
  Object.freeze({
    projectId: "project-2",
    clientId: "cp-2",
    responsibleEmployeeId: null,
    status: "ВРаботе",
    financialApproved: true,
  }),
]);

const SYSTEM: TaskSystemTeamReference = Object.freeze({
  systemId: "system-1",
  managerEmployeeId: "emp-manager",
  programmerEmployeeId: "emp-executor",
  analystEmployeeId: "emp-analyst",
  curatorEmployeeId: "emp-curator",
  initiatorEmployeeId: "emp-initiator",
});

const EMPLOYEES: readonly TaskEmployeeReference[] = Object.freeze([
  Object.freeze({ employeeId: "emp-author", isTrainee: false }),
  Object.freeze({ employeeId: "emp-manager", isTrainee: false }),
  Object.freeze({ employeeId: "emp-executor", isTrainee: false }),
  Object.freeze({ employeeId: "emp-responsible", isTrainee: false }),
  Object.freeze({ employeeId: "emp-initiator", isTrainee: false }),
  Object.freeze({ employeeId: "emp-analyst", isTrainee: false }),
  Object.freeze({ employeeId: "emp-curator", isTrainee: false }),
  Object.freeze({ employeeId: "emp-trainee", isTrainee: true }),
]);

function createClock(start = FIXED_NOW, stepMs = 1000): Clock {
  let current = new Date(start).getTime() - stepMs;
  return Object.freeze({
    now: (): Date => {
      current += stepMs;
      return new Date(current);
    },
  });
}

interface Harness {
  readonly store: ReturnType<typeof createInMemoryTaskStore>;
  readonly management: ReturnType<typeof createTaskManagement>;
  readonly messages: readonly string[];
  readonly clock: Clock;
}

function createHarness(options: { readonly now?: string } = {}): Harness {
  const messages: string[] = [];
  const logger = {
    info: (message: string): void => {
      messages.push(message);
    },
  };
  const store = createInMemoryTaskStore({ logger });
  const clock = createClock(options.now ?? FIXED_NOW);
  let idCounter = 0;
  const management = createTaskManagement({
    transactions: store,
    clock,
    logger,
    idGenerator: () => `id-${++idCounter}`,
    numbers: createSequentialTaskNumberAllocator("T"),
    rfcs: createInMemoryTaskRfcPort(RFCS),
    projects: createInMemoryTaskProjectPort(PROJECTS),
    clients: createInMemoryTaskClientPort(["cp-1", "cp-2"]),
    employees: createInMemoryTaskEmployeePort(EMPLOYEES),
    clientEmployees: createInMemoryTaskClientEmployeePort(["ce-1"]),
    systems: createInMemoryTaskSystemPort([SYSTEM]),
    references: createInMemoryTaskReferencePort({
      databases: ["db-1"],
      calls: ["call-1", "call-2", "call-3"],
      workTypes: ["work-1", "work-2"],
    }),
  });
  return { store, management, messages, clock };
}

const admin: TaskActor = Object.freeze({
  id: "user-admin",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
  employeeId: "emp-author",
});

const manager: TaskActor = Object.freeze({
  id: "user-manager",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["manager"]),
  permissions: Object.freeze([]),
  employeeId: "emp-author",
});

const responsible: TaskActor = Object.freeze({
  id: "user-responsible",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["responsible"]),
  permissions: Object.freeze([]),
  employeeId: "emp-responsible",
});

const viewer: TaskActor = Object.freeze({
  id: "user-viewer",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["viewer"]),
  permissions: Object.freeze([]),
});

const clientOne: TaskActor = Object.freeze({
  id: "client-user-1",
  kind: "client",
  employerId: "cp-1",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze([]),
});

const clientTwo: TaskActor = Object.freeze({
  id: "client-user-2",
  kind: "client",
  employerId: "cp-2",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze([]),
});

// A fully specified placement task that can move to every canonical status.
function rfcInput(
  overrides: Partial<CreateTaskFromRfcInput> = {},
): CreateTaskFromRfcInput {
  return {
    rfcId: "rfc-1",
    name: "Задача Альфа",
    description: "Описание задачи",
    type: "Баг",
    plannedResponsibleMinutes: 60n,
    plannedExecutorMinutes: 30n,
    actualExecutorMinutes: 20n,
    actualResponsibleMinutes: 20n,
    clientTimeMinutes: 45n,
    descriptionForLuvr: "Описание для ЛУВР",
    descriptionForTask: "Описание для исполнителя",
    ...overrides,
  };
}

function projectInput(
  overrides: Partial<CreateTaskFromProjectInput> = {},
): CreateTaskFromProjectInput {
  return {
    projectId: "project-1",
    name: "Задача проекта",
    description: "Описание проекта",
    type: "Баг",
    systemId: "system-1",
    initiatorId: "emp-initiator",
    executorEmployeeId: "emp-executor",
    plannedResponsibleMinutes: 60n,
    plannedExecutorMinutes: 30n,
    ...overrides,
  };
}

function apiInput(overrides: Partial<CreateTaskInput> = {}): CreateTaskInput {
  return {
    clientId: "cp-1",
    name: "Задача API",
    description: "Описание API",
    ...overrides,
  };
}

function upsertInput(
  sourceNumber: string,
  overrides: Partial<CreateTaskInput> = {},
): UpsertTaskInput {
  return { ...apiInput(overrides), sourceNumber };
}

async function createFromRfc(
  harness: Harness,
  overrides: Partial<CreateTaskFromRfcInput> = {},
): Promise<TaskView> {
  const result = await harness.management.tasks.createFromRfc(
    admin,
    rfcInput(overrides),
  );
  return result.task;
}

async function expectError(
  operation: () => Promise<unknown>,
  code: TaskManagementErrorCode,
): Promise<TaskManagementError> {
  try {
    await operation();
  } catch (error) {
    expect(error).toBeInstanceOf(TaskManagementError);
    const typed = error as TaskManagementError;
    expect(typed.code).toBe(code);
    return typed;
  }
  throw new Error(`Expected ${code}.`);
}

function changeInput(
  task: TaskView,
  status: TaskStatus,
  overrides: Partial<ChangeTaskStatusInput> = {},
): ChangeTaskStatusInput {
  return {
    taskId: task.id,
    expectedVersion: task.version,
    status,
    ...overrides,
  };
}

async function changeStatus(
  harness: Harness,
  task: TaskView,
  status: TaskStatus,
  actor: TaskActor = admin,
  overrides: Partial<ChangeTaskStatusInput> = {},
): Promise<TaskView> {
  const result = await harness.management.tasks.changeStatus(
    actor,
    changeInput(task, status, overrides),
  );
  return result.task;
}

// ---------------------------------------------------------------------------
// Canonical dictionaries and permissions
// ---------------------------------------------------------------------------

describe("M-022 canonical task dictionaries", () => {
  test("mirrors the twelve Enum.СтатусыЗадач values from M-014 in order", () => {
    const catalog = createEnumCatalog();
    const canonical = catalog.valuesOf("СтатусыЗадач");
    expect(TASK_STATUSES.length).toBe(12);
    expect(canonical.length).toBe(12);
    expect(canonical.map((value) => value.name)).toEqual([...TASK_STATUS_NAMES]);
    expect(TASK_STATUSES.map((status) => status.label)).toEqual(
      canonical.map((value) => value.label),
    );
    expect(TASK_STATUSES.map((status) => status.sourceUuid)).toEqual(
      canonical.map((value) => value.sourceUuid),
    );
    expect(TASK_STATUSES.map((status) => status.ordinal)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    const dictionary = createStatusDictionaryService(catalog);
    expect(dictionary.listStatuses("task").map((value) => value.name)).toEqual([
      ...TASK_STATUS_NAMES,
    ]);
    expect(TASK_STATUS_NAMES).toContain(TASK_STATUS_DONE);
  });

  test("keeps the six-value Enum.СтатусыЗадания dictionary separate", () => {
    const catalog = createEnumCatalog();
    const assignment = catalog.valuesOf("СтатусыЗадания");
    expect(assignment.length).toBe(6);
    expect(TASK_STATUS_NAMES as readonly string[]).not.toContain("Выполнен");
    expect(assignment.map((value) => value.name)).toContain("Выполнен");
    const dictionary = createStatusDictionaryService(catalog);
    expect(dictionary.isStatusOf("task", "Выполнен")).toBe(false);
    expect(dictionary.isStatusOf("task", "Сделано")).toBe(true);
  });

  test("mirrors the enum vocabularies used by the task aggregate", () => {
    const catalog = createEnumCatalog();
    expect(TASK_PRIORITIES.map((value) => value.name) as string[]).toEqual(
      catalog.valuesOf("ПриоритетыЗадач").map((value) => value.name),
    );
    expect([...TASK_TYPES] as string[]).toEqual(
      catalog.valuesOf("ТипыЗадач").map((value) => value.name),
    );
    expect([...TASK_CONSULTATION_TYPES] as string[]).toEqual(
      catalog.valuesOf("ТипыКонсультаций").map((value) => value.name),
    );
    expect([...TASK_CANCELLATION_REASONS] as string[]).toEqual(
      catalog.valuesOf("ПричиныАннулированияЗадачи").map((value) => value.name),
    );
  });

  test("uses exactly the canonical 13-permission vocabulary and required markers", () => {
    expect([...TASK_PERMISSIONS]).toEqual([...IDENTITY_PERMISSIONS]);
    expect(TASK_PERMISSIONS.length).toBe(13);
    expect(TASK_LOG_MARKERS.validateStatus).toBe(
      "[TaskManagement][TaskValidationPolicy][BLOCK_VALIDATE_STATUS]",
    );
    expect(TASK_LOG_MARKERS.applyTransition).toBe(
      "[TaskManagement][TaskStatusPolicy][BLOCK_APPLY_TRANSITION]",
    );
  });
});

// ---------------------------------------------------------------------------
// Creation paths
// ---------------------------------------------------------------------------

describe("M-022 creation paths", () => {
  test("from RFC applies the confirmed current-date, high-priority and system-team defaults", async () => {
    const harness = createHarness();
    const task = await createFromRfc(harness);
    expect(task.status).toBe("ПостановкаЗадачи");
    expect(task.rfcId).toBe("rfc-1");
    expect(task.projectId).toBe("project-1");
    expect(task.clientId).toBe("cp-1");
    expect(task.systemId).toBe("system-1");
    expect(task.priority).toBe("Высокий");
    expect(task.authorId).toBe("emp-author");
    expect(task.responsibleEmployeeId).toBe("emp-manager");
    expect(task.executorEmployeeId).toBe("emp-executor");
    expect(task.initiatorId).toBe("emp-initiator");
    expect(task.requiredDate).toBe(FIXED_TS);
    expect(task.requiredClientDate).toBe(FIXED_TS);
    expect(task.actualAuthorMinutes).toBe("5");
    expect(task.clientTimeMinutes).toBe("45");
    expect(task.sourceNumber).not.toBeNull();
    expect(task.sourceNumber?.length).toBe(11);
    expect(task.createdAt).toBe(FIXED_TS);
    expect(task.statusDate).toBe(FIXED_TS);
    expect(task.previousStatus).toBeNull();
  });

  test("from project applies the form new-document defaults and the project responsible", async () => {
    const harness = createHarness();
    const result = await harness.management.tasks.createFromProject(
      admin,
      projectInput(),
    );
    const task = result.task;
    expect(task.status).toBe("ПостановкаЗадачи");
    expect(result.creationMode).toBe("from-project");
    expect(task.clientId).toBe("cp-1");
    expect(task.projectId).toBe("project-1");
    expect(task.rfcId).toBeNull();
    expect(task.priority).toBe("Низкий");
    expect(task.authorId).toBe("emp-author");
    expect(task.responsibleEmployeeId).toBe("emp-responsible");
    expect(task.executorEmployeeId).toBe("emp-executor");
    expect(task.requiredDate).toBe(TWO_DAYS_TS);
    expect(task.requiredClientDate).toBe(THREE_DAYS_TS);
    expect(task.actualAuthorMinutes).toBe("5");
  });

  test("the server API path defaults and allocates a unique number", async () => {
    const harness = createHarness();
    const first = await harness.management.tasks.createTask(admin, apiInput());
    const second = await harness.management.tasks.createTask(
      admin,
      apiInput({ name: "Задача API 2" }),
    );
    expect(first.creationMode).toBe("api");
    expect(first.task.status).toBe("ПостановкаЗадачи");
    expect(first.task.priority).toBe("Низкий");
    expect(first.task.authorId).toBe("emp-author");
    expect(first.task.requiredDate).toBe(TWO_DAYS_TS);
    expect(first.task.sourceNumber).not.toBe(second.task.sourceNumber);
    expect(first.history?.revision).toBe(1);
    expect(first.event?.type).toBe("task.created");
  });

  test("a client may create only its own counterparty task", async () => {
    const harness = createHarness();
    const own = await harness.management.tasks.createTask(
      clientOne,
      apiInput({ systemId: "system-1", finalComment: "Клиентский итог" }),
    );
    expect(own.task.clientId).toBe("cp-1");
    const refused = await expectError(
      () => harness.management.tasks.createTask(
        clientOne,
        apiInput({ clientId: "cp-2", systemId: "system-1" }),
      ),
      "TASKMANAGEMENT_POLICY_VIOLATION",
    );
    expect(refused.field).toBe("clientId");
    const fromRfc = await expectError(
      () => harness.management.tasks.createFromRfc(clientOne, rfcInput()),
      "TASKMANAGEMENT_POLICY_VIOLATION",
    );
    expect(fromRfc.field).toBe("permission");
    expect(harness.store.snapshot().tasks.length).toBe(1);
  });

  test("rejects a duplicate explicit source number", async () => {
    const harness = createHarness();
    await harness.management.tasks.createTask(
      admin,
      apiInput({ sourceNumber: "SRC-1" }),
    );
    await expectError(
      () =>
        harness.management.tasks.createTask(
          admin,
          apiInput({ name: "Другая", sourceNumber: "SRC-1" }),
        ),
      "TASKMANAGEMENT_DUPLICATE_SOURCE",
    );
  });
});

// ---------------------------------------------------------------------------
// Copy semantics
// ---------------------------------------------------------------------------

describe("M-022 copy semantics", () => {
  test("copy clears the volatile fields the dump clears", async () => {
    const harness = createHarness();
    const source = await harness.management.tasks.createFromRfc(
      admin,
      rfcInput({
        urgent: true,
        finalComment: "Итог",
        internalFinalComment: "Внутренний итог",
        descriptionForTask: "Для исполнителя",
        callLinks: [{ callId: "call-1" }],
        workLines: [{ workTypeId: "work-1", quantity: 1n, minutes: 45n }],
        sourceUrl: "https://example.test/source",
      }),
    );
    const copied = await harness.management.tasks.copyTask(admin, {
      sourceTaskId: source.task.id,
      name: "Копия задачи",
      description: "Новое описание",
    });
    const task = copied.task;
    expect(copied.creationMode).toBe("copy");
    expect(task.id).not.toBe(source.task.id);
    expect(task.status).toBe("ПостановкаЗадачи");
    expect(task.priority).toBe("Низкий");
    expect(task.name).toBe("Копия задачи");
    expect(task.clientId).toBe(source.task.clientId);
    expect(task.projectId).toBe(source.task.projectId);
    expect(task.rfcId).toBe(source.task.rfcId);
    expect(task.responsibleEmployeeId).toBe(source.task.responsibleEmployeeId);
    expect(task.executorEmployeeId).toBeNull();
    expect(task.authorId).toBe("emp-author");
    expect(task.urgent).toBe(false);
    expect(task.finalComment).toBeNull();
    expect(task.internalFinalComment).toBeNull();
    expect(task.descriptionForTask).toBeNull();
    expect(task.descriptionForLuvr).toBeNull();
    expect(task.callLinks).toEqual([]);
    expect(task.workLines).toEqual([]);
    expect(task.clientTimeMinutes).toBe("0");
    expect(task.actualAuthorMinutes).toBe("5");
    expect(task.actualExecutorMinutes).toBe("0");
    expect(task.actualResponsibleMinutes).toBe("0");
    expect(task.billingDate).toBeNull();
    expect(task.executorHandoverDate).toBeNull();
    expect(task.executionDate).toBeNull();
    expect(task.acceptanceDate).toBeNull();
    expect(task.sourceUrl).toBeNull();
    expect(task.sourceNumber).not.toBe(source.task.sourceNumber);
    expect(task.version).toBe(1n);
  });

  test("an independently built copy factory is testable without ports", async () => {
    const harness = createHarness();
    const sourceResult = await harness.management.tasks.createFromRfc(
      admin,
      rfcInput(),
    );
    const record = harness.store.snapshot().tasks[0];
    expect(record).toBeDefined();
    if (record === undefined) {
      throw new Error("missing task");
    }
    const copy = buildTaskCopy({
      metadata: {
        id: "copy-1",
        tenantId: "tenant-1",
        now: FIXED_TS,
        number: "T0000000099",
      },
      actorEmployeeId: "emp-author",
      source: record,
      input: { sourceTaskId: record.id, name: "Копия", description: "Текст" },
    });
    expect(copy.id).toBe("copy-1");
    expect(sourceResult.task.version).toBe(1n);
    expect(copy.status).toBe("ПостановкаЗадачи");
  });
});

// ---------------------------------------------------------------------------
// Status transitions and date side effects
// ---------------------------------------------------------------------------

describe("M-022 status transitions and lifecycle dates", () => {
  test("applies every manager-module date side effect", async () => {
    const harness = createHarness();
    const cases: readonly {
      readonly status: TaskStatus;
      readonly check: (task: TaskView) => void;
    }[] = [
      {
        status: "ВРаботе",
        check: (task) => {
          expect(task.executorHandoverDate).not.toBeNull();
          expect(task.executionDate).toBeNull();
          expect(task.decisionDate).toBeNull();
        },
      },
      {
        status: "Тестирование",
        check: (task) => {
          expect(task.executionDate).not.toBeNull();
          expect(task.decisionDate).toBeNull();
          expect(task.acceptanceDate).toBeNull();
        },
      },
      {
        status: "УКлиента",
        check: (task) => {
          expect(task.clientHandoverDate).not.toBeNull();
          expect(task.decisionDate).toBeNull();
          expect(task.testApprovalDate).toBeNull();
        },
      },
      {
        status: "ОдобреннаНаТесте",
        check: (task) => {
          expect(task.testApprovalDate).not.toBeNull();
          expect(task.decisionDate).toBeNull();
          expect(task.acceptanceDate).toBeNull();
          expect(task.billingDate).toBeNull();
        },
      },
      {
        status: "Сделано",
        check: (task) => {
          expect(task.acceptanceDate).not.toBeNull();
          expect(task.decisionDate).toBeNull();
          expect(task.billingDate).not.toBeNull();
        },
      },
      {
        status: "Закрыто",
        check: (task) => {
          expect(task.decisionDate).not.toBeNull();
          expect(task.billingDate).not.toBeNull();
        },
      },
      {
        status: "Аннулирована",
        check: (task) => {
          expect(task.cancelDate).not.toBeNull();
        },
      },
      {
        status: "ПостановкаЗадачи",
        check: (task) => {
          expect(task.executorHandoverDate).toBeNull();
          expect(task.executionDate).toBeNull();
        },
      },
    ];
    for (const testCase of cases) {
      const created = await createFromRfc(harness);
      const task =
        testCase.status === "ПостановкаЗадачи"
          ? await changeStatus(harness, created, "Тестирование")
          : created;
      const changed = await harness.management.tasks.changeStatus(
        admin,
        changeInput(
          task,
          testCase.status,
          testCase.status === "Аннулирована"
            ? { cancellationReason: "Дубль" }
            : {},
        ),
      );
      expect(changed.task.status).toBe(testCase.status);
      expect(changed.task.previousStatus).toBe(
        testCase.status === "ПостановкаЗадачи"
          ? "Тестирование"
          : "ПостановкаЗадачи",
      );
      expect(changed.history?.operation).toBe("status");
      expect(changed.event?.type).toBe("task.status-changed");
      testCase.check(changed.task);
    }
  });

  test("clears the billing date on transitions that clear it and keeps it on Done", async () => {
    const harness = createHarness();
    const inWork = await createFromRfc(harness, { billingDate: FIXED_TS });
    expect(inWork.billingDate).toBe(FIXED_TS);
    const started = await changeStatus(harness, inWork, "ВРаботе");
    expect(started.billingDate).toBeNull();

    const done = await createFromRfc(harness, { billingDate: FIXED_TS });
    const completed = await changeStatus(harness, done, "Сделано");
    expect(completed.billingDate).toBe(FIXED_TS);
    const fresh = await createFromRfc(harness);
    const billed = await changeStatus(harness, fresh, "Сделано");
    expect(billed.billingDate).not.toBeNull();
  });

  test("clears later dates when a task returns to placement", async () => {
    const harness = createHarness();
    const task = await createFromRfc(harness);
    const testing = await changeStatus(harness, task, "Тестирование");
    expect(testing.executionDate).not.toBeNull();
    const back = await changeStatus(harness, testing, "ПостановкаЗадачи");
    expect(back.executionDate).toBeNull();
    expect(back.decisionDate).toBeNull();
    expect(back.acceptanceDate).toBeNull();
    expect(back.testApprovalDate).toBeNull();
    expect(back.clientHandoverDate).toBeNull();
    expect(back.executorHandoverDate).toBeNull();
  });

  test("posted tasks are locked and an unchanged status is an idempotent no-op", async () => {
    const harness = createHarness();
    const task = await createFromRfc(harness);
    const done = await changeStatus(harness, task, "Сделано");
    await expectError(
      () => changeStatus(harness, done, "Закрыто"),
      "TASKMANAGEMENT_INVALID_TRANSITION",
    );
    const update: UpdateTaskInput = {
      taskId: done.id,
      expectedVersion: done.version,
      description: "Новое",
    };
    await expectError(
      () => harness.management.tasks.updateTask(admin, update),
      "TASKMANAGEMENT_POLICY_VIOLATION",
    );
    const unchanged = await harness.management.tasks.changeStatus(
      admin,
      changeInput(done, "Сделано"),
    );
    expect(unchanged.decision.code).toBe("STATUS_UNCHANGED");
    expect(unchanged.history).toBeNull();
    expect(unchanged.event).toBeNull();
    expect(unchanged.task.version).toBe(done.version);
  });

  test("Аннулирована requires and then clears the cancellation cause", async () => {
    const harness = createHarness();
    const task = await createFromRfc(harness);
    const missing = await expectError(
      () => changeStatus(harness, task, "Аннулирована"),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(missing.field).toBe("cancellationReason");
    const cancelled = await changeStatus(harness, task, "Аннулирована", admin, {
      cancellationReason: "ОтказКлиента",
    });
    expect(cancelled.cancellationReason).toBe("ОтказКлиента");
    const withCause = await createFromRfc(harness, {
      cancellationReason: "Дубль",
    });
    const inWork = await changeStatus(harness, withCause, "ВРаботе");
    expect(inWork.cancellationReason).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Validation policy
// ---------------------------------------------------------------------------

describe("M-022 validation policy", () => {
  test("required fields per status are typed refusals with field and cause", async () => {
    const harness = createHarness();
    const minimal = await harness.management.tasks.createTask(
      admin,
      apiInput(),
    );
    const missing = await expectError(
      () => changeStatus(harness, minimal.task, "ВРаботе"),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(missing.field).toBe("initiatorId");
    expect((missing.cause as string)).toBe("REQUIRED_FIELD");
    expect(missing.violations?.map((violation) => violation.field)).toContain(
      "plannedResponsibleMinutes",
    );

    const full = await createFromRfc(harness);
    const placed = await changeStatus(harness, full, "ВРаботе");
    expect(placed.status).toBe("ВРаботе");
  });

  test("client time must equal the author, responsible and executor actual time", async () => {
    const harness = createHarness();
    const mismatch = await createFromRfc(harness, {
      actualExecutorMinutes: 30n,
      actualResponsibleMinutes: 20n,
      clientTimeMinutes: 60n,
    });
    const refused = await expectError(
      () => changeStatus(harness, mismatch, "Сделано", manager),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(refused.violations?.map((violation) => violation.code)).toContain(
      "CLIENT_TIME_MISMATCH",
    );
    // The full-rights administrator bypasses only the equality rule.
    const accepted = await changeStatus(harness, mismatch, "Сделано", admin);
    expect(accepted.status).toBe("Сделано");
  });

  test("Done requires billing, description and time invariants with an authorized exception", async () => {
    const harness = createHarness();
    const missingLuvr = await createFromRfc(harness, {
      descriptionForLuvr: null,
    });
    const refused = await expectError(
      () => changeStatus(harness, missingLuvr, "Сделано"),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(refused.violations?.map((violation) => violation.field)).toContain(
      "descriptionForLuvr",
    );

    const withoutException = await createFromRfc(harness, {
      ourMistake: false,
      clientTimeMinutes: 0n,
      actualExecutorMinutes: 20n,
      actualResponsibleMinutes: 20n,
    });
    const clientTimeRefused = await expectError(
      () => changeStatus(harness, withoutException, "Закрыто"),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(
      clientTimeRefused.violations?.map((violation) => violation.code),
    ).toContain("CLIENT_TIME_REQUIRED");

    const exceptional = await createFromRfc(harness, {
      ourMistake: true,
      clientTimeMinutes: 0n,
      actualExecutorMinutes: 20n,
      actualResponsibleMinutes: 20n,
    });
    const closed = await changeStatus(harness, exceptional, "Закрыто");
    expect(closed.status).toBe("Закрыто");
    expect(closed.ourMistake).toBe(true);
    expect(closed.billingDate).not.toBeNull();
  });

  test("administration client time must equal the work total", async () => {
    const harness = createHarness();
    const balanced = await harness.management.tasks.createTask(
      admin,
      apiInput({
        type: "Администрирование",
        clientTimeMinutes: 60n,
        workLines: [
          { workTypeId: "work-1", quantity: 1n, minutes: 30n },
          { workTypeId: "work-2", quantity: 2n, minutes: 30n },
        ],
      }),
    );
    expect(balanced.task.clientTimeMinutes).toBe("60");
    const mismatch = await expectError(
      () =>
        harness.management.tasks.createTask(
          admin,
          apiInput({
            name: "Небаланс",
            type: "Администрирование",
            clientTimeMinutes: 45n,
            workLines: [{ workTypeId: "work-1", quantity: 1n, minutes: 30n }],
          }),
        ),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(mismatch.violations?.map((violation) => violation.code)).toContain(
      "ADMIN_WORK_TOTAL_MISMATCH",
    );
  });

  test("a telephone call link must be unique across tasks", async () => {
    const harness = createHarness();
    const first = await harness.management.tasks.createTask(
      admin,
      apiInput({
        type: "Консультация",
        consultationType: "Звонок",
        callLinks: [{ callId: "call-1", durationMinutes: 15n }],
      }),
    );
    expect(first.task.callLinks?.[0]?.callId).toBe("call-1");
    const refused = await expectError(
      () =>
        harness.management.tasks.createTask(
          admin,
          apiInput({
            name: "Второй звонок",
            type: "Консультация",
            consultationType: "Звонок",
            callLinks: [{ callId: "call-1" }],
          }),
        ),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(refused.violations?.map((violation) => violation.code)).toContain(
      "DUPLICATE_CALL_LINK",
    );
    // Non-call tasks are not subject to the unique-call rule.
    const email = await harness.management.tasks.createTask(
      admin,
      apiInput({
        name: "Письмо",
        type: "Консультация",
        consultationType: "Письмо",
        callLinks: [{ callId: "call-1" }],
      }),
    );
    expect(email.task.status).toBe("ПостановкаЗадачи");
  });

  test("client time must be a multiple of 15 unless НашаОшибка", async () => {
    const harness = createHarness();
    const refused = await expectError(
      () => createFromRfc(harness, { clientTimeMinutes: 50n }),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(refused.violations?.map((violation) => violation.code)).toContain(
      "CLIENT_TIME_NOT_QUARTER_HOUR",
    );
    const exceptional = await createFromRfc(harness, {
      clientTimeMinutes: 50n,
      ourMistake: true,
    });
    expect(exceptional.clientTimeMinutes).toBe("50");
  });

  test("client drafts keep the role exemption and clients always need a system", async () => {
    const harness = createHarness();
    const draft = await harness.management.tasks.createTask(clientOne, {
      clientId: "cp-1",
      name: "Черновик клиента",
      description: "Описание черновика",
      status: "Черновик",
      systemId: "system-1",
    });
    expect(draft.task.status).toBe("Черновик");
    expect(draft.task.responsibleEmployeeId).toBeUndefined();
    const missingSystem = await expectError(
      () =>
        harness.management.tasks.createTask(clientOne, {
          clientId: "cp-1",
          name: "Без системы",
          description: "Описание",
        }),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(
      missingSystem.violations?.map((violation) => violation.field),
    ).toContain("systemId");
    const missingDescription = await expectError(
      () =>
        harness.management.tasks.createTask(clientOne, {
          clientId: "cp-1",
          name: "Без описания",
          status: "Черновик",
          systemId: "system-1",
        }),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(
      missingDescription.violations?.map((violation) => violation.field),
    ).toContain("description");
  });

  test("Аналитика/Разработка may not use a project as basis", async () => {
    const harness = createHarness();
    const refused = await expectError(
      () =>
        harness.management.tasks.createFromProject(
          admin,
          projectInput({ type: "Разработка" }),
        ),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(refused.violations?.map((violation) => violation.code)).toContain(
      "BASIS_DOCUMENT_TYPE",
    );
    const rfcBasis = await harness.management.tasks.createFromRfc(
      admin,
      rfcInput({ type: "Разработка" }),
    );
    expect(rfcBasis.task.type).toBe("Разработка");
  });

  test("basis RFC and project status gates plus financial approval", async () => {
    const harness = createHarness();
    const closedRfc = await expectError(
      () =>
        harness.management.tasks.createFromRfc(
          manager,
          rfcInput({ rfcId: "rfc-closed" }),
        ),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(closedRfc.violations?.map((violation) => violation.code)).toContain(
      "BASIS_RFC_STATUS",
    );
    // Full rights bypass only the closed-RFC gate.
    const adminAllowed = await harness.management.tasks.createFromRfc(
      admin,
      rfcInput({ rfcId: "rfc-closed" }),
    );
    expect(adminAllowed.task.rfcId).toBe("rfc-closed");

    const placementRfc = await harness.management.tasks.createFromRfc(
      admin,
      rfcInput({ rfcId: "rfc-placement" }),
    );
    const rfcRefused = await expectError(
      () => changeStatus(harness, placementRfc.task, "ВРаботе"),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(rfcRefused.violations?.map((violation) => violation.code)).toContain(
      "BASIS_RFC_STATUS",
    );

    const unapproved = await harness.management.tasks.createFromProject(
      admin,
      projectInput({ projectId: "project-unapproved" }),
    );
    const projectRefused = await expectError(
      () => changeStatus(harness, unapproved.task, "ВРаботе"),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(
      projectRefused.violations?.map((violation) => violation.code),
    ).toContain("PROJECT_FINANCIAL_APPROVAL");

    const closedProject = await harness.management.tasks.createFromProject(
      admin,
      projectInput({ projectId: "project-closed" }),
    );
    const closedRefused = await expectError(
      () => changeStatus(harness, closedProject.task, "ВРаботе"),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    expect(
      closedRefused.violations?.map((violation) => violation.code),
    ).toContain("BASIS_PROJECT_STATUS");
  });
});

// ---------------------------------------------------------------------------
// History, events and payment eligibility
// ---------------------------------------------------------------------------

describe("M-022 history, events and payment eligibility", () => {
  test("appends exactly one immutable revision per write", async () => {
    const harness = createHarness();
    const created = await harness.management.tasks.createFromRfc(
      admin,
      rfcInput(),
    );
    const firstId = created.task.id;
    const updated = await harness.management.tasks.updateTask(admin, {
      taskId: firstId,
      expectedVersion: created.task.version,
      description: "Обновлённое описание",
    });
    const changed = await harness.management.tasks.changeStatus(
      admin,
      changeInput(updated.task, "ВРаботе"),
    );
    const history = await harness.management.history.list(admin, firstId);
    expect(history.map((entry) => entry.revision)).toEqual([1, 2, 3]);
    expect(history.map((entry) => entry.version)).toEqual([1n, 2n, 3n]);
    expect(history.map((entry) => entry.operation)).toEqual([
      "create-from-rfc",
      "update",
      "status",
    ]);
    expect(history[0]?.snapshot.description).toBe("Описание задачи");
    expect(history[1]?.snapshot.description).toBe("Обновлённое описание");
    expect(history[2]?.beforeStatus).toBe("ПостановкаЗадачи");
    expect(history[2]?.afterStatus).toBe("ВРаботе");
    expect(history.every((entry) => entry.actorId === "user-admin")).toBe(true);
    expect(history.every((entry) => entry.snapshot !== null)).toBe(true);
    expect(history[0]?.snapshot.description).toBe("Описание задачи");
    expect(changed.history?.revision).toBe(3);
    // Events are written in the same transaction as the task row.
    const events = harness.store
      .snapshot()
      .events.filter((event) => event.taskId === firstId);
    expect(events.map((event) => event.type)).toEqual([
      "task.created",
      "task.updated",
      "task.status-changed",
    ]);
  });

  test("a failed validation rolls back the task, history and event writes", async () => {
    const harness = createHarness();
    await createFromRfc(harness);
    const snapshotBefore = harness.store.snapshot();
    const minimal = await harness.management.tasks.createTask(
      admin,
      apiInput({ name: "Минимальная" }),
    );
    await expectError(
      () => changeStatus(harness, minimal.task, "Тестирование"),
      "TASKMANAGEMENT_VALIDATION_FAILED",
    );
    const snapshotAfter = harness.store.snapshot();
    expect(snapshotAfter.tasks.length).toBe(snapshotBefore.tasks.length + 1);
    expect(snapshotAfter.history.length).toBe(snapshotBefore.history.length + 1);
    expect(snapshotAfter.events.length).toBe(snapshotBefore.events.length + 1);
    expect(
      snapshotAfter.history.filter((entry) => entry.taskId === minimal.task.id)
        .length,
    ).toBe(1);
  });

  test("payment eligibility is derived from the status and trainee flag", async () => {
    const harness = createHarness();
    const placement = await createFromRfc(harness);
    expect(placement.paymentEligibility?.eligible).toBe(false);
    expect(placement.paymentEligibility?.reason).toBe("NOT_PAYABLE_STATUS");

    const done = await changeStatus(harness, placement, "Сделано");
    expect(done.paymentEligibility?.eligible).toBe(true);
    expect(done.paymentEligibility?.reason).toBe("ELIGIBLE_DONE");
    expect(done.paymentEligibility?.clientMinutes).toBe("45");
    expect(done.paymentEligibility?.curatorActualMinutes).toBe("0");

    const trainee = await createFromRfc(harness, {
      responsibleEmployeeId: "emp-trainee",
      executorEmployeeId: "emp-trainee",
    });
    const closed = await changeStatus(harness, trainee, "Закрыто");
    expect(closed.paymentEligibility?.eligible).toBe(true);
    expect(closed.paymentEligibility?.reason).toBe("ELIGIBLE_CLOSED");
    expect(closed.paymentEligibility?.curatorActualMinutes).toBe("45");

    const deleted = await harness.management.tasks.softDeleteTask(admin, {
      taskId: closed.id,
      expectedVersion: closed.version,
    });
    expect(deleted.task.paymentEligibility?.eligible).toBe(false);
    expect(deleted.task.paymentEligibility?.reason).toBe("SOFT_DELETED");
  });

  test("history and events are append-only per task and soft deletion is recorded", async () => {
    const harness = createHarness();
    const created = await harness.management.tasks.createFromRfc(
      admin,
      rfcInput(),
    );
    const deleted = await harness.management.tasks.softDeleteTask(admin, {
      taskId: created.task.id,
      expectedVersion: created.task.version,
    });
    expect(deleted.task.isDeleted).toBe(true);
    expect(deleted.history?.operation).toBe("soft-delete");
    expect(deleted.event?.type).toBe("task.soft-deleted");
    const list = await harness.management.tasks.listTasks(admin);
    expect(list.length).toBe(0);
    const withDeleted = await harness.management.tasks.listTasks(admin, {
      includeDeleted: true,
    });
    expect(withDeleted.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Client isolation and permissions
// ---------------------------------------------------------------------------

describe("M-022 client isolation, redaction and permissions", () => {
  test("clients see only their own counterparty tasks with redacted projections", async () => {
    const harness = createHarness();
    const own = await harness.management.tasks.createFromRfc(
      admin,
      rfcInput({
        finalComment: "Клиентский итог",
        internalFinalComment: "Секретный внутренний итог",
      }),
    );
    await harness.management.tasks.createTask(
      admin,
      apiInput({ clientId: "cp-2", name: "Чужая задача" }),
    );
    const view = await harness.management.tasks.getTask(clientOne, own.task.id);
    expect(view.finalComment).toBe("Клиентский итог");
    expect(view.internalFinalComment).toBeUndefined();
    expect(view.responsibleEmployeeId).toBeUndefined();
    expect(view.actualAuthorMinutes).toBeUndefined();
    expect(view.clientTimeMinutes).toBe("45");
    expect(view.sourceNumber).toBeUndefined();
    expect(view.callLinks).toBeUndefined();
    expect(view.redactedFields).toContain("internalFinalComment");
    expect(view.redactedFields).toContain("actualResponsibleMinutes");

    await expectError(
      () => harness.management.tasks.getTask(clientTwo, own.task.id),
      "TASKMANAGEMENT_NOT_FOUND",
    );
    const list = await harness.management.tasks.listTasks(clientOne);
    expect(list.length).toBe(1);
    expect(list[0]?.name).toBe("Задача Альфа");
    const otherList = await harness.management.tasks.listTasks(clientTwo);
    expect(otherList.length).toBe(1);
    expect(otherList[0]?.name).toBe("Чужая задача");
    await expectError(
      () => harness.management.history.list(clientOne, own.task.id),
      "TASKMANAGEMENT_POLICY_VIOLATION",
    );
    await expectError(
      () =>
        harness.management.tasks.updateTask(clientOne, {
          taskId: own.task.id,
          expectedVersion: own.task.version,
          name: "Клиентское изменение",
        }),
      "TASKMANAGEMENT_POLICY_VIOLATION",
    );
  });

  test("redacts the internal comment from an internal actor without the permission", async () => {
    const harness = createHarness();
    const created = await harness.management.tasks.createFromRfc(
      admin,
      rfcInput({ internalFinalComment: "Внутренний итог" }),
    );
    const view = await harness.management.tasks.getTask(
      responsible,
      created.task.id,
    );
    expect(view.internalFinalComment).toBeUndefined();
    expect(view.redactedFields).toContain("internalFinalComment");
    const adminView = await harness.management.tasks.getTask(
      admin,
      created.task.id,
    );
    expect(adminView.internalFinalComment).toBe("Внутренний итог");
  });

  test("rejects ad-hoc permissions and unauthorized actors", async () => {
    const harness = createHarness();
    const adHoc: TaskActor = Object.freeze({
      id: "user-adhoc",
      kind: "internal",
      employerId: "tenant-1",
      roles: Object.freeze([]),
      permissions: Object.freeze(["task:close"]),
    });
    const refused = await expectError(
      () => harness.management.tasks.createTask(adHoc, apiInput()),
      "TASKMANAGEMENT_POLICY_VIOLATION",
    );
    expect(refused.field).toBe("actor.permissions");
    await expectError(
      () => harness.management.tasks.createTask(viewer, apiInput()),
      "TASKMANAGEMENT_POLICY_VIOLATION",
    );
    const managerCreated = await harness.management.tasks.createTask(
      manager,
      apiInput(),
    );
    expect(managerCreated.task.status).toBe("ПостановкаЗадачи");
    await expectError(
      () =>
        harness.management.tasks.updateTask(responsible, {
          taskId: managerCreated.task.id,
          expectedVersion: managerCreated.task.version,
          responsibleEmployeeId: "emp-manager",
        }),
      "TASKMANAGEMENT_POLICY_VIOLATION",
    );
  });
});

// ---------------------------------------------------------------------------
// Optimistic versioning, idempotent upsert and parity
// ---------------------------------------------------------------------------

describe("M-022 versioning, idempotency and parity", () => {
  test("rejects a stale optimistic version", async () => {
    const harness = createHarness();
    const created = await harness.management.tasks.createFromRfc(
      admin,
      rfcInput(),
    );
    const updated = await harness.management.tasks.updateTask(admin, {
      taskId: created.task.id,
      expectedVersion: created.task.version,
      description: "Первое изменение",
    });
    expect(updated.task.version).toBe(2n);
    await expectError(
      () =>
        harness.management.tasks.updateTask(admin, {
          taskId: created.task.id,
          expectedVersion: created.task.version,
          description: "Устаревшее изменение",
        }),
      "TASKMANAGEMENT_VERSION_CONFLICT",
    );
  });

  test("upserts idempotently by source number", async () => {
    const harness = createHarness();
    const created = await harness.management.tasks.upsertTask(
      admin,
      upsertInput("SRC-1"),
    );
    expect(created.created).toBe(true);
    expect(created.changed).toBe(true);
    const unchanged = await harness.management.tasks.upsertTask(
      admin,
      upsertInput("SRC-1"),
    );
    expect(unchanged.created).toBe(false);
    expect(unchanged.changed).toBe(false);
    expect(unchanged.history).toBeNull();
    expect(unchanged.event).toBeNull();
    expect(unchanged.task.version).toBe(created.task.version);
    const changed = await harness.management.tasks.upsertTask(
      admin,
      upsertInput("SRC-1", { description: "Новое описание" }),
    );
    expect(changed.changed).toBe(true);
    expect(changed.task.version).toBe(2n);
    expect(changed.history?.revision).toBe(2);
    const status = await expectError(
      () =>
        harness.management.tasks.upsertTask(
          admin,
          upsertInput("SRC-1", { status: "ВРаботе" }),
        ),
      "TASKMANAGEMENT_INVALID_INPUT",
    );
    expect(status.field).toBe("status");
  });

  test("keeps the commented-out budget checks inactive and documents the deferrals", async () => {
    const harness = createHarness();
    const ids = TASK_PARITY_NOTES.map((note) => note.id);
    expect(ids).toContain("commented-out-budget-check");
    expect(ids).toContain("commented-out-project-remainder-check");
    expect(ids).toContain("status-dictionary-name");
    expect(ids).toContain("posted-document-lock");
    expect(ids).toContain("responsible-programmer-hierarchy-deferred");
    expect(ids).toContain("client-replacement-refused");
    // A write far beyond any basis budget still succeeds: the budget checks are inactive.
    const task = await createFromRfc(harness, {
      clientTimeMinutes: 6000n,
      actualExecutorMinutes: 3000n,
      actualResponsibleMinutes: 3000n,
    });
    expect(task.status).toBe("ПостановкаЗадачи");
    const note = TASK_PARITY_NOTES.find(
      (entry) => entry.id === "commented-out-budget-check",
    );
    expect(note?.bslEvidence).toContain("ObjectModule.bsl:258-261");
  });

  test("validates a malformed status and unknown references with typed errors", async () => {
    const harness = createHarness();
    const unknownRfc = await expectError(
      () =>
        harness.management.tasks.createFromRfc(
          admin,
          rfcInput({ rfcId: "rfc-unknown" }),
        ),
      "TASKMANAGEMENT_UNKNOWN_REFERENCE",
    );
    expect(unknownRfc.field).toBe("rfcId");
    const unknownClient = await expectError(
      () =>
        harness.management.tasks.createTask(
          admin,
          apiInput({ clientId: "cp-unknown" }),
        ),
      "TASKMANAGEMENT_UNKNOWN_REFERENCE",
    );
    expect(unknownClient.field).toBe("clientId");
    const badStatus = await expectError(
      () =>
        harness.management.tasks.createTask(
          admin,
          apiInput({ status: "Выполнен" as TaskStatus }),
        ),
      "TASKMANAGEMENT_INVALID_INPUT",
    );
    expect(badStatus.field).toBe("status");
  });
});

// ---------------------------------------------------------------------------
// Independent factories and policies
// ---------------------------------------------------------------------------

describe("M-022 standalone factories and policies", () => {
  test("the from-RFC and from-project factories are independently testable", () => {
    const rfc: TaskRfcReference = {
      rfcId: "rfc-1",
      clientId: "cp-1",
      projectId: "project-1",
      systemId: "system-1",
      status: "ВРаботе",
    };
    const project: TaskProjectReference = {
      projectId: "project-1",
      clientId: "cp-1",
      responsibleEmployeeId: "emp-responsible",
      status: "ВРаботе",
      financialApproved: true,
    };
    const metadata = {
      id: "task-1",
      tenantId: "tenant-1",
      now: FIXED_TS,
      number: "T0000000001",
    };
    const fromRfc = buildTaskFromRfc({
      metadata,
      actorEmployeeId: "emp-author",
      rfc,
      systemTeam: SYSTEM,
      input: { rfcId: "rfc-1", name: "Из RFC", description: "Текст" },
    });
    expect(fromRfc.priority).toBe<TaskPriority>("Высокий");
    expect(fromRfc.responsibleEmployeeId).toBe("emp-manager");
    expect(fromRfc.initiatorId).toBe("emp-initiator");
    const fromProject = buildTaskFromProject({
      metadata: { ...metadata, id: "task-2" },
      actorEmployeeId: "emp-author",
      project,
      input: { projectId: "project-1", name: "Из проекта" },
    });
    expect(fromProject.priority).toBe<TaskPriority>("Низкий");
    expect(fromProject.responsibleEmployeeId).toBe("emp-responsible");
    const fromApi = buildTaskFromApi({
      metadata: { ...metadata, id: "task-3" },
      actorEmployeeId: "emp-author",
      input: { clientId: "cp-1", name: "Из API" },
    });
    expect(fromApi.status).toBe("ПостановкаЗадачи");
    expect(fromApi.actualAuthorMinutes).toBe(5n);
  });

  test("the pure validation and status policies are directly invocable", () => {
    const validation = createTaskValidationPolicy();
    const statuses = createTaskStatusPolicy();
    const content = {
      clientId: "cp-1",
      rfcId: null,
      projectId: null,
      systemId: "system-1",
      databaseId: null,
      name: "Задача",
      description: "Описание",
      descriptionForTask: "Описание для исполнителя",
      finalComment: null,
      internalFinalComment: null,
      descriptionForLuvr: null,
      descriptionForRelease: null,
      type: "Баг" as const,
      consultationType: null,
      priority: "Высокий" as const,
      authorId: "emp-author",
      responsibleEmployeeId: "emp-responsible",
      executorEmployeeId: "emp-executor",
      initiatorId: "emp-initiator",
      plannedResponsibleMinutes: 60n,
      plannedExecutorMinutes: 30n,
      actualAuthorMinutes: 5n,
      actualExecutorMinutes: 20n,
      actualResponsibleMinutes: 20n,
      clientTimeMinutes: 45n,
      onProduction: false,
      onTest: false,
      ourMistake: false,
      urgent: false,
      clientApproved: false,
      workAfterUpdate: false,
      useForSite: false,
      billingDate: null,
      requiredDate: FIXED_TS,
      requiredClientDate: null,
      initialRequiredDate: null,
      appealDate: null,
      cancellationReason: null,
      callLinks: [] as const,
      workLines: [] as const,
      sourceUrl: null,
      sourceNumber: null,
      sourceUuid: null,
    };
    const result = validation.validate({
      content,
      status: "ВРаботе",
      actorKind: "internal",
      actorFullRights: false,
      evidence: {
        projectFinancialApproved: true,
        rfcStatus: null,
        projectStatus: null,
        callLinkConflicts: [],
      },
    });
    expect(result.ok).toBe(true);
    const denied = validation.validate({
      content: { ...content, initiatorId: null },
      status: "ВРаботе",
      actorKind: "internal",
      actorFullRights: false,
      evidence: {
        projectFinancialApproved: true,
        rfcStatus: null,
        projectStatus: null,
        callLinkConflicts: [],
      },
    });
    expect(denied.ok).toBe(false);
    expect(denied.violations[0]?.field).toBe("initiatorId");

    const task = buildTaskFromApi({
      metadata: {
        id: "task-policy",
        tenantId: "tenant-1",
        now: FIXED_TS,
        number: "T0000000009",
      },
      actorEmployeeId: "emp-author",
      input: { clientId: "cp-1", name: "Политика" },
    });
    const decision = statuses.evaluate(task, "ВРаботе", FIXED_TS);
    expect(decision.allowed).toBe(true);
    expect(decision.dates.executorHandoverDate).toBe(FIXED_TS);
  });
});

// ---------------------------------------------------------------------------
// Markers and log hygiene
// ---------------------------------------------------------------------------

describe("M-022 markers and log hygiene", () => {
  test("emits the declared markers and never logs payloads or personal data", async () => {
    const harness = createHarness();
    const secretName = "Секретное имя задачи";
    const secretDescription = "Иванов Иван Иванович, паспорт 1234 567890";
    const secretComment = "+7 900 000-00-00";
    const created = await harness.management.tasks.createFromRfc(
      admin,
      rfcInput({
        name: secretName,
        description: secretDescription,
        finalComment: secretComment,
      }),
    );
    await harness.management.tasks.changeStatus(
      admin,
      changeInput(created.task, "ВРаботе"),
    );
    const messages = harness.messages;
    expect(messages.length).toBeGreaterThanOrEqual(3);
    expect(
      messages.some((message) =>
        message.startsWith(TASK_LOG_MARKERS.validateStatus),
      ),
    ).toBe(true);
    expect(
      messages.some((message) =>
        message.startsWith(TASK_LOG_MARKERS.applyTransition),
      ),
    ).toBe(true);
    expect(
      messages.some((message) =>
        message.startsWith(TASK_LOG_MARKERS.appendSnapshot),
      ),
    ).toBe(true);
    expect(
      messages.every((message) => message.startsWith("[TaskManagement][")),
    ).toBe(true);
    for (const message of messages) {
      expect(message).not.toContain(secretName);
      expect(message).not.toContain(secretDescription);
      expect(message).not.toContain(secretComment);
      expect(message).not.toContain("1234 567890");
      expect(message).not.toContain("user-admin");
      expect(message).not.toContain("emp-manager");
      expect(message).not.toContain(created.task.id);
    }
  });
});
