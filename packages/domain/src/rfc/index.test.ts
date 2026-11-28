import { describe, expect, test } from "bun:test";
import { decimalFromParts, type Clock } from "../../../data/src/foundation/index";
import { IDENTITY_PERMISSIONS } from "../identity/index";
import {
  createEnumCatalog,
  createStatusDictionaryService,
} from "../reference-data/index";
import {
  RFC_LOG_MARKERS,
  RFC_PARITY_NOTES,
  RFC_PERMISSIONS,
  RFC_STATUSES,
  RFC_STATUS_NAMES,
  RfcManagementError,
  TASK_ASSIGNMENT_STATUSES,
  TASK_ASSIGNMENT_STATUS_NAMES,
  TASK_WORK_STATUS_DONE,
  TASK_WORK_STATUS_PLACEMENT,
  createInMemoryRfcBillingLockPort,
  createInMemoryRfcCounterpartyPort,
  createInMemoryRfcEmployeePort,
  createInMemoryRfcProjectPort,
  createInMemoryRfcReferencePort,
  createInMemoryRfcStore,
  createInMemoryRfcTaskPort,
  createRfcHoursCalculator,
  createRfcManagement,
  createRfcTransitionPolicy,
  type CreateRfcInput,
  type RfcActor,
  type RfcChildTask,
  type RfcCounterpartyReference,
  type RfcManagementErrorCode,
  type RfcProjectReference,
  type RfcView,
  type UpsertRfcInput,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const FIXED_NOW = "2026-11-28T09:00:00.000Z";

const PROJECT_ONE: RfcProjectReference = Object.freeze({
  projectId: "project-1",
  clientId: "cp-1",
  contractId: "contract-1",
  isInternal: false,
  financialApproved: true,
  agreedHours: decimalFromParts(10000n, 2),
  executorEmployeeIds: Object.freeze(["emp-1", "emp-2"]),
});

const PROJECTS: readonly RfcProjectReference[] = Object.freeze([
  Object.freeze({ ...PROJECT_ONE }),
  Object.freeze({
    projectId: "project-2",
    clientId: "cp-2",
    contractId: null,
    isInternal: false,
    financialApproved: true,
    agreedHours: decimalFromParts(5000n, 2),
    executorEmployeeIds: Object.freeze(["emp-1"]),
  }),
  Object.freeze({
    projectId: "project-unapproved",
    clientId: "cp-1",
    contractId: null,
    isInternal: false,
    financialApproved: false,
    agreedHours: decimalFromParts(1000n, 2),
    executorEmployeeIds: Object.freeze([]),
  }),
  Object.freeze({
    projectId: "project-internal",
    clientId: "cp-1",
    contractId: null,
    isInternal: true,
    financialApproved: true,
    agreedHours: decimalFromParts(10000n, 2),
    executorEmployeeIds: Object.freeze(["emp-1"]),
  }),
]);

const COUNTERPARTIES: readonly RfcCounterpartyReference[] = Object.freeze([
  Object.freeze({ counterpartyId: "cp-1", paymentByRfc: true }),
  Object.freeze({ counterpartyId: "cp-2", paymentByRfc: false }),
  Object.freeze({ counterpartyId: "cp-3", paymentByRfc: false }),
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
  readonly store: ReturnType<typeof createInMemoryRfcStore>;
  readonly management: ReturnType<typeof createRfcManagement>;
  readonly tasks: ReturnType<typeof createInMemoryRfcTaskPort>;
  readonly billingLocks: ReturnType<typeof createInMemoryRfcBillingLockPort>;
  readonly messages: readonly string[];
  readonly clock: Clock;
}

function createHarness(
  options: {
    readonly now?: string;
    readonly projects?: readonly RfcProjectReference[];
  } = {},
): Harness {
  const messages: string[] = [];
  const logger = {
    info: (message: string): void => {
      messages.push(message);
    },
  };
  const store = createInMemoryRfcStore({ logger });
  const tasks = createInMemoryRfcTaskPort();
  const billingLocks = createInMemoryRfcBillingLockPort();
  const clock = createClock(options.now ?? FIXED_NOW);
  let idCounter = 0;
  const management = createRfcManagement({
    transactions: store,
    clock,
    logger,
    idGenerator: () => `id-${++idCounter}`,
    projects: createInMemoryRfcProjectPort(
      options.projects ?? PROJECTS,
    ),
    counterparties: createInMemoryRfcCounterpartyPort(COUNTERPARTIES),
    employees: createInMemoryRfcEmployeePort([
      "emp-1",
      "emp-2",
      "emp-author",
      "emp-responsible",
    ]),
    references: createInMemoryRfcReferencePort({
      systems: ["system-1", "system-2"],
      contracts: ["contract-1"],
      organizations: ["org-1"],
      users: ["user-1"],
    }),
    tasks,
    billingLocks,
  });
  return { store, management, tasks, billingLocks, messages, clock };
}

const admin: RfcActor = Object.freeze({
  id: "user-admin",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
});

const manager: RfcActor = Object.freeze({
  id: "user-manager",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["manager"]),
  permissions: Object.freeze([]),
});

const responsible: RfcActor = Object.freeze({
  id: "user-responsible",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["responsible"]),
  permissions: Object.freeze([]),
});

const viewer: RfcActor = Object.freeze({
  id: "user-viewer",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["viewer"]),
  permissions: Object.freeze([]),
});

const clientOne: RfcActor = Object.freeze({
  id: "client-user-1",
  kind: "client",
  employerId: "cp-1",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze([]),
});

const clientTwo: RfcActor = Object.freeze({
  id: "client-user-2",
  kind: "client",
  employerId: "cp-2",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze([]),
});

function baseInput(overrides: Partial<CreateRfcInput> = {}): CreateRfcInput {
  return {
    clientId: "cp-1",
    projectId: "project-1",
    systemId: "system-1",
    typeRfc: "Доработка",
    name: "RFC Альфа",
    description: "Описание RFC",
    initiatorId: "emp-1",
    responsibleEmployeeId: "emp-responsible",
    authorId: "emp-author",
    executorEmployeeIds: ["emp-2", "emp-1"],
    agreedHours: "10.00",
    requiredDate: "2026-12-31",
    ...overrides,
  };
}

function upsertInput(
  sourceCode: string,
  overrides: Partial<CreateRfcInput> = {},
): UpsertRfcInput {
  return { ...baseInput(overrides), sourceCode };
}

async function expectError(
  operation: () => Promise<unknown>,
  code: RfcManagementErrorCode,
): Promise<RfcManagementError> {
  try {
    await operation();
  } catch (error) {
    expect(error).toBeInstanceOf(RfcManagementError);
    const typed = error as RfcManagementError;
    expect(typed.code).toBe(code);
    return typed;
  }
  throw new Error(`Expected ${code}.`);
}

async function createRfc(
  harness: Harness,
  actor: RfcActor = admin,
  overrides: Partial<CreateRfcInput> = {},
): Promise<RfcView> {
  const result = await harness.management.rfcs.createRfc(
    actor,
    baseInput(overrides),
  );
  return result.rfc;
}

function childTask(
  rfcId: string,
  overrides: Partial<RfcChildTask> = {},
): RfcChildTask {
  return {
    taskId: "task-1",
    rfcId,
    status: TASK_WORK_STATUS_DONE,
    isDeleted: false,
    linkedBy: "basis",
    clientMinutes: 0n,
    responsibleActualMinutes: 0n,
    executorActualMinutes: 0n,
    curatorActualMinutes: 0n,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Canonical dictionaries and permissions
// ---------------------------------------------------------------------------

describe("M-021 canonical RFC and task dictionaries", () => {
  test("mirrors the ten Enum.СтатусыИнцидента values from M-014 in order", () => {
    const catalog = createEnumCatalog();
    const canonical = catalog.valuesOf("СтатусыИнцидента");
    expect(RFC_STATUSES.length).toBe(10);
    expect(canonical.map((value) => value.name)).toEqual([...RFC_STATUS_NAMES]);
    expect(RFC_STATUSES.map((status) => status.label)).toEqual(
      canonical.map((value) => value.label),
    );
    expect(RFC_STATUSES.map((status) => status.sourceUuid)).toEqual(
      canonical.map((value) => value.sourceUuid),
    );
    expect(RFC_STATUSES.map((status) => status.ordinal)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(catalog.get("СтатусыИнцидента").label).toBe("Новые статусы RFC");
    const dictionary = createStatusDictionaryService(catalog);
    expect(dictionary.listStatuses("rfc").map((value) => value.name)).toEqual([
      ...RFC_STATUS_NAMES,
    ]);
  });

  test("keeps the separate Enum.СтатусыЗадания dictionary distinct from RFC statuses", () => {
    const catalog = createEnumCatalog();
    const canonical = catalog.valuesOf("СтатусыЗадания");
    expect(TASK_ASSIGNMENT_STATUSES.length).toBe(6);
    expect(canonical.map((value) => value.name)).toEqual([
      ...TASK_ASSIGNMENT_STATUS_NAMES,
    ]);
    expect(TASK_ASSIGNMENT_STATUSES.map((value) => value.label)).toEqual(
      canonical.map((value) => value.label),
    );
    expect(TASK_ASSIGNMENT_STATUSES.map((value) => value.sourceUuid)).toEqual(
      canonical.map((value) => value.sourceUuid),
    );
    expect(TASK_ASSIGNMENT_STATUS_NAMES).toContain("Выполнен");
    expect(RFC_STATUS_NAMES as readonly string[]).not.toContain("Выполнен");
    const dictionary = createStatusDictionaryService(catalog);
    expect(dictionary.listStatuses("task")).not.toEqual(
      TASK_ASSIGNMENT_STATUSES,
    );
    expect(dictionary.isStatusOf("rfc", "Выполнен")).toBe(false);
    expect(dictionary.isStatusOf("rfc", "Сделан")).toBe(true);
  });

  test("uses exactly the canonical 13-permission vocabulary and the RFC markers", () => {
    expect([...RFC_PERMISSIONS]).toEqual([...IDENTITY_PERMISSIONS]);
    expect(RFC_PERMISSIONS.length).toBe(13);
    expect(RFC_LOG_MARKERS.validateStatus).toBe(
      "[RfcManagement][RfcTransitionPolicy][BLOCK_VALIDATE_STATUS]",
    );
    expect(RFC_LOG_MARKERS.calculateHours).toBe(
      "[RfcManagement][RfcHoursCalculator][BLOCK_CALCULATE_HOURS]",
    );
    expect(
      RFC_PARITY_NOTES.some((note) => note.id === "status-role-bypass-unused"),
    ).toBe(true);
    expect(
      RFC_PARITY_NOTES.some((note) => note.id === "two-child-task-closed-sets"),
    ).toBe(true);
  });

  test("rejects an ad-hoc permission and a task-dictionary status", async () => {
    const harness = createHarness();
    const adHoc: RfcActor = Object.freeze({
      id: "user-ad-hoc",
      kind: "internal",
      employerId: "tenant-1",
      roles: Object.freeze([]),
      permissions: Object.freeze(["rfc:update"]),
    });
    const denied = await expectError(
      () => harness.management.rfcs.createRfc(adHoc, baseInput()),
      "RFCMANAGEMENT_POLICY_VIOLATION",
    );
    expect(denied.cause).toBe("permission");
    expect(harness.store.snapshot().rfcs.length).toBe(0);

    const policy = createRfcTransitionPolicy();
    const rejected = (): unknown =>
      policy.evaluate({
        current: {
          status: "ВПостановке",
          isDeleted: false,
          paymentByRfc: true,
          budgetControlEnabled: true,
        },
        requestedStatus: "Выполнен" as never,
      });
    expect(rejected).toThrow(RfcManagementError);
  });
});

// ---------------------------------------------------------------------------
// Creation paths
// ---------------------------------------------------------------------------

describe("M-021 creation paths", () => {
  test("creates a manual RFC with dump defaults and one history snapshot", async () => {
    const harness = createHarness();
    const result = await harness.management.rfcs.createRfc(
      admin,
      baseInput({ executorEmployeeIds: ["emp-2", "emp-1", "emp-1"] }),
    );
    expect(result.rfc.status).toBe("ВПостановке");
    expect(result.rfc.statusDate).toBe("2026-11-28");
    expect(result.rfc.paymentByRfc).toBe(true);
    expect(result.rfc.budgetControlEnabled).toBe(true);
    expect(result.rfc.executorEmployeeIds).toEqual(["emp-1", "emp-2"]);
    expect(result.rfc.agreedHours).toBe("10.00");
    expect(result.rfc.version).toBe(1n);
    expect(result.creationMode).toBe("manual");
    expect(result.history?.operation).toBe("create");
    expect(result.history?.revision).toBe(1);
    expect(result.history?.actorId).toBe("user-admin");
    expect(result.history?.snapshot.name).toBe("RFC Альфа");
    expect(harness.store.snapshot().rfcs.length).toBe(1);
  });

  test("create-from-project copies client, basis, payment mode, contract and executors", async () => {
    const harness = createHarness();
    const result = await harness.management.rfcs.createRfcFromProject(admin, {
      projectId: "project-1",
      systemId: "system-1",
      typeRfc: "Доработка",
      name: "RFC из проекта",
      description: "Описание из проекта",
      initiatorId: "emp-1",
    });
    expect(result.creationMode).toBe("from-project");
    expect(result.history?.operation).toBe("create-from-project");
    expect(result.rfc.clientId).toBe("cp-1");
    expect(result.rfc.projectId).toBe("project-1");
    expect(result.rfc.basisDocumentId).toBe("project-1");
    expect(result.rfc.paymentByRfc).toBe(true);
    expect(result.rfc.contractId).toBe("contract-1");
    expect(result.rfc.isInternal).toBe(false);
    expect(result.rfc.executorEmployeeIds).toEqual(["emp-1", "emp-2"]);
    expect(result.rfc.name).toBe("RFC из проекта");
    expect(result.rfc.agreedHours).toBe("0.00");
    expect(result.rfc.status).toBe("ВПостановке");
  });

  test("copy clears the ПриКопировании fields and stays a distinct creation path", async () => {
    const harness = createHarness();
    const source = await createRfc(harness, admin, {
      clientComment: "Комментарий клиента",
      descriptionForLuvr: "Описание для ЛУВР",
      plannedDate: "2026-12-01",
      initialRequiredDate: "2026-11-01",
      prepaidHours: "2.50",
      workLines: [{ shortDescription: "Работа 1" }],
    });
    const copied = await harness.management.rfcs.copyRfc(admin, {
      sourceRfcId: source.id,
      name: "Копия RFC",
      description: "Описание копии",
    });
    expect(copied.creationMode).toBe("copy");
    expect(copied.history?.operation).toBe("create-copy");
    expect(copied.rfc.name).toBe("Копия RFC");
    expect(copied.rfc.description).toBe("Описание копии");
    expect(copied.rfc.projectId).toBe("project-1");
    expect(copied.rfc.clientId).toBe("cp-1");
    expect(copied.rfc.paymentByRfc).toBe(true);
    expect(copied.rfc.status).toBe("ВПостановке");
    expect(copied.rfc.agreedHours).toBe("0.00");
    expect(copied.rfc.prepaidHours).toBe("2.50");
    expect(copied.rfc.responsibleEmployeeId).toBeNull();
    expect(copied.rfc.executorEmployeeIds).toEqual([]);
    expect(copied.rfc.plannedDate).toBeNull();
    expect(copied.rfc.initialRequiredDate).toBe("2026-11-01");
    expect(copied.rfc.comment).toBeNull();
    expect(copied.rfc.clientComment).toBeNull();
    expect(copied.rfc.descriptionForLuvr).toBeNull();
    expect(copied.rfc.budgetControlEnabled).toBe(true);
    expect(copied.rfc.workLines.map((line) => line.shortDescription)).toEqual([
      "Работа 1",
    ]);
  });

  test("rejects copied fields supplied to the from-project path and unapproved projects", async () => {
    const harness = createHarness();
    const overridden = await expectError(
      () =>
        harness.management.rfcs.createRfcFromProject(admin, {
          projectId: "project-1",
          systemId: "system-1",
          name: "RFC",
          description: "Описание",
          initiatorId: "emp-1",
          clientId: "cp-2",
        } as never),
      "RFCMANAGEMENT_INVALID_INPUT",
    );
    expect(overridden.field).toBe("clientId");

    const unapproved = await expectError(
      () =>
        harness.management.rfcs.createRfc(admin, baseInput({
          projectId: "project-unapproved",
        })),
      "RFCMANAGEMENT_POLICY_VIOLATION",
    );
    expect(unapproved.cause).toBe("project-financial-approval");

    expect(harness.store.snapshot().rfcs.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Transition rules
// ---------------------------------------------------------------------------

describe("M-021 transition policy", () => {
  test("coerces Done to Closed when RFC payment is disabled", async () => {
    const harness = createHarness();
    const created = await createRfc(harness, admin, {
      clientId: "cp-2",
      projectId: "project-2",
      paymentByRfc: false,
      agreedHours: "5.00",
    });
    expect(created.paymentByRfc).toBe(false);
    const changed = await harness.management.rfcs.changeStatus(admin, {
      rfcId: created.id,
      expectedVersion: created.version,
      status: "Сделан",
    });
    expect(changed.decision.coerced).toBe(true);
    expect(changed.decision.code).toBe("PAYMENT_COERCION");
    expect(changed.rfc.status).toBe("Закрыт");
    expect(changed.history?.afterStatus).toBe("Закрыт");
    expect(
      harness.store
        .snapshot()
        .paymentRegistrations.some((row) => row.rfcId === created.id),
    ).toBe(false);
  });

  test("blocks a terminal transition with the open child-task list", async () => {
    const harness = createHarness();
    const created = await createRfc(harness);
    harness.tasks.addTask(
      childTask(created.id, { taskId: "task-open", status: "ВРаботе" }),
    );
    const blocked = await expectError(
      () =>
        harness.management.rfcs.changeStatus(admin, {
          rfcId: created.id,
          expectedVersion: created.version,
          status: "Сделан",
        }),
      "RFCMANAGEMENT_OPEN_CHILD_TASKS",
    );
    expect(blocked.childTaskIds).toEqual(["task-open"]);
  });

  test("preserves the two child-task closed-status sets", async () => {
    const harness = createHarness();
    const target = await createRfc(harness);
    harness.tasks.addTask(
      childTask(target.id, {
        taskId: "task-placement",
        status: TASK_WORK_STATUS_PLACEMENT,
      }),
    );
    await expectError(
      () =>
        harness.management.rfcs.changeStatus(admin, {
          rfcId: target.id,
          expectedVersion: target.version,
          status: "Сделан",
        }),
      "RFCMANAGEMENT_OPEN_CHILD_TASKS",
    );

    const cancelled = await harness.management.rfcs.changeStatus(admin, {
      rfcId: target.id,
      expectedVersion: target.version,
      status: "Аннулирован",
      cause: "Отказ клиента",
    });
    expect(cancelled.rfc.status).toBe("Аннулирован");
    expect(cancelled.rfc.agreedHours).toBe("0.00");

    const other = await createRfc(harness, admin, {
      descriptionForLuvr: "ЛУВР",
    });
    harness.tasks.addTask(
      childTask(other.id, {
        taskId: "task-deleted",
        status: "ВРаботе",
        isDeleted: true,
      }),
    );
    const accepted = await harness.management.rfcs.changeStatus(admin, {
      rfcId: other.id,
      expectedVersion: other.version,
      status: "Сделан",
    });
    expect(accepted.rfc.status).toBe("Сделан");

    const subproject = await createRfc(harness, admin, {
      descriptionForLuvr: "ЛУВР",
      agreedHours: "1.00",
    });
    harness.tasks.addTask(
      childTask(subproject.id, {
        taskId: "task-subproject-placement",
        linkedBy: "subproject",
        status: TASK_WORK_STATUS_PLACEMENT,
      }),
    );
    const strictSetIgnored = await harness.management.rfcs.changeStatus(admin, {
      rfcId: subproject.id,
      expectedVersion: subproject.version,
      status: "Сделан",
    });
    expect(strictSetIgnored.rfc.status).toBe("Сделан");
  });

  test("blocks a billing-locked status change and preserves terminal lock behaviour", async () => {
    const harness = createHarness();
    const created = await createRfc(harness, admin, {
      descriptionForLuvr: "ЛУВР",
    });
    const done = await harness.management.rfcs.changeStatus(admin, {
      rfcId: created.id,
      expectedVersion: created.version,
      status: "Сделан",
    });
    expect(done.rfc.status).toBe("Сделан");
    harness.billingLocks.setLock(created.id, {
      workSheetId: "sheet-1",
      settlementSheetId: null,
    });
    const locked = await expectError(
      () =>
        harness.management.rfcs.changeStatus(admin, {
          rfcId: created.id,
          expectedVersion: done.rfc.version,
          status: "ВРаботе",
        }),
      "RFCMANAGEMENT_BILLING_LOCKED",
    );
    expect(locked.billingDocuments).toEqual(["sheet-1"]);

    const unlocked = await createRfc(harness, admin, {
      descriptionForLuvr: "ЛУВР",
    });
    const closed = await harness.management.rfcs.changeStatus(admin, {
      rfcId: unlocked.id,
      expectedVersion: unlocked.version,
      status: "Закрыт",
    });
    expect(closed.rfc.status).toBe("Закрыт");
    const reopened = await harness.management.rfcs.changeStatus(admin, {
      rfcId: unlocked.id,
      expectedVersion: closed.rfc.version,
      status: "ВРаботе",
    });
    expect(reopened.rfc.status).toBe("ВРаботе");

    const closedAgain = await harness.management.rfcs.changeStatus(admin, {
      rfcId: unlocked.id,
      expectedVersion: reopened.rfc.version,
      status: "Закрыт",
    });
    expect(closedAgain.rfc.status).toBe("Закрыт");
    harness.billingLocks.setLock(unlocked.id, {
      workSheetId: null,
      settlementSheetId: "settlement-1",
    });
    const terminal = await expectError(
      () =>
        harness.management.rfcs.changeStatus(admin, {
          rfcId: unlocked.id,
          expectedVersion: closedAgain.rfc.version,
          status: "ВРаботе",
        }),
      "RFCMANAGEMENT_BILLING_LOCKED",
    );
    expect(terminal.cause).toBe("TERMINAL_STATUS_LOCKED");
  });

  test("re-runs terminal checks on a same-status write and records the write", async () => {
    const harness = createHarness();
    const created = await createRfc(harness, admin, {
      descriptionForLuvr: "ЛУВР",
    });
    const done = await harness.management.rfcs.changeStatus(admin, {
      rfcId: created.id,
      expectedVersion: created.version,
      status: "Сделан",
    });
    const unchanged = await harness.management.rfcs.changeStatus(admin, {
      rfcId: created.id,
      expectedVersion: done.rfc.version,
      status: "Сделан",
    });
    expect(unchanged.decision.code).toBe("STATUS_UNCHANGED");
    expect(unchanged.history?.revision).toBe(3);
    expect(unchanged.rfc.status).toBe("Сделан");

    harness.tasks.addTask(
      childTask(created.id, { taskId: "task-reopened", status: "ВРаботе" }),
    );
    await expectError(
      () =>
        harness.management.rfcs.changeStatus(admin, {
          rfcId: created.id,
          expectedVersion: unchanged.rfc.version,
          status: "Сделан",
        }),
      "RFCMANAGEMENT_OPEN_CHILD_TASKS",
    );
    await expectError(
      () =>
        harness.management.rfcs.updateRfc(admin, {
          rfcId: created.id,
          expectedVersion: unchanged.rfc.version,
          name: "Позднее изменение",
        }),
      "RFCMANAGEMENT_OPEN_CHILD_TASKS",
    );
  });

  test("locks the payment flag for a paid counterparty unless the actor has full rights", async () => {
    const harness = createHarness();
    const created = await createRfc(harness);
    const blocked = await expectError(
      () =>
        harness.management.rfcs.updateRfc(manager, {
          rfcId: created.id,
          expectedVersion: created.version,
          paymentByRfc: false,
        }),
      "RFCMANAGEMENT_POLICY_VIOLATION",
    );
    expect(blocked.field).toBe("paymentByRfc");
    const allowed = await harness.management.rfcs.updateRfc(admin, {
      rfcId: created.id,
      expectedVersion: created.version,
      paymentByRfc: false,
    });
    expect(allowed.rfc.paymentByRfc).toBe(false);
  });

  test("makes a closed RFC read-only for field updates", async () => {
    const harness = createHarness();
    const created = await createRfc(harness, admin, {
      descriptionForLuvr: "ЛУВР",
    });
    const closed = await harness.management.rfcs.changeStatus(admin, {
      rfcId: created.id,
      expectedVersion: created.version,
      status: "Закрыт",
    });
    const blocked = await expectError(
      () =>
        harness.management.rfcs.updateRfc(admin, {
          rfcId: created.id,
          expectedVersion: closed.rfc.version,
          name: "Новое имя",
        }),
      "RFCMANAGEMENT_POLICY_VIOLATION",
    );
    expect(blocked.cause).toBe("rfc-closed");
  });
});

// ---------------------------------------------------------------------------
// Hours
// ---------------------------------------------------------------------------

describe("M-021 exact hours", () => {
  test("calculates agreed, project and spent hours with exact decimals", () => {
    const messages: string[] = [];
    const hours = createRfcHoursCalculator({
      info: (message: string): void => {
        messages.push(message);
      },
    });
    const overrun = hours.calculate({
      agreedHours: "10.50",
      projectAgreedHours: "100.00",
      otherRfcHours: ["89.50"],
      spentMinutes: 631n,
    });
    expect(overrun.kind).toBe("AGREED_HOURS_EXCEEDED");
    expect(overrun.breakdown.agreedHours).toBe("10.50");
    expect(overrun.breakdown.projectAllocatedHours).toBe("100.00");
    expect(overrun.breakdown.spentMinutes).toBe("631");
    expect(overrun.breakdown.spentHours).toBe("10.52");
    expect(overrun.breakdown.agreedOverrunMinutes).toBe("1.00");
    expect(overrun.breakdown.agreedOverrunHours).toBe("0.02");
    expect(overrun.breakdown.remainingAgreedHours).toBe("-0.02");
    expect(overrun.breakdown.projectOverrunHours).toBe("0.00");
    expect(overrun.breakdown.remainingProjectHours).toBe("0.00");
    expect(
      messages.filter(
        (message) => message ===
          `${RFC_LOG_MARKERS.calculateHours} RFC hours calculated.`,
      ).length,
    ).toBeGreaterThan(0);

    const project = hours.calculate({
      agreedHours: "10.50",
      projectAgreedHours: "100.00",
      otherRfcHours: ["90.00"],
      spentMinutes: 0n,
    });
    expect(project.kind).toBe("PROJECT_HOURS_EXCEEDED");
    expect(project.breakdown.projectOverrunHours).toBe("0.50");
    expect(project.breakdown.remainingProjectHours).toBe("-0.50");

    const within = hours.calculate({
      agreedHours: "1.00",
      projectAgreedHours: "100.00",
      otherRfcHours: [],
      spentMinutes: 60n,
    });
    expect(within.kind).toBe("WITHIN_LIMIT");
    expect(within.breakdown.agreedOverrunHours).toBe("0.00");
  });

  test("returns typed missing results and rejects JavaScript numbers", () => {
    const hours = createRfcHoursCalculator();
    expect(
      hours.calculate({ agreedHours: null, projectAgreedHours: "1.00" }).kind,
    ).toBe("MISSING_AGREED_HOURS");
    expect(
      hours.calculate({ agreedHours: "1.00", projectAgreedHours: null }).kind,
    ).toBe("MISSING_PROJECT_HOURS");
    expect(() =>
      hours.calculate({
        agreedHours: 1 as never,
        projectAgreedHours: "1.00",
      }),
    ).toThrow(RfcManagementError);
    expect(() =>
      hours.calculate({
        agreedHours: "1.00",
        projectAgreedHours: "1.00",
        spentMinutes: 1.5 as never,
      }),
    ).toThrow(RfcManagementError);
  });

  test("blocks a terminal transition on agreed-hours overrun unless full rights or budget control is off", async () => {
    const harness = createHarness();
    const created = await createRfc(harness, admin, {
      agreedHours: "1.00",
      descriptionForLuvr: "ЛУВР",
    });
    harness.tasks.addTask(
      childTask(created.id, {
        taskId: "task-closed",
        status: TASK_WORK_STATUS_DONE,
        clientMinutes: 61n,
      }),
    );
    const blocked = await expectError(
      () =>
        harness.management.rfcs.changeStatus(manager, {
          rfcId: created.id,
          expectedVersion: created.version,
          status: "Сделан",
        }),
      "RFCMANAGEMENT_HOURS_OVER_LIMIT",
    );
    expect(blocked.hours?.agreedOverrunHours).toBe("0.02");

    const bypassed = await harness.management.rfcs.changeStatus(admin, {
      rfcId: created.id,
      expectedVersion: created.version,
      status: "Сделан",
    });
    expect(bypassed.rfc.status).toBe("Сделан");

    const budgetOff = await createRfc(harness, admin, {
      agreedHours: "1.00",
      budgetControlEnabled: false,
      descriptionForLuvr: "ЛУВР",
    });
    harness.tasks.addTask(
      childTask(budgetOff.id, {
        taskId: "task-closed-2",
        status: TASK_WORK_STATUS_DONE,
        clientMinutes: 61n,
      }),
    );
    const accepted = await harness.management.rfcs.changeStatus(manager, {
      rfcId: budgetOff.id,
      expectedVersion: budgetOff.version,
      status: "Сделан",
    });
    expect(accepted.rfc.status).toBe("Сделан");
  });

  test("blocks creation when the project allocation is exceeded", async () => {
    const harness = createHarness();
    await createRfc(harness, admin, { agreedHours: "90.00" });
    const blocked = await expectError(
      () => createRfc(harness, admin, { name: "RFC 2", agreedHours: "11.00" }),
      "RFCMANAGEMENT_HOURS_OVER_LIMIT",
    );
    expect(blocked.hours?.projectOverrunHours).toBe("1.00");
    expect(harness.store.snapshot().rfcs.length).toBe(1);
  });

  test("writes the RFCДляОплаты row with exact minutes", async () => {
    const harness = createHarness();
    const created = await createRfc(harness, admin, {
      agreedHours: "1.00",
      descriptionForLuvr: "ЛУВР",
    });
    harness.tasks.addTask(
      childTask(created.id, {
        taskId: "task-basis",
        status: TASK_WORK_STATUS_DONE,
        clientMinutes: 60n,
        responsibleActualMinutes: 30n,
        executorActualMinutes: 20n,
        curatorActualMinutes: 10n,
      }),
    );
    harness.tasks.addTask(
      childTask(created.id, {
        taskId: "task-subproject",
        status: TASK_WORK_STATUS_DONE,
        linkedBy: "subproject",
        clientMinutes: 999n,
      }),
    );
    const done = await harness.management.rfcs.changeStatus(admin, {
      rfcId: created.id,
      expectedVersion: created.version,
      status: "Сделан",
    });
    expect(done.rfc.status).toBe("Сделан");
    const registration = harness.store
      .snapshot()
      .paymentRegistrations.find((row) => row.rfcId === created.id);
    expect(registration).toBeDefined();
    expect(registration?.agreedHours).toBe("1.00");
    expect(registration?.responsibleTimeForRfcMinutes).toBe("0.00");
    expect(registration?.clientMinutes).toBe("60");
    expect(registration?.responsibleActualMinutes).toBe("30");
    expect(registration?.executorActualMinutes).toBe("20");
    expect(registration?.curatorActualMinutes).toBe("10");
  });
});

// ---------------------------------------------------------------------------
// History, versions and idempotency
// ---------------------------------------------------------------------------

describe("M-021 history, versions and upsert", () => {
  test("appends one immutable snapshot per write with actor, timestamp and version", async () => {
    const harness = createHarness();
    const created = await createRfc(harness);
    const updated = await harness.management.rfcs.updateRfc(admin, {
      rfcId: created.id,
      expectedVersion: created.version,
      name: "RFC обновлён",
    });
    expect(updated.history?.revision).toBe(2);
    expect(updated.history?.snapshot.name).toBe("RFC обновлён");
    const changed = await harness.management.rfcs.changeStatus(admin, {
      rfcId: created.id,
      expectedVersion: updated.rfc.version,
      status: "ВРаботе",
    });
    expect(changed.history?.revision).toBe(3);
    expect(changed.history?.operation).toBe("status");
    const history = await harness.management.history.list(admin, created.id);
    expect(history.map((entry) => entry.revision)).toEqual([1, 2, 3]);
    expect(history.map((entry) => entry.snapshot.name)).toEqual([
      "RFC Альфа",
      "RFC обновлён",
      "RFC обновлён",
    ]);
    expect(history[0]?.version).toBe(1n);
    expect(history[1]?.version).toBe(2n);
    expect(history[2]?.version).toBe(3n);
    expect(history[0]?.occurredAt).not.toBe(history[1]?.occurredAt);
    const noop = await harness.management.rfcs.updateRfc(admin, {
      rfcId: created.id,
      expectedVersion: changed.rfc.version,
      name: "RFC обновлён",
    });
    expect(noop.history).toBeNull();
    expect((await harness.management.history.list(admin, created.id)).length).toBe(3);
    await expectError(
      () => harness.management.history.list(clientOne, created.id),
      "RFCMANAGEMENT_POLICY_VIOLATION",
    );
  });

  test("rejects a stale optimistic version without appending history", async () => {
    const harness = createHarness();
    const created = await createRfc(harness);
    const updated = await harness.management.rfcs.updateRfc(admin, {
      rfcId: created.id,
      expectedVersion: created.version,
      name: "RFC 2",
    });
    expect(updated.rfc.version).toBe(2n);
    await expectError(
      () =>
        harness.management.rfcs.updateRfc(admin, {
          rfcId: created.id,
          expectedVersion: created.version,
          name: "RFC 3",
        }),
      "RFCMANAGEMENT_VERSION_CONFLICT",
    );
    expect((await harness.management.history.list(admin, created.id)).length).toBe(2);
  });

  test("upserts by source key idempotently and records only real changes", async () => {
    const harness = createHarness();
    const first = await harness.management.rfcs.upsertRfc(
      admin,
      upsertInput("000000001"),
    );
    expect(first.created).toBe(true);
    expect(first.changed).toBe(true);
    expect(first.history?.operation).toBe("create");
    const second = await harness.management.rfcs.upsertRfc(
      admin,
      upsertInput("000000001"),
    );
    expect(second.created).toBe(false);
    expect(second.changed).toBe(false);
    expect(second.history).toBeNull();
    expect(second.rfc.version).toBe(1n);
    const third = await harness.management.rfcs.upsertRfc(
      admin,
      upsertInput("000000001", { name: "RFC изменён" }),
    );
    expect(third.changed).toBe(true);
    expect(third.rfc.version).toBe(2n);
    expect(third.history?.operation).toBe("update");
    expect(third.history?.snapshot.name).toBe("RFC изменён");
    expect((await harness.management.history.list(admin, first.rfc.id)).length).toBe(2);
    await expectError(
      () =>
        harness.management.rfcs.upsertRfc(
          admin,
          upsertInput("000000002", { projectId: "missing-project" }),
        ),
      "RFCMANAGEMENT_UNKNOWN_REFERENCE",
    );
  });

  test("soft-deletes, clears registration and blocks further transitions", async () => {
    const harness = createHarness();
    const created = await createRfc(harness, admin, {
      descriptionForLuvr: "ЛУВР",
    });
    const done = await harness.management.rfcs.changeStatus(admin, {
      rfcId: created.id,
      expectedVersion: created.version,
      status: "Сделан",
    });
    expect(harness.store.snapshot().paymentRegistrations.length).toBe(1);
    const deleted = await harness.management.rfcs.softDeleteRfc(admin, {
      rfcId: created.id,
      expectedVersion: done.rfc.version,
    });
    expect(deleted.rfc.isDeleted).toBe(true);
    expect(deleted.history?.operation).toBe("soft-delete");
    expect(harness.store.snapshot().paymentRegistrations.length).toBe(0);
    expect(
      (await harness.management.rfcs.listRfcs(admin)).some(
        (rfc) => rfc.id === created.id,
      ),
    ).toBe(false);
    expect(
      (await harness.management.rfcs.listRfcs(admin, { includeDeleted: true })).some(
        (rfc) => rfc.id === created.id,
      ),
    ).toBe(true);
    await expectError(
      () =>
        harness.management.rfcs.changeStatus(admin, {
          rfcId: created.id,
          expectedVersion: deleted.rfc.version,
          status: "ВРаботе",
        }),
      "RFCMANAGEMENT_POLICY_VIOLATION",
    );
  });

  test("rolls back a failed create and leaves no state", async () => {
    const harness = createHarness();
    await expectError(
      () => createRfc(harness, admin, { systemId: "missing-system" }),
      "RFCMANAGEMENT_UNKNOWN_REFERENCE",
    );
    expect(harness.store.snapshot().rfcs.length).toBe(0);
    expect(harness.store.snapshot().history.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Authorization, client isolation and field authority
// ---------------------------------------------------------------------------

describe("M-021 authorization and client projection", () => {
  test("keeps clients to their own counterparty with redacted fields", async () => {
    const harness = createHarness();
    const own = await createRfc(harness, admin, {
      name: "RFC клиента 1",
      comment: "Внутренний комментарий",
      clientComment: "Комментарий клиента",
      paymentByRfc: true,
    });
    await createRfc(harness, admin, {
      clientId: "cp-2",
      projectId: "project-2",
      name: "RFC клиента 2",
    });
    await createRfc(harness, admin, {
      name: "Внутренний RFC",
      projectId: "project-internal",
      isInternal: true,
    });

    const one = await harness.management.rfcs.listRfcs(clientOne);
    expect(one.map((rfc) => rfc.name)).toEqual(["RFC клиента 1"]);
    const two = await harness.management.rfcs.listRfcs(clientTwo);
    expect(two.map((rfc) => rfc.name)).toEqual(["RFC клиента 2"]);

    const view = await harness.management.rfcs.getRfc(clientOne, own.id);
    expect(view.clientComment).toBe("Комментарий клиента");
    expect(view.agreedHours).toBe("10.00");
    expect(view.redactedFields).toContain("comment");
    expect(view.redactedFields).toContain("responsibleEmployeeId");
    expect(view.redactedFields).toContain("paymentByRfc");
    expect(view.redactedFields).toContain("executorEmployeeIds");
    expect(view.comment).toBeUndefined();
    expect(view.responsibleEmployeeId).toBeUndefined();
    expect(view.paymentByRfc).toBeUndefined();
    await expectError(
      () => harness.management.rfcs.getRfc(clientTwo, own.id),
      "RFCMANAGEMENT_NOT_FOUND",
    );
  });

  test("redacts the internal comment from an internal actor without the permission", async () => {
    const harness = createHarness();
    const created = await createRfc(harness, admin, {
      comment: "Секретный внутренний комментарий",
    });
    const view = await harness.management.rfcs.getRfc(responsible, created.id);
    expect(view.comment).toBeUndefined();
    expect(view.redactedFields).toContain("comment");
    const adminView = await harness.management.rfcs.getRfc(admin, created.id);
    expect(adminView.comment).toBe("Секретный внутренний комментарий");
  });

  test("enforces canonical permissions, field authority and fill rules", async () => {
    const harness = createHarness();
    await expectError(
      () => createRfc(harness, viewer),
      "RFCMANAGEMENT_POLICY_VIOLATION",
    );
    const budget = await expectError(
      () => createRfc(harness, manager, { budgetControlEnabled: false }),
      "RFCMANAGEMENT_POLICY_VIOLATION",
    );
    expect(budget.field).toBe("budgetControlEnabled");
    const internal = await expectError(
      () => createRfc(harness, manager, { isInternal: true }),
      "RFCMANAGEMENT_POLICY_VIOLATION",
    );
    expect(internal.field).toBe("isInternal");
    const payment = await expectError(
      () => createRfc(harness, manager, { paymentByRfc: false }),
      "RFCMANAGEMENT_POLICY_VIOLATION",
    );
    expect(payment.field).toBe("paymentByRfc");
    const missingInitiator = await expectError(
      () => createRfc(harness, admin, { initiatorId: null }),
      "RFCMANAGEMENT_INVALID_INPUT",
    );
    expect(missingInitiator.field).toBe("initiatorId");
    const missingCause = await expectError(
      () =>
        harness.management.rfcs.createRfc(
          admin,
          baseInput({ status: "Аннулирован" }),
        ),
      "RFCMANAGEMENT_INVALID_INPUT",
    );
    expect(missingCause.field).toBe("cause");
    const missingLuvr = await expectError(
      () =>
        harness.management.rfcs.createRfc(
          admin,
          baseInput({ status: "Закрыт" }),
        ),
      "RFCMANAGEMENT_INVALID_INPUT",
    );
    expect(missingLuvr.field).toBe("descriptionForLuvr");
    expect(harness.store.snapshot().rfcs.length).toBe(0);
  });

  test("keeps a client from writing and lets a draft be created without a project", async () => {
    const harness = createHarness();
    await expectError(
      () =>
        harness.management.rfcs.createRfc(
          clientOne,
          baseInput({ projectId: null, typeRfc: null }),
        ),
      "RFCMANAGEMENT_POLICY_VIOLATION",
    );
    const draft = await harness.management.rfcs.createRfc(admin, {
      clientId: "cp-1",
      systemId: "system-1",
      name: "Черновик",
      description: "Описание черновика",
      initiatorId: "emp-1",
    });
    expect(draft.rfc.status).toBe("ВПостановке");
    expect(draft.rfc.projectId).toBeNull();
    expect(draft.rfc.typeRfc).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Markers and log hygiene
// ---------------------------------------------------------------------------

describe("M-021 markers and log hygiene", () => {
  test("emits the declared markers and never logs payloads or personal data", async () => {
    const harness = createHarness();
    const secretName = "Секретное имя RFC";
    const secretDescription = "Иванов Иван Иванович, паспорт 1234 567890";
    const secretComment = "+7 900 000-00-00";
    const created = await createRfc(harness, admin, {
      name: secretName,
      description: secretDescription,
      comment: secretComment,
      descriptionForLuvr: "ЛУВР",
    });
    await harness.management.rfcs.changeStatus(admin, {
      rfcId: created.id,
      expectedVersion: created.version,
      status: "ВРаботе",
    });
    const messages = harness.messages;
    expect(messages.length).toBeGreaterThanOrEqual(3);
    expect(
      messages.some((message) =>
        message.startsWith(RFC_LOG_MARKERS.validateStatus),
      ),
    ).toBe(true);
    expect(
      messages.some((message) =>
        message.startsWith(RFC_LOG_MARKERS.calculateHours),
      ),
    ).toBe(true);
    expect(
      messages.some((message) =>
        message.startsWith(RFC_LOG_MARKERS.parityNotes),
      ),
    ).toBe(true);
    expect(messages.every((message) => message.startsWith("[RfcManagement]["))).toBe(
      true,
    );
    for (const message of messages) {
      expect(message).not.toContain(secretName);
      expect(message).not.toContain(secretDescription);
      expect(message).not.toContain(secretComment);
      expect(message).not.toContain("1234 567890");
      expect(message).not.toContain("user-admin");
      expect(message).not.toContain(created.id);
    }
  });
});
