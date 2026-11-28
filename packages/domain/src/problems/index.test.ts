import { describe, expect, test } from "bun:test";
import { toUtcTimestamp, type Clock } from "../../../data/src/foundation/index";
import { IDENTITY_PERMISSIONS } from "../identity/index";
import { createEnumCatalog } from "../reference-data/index";
import {
  PROBLEM_LOG_MARKERS,
  PROBLEM_PARITY_NOTES,
  PROBLEM_PERMISSIONS,
  PROBLEM_STATUSES,
  PROBLEM_STATUS_AWAITING_DECISION,
  PROBLEM_STATUS_FORMALIZATION,
  PROBLEM_STATUS_IN_PROGRESS,
  PROBLEM_STATUS_NAMES,
  PROBLEM_STATUS_RESOLVED,
  ProblemManagementError,
  buildProblemClassView,
  createInMemoryProblemEmployeePort,
  createInMemoryProblemLinkAccessPort,
  createInMemoryProblemProjectPort,
  createInMemoryProblemReferencePort,
  createInMemoryProblemRfcPort,
  createInMemoryProblemStore,
  createInMemoryProblemTaskPort,
  createProblemManagement,
  createSequentialProblemIdGenerator,
  isProblemManagementError,
  validateProblemStatusTransition,
  type CreateProblemInput,
  type ProblemActor,
  type ProblemClassView,
  type ProblemEmployeeReference,
  type ProblemManagement,
  type ProblemManagementErrorCode,
  type ProblemProjectReference,
  type ProblemRfcReference,
  type ProblemTaskReference,
  type ProblemView,
  type UpsertProblemInput,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW = "2026-11-28T09:00:00.000Z";
const FIXED_TS = toUtcTimestamp(NOW);
const TENANT = "tenant-1";
const CP1 = "cp-1";
const CP2 = "cp-2";
const SYS1 = "system-1";
const SYS2 = "system-2";

const TASKS: readonly ProblemTaskReference[] = Object.freeze([
  Object.freeze({
    taskId: "task-1",
    clientId: CP1,
    systemId: SYS1,
    projectId: "project-1",
  }),
  Object.freeze({
    taskId: "task-2",
    clientId: CP1,
    systemId: SYS1,
    projectId: "project-1",
  }),
  Object.freeze({
    taskId: "task-system-2",
    clientId: CP1,
    systemId: SYS2,
    projectId: "project-1",
  }),
  Object.freeze({
    taskId: "task-other-client",
    clientId: CP2,
    systemId: SYS1,
    projectId: "project-2",
  }),
]);

const RFCS: readonly ProblemRfcReference[] = Object.freeze([
  Object.freeze({
    rfcId: "rfc-1",
    clientId: CP1,
    systemId: SYS1,
    projectId: "project-1",
  }),
]);

const PROJECTS: readonly ProblemProjectReference[] = Object.freeze([
  Object.freeze({ projectId: "project-1", clientId: CP1, systemId: SYS1 }),
  Object.freeze({ projectId: "project-2", clientId: CP2, systemId: SYS1 }),
]);

const EMPLOYEES: readonly ProblemEmployeeReference[] = Object.freeze([
  Object.freeze({
    employeeId: "emp-owner",
    organizationId: "org-1",
    isActive: true,
  }),
  Object.freeze({
    employeeId: "emp-other",
    organizationId: "org-2",
    isActive: true,
  }),
  Object.freeze({
    employeeId: "emp-inactive",
    organizationId: "org-1",
    isActive: false,
  }),
]);

const REFERENCES = createInMemoryProblemReferencePort({
  counterparties: [CP1, CP2],
  systems: [SYS1, SYS2],
});

const ADMIN: ProblemActor = Object.freeze({
  id: "user-admin",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["administrator"]),
  permissions: PROBLEM_PERMISSIONS,
});

const CLIENT: ProblemActor = Object.freeze({
  id: "client-user",
  kind: "client",
  employerId: CP1,
  roles: Object.freeze(["client_viewer"]),
  permissions: Object.freeze(["task:read", "project:read"]),
});

interface Harness {
  readonly store: ReturnType<typeof createInMemoryProblemStore>;
  readonly management: ProblemManagement;
  readonly logs: string[];
}

function setup(options: {
  readonly logs?: string[];
  readonly clock?: Clock;
  readonly linkAccess?: Parameters<
    typeof createProblemManagement
  >[0]["linkAccess"];
} = {}): Harness {
  const logs = options.logs ?? [];
  const store = createInMemoryProblemStore();
  const management = createProblemManagement({
    transactions: store,
    clock: options.clock ?? Object.freeze({ now: () => new Date(NOW) }),
    logger: Object.freeze({
      info: (message: string) => {
        logs.push(message);
      },
    }),
    idGenerator: createSequentialProblemIdGenerator("p"),
    tasks: createInMemoryProblemTaskPort(TASKS),
    rfcs: createInMemoryProblemRfcPort(RFCS),
    projects: createInMemoryProblemProjectPort(PROJECTS),
    references: REFERENCES,
    employees: createInMemoryProblemEmployeePort(EMPLOYEES),
    ...(options.linkAccess === undefined
      ? {}
      : { linkAccess: options.linkAccess }),
  });
  return { store, management, logs };
}

async function seedClass(
  harness: Harness,
  suffix = "1",
  parentId: string | null = null,
): Promise<ProblemClassView> {
  const result = await harness.management.classes.createClass(ADMIN, {
    code: `C${suffix}`.slice(0, 9),
    name: `Class ${suffix}`.slice(0, 25),
    parentId,
  });
  return result.problemClass;
}

function problemInput(
  number: string,
  classId: string,
  extra: Partial<CreateProblemInput> = {},
): CreateProblemInput {
  return {
    number,
    sourceUuid: null,
    name: `Problem ${number}`,
    description: "problem description",
    solutionDescription: null,
    comment: null,
    systemId: SYS1,
    ownerEmployeeId: "emp-owner",
    clientId: CP1,
    classId,
    status: PROBLEM_STATUS_FORMALIZATION,
    ...extra,
  };
}

async function createProblem(
  harness: Harness,
  classId: string,
  number = "000000001",
  extra: Partial<CreateProblemInput> = {},
): Promise<ProblemView> {
  const result = await harness.management.problems.createProblem(
    ADMIN,
    problemInput(number, classId, extra),
  );
  return result.problem;
}

function versionOf(problem: ProblemView): bigint {
  if (problem.version === undefined) {
    throw new Error("the internal view must expose the version");
  }
  return BigInt(problem.version);
}

function classVersionOf(problemClass: ProblemClassView): bigint {
  return BigInt(problemClass.version);
}

async function expectError(
  promise: Promise<unknown>,
  code: ProblemManagementErrorCode,
): Promise<ProblemManagementError> {
  try {
    await promise;
  } catch (error) {
    if (!isProblemManagementError(error)) {
      throw error;
    }
    expect(error.code).toBe(code);
    return error;
  }
  throw new Error(`Expected PROBLEMMANAGEMENT error ${code}`);
}

function expectNoSensitiveLog(logs: readonly string[]): void {
  const forbidden = [
    "Problem 000000001",
    "problem description",
    "problem solution",
    "internal comment",
    CP1,
    "emp-owner",
  ];
  for (const message of logs) {
    for (const value of forbidden) {
      expect(message.includes(value)).toBe(false);
    }
  }
}

// ---------------------------------------------------------------------------
// Canonical vocabulary
// ---------------------------------------------------------------------------

describe("canonical problem vocabulary", () => {
  test("exposes exactly the four Enum.СтатусыПроблемы values from M-014", () => {
    const catalog = createEnumCatalog();
    const source = catalog.valuesOf("СтатусыПроблемы");
    expect(PROBLEM_STATUSES).toHaveLength(4);
    expect(source).toHaveLength(4);
    expect(PROBLEM_STATUS_NAMES).toEqual([
      "Формализация",
      "ОжиданиеРешения",
      "Устраняется",
      "Решена",
    ]);
    for (const [index, status] of PROBLEM_STATUSES.entries()) {
      const expected = source[index];
      if (expected === undefined) {
        throw new Error("M-014 must expose the canonical problem statuses");
      }
      expect(status.name as string).toBe(expected.name);
      expect(status.label).toBe(expected.label);
      expect(status.sourceUuid).toBe(expected.sourceUuid);
      expect(status.ordinal).toBe(index + 1);
    }
    expect(PROBLEM_STATUS_AWAITING_DECISION).toBe("ОжиданиеРешения");
    expect(PROBLEM_STATUS_IN_PROGRESS).toBe("Устраняется");
    expect(PROBLEM_STATUS_RESOLVED).toBe("Решена");
  });

  test("mirrors the canonical M-003 13-permission vocabulary and rejects ad-hoc permissions", async () => {
    expect([...PROBLEM_PERMISSIONS]).toEqual([...IDENTITY_PERMISSIONS]);
    expect(PROBLEM_PERMISSIONS).toHaveLength(13);
    const harness = setup();
    const classView = await seedClass(harness);
    const adHoc: ProblemActor = Object.freeze({
      id: "user-hoc",
      kind: "internal",
      employerId: TENANT,
      roles: Object.freeze([]),
      permissions: Object.freeze(["problem:manage"]),
    });
    const error = await expectError(
      harness.management.problems.createProblem(
        adHoc,
        problemInput("000000001", classView.id),
      ),
      "PROBLEMMANAGEMENT_POLICY_VIOLATION",
    );
    expect(error.field).toBe("actor.permissions");
  });

  test("validates status transitions against the canonical names only", () => {
    expect(validateProblemStatusTransition(null, "Решена").changed).toBe(true);
    expect(validateProblemStatusTransition("Решена", "Решена").changed).toBe(
      false,
    );
    expect(validateProblemStatusTransition("Решена", "Устраняется").changed).toBe(
      true,
    );
    expect(() => validateProblemStatusTransition(null, "Закрыта")).toThrow(
      ProblemManagementError,
    );
  });
});

// ---------------------------------------------------------------------------
// Class taxonomy
// ---------------------------------------------------------------------------

describe("problem-class taxonomy", () => {
  test("supports a hierarchy with depth and path", async () => {
    const harness = setup();
    const root = await seedClass(harness, "1");
    const child = await seedClass(harness, "2", root.id);
    const grandchild = await seedClass(harness, "3", child.id);
    expect(root.depth).toBe(0);
    expect(root.path).toEqual([root.id]);
    expect(child.depth).toBe(1);
    expect(child.path).toEqual([root.id, child.id]);
    expect(grandchild.depth).toBe(2);
    expect(grandchild.path).toEqual([root.id, child.id, grandchild.id]);
    const classes = await harness.management.classes.listClasses(ADMIN);
    expect(classes).toHaveLength(3);
    const listedRoot = classes.find((entry) => entry.id === root.id);
    expect(listedRoot?.code).toBe("C1");
  });

  test("rejects self-parenting and descendant cycles", async () => {
    const harness = setup();
    const root = await seedClass(harness, "1");
    const child = await seedClass(harness, "2", root.id);
    await expectError(
      harness.management.classes.updateClass(ADMIN, {
        classId: root.id,
        expectedVersion: classVersionOf(root),
        parentId: root.id,
      }),
      "PROBLEMMANAGEMENT_CLASS_HIERARCHY_CYCLE",
    );
    await expectError(
      harness.management.classes.updateClass(ADMIN, {
        classId: root.id,
        expectedVersion: classVersionOf(root),
        parentId: child.id,
      }),
      "PROBLEMMANAGEMENT_CLASS_HIERARCHY_CYCLE",
    );
    const unchanged = await harness.management.classes.getClass(ADMIN, root.id);
    expect(unchanged.parentId).toBeNull();
  });

  test("rejects unknown parents, duplicate codes and oversized names", async () => {
    const harness = setup();
    await seedClass(harness, "1");
    await expectError(
      harness.management.classes.createClass(ADMIN, {
        code: "C2",
        name: "Class 2",
        parentId: "missing-class",
      }),
      "PROBLEMMANAGEMENT_UNKNOWN_REFERENCE",
    );
    await expectError(
      harness.management.classes.createClass(ADMIN, {
        code: "C1",
        name: "Duplicate",
      }),
      "PROBLEMMANAGEMENT_DUPLICATE_CLASS_CODE",
    );
    await expectError(
      harness.management.classes.createClass(ADMIN, {
        code: "C3",
        name: "x".repeat(26),
      }),
      "PROBLEMMANAGEMENT_INVALID_INPUT",
    );
  });

  test("soft-deletes a class and refuses new assignments to it", async () => {
    const harness = setup();
    const classView = await seedClass(harness, "1");
    await harness.management.classes.softDeleteClass(ADMIN, {
      classId: classView.id,
      expectedVersion: classVersionOf(classView),
    });
    const listed = await harness.management.classes.listClasses(ADMIN);
    expect(listed).toHaveLength(0);
    const all = await harness.management.classes.listClasses(ADMIN, {
      includeDeleted: true,
    });
    expect(all).toHaveLength(1);
    expect(all[0]?.isDeleted).toBe(true);
    await expectError(
      harness.management.problems.createProblem(
        ADMIN,
        problemInput("000000001", classView.id),
      ),
      "PROBLEMMANAGEMENT_UNKNOWN_REFERENCE",
    );
  });
});

// ---------------------------------------------------------------------------
// Problem lifecycle
// ---------------------------------------------------------------------------

describe("problem lifecycle", () => {
  test("creates a problem with its history snapshot and owner organization", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const result = await harness.management.problems.createProblem(
      ADMIN,
      problemInput("000000001", classView.id, {
        sourceUuid: "8f14e45f-ceea-467a-9f61-4f0b4a7e6c11",
      }),
    );
    expect(result.problem.status).toBe(PROBLEM_STATUS_FORMALIZATION);
    expect(result.problem.version).toBe("1");
    expect(result.problem.ownerOrganizationId).toBe("org-1");
    expect(result.problem.redactedFields).toEqual([]);
    expect(result.problem.source).toBeUndefined();
    expect(result.problem.solution).toBeUndefined();
    expect(result.history?.revision).toBe(1);
    expect(result.history?.operation).toBe("create");
    expect(result.history?.before).toBeNull();
    expect(result.history?.after.number).toBe("000000001");
    const snapshot = harness.store.snapshot();
    expect(snapshot.problems).toHaveLength(1);
    expect(snapshot.problems[0]?.version).toBe(1n);
    expect(snapshot.history).toHaveLength(1);
  });

  test("rejects duplicate numbers and unknown references", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    await createProblem(harness, classView.id, "000000001");
    await expectError(
      harness.management.problems.createProblem(
        ADMIN,
        problemInput("000000001", classView.id),
      ),
      "PROBLEMMANAGEMENT_DUPLICATE_SOURCE",
    );
    await createProblem(harness, classView.id, "000000002", {
      sourceUuid: "c9f0f895-fb98-4c2c-8b3d-6f2a1b7e4d55",
    });
    await expectError(
      harness.management.problems.createProblem(
        ADMIN,
        problemInput("000000003", classView.id, {
          sourceUuid: "c9f0f895-fb98-4c2c-8b3d-6f2a1b7e4d55",
        }),
      ),
      "PROBLEMMANAGEMENT_DUPLICATE_SOURCE",
    );
    await expectError(
      harness.management.problems.createProblem(
        ADMIN,
        problemInput("000000002", "missing-class"),
      ),
      "PROBLEMMANAGEMENT_UNKNOWN_REFERENCE",
    );
    await expectError(
      harness.management.problems.createProblem(
        ADMIN,
        problemInput("000000004", classView.id, {
          ownerEmployeeId: "emp-inactive",
        }),
      ),
      "PROBLEMMANAGEMENT_UNKNOWN_REFERENCE",
    );
    await expectError(
      harness.management.problems.createProblem(
        ADMIN,
        problemInput("000000005", classView.id, { clientId: "cp-missing" }),
      ),
      "PROBLEMMANAGEMENT_UNKNOWN_REFERENCE",
    );
  });

  test("walks the four canonical statuses and records a snapshot per change", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    let current = await createProblem(harness, classView.id, "000000001");
    for (const status of PROBLEM_STATUS_NAMES) {
      if (status === current.status) {
        const noop = await harness.management.problems.changeStatus(ADMIN, {
          problemId: current.id,
          status,
          expectedVersion: versionOf(current),
        });
        expect(noop.history).toBeNull();
        expect(noop.problem.version).toBe(current.version);
        continue;
      }
      const result = await harness.management.problems.changeStatus(ADMIN, {
        problemId: current.id,
        status,
        expectedVersion: versionOf(current),
      });
      expect(result.problem.status).toBe(status);
      expect(result.history?.operation).toBe("status");
      expect(result.history?.statusBefore).toBe(current.status);
      expect(result.history?.statusAfter).toBe(status);
      current = result.problem;
    }
    const history = await harness.management.history.listHistory(
      ADMIN,
      current.id,
    );
    expect(history.map((entry) => entry.operation)).toEqual([
      "create",
      "status",
      "status",
      "status",
    ]);
    expect(history.map((entry) => entry.revision)).toEqual([1, 2, 3, 4]);
    await expectError(
      harness.management.problems.changeStatus(ADMIN, {
        problemId: current.id,
        status: "Закрыта",
        expectedVersion: versionOf(current),
      }),
      "PROBLEMMANAGEMENT_INVALID_TRANSITION",
    );
  });

  test("enforces optimistic versions on every write", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const problem = await createProblem(harness, classView.id);
    await expectError(
      harness.management.problems.updateProblem(ADMIN, {
        problemId: problem.id,
        expectedVersion: 9n,
        name: "Renamed",
      }),
      "PROBLEMMANAGEMENT_VERSION_CONFLICT",
    );
    await expectError(
      harness.management.problems.changeStatus(ADMIN, {
        problemId: problem.id,
        status: PROBLEM_STATUS_RESOLVED,
        expectedVersion: 9n,
      }),
      "PROBLEMMANAGEMENT_VERSION_CONFLICT",
    );
    await expectError(
      harness.management.links.linkSource(ADMIN, {
        problemId: problem.id,
        linkKind: "source",
        objectKind: "task",
        objectId: "task-1",
        expectedVersion: 9n,
      }),
      "PROBLEMMANAGEMENT_VERSION_CONFLICT",
    );
    await expectError(
      harness.management.problems.softDeleteProblem(ADMIN, {
        problemId: problem.id,
        expectedVersion: 9n,
      }),
      "PROBLEMMANAGEMENT_VERSION_CONFLICT",
    );
    const refreshed = await harness.management.problems.getProblem(
      ADMIN,
      problem.id,
    );
    expect(refreshed.name).toBe(problem.name);
    expect(refreshed.status).toBe(problem.status);
  });

  test("requires task:assign to change the owner and task:update to write", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const problem = await createProblem(harness, classView.id);
    const responsible: ProblemActor = Object.freeze({
      id: "user-responsible",
      kind: "internal",
      employerId: TENANT,
      roles: Object.freeze(["responsible"]),
      permissions: Object.freeze([]),
    });
    await expectError(
      harness.management.problems.updateProblem(responsible, {
        problemId: problem.id,
        expectedVersion: versionOf(problem),
        ownerEmployeeId: "emp-other",
      }),
      "PROBLEMMANAGEMENT_POLICY_VIOLATION",
    );
    await expectError(
      harness.management.problems.updateProblem(CLIENT, {
        problemId: problem.id,
        expectedVersion: versionOf(problem),
        name: "Client edit",
      }),
      "PROBLEMMANAGEMENT_POLICY_VIOLATION",
    );
    const manager: ProblemActor = Object.freeze({
      id: "user-manager",
      kind: "internal",
      employerId: TENANT,
      roles: Object.freeze(["manager"]),
      permissions: Object.freeze([]),
    });
    const updated = await harness.management.problems.updateProblem(manager, {
      problemId: problem.id,
      expectedVersion: versionOf(problem),
      ownerEmployeeId: "emp-other",
    });
    expect(updated.problem.ownerEmployeeId).toBe("emp-other");
    expect(updated.problem.ownerOrganizationId).toBe("org-2");
    expect(updated.problem.version).toBe("2");
  });

  test("soft-deletes problems without leaking them to clients", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const problem = await createProblem(harness, classView.id);
    const deleted = await harness.management.problems.softDeleteProblem(ADMIN, {
      problemId: problem.id,
      expectedVersion: versionOf(problem),
    });
    expect(deleted.problem.isDeleted).toBe(true);
    expect(deleted.history?.operation).toBe("soft-delete");
    expect(deleted.history?.before?.isDeleted).toBe(false);
    const internal = await harness.management.problems.getProblem(
      ADMIN,
      problem.id,
    );
    expect(internal.isDeleted).toBe(true);
    await expectError(
      harness.management.problems.getProblem(CLIENT, problem.id),
      "PROBLEMMANAGEMENT_NOT_FOUND",
    );
    const listed = await harness.management.problems.listProblems(ADMIN);
    expect(listed).toHaveLength(0);
    const withDeleted = await harness.management.problems.listProblems(ADMIN, {
      includeDeleted: true,
    });
    expect(withDeleted).toHaveLength(1);
    await expectError(
      harness.management.problems.updateProblem(ADMIN, {
        problemId: problem.id,
        expectedVersion: BigInt(deleted.problem.version as string),
        name: "edit deleted",
      }),
      "PROBLEMMANAGEMENT_POLICY_VIOLATION",
    );
  });

  test("filters lists by status, class, client and system", async () => {
    const harness = setup();
    const classOne = await seedClass(harness, "1");
    const classTwo = await seedClass(harness, "2");
    const first = await createProblem(harness, classOne.id, "000000001");
    await createProblem(harness, classOne.id, "000000002", {
      status: PROBLEM_STATUS_RESOLVED,
    });
    await createProblem(harness, classTwo.id, "000000003", {
      clientId: CP2,
      systemId: SYS2,
    });
    const byStatus = await harness.management.problems.listProblems(ADMIN, {
      status: PROBLEM_STATUS_RESOLVED,
    });
    expect(byStatus).toHaveLength(1);
    const byClass = await harness.management.problems.listProblems(ADMIN, {
      classId: classTwo.id,
    });
    expect(byClass).toHaveLength(1);
    expect(byClass[0]?.clientId).toBe(CP2);
    const bySystem = await harness.management.problems.listProblems(ADMIN, {
      systemId: SYS2,
    });
    expect(bySystem).toHaveLength(1);
    const byClient = await harness.management.problems.listProblems(ADMIN, {
      clientId: CP1,
    });
    expect(byClient).toHaveLength(2);
    const self = await harness.management.problems.getProblem(
      ADMIN,
      first.id,
    );
    expect(self.number).toBe("000000001");
  });

  test("grants internal read through a participating project scope", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const problem = await createProblem(harness, classView.id);
    const scoped = await harness.management.links.linkSource(ADMIN, {
      problemId: problem.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-1",
      expectedVersion: versionOf(problem),
    });
    expect(scoped.problem.source?.objectId).toBe("task-1");
    const participant: ProblemActor = Object.freeze({
      id: "user-member",
      kind: "internal",
      employerId: TENANT,
      roles: Object.freeze([]),
      permissions: Object.freeze([]),
      projectAssignments: Object.freeze([
        Object.freeze({
          projectId: "project-1",
          scopes: Object.freeze(["member"] as const),
        }),
      ]),
    });
    const visible = await harness.management.problems.getProblem(
      participant,
      problem.id,
    );
    expect(visible.id).toBe(problem.id);
    const outsider: ProblemActor = Object.freeze({
      id: "user-outsider",
      kind: "internal",
      employerId: TENANT,
      roles: Object.freeze([]),
      permissions: Object.freeze([]),
      projectAssignments: Object.freeze([
        Object.freeze({
          projectId: "project-2",
          scopes: Object.freeze(["member"] as const),
        }),
      ]),
    });
    await expectError(
      harness.management.problems.getProblem(outsider, problem.id),
      "PROBLEMMANAGEMENT_POLICY_VIOLATION",
    );
  });
});

// ---------------------------------------------------------------------------
// One-to-one source and solution links
// ---------------------------------------------------------------------------

describe("one-to-one problem links", () => {
  test("assigns a source and records the replacement history", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const problem = await createProblem(harness, classView.id);
    const linked = await harness.management.links.linkSource(ADMIN, {
      problemId: problem.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-1",
      expectedVersion: versionOf(problem),
    });
    expect(linked.problem.source).toMatchObject({
      objectKind: "task",
      objectId: "task-1",
      linkedBy: ADMIN.id,
      linkedAt: FIXED_TS,
    });
    expect(linked.history?.operation).toBe("link");
    expect(linked.linkHistory).toHaveLength(1);
    expect(linked.linkHistory[0]?.change).toBe("assigned");
    expect(linked.linkHistory[0]?.previous).toBeNull();
    expect(linked.problem.version).toBe("2");
    const reloaded = await harness.management.links.getProblemLinks(
      ADMIN,
      problem.id,
    );
    expect(reloaded.source?.objectId).toBe("task-1");
    expect(reloaded.solution).toBeNull();
  });

  test("replacing a source releases the previous mapping on the same problem", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const problem = await createProblem(harness, classView.id);
    const first = await harness.management.links.linkSource(ADMIN, {
      problemId: problem.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-1",
      expectedVersion: versionOf(problem),
    });
    const second = await harness.management.links.linkSource(ADMIN, {
      problemId: problem.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-2",
      expectedVersion: versionOf(first.problem),
    });
    expect(second.problem.source?.objectId).toBe("task-2");
    expect(second.problem.source?.objectId).not.toBe("task-1");
    const linkHistory = await harness.management.history.listLinkHistory(
      ADMIN,
      problem.id,
    );
    expect(linkHistory).toHaveLength(2);
    expect(linkHistory[1]?.change).toBe("replaced");
    expect(linkHistory[1]?.previous?.objectId).toBe("task-1");
    expect(linkHistory[1]?.next?.objectId).toBe("task-2");
    expect(linkHistory[1]?.revision).toBe(2);
  });

  test("linking an object owned by another problem releases it there atomically", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const first = await createProblem(harness, classView.id, "000000001");
    const second = await createProblem(harness, classView.id, "000000002");
    const linkedFirst = await harness.management.links.linkSource(ADMIN, {
      problemId: first.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-1",
      expectedVersion: versionOf(first),
    });
    expect(linkedFirst.problem.source?.objectId).toBe("task-1");
    const linkedSecond = await harness.management.links.linkSource(ADMIN, {
      problemId: second.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-1",
      expectedVersion: versionOf(second),
    });
    expect(linkedSecond.problem.source?.objectId).toBe("task-1");
    expect(linkedSecond.linkHistory.map((entry) => entry.change)).toEqual([
      "released",
      "assigned",
    ]);

    const reloadedFirst = await harness.management.problems.getProblem(
      ADMIN,
      first.id,
    );
    expect(reloadedFirst.source).toBeUndefined();
    expect(reloadedFirst.version).toBe("3");
    const firstLinkHistory = await harness.management.history.listLinkHistory(
      ADMIN,
      first.id,
    );
    expect(firstLinkHistory.map((entry) => entry.change)).toEqual([
      "assigned",
      "released",
    ]);
    expect(firstLinkHistory[1]?.previous?.objectId).toBe("task-1");
    expect(firstLinkHistory[1]?.next).toBeNull();
    const firstProblemHistory =
      await harness.management.history.listHistory(ADMIN, first.id);
    expect(firstProblemHistory.map((entry) => entry.operation)).toEqual([
      "create",
      "link",
      "unlink",
    ]);
  });

  test("replaces and releases solutions independently from sources", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const problem = await createProblem(harness, classView.id);
    const source = await harness.management.links.linkSource(ADMIN, {
      problemId: problem.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-1",
      expectedVersion: versionOf(problem),
    });
    const solutionRfc = await harness.management.links.linkSolution(ADMIN, {
      problemId: problem.id,
      linkKind: "solution",
      objectKind: "rfc",
      objectId: "rfc-1",
      expectedVersion: versionOf(source.problem),
    });
    expect(solutionRfc.problem.source?.objectId).toBe("task-1");
    expect(solutionRfc.problem.solution?.objectId).toBe("rfc-1");
    const solutionProject = await harness.management.links.linkSolution(ADMIN, {
      problemId: problem.id,
      linkKind: "solution",
      objectKind: "project",
      objectId: "project-1",
      expectedVersion: versionOf(solutionRfc.problem),
    });
    expect(solutionProject.problem.solution?.objectId).toBe("project-1");
    expect(solutionProject.problem.source?.objectId).toBe("task-1");
    const resolved = await harness.management.problems.changeStatus(ADMIN, {
      problemId: problem.id,
      status: PROBLEM_STATUS_RESOLVED,
      expectedVersion: versionOf(solutionProject.problem),
    });
    expect(resolved.problem.source?.objectId).toBe("task-1");
    expect(resolved.problem.solution?.objectId).toBe("project-1");
    const preservedLinks = await harness.management.history.listLinkHistory(
      ADMIN,
      problem.id,
    );
    expect(preservedLinks.map((entry) => entry.change)).toEqual([
      "assigned",
      "assigned",
      "replaced",
    ]);
    const released = await harness.management.links.unlinkSource(ADMIN, {
      problemId: problem.id,
      linkKind: "source",
      expectedVersion: versionOf(resolved.problem),
    });
    expect(released.problem.source).toBeUndefined();
    expect(released.problem.solution?.objectId).toBe("project-1");
    expect(released.linkHistory[0]?.change).toBe("released");
    const noop = await harness.management.links.unlinkSource(ADMIN, {
      problemId: problem.id,
      linkKind: "source",
      expectedVersion: versionOf(released.problem),
    });
    expect(noop.history).toBeNull();
    expect(noop.problem.version).toBe(released.problem.version);
  });

  test("denies inaccessible and unknown objects with one typed denial", async () => {
    const harness = setup({
      linkAccess: createInMemoryProblemLinkAccessPort({
        allow: ["task:task-1"],
      }),
    });
    const classView = await seedClass(harness);
    const problem = await createProblem(harness, classView.id);
    const denied = await expectError(
      harness.management.links.linkSource(ADMIN, {
        problemId: problem.id,
        linkKind: "source",
        objectKind: "task",
        objectId: "task-2",
        expectedVersion: versionOf(problem),
      }),
      "PROBLEMMANAGEMENT_LINK_ACCESS_DENIED",
    );
    const missing = await expectError(
      harness.management.links.linkSource(ADMIN, {
        problemId: problem.id,
        linkKind: "source",
        objectKind: "task",
        objectId: "task-missing",
        expectedVersion: versionOf(problem),
      }),
      "PROBLEMMANAGEMENT_LINK_ACCESS_DENIED",
    );
    expect(missing.message).toBe(denied.message);
    expect(missing.field).toBe(denied.field);
    expect(missing.message.includes("task-2")).toBe(false);
    expect(missing.message.includes("task-missing")).toBe(false);
    const stillOpen = await harness.management.problems.getProblem(
      ADMIN,
      problem.id,
    );
    expect(stillOpen.source).toBeUndefined();
    expect(stillOpen.version).toBe("1");
    const allowed = await harness.management.links.linkSource(ADMIN, {
      problemId: problem.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-1",
      expectedVersion: versionOf(stillOpen),
    });
    expect(allowed.problem.source?.objectId).toBe("task-1");
  });

  test("refuses cross-client and cross-system links", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const problem = await createProblem(harness, classView.id);
    await expectError(
      harness.management.links.linkSource(ADMIN, {
        problemId: problem.id,
        linkKind: "source",
        objectKind: "task",
        objectId: "task-other-client",
        expectedVersion: versionOf(problem),
      }),
      "PROBLEMMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      harness.management.links.linkSource(ADMIN, {
        problemId: problem.id,
        linkKind: "source",
        objectKind: "task",
        objectId: "task-system-2",
        expectedVersion: versionOf(problem),
      }),
      "PROBLEMMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      harness.management.links.linkSource(ADMIN, {
        problemId: problem.id,
        linkKind: "solution",
        objectKind: "task",
        objectId: "task-1",
        expectedVersion: versionOf(problem),
      }),
      "PROBLEMMANAGEMENT_INVALID_INPUT",
    );
  });

  test("is idempotent for an identical link and refuses client link writes", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const problem = await createProblem(harness, classView.id);
    const linked = await harness.management.links.linkSource(ADMIN, {
      problemId: problem.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-1",
      expectedVersion: versionOf(problem),
    });
    const repeated = await harness.management.links.linkSource(ADMIN, {
      problemId: problem.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-1",
      expectedVersion: versionOf(linked.problem),
    });
    expect(repeated.history).toBeNull();
    expect(repeated.linkHistory).toHaveLength(0);
    expect(repeated.problem.version).toBe(linked.problem.version);
    await expectError(
      harness.management.links.linkSource(CLIENT, {
        problemId: problem.id,
        linkKind: "source",
        objectKind: "task",
        objectId: "task-1",
        expectedVersion: versionOf(linked.problem),
      }),
      "PROBLEMMANAGEMENT_POLICY_VIOLATION",
    );
    await expectError(
      harness.management.links.getProblemLinks(CLIENT, problem.id),
      "PROBLEMMANAGEMENT_POLICY_VIOLATION",
    );
  });
});

// ---------------------------------------------------------------------------
// Client isolation and redaction
// ---------------------------------------------------------------------------

describe("client isolation and redaction", () => {
  test("shows only the client's own problems with redacted technical fields", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const own = await createProblem(harness, classView.id, "000000001");
    const foreign = await createProblem(harness, classView.id, "000000002", {
      clientId: CP2,
      name: "Foreign problem",
    });
    const linked = await harness.management.links.linkSource(ADMIN, {
      problemId: own.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-1",
      expectedVersion: versionOf(own),
    });
    const clientView = await harness.management.problems.getProblem(
      CLIENT,
      own.id,
    );
    expect(clientView.id).toBe(own.id);
    expect(clientView.name).toBe("Problem 000000001");
    expect(clientView.description).toBe("problem description");
    expect(clientView.ownerEmployeeId).toBe("emp-owner");
    expect(clientView.ownerOrganizationId).toBe("org-1");
    expect(clientView.status).toBe(PROBLEM_STATUS_FORMALIZATION);
    expect(clientView.clientId).toBeUndefined();
    expect(clientView.source).toBeUndefined();
    expect(clientView.version).toBeUndefined();
    expect(clientView.isDeleted).toBeUndefined();
    expect(clientView.redactedFields).toContain("source");
    expect(clientView.redactedFields).toContain("version");
    expect(clientView.redactedFields).toContain("clientId");
    expect(linked.problem.source?.objectId).toBe("task-1");

    const listed = await harness.management.problems.listProblems(CLIENT);
    expect(listed.map((entry) => entry.id)).toEqual([own.id]);
    const listedWithDeleted = await harness.management.problems.listProblems(
      CLIENT,
      { includeDeleted: true },
    );
    expect(listedWithDeleted.map((entry) => entry.id)).toEqual([own.id]);
    const internalWithDeleted = await harness.management.problems.listProblems(
      ADMIN,
      { includeDeleted: true },
    );
    expect(internalWithDeleted).toHaveLength(2);
    await expectError(
      harness.management.problems.getProblem(CLIENT, foreign.id),
      "PROBLEMMANAGEMENT_NOT_FOUND",
    );
    await expectError(
      harness.management.problems.createProblem(
        CLIENT,
        problemInput("000000009", classView.id),
      ),
      "PROBLEMMANAGEMENT_POLICY_VIOLATION",
    );
    await expectError(
      harness.management.history.listHistory(CLIENT, own.id),
      "PROBLEMMANAGEMENT_POLICY_VIOLATION",
    );
  });
});

// ---------------------------------------------------------------------------
// Idempotent upsert
// ---------------------------------------------------------------------------

describe("idempotent upsert", () => {
  test("keeps one problem, one version and one snapshot for an identical replay", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const input: UpsertProblemInput = problemInput("000000001", classView.id);
    const first = await harness.management.problems.upsertProblem(ADMIN, input);
    expect(first.created).toBe(true);
    expect(first.changed).toBe(true);
    expect(first.history?.revision).toBe(1);
    const second = await harness.management.problems.upsertProblem(ADMIN, input);
    expect(second.created).toBe(false);
    expect(second.changed).toBe(false);
    expect(second.history).toBeNull();
    expect(second.problem.id).toBe(first.problem.id);
    expect(second.problem.version).toBe("1");
    expect(harness.store.snapshot().problems).toHaveLength(1);
    expect(harness.store.snapshot().history).toHaveLength(1);
    const third = await harness.management.problems.upsertProblem(ADMIN, {
      ...input,
      name: "Renamed by import",
    });
    expect(third.created).toBe(false);
    expect(third.changed).toBe(true);
    expect(third.problem.version).toBe("2");
    expect(third.history?.revision).toBe(2);
    expect(harness.store.snapshot().problems).toHaveLength(1);
    await expectError(
      harness.management.problems.upsertProblem(ADMIN, {
        ...input,
        name: "Stale replay",
        expectedVersion: 1n,
      }),
      "PROBLEMMANAGEMENT_VERSION_CONFLICT",
    );
  });
});

// ---------------------------------------------------------------------------
// History, markers and hygiene
// ---------------------------------------------------------------------------

describe("history, markers and log hygiene", () => {
  test("appends exactly one problem snapshot per write and a link replacement log", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const created = await harness.management.problems.createProblem(
      ADMIN,
      problemInput("000000001", classView.id, {
        comment: "internal comment",
        solutionDescription: "problem solution",
      }),
    );
    const updated = await harness.management.problems.updateProblem(ADMIN, {
      problemId: created.problem.id,
      expectedVersion: versionOf(created.problem),
      name: "Problem renamed",
    });
    const status = await harness.management.problems.changeStatus(ADMIN, {
      problemId: updated.problem.id,
      status: PROBLEM_STATUS_RESOLVED,
      expectedVersion: versionOf(updated.problem),
    });
    const linked = await harness.management.links.linkSource(ADMIN, {
      problemId: status.problem.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-1",
      expectedVersion: versionOf(status.problem),
    });
    const unlinked = await harness.management.links.unlinkSource(ADMIN, {
      problemId: linked.problem.id,
      linkKind: "source",
      expectedVersion: versionOf(linked.problem),
    });
    const deleted = await harness.management.problems.softDeleteProblem(ADMIN, {
      problemId: unlinked.problem.id,
      expectedVersion: versionOf(unlinked.problem),
    });
    expect(deleted.problem.version).toBe("6");
    const history = await harness.management.history.listHistory(
      ADMIN,
      created.problem.id,
    );
    expect(history.map((entry) => entry.revision)).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
    expect(history.map((entry) => entry.operation)).toEqual([
      "create",
      "update",
      "status",
      "link",
      "unlink",
      "soft-delete",
    ]);
    expect(history[0]?.before).toBeNull();
    for (const entry of history.slice(1)) {
      expect(entry.before).not.toBeNull();
    }
    for (const entry of history) {
      expect(typeof entry.after.status).toBe("string");
      expect(entry.actorId).toBe(ADMIN.id);
      expect(entry.occurredAt).toBe(FIXED_TS);
    }
    const linkHistory = await harness.management.history.listLinkHistory(
      ADMIN,
      created.problem.id,
    );
    expect(linkHistory.map((entry) => entry.revision)).toEqual([1, 2]);
    expect(linkHistory.map((entry) => entry.change)).toEqual([
      "assigned",
      "released",
    ]);
  });

  test("emits the canonical markers without logging payloads or personal data", async () => {
    const logs: string[] = [];
    const harness = setup({ logs });
    const classView = await seedClass(harness);
    const created = await harness.management.problems.createProblem(
      ADMIN,
      problemInput("000000001", classView.id, {
        comment: "internal comment",
        solutionDescription: "problem solution",
      }),
    );
    await harness.management.problems.changeStatus(ADMIN, {
      problemId: created.problem.id,
      status: PROBLEM_STATUS_RESOLVED,
      expectedVersion: versionOf(created.problem),
    });
    await harness.management.links.linkSource(ADMIN, {
      problemId: created.problem.id,
      linkKind: "source",
      objectKind: "task",
      objectId: "task-1",
      expectedVersion: 2n,
    });
    expect(PROBLEM_LOG_MARKERS.replaceLink).toBe(
      "[ProblemManagement][ProblemLinkService][BLOCK_REPLACE_LINK]",
    );
    expect(PROBLEM_LOG_MARKERS.validateStatus).toBe(
      "[ProblemManagement][ProblemService][BLOCK_VALIDATE_STATUS]",
    );
    expect(
      logs.some((message) => message.startsWith(PROBLEM_LOG_MARKERS.replaceLink)),
    ).toBe(true);
    expect(
      logs.some((message) =>
        message.startsWith(PROBLEM_LOG_MARKERS.validateStatus),
      ),
    ).toBe(true);
    expect(
      logs.some((message) =>
        message.startsWith(PROBLEM_LOG_MARKERS.appendSnapshot),
      ),
    ).toBe(true);
    expectNoSensitiveLog(logs);
    expect(PROBLEM_PARITY_NOTES.length).toBeGreaterThanOrEqual(5);
  });

  test("declares the verification blocks and no PostgreSQL or Node-only imports", async () => {
    const source = await Bun.file(new URL("./index.ts", import.meta.url)).text();
    expect(source).toContain("START_BLOCK_REPLACE_LINK");
    expect(source).toContain("END_BLOCK_REPLACE_LINK");
    expect(source).toContain("START_BLOCK_VALIDATE_STATUS");
    expect(source).toContain("END_BLOCK_VALIDATE_STATUS");
    expect(source).toContain("START_MODULE_CONTRACT");
    expect(source).toContain("START_MODULE_MAP");
    expect(source).toContain("START_CHANGE_SUMMARY");
    expect(source.includes('from "pg"')).toBe(false);
    expect(source.includes("node:")).toBe(false);
    expect(source.includes("postgres")).toBe(false);
  });

  test("rolls the whole transaction back when a port fails", async () => {
    const failing = setup({
      linkAccess: Object.freeze({
        canAccess: async (): Promise<boolean> => {
          throw new Error("link access port is unavailable");
        },
      }),
    });
    const failingClass = await seedClass(failing);
    const failingProblem = await createProblem(failing, failingClass.id);
    const before = failing.store.snapshot();
    await expectError(
      failing.management.links.linkSource(ADMIN, {
        problemId: failingProblem.id,
        linkKind: "source",
        objectKind: "task",
        objectId: "task-1",
        expectedVersion: versionOf(failingProblem),
      }),
      "PROBLEMMANAGEMENT_TRANSACTION_FAILED",
    );
    const after = failing.store.snapshot();
    expect(after.problems).toHaveLength(before.problems.length);
    expect(after.problems[0]?.version).toBe(1n);
    expect(after.problems[0]?.source).toBeNull();
    expect(after.history).toHaveLength(before.history.length);
    expect(after.linkHistory).toHaveLength(0);
    const untouched = await failing.management.problems.getProblem(
      ADMIN,
      failingProblem.id,
    );
    expect(untouched.version).toBe("1");
  });

  test("keeps the class hierarchy projection cycle-safe", async () => {
    const harness = setup();
    const classView = await seedClass(harness);
    const classes = await harness.management.classes.listClasses(ADMIN);
    const record = harness.store.snapshot().classes[0];
    if (record === undefined) {
      throw new Error("the class must be stored");
    }
    const view = buildProblemClassView(record, new Map([[record.id, record]]));
    expect(view.depth).toBe(0);
    expect(view.path).toEqual([classView.id]);
    expect(classes[0]?.path).toEqual([classView.id]);
  });
});
