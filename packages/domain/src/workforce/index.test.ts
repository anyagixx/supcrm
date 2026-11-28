import { describe, expect, test } from "bun:test";
import { toUtcTimestamp } from "../../../data/src/foundation/index";
import { IDENTITY_PERMISSIONS } from "../identity/index";
import {
  WORKFORCE_LOG_MARKERS,
  WORKFORCE_PERMISSIONS,
  WorkforceDirectoryError,
  createBusinessTimePort,
  createInMemoryIdentityUserReferencePort,
  createInMemoryPositionReferencePort,
  createInMemoryWorkforceStore,
  createWorkforceDirectory,
  type Employee,
  type InMemoryWorkforceStore,
  type NotificationPreferenceRepository,
  type WorkforceActor,
  type WorkforceDirectory,
  type WorkforceRepositories,
  type WorkforceTransaction,
  type WorkforceTransactionManager,
} from "./index";

const FIXED_NOW = toUtcTimestamp("2026-11-28T09:00:00.000Z");

/** M-003 canonical identity permission set; M-011 must mirror it exactly. */
const CANONICAL_PERMISSIONS = Object.freeze([
  "task:read",
  "task:create",
  "task:update",
  "task:comment",
  "task:assign",
  "project:read",
  "project:create",
  "project:update",
  "user:manage",
  "payroll:read",
  "rate:read",
  "taxId:read",
  "internalComment:read",
] as const);

const PII = Object.freeze({
  managerLastName: "Менеджеров",
  traineeLastName: "Стажеров",
  traineeFirstName: "Иван",
  phone: "+7 900 000-00-00",
  mailboxRef: "mailbox-1",
  telegramAccount: "@trainee_secret",
  skype: "trainee.skype",
});

const admin: WorkforceActor = Object.freeze({
  id: "user-admin",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
});

/** Holds only user:manage: directory administration without payroll visibility. */
const personnelAdmin: WorkforceActor = Object.freeze({
  id: "user-personnel",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze([]),
  permissions: Object.freeze(["user:manage"]),
});

const managerActor: WorkforceActor = Object.freeze({
  id: "user-manager",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["manager"]),
  permissions: Object.freeze([]),
});

const curatorActor: WorkforceActor = Object.freeze({
  id: "user-curator",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["curator"]),
  permissions: Object.freeze([]),
});

const auditorActor: WorkforceActor = Object.freeze({
  id: "user-auditor",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["auditor"]),
  permissions: Object.freeze([]),
});

const outsiderActor: WorkforceActor = Object.freeze({
  id: "user-outsider",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["viewer"]),
  permissions: Object.freeze([]),
});

/** The trainee acting on their own record (legacy self-edit). */
const traineeSelfActor: WorkforceActor = Object.freeze({
  id: "user-trainee",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["executor"]),
  permissions: Object.freeze([]),
});

const clientActor: WorkforceActor = Object.freeze({
  id: "user-client",
  kind: "client",
  employerId: "tenant-1",
  roles: Object.freeze(["client_member"]),
  permissions: Object.freeze([]),
});

interface Harness {
  readonly directory: WorkforceDirectory;
  readonly store: InMemoryWorkforceStore;
  readonly logs: string[];
}

function createHarness(
  options: {
    readonly timeZone?: string;
    readonly knownUsers?: readonly string[];
    readonly positions?: readonly string[];
    readonly transactions?: WorkforceTransactionManager;
    readonly store?: InMemoryWorkforceStore;
    readonly logs?: string[];
  } = {},
): Harness {
  const logs = options.logs ?? [];
  const logger = {
    info: (message: string) => logs.push(message),
    warn: (message: string) => logs.push(message),
    error: (message: string) => logs.push(message),
  };
  const store =
    options.store ?? createInMemoryWorkforceStore({ logger });
  const clock = { now: () => FIXED_NOW };
  const businessTime = createBusinessTimePort({
    timeZone: options.timeZone ?? "Europe/Moscow",
    clock,
  });
  let sequence = 0;
  const directory = createWorkforceDirectory({
    transactions: options.transactions ?? store,
    clock,
    logger,
    idGenerator: () => `id-${++sequence}`,
    businessTime,
    identityUsers: createInMemoryIdentityUserReferencePort(
      options.knownUsers ?? [
        "user-admin",
        "user-personnel",
        "user-manager",
        "user-curator",
        "user-auditor",
        "user-outsider",
        "user-trainee",
        "user-deputy",
        "user-victim",
      ],
    ),
    positions: createInMemoryPositionReferencePort(
      options.positions ?? ["pos-1", "pos-2"],
    ),
  });
  return { directory, store, logs };
}

async function expectWorkforceError(
  promise: Promise<unknown>,
  code: WorkforceDirectoryError["code"],
  reason?: string,
): Promise<WorkforceDirectoryError> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(WorkforceDirectoryError);
  const workforceError = caught as WorkforceDirectoryError;
  expect(workforceError.code).toBe(code);
  if (reason !== undefined) {
    expect(workforceError.reason).toBe(reason);
  }
  return workforceError;
}

async function seed(h: Harness) {
  const manager = await h.directory.employees.createEmployee(admin, {
    lastName: PII.managerLastName,
    firstName: "Максим",
    middleName: "Петрович",
    userRef: "user-manager",
    mailboxRef: "mailbox-manager",
    positionRef: "pos-1",
    hireDate: "2025-01-10",
    sourceCode: "000000001",
    plannedDailyLoadMinutes: 480,
    notificationPreferences: {
      commentEmail: true,
      deliveryWindows: [{ startMinute: 720, endMinute: 840 }],
      dailyDigestMinute: 600,
    },
  });
  const curator = await h.directory.employees.createEmployee(admin, {
    lastName: "Кураторов",
    firstName: "Кирилл",
    userRef: "user-curator",
    positionRef: "pos-2",
    sourceCode: "000000002",
    plannedDailyLoadMinutes: 360,
  });
  const trainee = await h.directory.employees.createEmployee(admin, {
    lastName: PII.traineeLastName,
    firstName: PII.traineeFirstName,
    middleName: "Сергеевич",
    phone: PII.phone,
    mailboxRef: PII.mailboxRef,
    telegramAccount: PII.telegramAccount,
    skype: PII.skype,
    userRef: "user-trainee",
    sourceUserRef: "ref-user-trainee",
    managerId: manager.id,
    curatorId: curator.id,
    isTrainee: true,
    hireDate: "2026-02-01",
    plannedDailyLoadMinutes: 240,
    notificationPreferences: {
      commentEmail: true,
      commentTelegram: true,
      deliveryWindows: [{ startMinute: 1_320, endMinute: 480 }],
      dailyDigestMinute: 1_380,
    },
  });
  return { manager, curator, trainee };
}

describe("WorkforceDirectory permission vocabulary", () => {
  test("exports exactly the canonical M-003 13-permission set and rejects ad-hoc permissions", async () => {
    expect(WORKFORCE_PERMISSIONS).toEqual(CANONICAL_PERMISSIONS);
    expect([...WORKFORCE_PERMISSIONS]).toEqual([...IDENTITY_PERMISSIONS]);
    expect(Object.isFrozen(WORKFORCE_PERMISSIONS)).toBe(true);
    const h = createHarness();
    const adHocActor: WorkforceActor = Object.freeze({
      ...admin,
      permissions: Object.freeze(["employee:read"]),
    });
    const error = await expectWorkforceError(
      h.directory.employees.createEmployee(adHocActor, {
        lastName: "Петров",
        firstName: "Пётр",
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "permission",
    );
    expect(error.field).toBe("actor.permissions");
  });

  test("rejects a canonical permission that the actor does not hold", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    await expectWorkforceError(
      h.directory.curators.authorizeTraineeWork(
        curatorActor,
        seeded.trainee.id,
        "payroll:read",
      ),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "permission",
    );
    await expectWorkforceError(
      h.directory.curators.authorizeTraineeWork(
        curatorActor,
        seeded.trainee.id,
        "employee:read" as never,
      ),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "permission",
    );
  });
});

describe("WorkforceDirectory employee aggregate", () => {
  test("persists dump-derived fields, hierarchy, identity links and whole-minute planned load", async () => {
    const h = createHarness();
    const folder = await h.directory.employees.createEmployee(admin, {
      isGroup: true,
      name: "Отдел разработки",
      sourceCode: "000000009",
    });
    expect(folder.isGroup).toBe(true);
    expect(folder.name).toBe("Отдел разработки");
    expect(folder.displayName).toBe("Отдел разработки");

    const created = await h.directory.employees.createEmployee(admin, {
      lastName: PII.managerLastName,
      firstName: "Максим",
      middleName: "Петрович",
      phone: "+7 900 111-22-33",
      mailboxRef: "mailbox-2",
      photoRef: "photo-key-1",
      positionRef: "pos-1",
      userRef: "user-manager",
      sourceUserRef: "ref-user-manager",
      parentId: folder.id,
      hireDate: "2025-01-10",
      sourceCode: "000000001",
      plannedDailyLoadMinutes: 480,
      notificationPreferences: {
        commentEmail: true,
        commentTelegram: true,
        deliveryWindows: [{ startMinute: 720, endMinute: 840 }],
        dailyDigestMinute: 600,
      },
    });
    expect(created.id).toBe("id-2");
    expect(created.version).toBe(1n);
    expect(created.accessVersion).toBe(1);
    expect(created.displayName).toBe(
      `${PII.managerLastName} Максим Петрович`,
    );
    expect(created.name).toBe(`${PII.managerLastName} Максим Петрович`);
    expect(created.lastName).toBe(PII.managerLastName);
    expect(created.phone).toBe("+7 900 111-22-33");
    expect(created.mailboxRef).toBe("mailbox-2");
    expect(created.photoRef).toBe("photo-key-1");
    expect(created.positionRef).toBe("pos-1");
    expect(created.userRef).toBe("user-manager");
    expect(created.sourceUserRef).toBe("ref-user-manager");
    expect(created.parentId).toBe(folder.id);
    expect(created.isGroup).toBe(false);
    expect(created.hireDate).toBe("2025-01-10");
    expect(created.plannedDailyLoadMinutes).toBe(480);
    expect(created.employmentStatus).toBe("active");
    expect(created.orphanedReferences).toEqual([]);
    expect(created.isDeleted).toBe(false);
    expect(created.createdAt).toBe(FIXED_NOW);
    expect(created.redactedFields).toEqual([]);

    const preferences =
      await h.directory.notificationPreferences.getNotificationPreferences(
        admin,
        created.id,
      );
    expect(preferences.commentEmail).toBe(true);
    expect(preferences.commentTelegram).toBe(true);
    expect(preferences.deliveryWindows).toEqual([
      { startMinute: 720, endMinute: 840, startTime: "12:00", endTime: "14:00" },
    ]);
    expect(preferences.dailyDigestTime).toBe("10:00");
    expect(h.store.snapshot().employees).toHaveLength(2);
    expect(h.store.snapshot().notificationPreferences).toHaveLength(2);
  });

  test("projects personal data only to self, administrator or payroll:read holders", async () => {
    const h = createHarness();
    const seeded = await seed(h);

    const managerView = await h.directory.employees.getEmployee(
      managerActor,
      seeded.trainee.id,
    );
    expect(managerView.phone).toBeUndefined();
    expect(managerView.displayName).toBeUndefined();
    expect(managerView.lastName).toBeUndefined();
    expect(managerView.mailboxRef).toBeUndefined();
    expect(managerView.userRef).toBeUndefined();
    expect(managerView.sourceUserRef).toBeUndefined();
    expect(managerView.plannedDailyLoadMinutes).toBeUndefined();
    expect(managerView.redactedFields).toContain("phone");
    expect(managerView.redactedFields).toContain("displayName");
    expect(managerView.redactedFields).toContain("userRef");
    expect(managerView.redactedFields).toContain("plannedDailyLoadMinutes");

    const auditorView = await h.directory.employees.getEmployee(
      auditorActor,
      seeded.trainee.id,
    );
    expect(auditorView.phone).toBe(PII.phone);
    expect(auditorView.plannedDailyLoadMinutes).toBe(240);
    expect(auditorView.redactedFields).toEqual([]);

    const selfView = await h.directory.employees.getEmployee(
      traineeSelfActor,
      seeded.trainee.id,
    );
    expect(selfView.phone).toBe(PII.phone);
    expect(selfView.userRef).toBe("user-trainee");
    expect(selfView.plannedDailyLoadMinutes).toBeUndefined();
    expect(selfView.redactedFields).toEqual(["plannedDailyLoadMinutes"]);

    const adminView = await h.directory.employees.getEmployee(
      admin,
      seeded.trainee.id,
    );
    expect(adminView.plannedDailyLoadMinutes).toBe(240);
    expect(h.logs.join("\n")).toContain(WORKFORCE_LOG_MARKERS.projectEmployee);
  });

  test("requires a curator for a trainee and validates opaque references", async () => {
    const h = createHarness();
    const traineeError = await expectWorkforceError(
      h.directory.employees.createEmployee(admin, {
        lastName: "Стажёров",
        firstName: "Иван",
        isTrainee: true,
      }),
      "WORKFORCEDIRECTORY_INVALID_INPUT",
    );
    expect(traineeError.field).toBe("curatorId");

    const userError = await expectWorkforceError(
      h.directory.employees.createEmployee(admin, {
        lastName: "Сотрудников",
        firstName: "Семён",
        userRef: "user-unknown",
      }),
      "WORKFORCEDIRECTORY_UNKNOWN_REFERENCE",
    );
    expect(userError.field).toBe("userRef");

    const positionError = await expectWorkforceError(
      h.directory.employees.createEmployee(admin, {
        lastName: "Сотрудников",
        firstName: "Семён",
        positionRef: "pos-unknown",
      }),
      "WORKFORCEDIRECTORY_UNKNOWN_REFERENCE",
    );
    expect(positionError.field).toBe("positionRef");

    const created = await h.directory.employees.createEmployee(admin, {
      lastName: "Сотрудников",
      firstName: "Семён",
    });
    const selfDeputy = await expectWorkforceError(
      h.directory.employees.updateEmployee(admin, {
        employeeId: created.id,
        expectedVersion: created.version,
        deputyId: created.id,
      }),
      "WORKFORCEDIRECTORY_INVALID_INPUT",
    );
    expect(selfDeputy.field).toBe("deputyId");
  });

  test("rejects self-parent, descendant cycles and cross-tenant managers", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const selfParent = await expectWorkforceError(
      h.directory.employees.updateEmployee(admin, {
        employeeId: seeded.manager.id,
        expectedVersion: seeded.manager.version,
        managerId: seeded.manager.id,
      }),
      "WORKFORCEDIRECTORY_HIERARCHY_CYCLE",
    );
    expect(selfParent.reason).toBe("cycle");

    await expectWorkforceError(
      h.directory.employees.updateEmployee(admin, {
        employeeId: seeded.manager.id,
        expectedVersion: seeded.manager.version,
        managerId: seeded.trainee.id,
      }),
      "WORKFORCEDIRECTORY_HIERARCHY_CYCLE",
    );

    const otherTenantEmployee = await h.directory.employees.createEmployee(
      { ...admin, employerId: "tenant-2" },
      { lastName: "Другой", firstName: "Тенант" },
    );
    const crossTenant = await expectWorkforceError(
      h.directory.employees.updateEmployee(admin, {
        employeeId: seeded.manager.id,
        expectedVersion: seeded.manager.version,
        managerId: otherTenantEmployee.id,
      }),
      "WORKFORCEDIRECTORY_UNKNOWN_REFERENCE",
    );
    expect(crossTenant.field).toBe("managerId");
  });

  test("preserves the dump folder hierarchy and keeps folders out of the employee chain", async () => {
    const h = createHarness();
    const groupError = await expectWorkforceError(
      h.directory.employees.createEmployee(admin, { isGroup: true }),
      "WORKFORCEDIRECTORY_INVALID_INPUT",
    );
    expect(groupError.field).toBe("name");
    await expectWorkforceError(
      h.directory.employees.createEmployee(admin, {
        isGroup: true,
        name: "Отдел",
        userRef: "user-manager",
      }),
      "WORKFORCEDIRECTORY_INVALID_INPUT",
    );

    const group = await h.directory.employees.createEmployee(admin, {
      isGroup: true,
      name: "Отдел",
    });
    const child = await h.directory.employees.createEmployee(admin, {
      lastName: "Сотрудников",
      firstName: "Семён",
      parentId: group.id,
    });
    expect(child.parentId).toBe(group.id);

    const listed = await h.directory.employees.listEmployees(admin);
    expect(listed.map((employee) => employee.id)).not.toContain(group.id);
    const listedWithGroups = await h.directory.employees.listEmployees(admin, {
      includeGroups: true,
    });
    expect(listedWithGroups.map((employee) => employee.id)).toContain(group.id);

    await expectWorkforceError(
      h.directory.employees.createEmployee(admin, {
        lastName: "Вложенный",
        firstName: "В",
        parentId: child.id,
      }),
      "WORKFORCEDIRECTORY_INVALID_INPUT",
    );
    await expectWorkforceError(
      h.directory.employees.createEmployee(admin, {
        lastName: "Менеджеров",
        firstName: "Группа",
        managerId: group.id,
      }),
      "WORKFORCEDIRECTORY_UNKNOWN_REFERENCE",
    );
    await expectWorkforceError(
      h.directory.employees.assertCanStartSession({
        tenantId: "tenant-1",
        employeeId: group.id,
      }),
      "WORKFORCEDIRECTORY_NOT_FOUND",
    );

    const nested = await h.directory.employees.createEmployee(admin, {
      isGroup: true,
      name: "Группа",
      parentId: group.id,
    });
    const cycle = await expectWorkforceError(
      h.directory.employees.updateEmployee(admin, {
        employeeId: group.id,
        expectedVersion: group.version,
        parentId: nested.id,
      }),
      "WORKFORCEDIRECTORY_HIERARCHY_CYCLE",
    );
    expect(cycle.field).toBe("parentId");
  });

  test("refuses to soft-delete a catalog folder with live child nodes", async () => {
    const h = createHarness();
    const folder = await h.directory.employees.createEmployee(admin, {
      isGroup: true,
      name: "Отдел с детьми",
    });
    const child = await h.directory.employees.createEmployee(admin, {
      lastName: "Ребёнков",
      firstName: "Иван",
      parentId: folder.id,
    });

    const denied = await expectWorkforceError(
      h.directory.employees.softDeleteEmployee(admin, {
        employeeId: folder.id,
        expectedVersion: folder.version,
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "live-children",
    );
    expect(denied.field).toBe("employeeId");
    const untouched = await h.directory.employees.getEmployee(
      admin,
      folder.id,
    );
    expect(untouched.isDeleted).toBe(false);
    expect(untouched.version).toBe(folder.version);

    // Once the child is deleted the folder itself may be retired.
    const deletedChild = await h.directory.employees.softDeleteEmployee(admin, {
      employeeId: child.id,
      expectedVersion: child.version,
    });
    expect(deletedChild.isDeleted).toBe(true);
    const deletedFolder = await h.directory.employees.softDeleteEmployee(
      admin,
      {
        employeeId: folder.id,
        expectedVersion: folder.version,
      },
    );
    expect(deletedFolder.isDeleted).toBe(true);
  });

  test("flags parentId orphans and repairs the hierarchy on restore", async () => {
    const h = createHarness();
    const folder = await h.directory.employees.createEmployee(admin, {
      isGroup: true,
      name: "Старое подразделение",
    });
    const seeded = await seed(h);
    const child = await h.directory.employees.createEmployee(admin, {
      lastName: "Осиротев",
      firstName: "Олег",
      parentId: folder.id,
      managerId: seeded.manager.id,
    });

    // Simulate a legacy/migration row whose parent folder was removed out of band: the service
    // guard now refuses this through the API because the child is still live.
    const storedFolder = h.store.snapshot().employees.find(
      (record) => record.id === folder.id,
    )!;
    await h.store.run(async (transaction) => {
      await transaction.employees.save(
        Object.freeze({
          ...storedFolder,
          isDeleted: true,
          deletedAt: FIXED_NOW,
          deletedBy: "legacy-migration",
          version: storedFolder.version + 1n,
          accessVersion: storedFolder.accessVersion + 1,
          updatedAt: FIXED_NOW,
        }),
        storedFolder.version,
      );
    });

    // Deleting the manager refreshes inbound flags for the child, which now reports both the
    // deleted manager and the deleted parent folder.
    const deletedManager = await h.directory.employees.softDeleteEmployee(admin, {
      employeeId: seeded.manager.id,
      expectedVersion: seeded.manager.version,
    });
    const flagged = await h.directory.employees.getEmployee(admin, child.id);
    expect(flagged.orphanedReferences).toEqual(["managerId", "parentId"]);

    await h.directory.employees.restoreEmployee(admin, {
      employeeId: seeded.manager.id,
      expectedVersion: deletedManager.version,
    });
    const stillOrphaned = await h.directory.employees.getEmployee(
      admin,
      child.id,
    );
    expect(stillOrphaned.orphanedReferences).toEqual(["parentId"]);

    // Restoring the child repairs the dangling parent instead of resurrecting a broken hierarchy.
    const deletedChild = await h.directory.employees.softDeleteEmployee(admin, {
      employeeId: child.id,
      expectedVersion: stillOrphaned.version,
    });
    const restored = await h.directory.employees.restoreEmployee(admin, {
      employeeId: child.id,
      expectedVersion: deletedChild.version,
    });
    expect(restored.parentId).toBeNull();
    expect(restored.orphanedReferences).toEqual([]);
  });

  test("validates isGroup/parent consistency and refuses strandable folder flips", async () => {
    const h = createHarness();
    const folder = await h.directory.employees.createEmployee(admin, {
      isGroup: true,
      name: "Переключаемый отдел",
    });
    const child = await h.directory.employees.createEmployee(admin, {
      lastName: "Подчинённов",
      firstName: "Пётр",
      parentId: folder.id,
    });

    const denied = await expectWorkforceError(
      h.directory.employees.updateEmployee(admin, {
        employeeId: folder.id,
        expectedVersion: folder.version,
        isGroup: false,
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "live-children",
    );
    expect(denied.field).toBe("isGroup");

    await h.directory.employees.softDeleteEmployee(admin, {
      employeeId: child.id,
      expectedVersion: child.version,
    });
    const emptyFolder = await h.directory.employees.updateEmployee(admin, {
      employeeId: folder.id,
      expectedVersion: folder.version,
      isGroup: false,
    });
    expect(emptyFolder.isGroup).toBe(false);

    const plain = await h.directory.employees.createEmployee(admin, {
      lastName: "Плоско",
      firstName: "Пётр",
    });
    const asFolder = await h.directory.employees.updateEmployee(admin, {
      employeeId: plain.id,
      expectedVersion: plain.version,
      isGroup: true,
    });
    expect(asFolder.isGroup).toBe(true);
    expect(asFolder.name).toBe("Плоско Пётр");
    const backToEmployee = await h.directory.employees.updateEmployee(admin, {
      employeeId: plain.id,
      expectedVersion: asFolder.version,
      isGroup: false,
    });
    expect(backToEmployee.isGroup).toBe(false);
  });

  test("soft deletion preserves attribution, blocks login and flags inbound relations", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const deleted = await h.directory.employees.softDeleteEmployee(admin, {
      employeeId: seeded.curator.id,
      expectedVersion: seeded.curator.version,
    });
    expect(deleted.isDeleted).toBe(true);
    expect(deleted.deletedAt).toBe(FIXED_NOW);
    expect(deleted.deletedBy).toBe("user-admin");
    expect(deleted.version).toBe(2n);
    expect(deleted.accessVersion).toBe(2);

    const history = await h.directory.employees.getEmployee(
      admin,
      seeded.curator.id,
    );
    expect(history.isDeleted).toBe(true);
    expect(history.displayName).toBe("Кураторов Кирилл");

    const flagged = await h.directory.employees.getEmployee(
      admin,
      seeded.trainee.id,
    );
    expect(flagged.curatorId).toBe(seeded.curator.id);
    expect(flagged.orphanedReferences).toEqual(["curatorId"]);

    const listed = await h.directory.employees.listEmployees(admin);
    expect(listed.map((employee) => employee.id)).not.toContain(
      seeded.curator.id,
    );
    const listedWithDeleted = await h.directory.employees.listEmployees(
      admin,
      { includeDeleted: true },
    );
    expect(listedWithDeleted.map((employee) => employee.id)).toContain(
      seeded.curator.id,
    );

    await expectWorkforceError(
      h.directory.employees.assertCanStartSession({
        tenantId: "tenant-1",
        userRef: "user-curator",
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "deleted",
    );

    const restored = await h.directory.employees.restoreEmployee(admin, {
      employeeId: seeded.curator.id,
      expectedVersion: 2n,
    });
    expect(restored.isDeleted).toBe(false);
    expect(restored.version).toBe(3n);
    const repaired = await h.directory.employees.getEmployee(
      admin,
      seeded.trainee.id,
    );
    expect(repaired.orphanedReferences).toEqual([]);
    const curated = await h.directory.curators.resolveCurator(
      seeded.trainee.id,
    );
    expect(curated.relation).toBe("explicit");
    expect(curated.curatorId).toBe(seeded.curator.id);
  });
});

describe("WorkforceDirectory curator and deputy resolution", () => {
  test("a configured curator or manager ancestor can authorize work; outsiders are denied", async () => {
    const h = createHarness();
    const seeded = await seed(h);

    const curatorGrant = await h.directory.curators.authorizeTraineeWork(
      curatorActor,
      seeded.trainee.id,
    );
    expect(curatorGrant.relation).toBe("curator");
    expect(curatorGrant.permission).toBe("task:read");
    expect(curatorGrant.curatorUserRef).toBe("user-curator");
    expect(curatorGrant.configuredCuratorId).toBe(seeded.curator.id);
    expect(curatorGrant.fallbackApplied).toBe(false);

    const managerGrant = await h.directory.curators.authorizeTraineeWork(
      managerActor,
      seeded.trainee.id,
      "task:update",
    );
    expect(managerGrant.relation).toBe("manager");
    expect(managerGrant.permission).toBe("task:update");

    await expectWorkforceError(
      h.directory.curators.authorizeTraineeWork(
        outsiderActor,
        seeded.trainee.id,
      ),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "relationship",
    );
    await expectWorkforceError(
      h.directory.curators.authorizeTraineeWork(
        { ...curatorActor, id: "user-outsider" },
        seeded.trainee.id,
      ),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "relationship",
    );
    const administratorGrant =
      await h.directory.curators.authorizeTraineeWork(
        admin,
        seeded.trainee.id,
      );
    expect(administratorGrant.relation).toBe("administrator");

    // Legacy УправлениеДоступом: the curator relation exists for any employee, not only trainees.
    const curated = await h.directory.employees.createEmployee(admin, {
      lastName: "Курируемый",
      firstName: "Олег",
      curatorId: seeded.curator.id,
    });
    expect(curated.isTrainee).toBe(false);
    const curatedGrant = await h.directory.curators.authorizeTraineeWork(
      curatorActor,
      curated.id,
    );
    expect(curatedGrant.relation).toBe("curator");
    expect(h.logs.join("\n")).toContain(WORKFORCE_LOG_MARKERS.resolveCurator);
  });

  test("deputy resolution marks manager and curator fallbacks explicitly", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const deputy = await h.directory.employees.createEmployee(admin, {
      lastName: "Заместителев",
      firstName: "Дмитрий",
      userRef: "user-deputy",
    });
    const victim = await h.directory.employees.createEmployee(admin, {
      lastName: "Основин",
      firstName: "Олег",
      userRef: "user-victim",
      managerId: seeded.manager.id,
      deputyId: deputy.id,
    });
    const curatedVictim = await h.directory.employees.createEmployee(admin, {
      lastName: "Курируемый",
      firstName: "Олег",
      deputyId: deputy.id,
      curatorId: seeded.curator.id,
    });
    const direct = await h.directory.deputies.resolveDeputy(victim.id);
    expect(direct.relation).toBe("direct");
    expect(direct.deputyId).toBe(deputy.id);
    expect(direct.deputyUserRef).toBe("user-deputy");
    expect(direct.fallbackApplied).toBe(false);

    const dismissedDeputy = await h.directory.employees.updateEmployee(
      admin,
      {
        employeeId: deputy.id,
        expectedVersion: deputy.version,
        employmentStatus: "dismissed",
      },
    );
    expect(dismissedDeputy.employmentStatus).toBe("dismissed");
    const managerFallback = await h.directory.deputies.resolveDeputy(
      victim.id,
    );
    expect(managerFallback.relation).toBe("manager");
    expect(managerFallback.deputyId).toBe(seeded.manager.id);
    expect(managerFallback.fallbackApplied).toBe(true);
    expect(managerFallback.configuredDeputyId).toBe(deputy.id);

    const curatorFallback = await h.directory.deputies.resolveDeputy(
      curatedVictim.id,
    );
    expect(curatorFallback.relation).toBe("curator");
    expect(curatorFallback.deputyId).toBe(seeded.curator.id);
    expect(curatorFallback.fallbackApplied).toBe(true);
    expect(h.logs.join("\n")).toContain(WORKFORCE_LOG_MARKERS.resolveDeputy);
  });

  test("a substituted curator relation never authorizes work", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    await h.directory.employees.updateEmployee(admin, {
      employeeId: seeded.curator.id,
      expectedVersion: seeded.curator.version,
      employmentStatus: "dismissed",
    });
    const resolution = await h.directory.curators.resolveCurator(
      seeded.trainee.id,
    );
    expect(resolution.relation).toBe("manager");
    expect(resolution.fallbackApplied).toBe(true);
    expect(resolution.configuredCuratorId).toBe(seeded.curator.id);
    expect(resolution.curatorId).toBe(seeded.manager.id);

    // The inactive configured curator cannot authorize; the manager ancestor keeps the modelled
    // manager relation and reports that curator attribution used a fallback.
    await expectWorkforceError(
      h.directory.curators.authorizeTraineeWork(
        curatorActor,
        seeded.trainee.id,
      ),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "relationship",
    );
    const managerGrant = await h.directory.curators.authorizeTraineeWork(
      managerActor,
      seeded.trainee.id,
    );
    expect(managerGrant.relation).toBe("manager");
    expect(managerGrant.fallbackApplied).toBe(true);
    expect(managerGrant.configuredCuratorId).toBe(seeded.curator.id);
  });
});

describe("WorkforceDirectory employment, access version and session denial", () => {
  test("a dismissed employee cannot start a session while attribution stays readable", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const dismissed = await h.directory.employees.updateEmployee(admin, {
      employeeId: seeded.trainee.id,
      expectedVersion: seeded.trainee.version,
      employmentStatus: "dismissed",
    });
    expect(dismissed.employmentStatus).toBe("dismissed");
    expect(dismissed.version).toBe(2n);
    expect(dismissed.accessVersion).toBe(2);

    const denial = await expectWorkforceError(
      h.directory.employees.assertCanStartSession({
        tenantId: "tenant-1",
        userRef: "user-trainee",
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "dismissed",
    );
    expect(denial.field).toBe("employee.employmentStatus");
    await expectWorkforceError(
      h.directory.employees.assertCanStartSession({
        tenantId: "tenant-1",
        employeeId: seeded.trainee.id,
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "dismissed",
    );

    const history = await h.directory.employees.getEmployee(
      admin,
      seeded.trainee.id,
    );
    expect(history.employmentStatus).toBe("dismissed");
    expect(history.displayName).toBe(
      `${PII.traineeLastName} ${PII.traineeFirstName} Сергеевич`,
    );

    const active = await h.directory.employees.assertCanStartSession({
      tenantId: "tenant-1",
      userRef: "user-manager",
    });
    expect(active.employeeId).toBe(seeded.manager.id);
    expect(active.accessVersion).toBe(seeded.manager.accessVersion);

    const unlinked = await h.directory.employees.assertCanStartSession({
      tenantId: "tenant-1",
      userRef: "user-without-employee",
    });
    expect(unlinked.employeeId).toBeNull();
    expect(unlinked.accessVersion).toBeNull();
  });

  test("dismissal invalidates a live session through the access version and userRef cannot be cleared", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const initial = await h.directory.employees.assertCanStartSession({
      tenantId: "tenant-1",
      userRef: "user-trainee",
    });
    expect(initial.accessVersion).toBe(1);

    await h.directory.employees.updateEmployee(admin, {
      employeeId: seeded.trainee.id,
      expectedVersion: seeded.trainee.version,
      employmentStatus: "dismissed",
    });
    const revocation = await expectWorkforceError(
      h.directory.employees.assertCanStartSession({
        tenantId: "tenant-1",
        userRef: "user-trainee",
        accessVersion: 1,
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "access-version",
    );
    expect(revocation.expectedAccessVersion).toBe(1);
    expect(revocation.actualAccessVersion).toBe(2);

    const linked = await h.directory.employees.getEmployee(
      admin,
      seeded.trainee.id,
    );
    const unlink = await expectWorkforceError(
      h.directory.employees.updateEmployee(admin, {
        employeeId: seeded.trainee.id,
        expectedVersion: linked.version,
        userRef: null,
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "identity-unlink",
    );
    expect(unlink.field).toBe("userRef");

    const relinked = await h.directory.employees.updateEmployee(admin, {
      employeeId: seeded.trainee.id,
      expectedVersion: linked.version,
      userRef: "user-victim",
    });
    expect(relinked.accessVersion).toBe(3);
    await expectWorkforceError(
      h.directory.employees.assertCanStartSession({
        tenantId: "tenant-1",
        userRef: "user-victim",
        accessVersion: 2,
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "access-version",
    );
  });

  test("client actors never read the internal directory or personal data", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const readError = await expectWorkforceError(
      h.directory.employees.getEmployee(clientActor, seeded.trainee.id),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "actor-kind",
    );
    expect(JSON.stringify(readError)).not.toContain(PII.traineeLastName);
    await expectWorkforceError(
      h.directory.employees.listEmployees(clientActor),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "actor-kind",
    );
    await expectWorkforceError(
      h.directory.employees.createEmployee(clientActor, {
        lastName: "Клиентов",
        firstName: "Клиент",
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "actor-kind",
    );
    await expectWorkforceError(
      h.directory.notificationPreferences.getNotificationPreferences(
        clientActor,
        seeded.trainee.id,
      ),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "actor-kind",
    );
  });
});

describe("WorkforceDirectory permitted delivery windows", () => {
  test("inside the window the email channel is deliverable now", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    // 2026-11-28T09:00Z is 12:00 Europe/Moscow, the inclusive window start.
    const schedule =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.manager.id,
        new Date("2026-11-28T09:00:00.000Z"),
      );
    expect(schedule.localTime).toBe("12:00");
    expect(schedule.deliveryWindow.inside).toBe(true);
    expect(schedule.deliveryWindow.windows).toEqual([
      { startMinute: 720, endMinute: 840, startTime: "12:00", endTime: "14:00" },
    ]);
    expect(schedule.deliveryWindow.activeWindow?.startMinute).toBe(720);
    expect(schedule.deliveryWindow.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-28T09:00:00.000Z"),
    );
    const email = schedule.channelDetails.find(
      (detail) => detail.channel === "email",
    );
    expect(email?.deliveryState).toBe("immediate");
    expect(email?.nextEligibleAt).toBe(toUtcTimestamp("2026-11-28T09:00:00.000Z"));
    expect(email?.dayOffset).toBe(0);
    expect(schedule.deliveryState).toBe("immediate");
    expect(schedule.nextEligibleAt).toBeNull();
    expect(JSON.stringify(schedule)).not.toContain(PII.managerLastName);
  });

  test("before the window the email is scheduled at the window start", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    // 2026-11-28T08:00Z is 11:00 local, one hour before the window start.
    const schedule =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.manager.id,
        new Date("2026-11-28T08:00:00.000Z"),
      );
    expect(schedule.deliveryWindow.inside).toBe(false);
    expect(schedule.deliveryWindow.nextEligibleTime).toBe("12:00");
    expect(schedule.deliveryWindow.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-28T09:00:00.000Z"),
    );
    expect(schedule.deliveryWindow.dayOffset).toBe(0);
    const email = schedule.channelDetails.find(
      (detail) => detail.channel === "email",
    );
    expect(email?.deliveryState).toBe("scheduled");
    expect(email?.nextEligibleAt).toBe(toUtcTimestamp("2026-11-28T09:00:00.000Z"));
    expect(schedule.deliveryState).toBe("scheduled");
    expect(schedule.nextEligibleAt).toBe(toUtcTimestamp("2026-11-28T09:00:00.000Z"));
  });

  test("scheduled nextEligibleAt snaps to the exact window-boundary minute", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    // 08:59:30.250Z is 11:59:30.250 local: the scheduled instant must be 12:00:00.000, not 12:00:30.250.
    const before =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.manager.id,
        new Date("2026-11-28T08:59:30.250Z"),
      );
    expect(before.localTime).toBe("11:59");
    expect(before.evaluatedAt).toBe(
      toUtcTimestamp("2026-11-28T08:59:30.250Z"),
    );
    expect(before.deliveryWindow.inside).toBe(false);
    expect(before.deliveryWindow.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-28T09:00:00.000Z"),
    );
    const beforeEmail = before.channelDetails.find(
      (detail) => detail.channel === "email",
    );
    expect(beforeEmail?.deliveryState).toBe("scheduled");
    expect(beforeEmail?.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-28T09:00:00.000Z"),
    );
    expect(before.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-28T09:00:00.000Z"),
    );

    // Past the window with non-zero seconds/milliseconds: tomorrow's boundary, still exact.
    const after =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.manager.id,
        new Date("2026-11-28T11:30:45.750Z"),
      );
    expect(after.localTime).toBe("14:30");
    expect(after.deliveryWindow.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-29T09:00:00.000Z"),
    );
    const afterEmail = after.channelDetails.find(
      (detail) => detail.channel === "email",
    );
    expect(afterEmail?.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-29T09:00:00.000Z"),
    );
    expect(after.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-29T09:00:00.000Z"),
    );

    // The overnight window start boundary is normalized the same way.
    const overnight =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.trainee.id,
        new Date("2026-11-28T18:59:59.999Z"),
      );
    expect(overnight.localTime).toBe("21:59");
    expect(overnight.deliveryWindow.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-28T19:00:00.000Z"),
    );
    const overnightEmail = overnight.channelDetails.find(
      (detail) => detail.channel === "email",
    );
    expect(overnightEmail?.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-28T19:00:00.000Z"),
    );

    // Inside the window the channel still delivers now at the evaluation instant.
    const inside =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.manager.id,
        new Date("2026-11-28T09:30:45.500Z"),
      );
    expect(inside.deliveryWindow.inside).toBe(true);
    expect(inside.deliveryWindow.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-28T09:30:45.500Z"),
    );
    const insideEmail = inside.channelDetails.find(
      (detail) => detail.channel === "email",
    );
    expect(insideEmail?.deliveryState).toBe("immediate");
    expect(insideEmail?.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-28T09:30:45.500Z"),
    );
  });

  test("after the window the email is scheduled at the next day's start", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    // 2026-11-28T12:00Z is 15:00 local, one hour after the window end.
    const schedule =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.manager.id,
        new Date("2026-11-28T12:00:00.000Z"),
      );
    expect(schedule.deliveryWindow.inside).toBe(false);
    expect(schedule.deliveryWindow.nextEligibleTime).toBe("12:00");
    expect(schedule.deliveryWindow.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-29T09:00:00.000Z"),
    );
    expect(schedule.deliveryWindow.dayOffset).toBe(1);
    expect(schedule.deliveryState).toBe("scheduled");

    const atEnd =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.manager.id,
        new Date("2026-11-28T11:00:00.000Z"),
      );
    expect(atEnd.localTime).toBe("14:00");
    expect(atEnd.deliveryWindow.inside).toBe(false);
    expect(atEnd.deliveryWindow.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-29T09:00:00.000Z"),
    );
  });

  test("overnight windows roll over the day correctly", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const inside =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.trainee.id,
        new Date("2026-11-28T21:30:00.000Z"),
      );
    expect(inside.localDate).toBe("2026-11-29");
    expect(inside.localTime).toBe("00:30");
    expect(inside.deliveryWindow.inside).toBe(true);
    expect(inside.deliveryState).toBe("immediate");

    const afterEnd =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.trainee.id,
        new Date("2026-11-28T06:00:00.000Z"),
      );
    expect(afterEnd.localTime).toBe("09:00");
    expect(afterEnd.deliveryWindow.inside).toBe(false);
    expect(afterEnd.deliveryWindow.nextEligibleTime).toBe("22:00");
    expect(afterEnd.deliveryWindow.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-28T19:00:00.000Z"),
    );
    expect(afterEnd.deliveryWindow.dayOffset).toBe(0);

    const atEnd =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.trainee.id,
        new Date("2026-11-28T05:00:00.000Z"),
      );
    expect(atEnd.localTime).toBe("08:00");
    expect(atEnd.deliveryWindow.inside).toBe(false);
    expect(atEnd.deliveryWindow.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-28T19:00:00.000Z"),
    );

    const lastMinute =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.trainee.id,
        new Date("2026-11-28T04:59:00.000Z"),
      );
    expect(lastMinute.localTime).toBe("07:59");
    expect(lastMinute.deliveryWindow.inside).toBe(true);
  });

  test("overlapping and touching windows merge deterministically", async () => {
    const h = createHarness();
    const overlapping = await h.directory.employees.createEmployee(admin, {
      lastName: "Пересекаев",
      firstName: "Пётр",
      mailboxRef: "mailbox-3",
      notificationPreferences: {
        commentEmail: true,
        deliveryWindows: [
          { startMinute: 720, endMinute: 840 },
          { startMinute: 780, endMinute: 900 },
        ],
      },
    });
    const overlappingPrefs =
      await h.directory.notificationPreferences.getNotificationPreferences(
        admin,
        overlapping.id,
      );
    expect(overlappingPrefs.deliveryWindows).toEqual([
      { startMinute: 720, endMinute: 900, startTime: "12:00", endTime: "15:00" },
    ]);
    // 12:00Z is 15:00 local: past the merged end, so the next start is tomorrow.
    const overlappingSchedule =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        overlapping.id,
        new Date("2026-11-28T12:00:00.000Z"),
      );
    expect(overlappingSchedule.deliveryWindow.windows).toHaveLength(1);
    expect(overlappingSchedule.deliveryWindow.nextEligibleAt).toBe(
      toUtcTimestamp("2026-11-29T09:00:00.000Z"),
    );

    const overnight = await h.directory.employees.createEmployee(admin, {
      lastName: "Ночнов",
      firstName: "Ноч",
      mailboxRef: "mailbox-4",
      notificationPreferences: {
        commentEmail: true,
        deliveryWindows: [
          { startMinute: 1_320, endMinute: 480 },
          { startMinute: 0, endMinute: 120 },
        ],
      },
    });
    const overnightPrefs =
      await h.directory.notificationPreferences.getNotificationPreferences(
        admin,
        overnight.id,
      );
    expect(overnightPrefs.deliveryWindows).toEqual([
      { startMinute: 1_320, endMinute: 480, startTime: "22:00", endTime: "08:00" },
    ]);

    const touching = await h.directory.employees.createEmployee(admin, {
      lastName: "Касаев",
      firstName: "Кас",
      mailboxRef: "mailbox-5",
      notificationPreferences: {
        commentEmail: true,
        deliveryWindows: [
          { startMinute: 1_320, endMinute: 480 },
          { startMinute: 480, endMinute: 600 },
        ],
      },
    });
    const touchingPrefs =
      await h.directory.notificationPreferences.getNotificationPreferences(
        admin,
        touching.id,
      );
    expect(touchingPrefs.deliveryWindows).toEqual([
      { startMinute: 1_320, endMinute: 600, startTime: "22:00", endTime: "10:00" },
    ]);

    const fullDay = await h.directory.employees.createEmployee(admin, {
      lastName: "Всегдаев",
      firstName: "Все",
      mailboxRef: "mailbox-6",
      notificationPreferences: {
        commentEmail: true,
        deliveryWindows: [
          { startMinute: 0, endMinute: 720 },
          { startMinute: 720, endMinute: 0 },
        ],
      },
    });
    const fullDaySchedule =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        fullDay.id,
        new Date("2026-11-28T12:00:00.000Z"),
      );
    expect(fullDaySchedule.deliveryWindow.windows).toEqual([]);
    expect(fullDaySchedule.deliveryWindow.inside).toBe(true);
    expect(fullDaySchedule.deliveryState).toBe("immediate");
  });

  test("Telegram stays legacy-immediate while email follows the window", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const schedule =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.trainee.id,
        new Date("2026-11-28T12:00:00.000Z"),
      );
    const email = schedule.channelDetails.find(
      (detail) => detail.channel === "email",
    );
    const telegram = schedule.channelDetails.find(
      (detail) => detail.channel === "telegram",
    );
    expect(email?.scheduling).toBe("delivery-window");
    expect(email?.deliveryState).toBe("scheduled");
    expect(email?.nextEligibleAt).toBe(toUtcTimestamp("2026-11-28T19:00:00.000Z"));
    expect(telegram?.scheduling).toBe("immediate");
    expect(telegram?.deliveryState).toBe("immediate");
    expect(telegram?.nextEligibleAt).toBeNull();
    expect(schedule.channels).toEqual(["email", "telegram"]);
    expect(schedule.deliveryState).toBe("scheduled");
    expect(schedule.nextEligibleAt).toBe(toUtcTimestamp("2026-11-28T19:00:00.000Z"));
    expect(JSON.stringify(schedule)).not.toContain(PII.mailboxRef);
    expect(JSON.stringify(schedule)).not.toContain(PII.telegramAccount);
    expect(JSON.stringify(schedule)).not.toContain(PII.traineeLastName);
    expect(h.logs.join("\n")).toContain(
      WORKFORCE_LOG_MARKERS.resolveChannels,
    );

    const telegramOnly =
      await h.directory.notificationPreferences.updateNotificationPreferences(
        admin,
        {
          employeeId: seeded.trainee.id,
          expectedVersion: 1n,
          commentEmail: false,
        },
      );
    expect(telegramOnly.commentEmail).toBe(false);
    const telegramSchedule =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.trainee.id,
        new Date("2026-11-28T12:00:00.000Z"),
      );
    expect(telegramSchedule.channels).toEqual(["telegram"]);
    expect(telegramSchedule.deliveryState).toBe("immediate");
    expect(telegramSchedule.nextEligibleAt).toBeNull();
  });

  test("missing addresses and inactive employees suppress delivery; the digest is never moved", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const withoutAddresses = await h.directory.employees.createEmployee(
      admin,
      {
        lastName: "Без",
        firstName: "Адресов",
        notificationPreferences: {
          commentEmail: true,
          commentTelegram: true,
        },
      },
    );
    const suppressed =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        withoutAddresses.id,
        new Date("2026-11-28T12:00:00.000Z"),
      );
    expect(suppressed.channels).toEqual([]);
    expect(suppressed.suppressed).toBe(true);
    expect(suppressed.deliveryState).toBe("suppressed");
    expect(suppressed.channelDetails.map((detail) => detail.reason)).toEqual([
      "missing-address",
      "missing-address",
    ]);

    const digest =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.trainee.id,
        new Date("2026-11-28T12:00:00.000Z"),
      );
    expect(digest.dailyDigest.configuredMinute).toBe(1_380);
    expect(digest.dailyDigest.effectiveMinute).toBe(1_380);
    expect(digest.dailyDigest.effectiveTime).toBe("23:00");
    expect(digest.dailyDigest.withinDeliveryWindow).toBe(true);

    await h.directory.employees.updateEmployee(admin, {
      employeeId: seeded.trainee.id,
      expectedVersion: seeded.trainee.version,
      employmentStatus: "dismissed",
    });
    const dismissedSchedule =
      await h.directory.notificationPreferences.resolveEffectiveSchedule(
        seeded.trainee.id,
        new Date("2026-11-28T12:00:00.000Z"),
      );
    expect(dismissedSchedule.employeeActive).toBe(false);
    expect(dismissedSchedule.channels).toEqual([]);
    expect(dismissedSchedule.suppressed).toBe(true);
    expect(
      dismissedSchedule.channelDetails.map((detail) => detail.reason),
    ).toEqual(["inactive", "inactive"]);
  });

  test("enforces preference relationship access and optimistic versions", async () => {
    const h = createHarness();
    const seeded = await seed(h);

    const selfView =
      await h.directory.notificationPreferences.getNotificationPreferences(
        curatorActor,
        seeded.curator.id,
      );
    expect(selfView.employeeId).toBe(seeded.curator.id);
    const managerView =
      await h.directory.notificationPreferences.getNotificationPreferences(
        managerActor,
        seeded.trainee.id,
      );
    expect(managerView.employeeId).toBe(seeded.trainee.id);
    await expectWorkforceError(
      h.directory.notificationPreferences.getNotificationPreferences(
        outsiderActor,
        seeded.trainee.id,
      ),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "relationship",
    );
    await expectWorkforceError(
      h.directory.notificationPreferences.updateNotificationPreferences(
        managerActor,
        {
          employeeId: seeded.trainee.id,
          expectedVersion: 1n,
          commentEmail: false,
        },
      ),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "relationship",
    );

    const selfUpdate =
      await h.directory.notificationPreferences.updateNotificationPreferences(
        curatorActor,
        {
          employeeId: seeded.curator.id,
          expectedVersion: 1n,
          commentEmail: true,
          deliveryWindows: [{ startMinute: 60, endMinute: 120 }],
          dailyDigestMinute: 300,
        },
      );
    expect(selfUpdate.version).toBe(2n);
    expect(selfUpdate.commentEmail).toBe(true);
    expect(selfUpdate.deliveryWindows[0]?.startTime).toBe("01:00");
    expect(h.logs.join("\n")).toContain(
      WORKFORCE_LOG_MARKERS.updatePreferences,
    );

    await expectWorkforceError(
      h.directory.notificationPreferences.updateNotificationPreferences(
        admin,
        {
          employeeId: seeded.curator.id,
          expectedVersion: 1n,
          commentEmail: false,
        },
      ),
      "WORKFORCEDIRECTORY_VERSION_CONFLICT",
    );
  });
});

describe("WorkforceDirectory field-level write authority", () => {
  test("a manager ancestor edits non-privileged profile fields but not privileged ones", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const updated = await h.directory.employees.updateEmployee(managerActor, {
      employeeId: seeded.trainee.id,
      expectedVersion: seeded.trainee.version,
      phone: "+7 900 555-55-55",
      positionRef: "pos-2",
    });
    expect(updated.phone).toBeUndefined();
    const stored = await h.directory.employees.getEmployee(
      admin,
      seeded.trainee.id,
    );
    expect(stored.phone).toBe("+7 900 555-55-55");
    expect(stored.positionRef).toBe("pos-2");
    expect(stored.version).toBe(2n);

    const privileged = await expectWorkforceError(
      h.directory.employees.updateEmployee(managerActor, {
        employeeId: seeded.trainee.id,
        expectedVersion: stored.version,
        managerId: null,
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "privileged-field",
    );
    expect(privileged.field).toBe("managerId");

    // Legacy item form: the manager role may not edit Наименование/Фамилия/Имя/Отчество.
    const readOnlyName = await expectWorkforceError(
      h.directory.employees.updateEmployee(managerActor, {
        employeeId: seeded.trainee.id,
        expectedVersion: stored.version,
        lastName: "Переименов",
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "manager-readonly",
    );
    expect(readOnlyName.field).toBe("lastName");

    await expectWorkforceError(
      h.directory.employees.updateEmployee(managerActor, {
        employeeId: seeded.curator.id,
        expectedVersion: seeded.curator.version,
        phone: "+7 900 444-44-44",
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "relationship",
    );
  });

  test("an employee restores the legacy self-edit of non-privileged fields", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const selfEdit = await h.directory.employees.updateEmployee(
      traineeSelfActor,
      {
        employeeId: seeded.trainee.id,
        expectedVersion: seeded.trainee.version,
        phone: "+7 900 333-33-33",
        mailboxRef: "mailbox-self",
        skype: "self.skype",
      },
    );
    expect(selfEdit.phone).toBe("+7 900 333-33-33");
    expect(selfEdit.mailboxRef).toBe("mailbox-self");
    expect(selfEdit.redactedFields).toEqual(["plannedDailyLoadMinutes"]);

    const renamed = await h.directory.employees.updateEmployee(
      traineeSelfActor,
      {
        employeeId: seeded.trainee.id,
        expectedVersion: selfEdit.version,
        lastName: "Новиков",
      },
    );
    expect(renamed.lastName).toBe("Новиков");
    expect(renamed.name).toBe("Новиков Иван Сергеевич");
    expect(renamed.displayName).toBe("Новиков Иван Сергеевич");

    const privileged = await expectWorkforceError(
      h.directory.employees.updateEmployee(traineeSelfActor, {
        employeeId: seeded.trainee.id,
        expectedVersion: renamed.version,
        employmentStatus: "dismissed",
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "privileged-field",
    );
    expect(privileged.field).toBe("employmentStatus");

    await expectWorkforceError(
      h.directory.employees.updateEmployee(traineeSelfActor, {
        employeeId: seeded.manager.id,
        expectedVersion: seeded.manager.version,
        phone: "+7 900 222-22-22",
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "relationship",
    );
  });

  test("planned load writes require payroll:read and directory management", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const denied = await expectWorkforceError(
      h.directory.employees.updateEmployee(personnelAdmin, {
        employeeId: seeded.trainee.id,
        expectedVersion: seeded.trainee.version,
        plannedDailyLoadMinutes: 120,
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "permission",
    );
    expect(denied.field).toBe("plannedDailyLoadMinutes");

    await expectWorkforceError(
      h.directory.employees.createEmployee(personnelAdmin, {
        lastName: "Планов",
        firstName: "Пётр",
        plannedDailyLoadMinutes: 60,
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "permission",
    );

    // The same administrator may edit other profile fields.
    const phoneOnly = await h.directory.employees.updateEmployee(
      personnelAdmin,
      {
        employeeId: seeded.trainee.id,
        expectedVersion: seeded.trainee.version,
        phone: "+7 900 123-45-67",
      },
    );
    expect(phoneOnly.version).toBe(2n);

    const stored = await h.directory.employees.getEmployee(
      admin,
      seeded.trainee.id,
    );
    const allowed = await h.directory.employees.updateEmployee(admin, {
      employeeId: seeded.trainee.id,
      expectedVersion: stored.version,
      plannedDailyLoadMinutes: 120,
    });
    expect(allowed.plannedDailyLoadMinutes).toBe(120);

    await expectWorkforceError(
      h.directory.employees.updateEmployee(admin, {
        employeeId: seeded.trainee.id,
        expectedVersion: allowed.version,
        plannedDailyLoadMinutes: 1_441,
      }),
      "WORKFORCEDIRECTORY_INVALID_INPUT",
    );
  });

  test("rejects inherited input fields so prototype values cannot bypass field gates", async () => {
    const h = createHarness();

    // An inherited planned load must not slip past the hasOwn payroll gate and then be read by
    // normalizeEmployeeCreate: personnelAdmin has user:manage but not payroll:read.
    const inheritedLoad = Object.assign(
      Object.create({ plannedDailyLoadMinutes: 60 }),
      { lastName: "Наследов", firstName: "Иван" },
    );
    const createError = await expectWorkforceError(
      h.directory.employees.createEmployee(
        personnelAdmin,
        inheritedLoad as never,
      ),
      "WORKFORCEDIRECTORY_INVALID_INPUT",
    );
    expect(createError.field).toBe("employee");
    expect(h.store.snapshot().employees).toHaveLength(0);

    // Inherited actor permissions must not grant directory authority either.
    const inheritedActor = Object.assign(
      Object.create({ permissions: Object.freeze(["user:manage"]) }),
      {
        id: "user-outsider",
        kind: "internal",
        employerId: "tenant-1",
        roles: Object.freeze([]),
      },
    );
    const actorError = await expectWorkforceError(
      h.directory.employees.createEmployee(inheritedActor as never, {
        lastName: "Наследов",
        firstName: "Пётр",
      }),
      "WORKFORCEDIRECTORY_INVALID_INPUT",
    );
    expect(actorError.field).toBe("actor");

    const seeded = await seed(h);
    // An inherited privileged status must be rejected, not silently ignored or applied.
    const inheritedStatus = Object.assign(
      Object.create({ employmentStatus: "dismissed" }),
      {
        employeeId: seeded.trainee.id,
        expectedVersion: seeded.trainee.version,
        phone: "+7 900 000-00-99",
      },
    );
    const updateError = await expectWorkforceError(
      h.directory.employees.updateEmployee(
        traineeSelfActor,
        inheritedStatus as never,
      ),
      "WORKFORCEDIRECTORY_INVALID_INPUT",
    );
    expect(updateError.field).toBe("employee");
    const unchanged = await h.directory.employees.getEmployee(
      admin,
      seeded.trainee.id,
    );
    expect(unchanged.employmentStatus).toBe("active");
    expect(unchanged.phone).toBe(PII.phone);
    expect(unchanged.version).toBe(seeded.trainee.version);
  });

  test("deletion and restoration require user:manage", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    await expectWorkforceError(
      h.directory.employees.softDeleteEmployee(managerActor, {
        employeeId: seeded.trainee.id,
        expectedVersion: seeded.trainee.version,
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "permission",
    );
    await h.directory.employees.softDeleteEmployee(admin, {
      employeeId: seeded.trainee.id,
      expectedVersion: seeded.trainee.version,
    });
    await expectWorkforceError(
      h.directory.employees.restoreEmployee(managerActor, {
        employeeId: seeded.trainee.id,
        expectedVersion: 2n,
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "permission",
    );
    const restored = await h.directory.employees.restoreEmployee(
      personnelAdmin,
      {
        employeeId: seeded.trainee.id,
        expectedVersion: 2n,
      },
    );
    expect(restored.isDeleted).toBe(false);
  });

  test("uniqueness ignores soft-deleted rows so rehire and restore work", async () => {
    const h = createHarness();
    const first = await h.directory.employees.createEmployee(admin, {
      lastName: "Возвратов",
      firstName: "Иван",
      userRef: "user-victim",
      sourceCode: "000000010",
    });
    await expectWorkforceError(
      h.directory.employees.createEmployee(admin, {
        lastName: "Дубль",
        firstName: "Дубль",
        userRef: "user-victim",
      }),
      "WORKFORCEDIRECTORY_INVALID_INPUT",
    );
    await h.directory.employees.softDeleteEmployee(admin, {
      employeeId: first.id,
      expectedVersion: first.version,
    });
    const rehired = await h.directory.employees.createEmployee(admin, {
      lastName: "Возвратов",
      firstName: "Иван",
      userRef: "user-victim",
      sourceCode: "000000010",
    });
    expect(rehired.id).not.toBe(first.id);
    const session = await h.directory.employees.assertCanStartSession({
      tenantId: "tenant-1",
      userRef: "user-victim",
    });
    expect(session.employeeId).toBe(rehired.id);

    await expectWorkforceError(
      h.directory.employees.restoreEmployee(admin, {
        employeeId: first.id,
        expectedVersion: 2n,
      }),
      "WORKFORCEDIRECTORY_INVALID_INPUT",
    );
  });

  test("cross-tenant access denies as NOT_FOUND instead of leaking existence", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const otherTenant = await h.directory.employees.createEmployee(
      { ...admin, employerId: "tenant-2" },
      { lastName: "Другой", firstName: "Тенант", userRef: "user-victim" },
    );
    await expectWorkforceError(
      h.directory.employees.getEmployee(admin, otherTenant.id),
      "WORKFORCEDIRECTORY_NOT_FOUND",
    );
    await expectWorkforceError(
      h.directory.employees.updateEmployee(admin, {
        employeeId: otherTenant.id,
        expectedVersion: otherTenant.version,
        phone: "+7 900 000-11-22",
      }),
      "WORKFORCEDIRECTORY_NOT_FOUND",
    );
    await expectWorkforceError(
      h.directory.employees.softDeleteEmployee(admin, {
        employeeId: otherTenant.id,
        expectedVersion: otherTenant.version,
      }),
      "WORKFORCEDIRECTORY_NOT_FOUND",
    );
    await expectWorkforceError(
      h.directory.curators.authorizeTraineeWork(admin, otherTenant.id),
      "WORKFORCEDIRECTORY_NOT_FOUND",
    );
    await expectWorkforceError(
      h.directory.employees.assertCanStartSession({
        tenantId: "tenant-1",
        employeeId: otherTenant.id,
      }),
      "WORKFORCEDIRECTORY_NOT_FOUND",
    );
    const stillListed = await h.directory.employees.listEmployees(
      admin,
      { includeDeleted: true },
    );
    expect(stillListed.map((employee) => employee.id)).not.toContain(
      otherTenant.id,
    );
    expect(stillListed.map((employee) => employee.id)).toContain(
      seeded.trainee.id,
    );
  });
});

describe("WorkforceDirectory versioning and transactions", () => {
  test("stale expected versions fail without overwriting employee or preferences", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    const conflict = await expectWorkforceError(
      h.directory.employees.updateEmployee(admin, {
        employeeId: seeded.trainee.id,
        expectedVersion: 0n,
        phone: "+7 900 999-99-99",
      }),
      "WORKFORCEDIRECTORY_VERSION_CONFLICT",
    );
    expect(conflict.expectedVersion).toBe(0n);
    expect(conflict.actualVersion).toBe(1n);

    const unchanged = await h.directory.employees.getEmployee(
      admin,
      seeded.trainee.id,
    );
    expect(unchanged.phone).toBe(PII.phone);
    expect(unchanged.version).toBe(1n);
  });

  test("employee creation and default preferences commit atomically or roll back together", async () => {
    const logs: string[] = [];
    const logger = {
      info: (message: string) => logs.push(message),
      warn: (message: string) => logs.push(message),
      error: (message: string) => logs.push(message),
    };
    const store = createInMemoryWorkforceStore({ logger });
    const failing = new FailingPreferenceTransactionManager(store);
    const h = createHarness({
      transactions: failing,
      store,
      logs,
    });
    await expectWorkforceError(
      h.directory.employees.createEmployee(admin, {
        lastName: "Откатов",
        firstName: "Олег",
      }),
      "WORKFORCEDIRECTORY_TRANSACTION_FAILED",
    );
    expect(h.store.snapshot().employees).toHaveLength(0);
    expect(h.store.snapshot().notificationPreferences).toHaveLength(0);
    expect(h.logs.join("\n")).toContain(
      WORKFORCE_LOG_MARKERS.rollback,
    );

    const normalHarness = createHarness();
    const created = await normalHarness.directory.employees.createEmployee(
      admin,
      { lastName: "Успехов", firstName: "Успех" },
    );
    expect(created.id).toBe("id-1");
    expect(normalHarness.store.snapshot().employees).toHaveLength(1);
    expect(
      normalHarness.store.snapshot().notificationPreferences,
    ).toHaveLength(1);
  });

  test("read operations never open a write transaction", async () => {
    const store = createInMemoryWorkforceStore();
    const writer = createHarness({ store });
    const seeded = await writer.directory.employees.createEmployee(admin, {
      lastName: "Читаев",
      firstName: "Чита",
    });
    const probe = new WriteProbeTransactionManager(store);
    const h = createHarness({ transactions: probe, store });
    await h.directory.employees.getEmployee(admin, seeded.id);
    await h.directory.employees.listEmployees(admin);
    await h.directory.notificationPreferences.getNotificationPreferences(
      admin,
      seeded.id,
    );
    await h.directory.notificationPreferences.resolveEffectiveSchedule(
      seeded.id,
      new Date("2026-11-28T12:00:00.000Z"),
    );
    await h.directory.curators.resolveCurator(seeded.id);
    await h.directory.deputies.resolveDeputy(seeded.id);
    await h.directory.curators.authorizeTraineeWork(admin, seeded.id);
    await h.directory.employees.assertCanStartSession({
      tenantId: "tenant-1",
      employeeId: seeded.id,
    });
    expect(probe.writeAttempts).toBe(0);

    await expectWorkforceError(
      h.directory.employees.updateEmployee(admin, {
        employeeId: seeded.id,
        expectedVersion: seeded.version,
        phone: "+7 900 000-00-11",
      }),
      "WORKFORCEDIRECTORY_TRANSACTION_FAILED",
    );
    expect(probe.writeAttempts).toBe(1);
  });

  test("nested runs fail fast and read-only repositories reject writes", async () => {
    const store = createInMemoryWorkforceStore();
    const nested = await expectWorkforceError(
      store.run(async () => store.run(async () => 1)),
      "WORKFORCEDIRECTORY_INVALID_INPUT",
      "transaction-busy",
    );
    expect(nested.code).toBe("WORKFORCEDIRECTORY_INVALID_INPUT");

    await expectWorkforceError(
      store.read(async (repositories: WorkforceRepositories) => {
        await repositories.employees.insert({} as Employee);
      }),
      "WORKFORCEDIRECTORY_POLICY_VIOLATION",
      "read-only",
    );
  });
});

describe("WorkforceDirectory log hygiene", () => {
  test("fixed markers carry no names, phones, emails, handles or payloads", async () => {
    const h = createHarness();
    const seeded = await seed(h);
    await h.directory.employees.updateEmployee(admin, {
      employeeId: seeded.trainee.id,
      expectedVersion: seeded.trainee.version,
      phone: "+7 900 777-77-77",
    });
    await h.directory.notificationPreferences.resolveEffectiveSchedule(
      seeded.trainee.id,
      new Date("2026-11-28T12:00:00.000Z"),
    );
    await h.directory.notificationPreferences.updateNotificationPreferences(
      admin,
      {
        employeeId: seeded.trainee.id,
        expectedVersion: 1n,
        commentEmail: true,
      },
    );
    await h.directory.curators.resolveCurator(seeded.trainee.id);
    await h.directory.deputies.resolveDeputy(seeded.trainee.id);
    await h.directory.employees.assertCanStartSession({
      tenantId: "tenant-1",
      userRef: "user-trainee",
    });
    await h.directory.employees.softDeleteEmployee(admin, {
      employeeId: seeded.manager.id,
      expectedVersion: seeded.manager.version,
    });
    await h.directory.employees.restoreEmployee(admin, {
      employeeId: seeded.manager.id,
      expectedVersion: 2n,
    });

    const joined = h.logs.join("\n");
    for (const [name, marker] of Object.entries(WORKFORCE_LOG_MARKERS)) {
      // Rollback is only emitted when a write fails; the transaction test proves that marker.
      if (name === "rollback") {
        continue;
      }
      expect(joined).toContain(marker);
    }
    for (const sensitive of [
      PII.managerLastName,
      PII.traineeLastName,
      PII.traineeFirstName,
      PII.phone,
      PII.mailboxRef,
      PII.telegramAccount,
      PII.skype,
      "user-trainee",
      "user-manager",
    ]) {
      expect(joined).not.toContain(sensitive);
    }
    for (const line of h.logs) {
      expect(line.startsWith("[WorkforceDirectory]")).toBe(true);
    }
  });

  test("anchors every declared verification marker inside a START/END block pair", async () => {
    const source = await Bun.file(`${import.meta.dir}/index.ts`).text();
    const declaredMarkers = [
      {
        property: "resolveCurator",
        marker: WORKFORCE_LOG_MARKERS.resolveCurator,
      },
      {
        property: "resolveChannels",
        marker: WORKFORCE_LOG_MARKERS.resolveChannels,
      },
    ] as const;
    for (const { property, marker } of declaredMarkers) {
      const block = /\[(BLOCK_[A-Z_]+)\]/.exec(marker)?.[1];
      expect(block).toBeDefined();
      const blockName = block ?? "";
      expect(source).toContain(`START_${blockName}`);
      expect(source).toContain(`END_${blockName}`);
      let anchored = false;
      for (const line of source.split("\n")) {
        if (line.includes(`START_${blockName}`)) {
          anchored = true;
        }
        if (line.includes(`END_${blockName}`)) {
          anchored = false;
        }
        if (line.includes(`WORKFORCE_LOG_MARKERS.${property}`)) {
          expect(anchored).toBe(true);
        }
      }
    }
  });
});

class FailingPreferenceTransactionManager
  implements WorkforceTransactionManager {
  constructor(private readonly store: InMemoryWorkforceStore) {}

  run = async <TResult,>(
    operation: (transaction: WorkforceTransaction) => Promise<TResult>,
  ): Promise<TResult> =>
    this.store.run(async (transaction) => {
      const failingPreferences: NotificationPreferenceRepository =
        Object.freeze({
          ...transaction.notificationPreferences,
          insert: async (): Promise<void> => {
            throw new Error("injected preference failure");
          },
        });
      return operation({
        id: transaction.id,
        employees: transaction.employees,
        notificationPreferences: failingPreferences,
      });
    });

  read = async <TResult,>(
    operation: (repositories: WorkforceRepositories) => Promise<TResult>,
  ): Promise<TResult> => this.store.read(operation);
}

class WriteProbeTransactionManager implements WorkforceTransactionManager {
  writeAttempts = 0;

  constructor(private readonly store: InMemoryWorkforceStore) {}

  reset(): void {
    this.writeAttempts = 0;
  }

  run = async <TResult,>(
    _operation: (transaction: WorkforceTransaction) => Promise<TResult>,
  ): Promise<TResult> => {
    this.writeAttempts += 1;
    throw new Error("a write transaction must not be opened by a read path");
  };

  read = async <TResult,>(
    operation: (repositories: WorkforceRepositories) => Promise<TResult>,
  ): Promise<TResult> => this.store.read(operation);
}
