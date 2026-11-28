import { describe, expect, test } from "bun:test";
import { toUtcTimestamp, type Clock } from "../../../data/src/foundation/index";
import { createEnumCatalog } from "../reference-data/index";
import {
  RELEASE_LOG_MARKERS,
  RELEASE_PERMISSIONS,
  RELEASE_STATUS_ANALYTICS,
  RELEASE_STATUS_INTEGRATION_TESTING,
  RELEASE_STATUS_IN_WORK,
  RELEASE_STATUS_NAMES,
  RELEASE_STATUS_PLANNED,
  RELEASE_STATUS_PRODUCTION,
  RELEASE_STATUSES,
  ReleaseManagementError,
  TASK_PLACEMENT_STATUSES,
  createInMemoryReleaseProjectPort,
  createInMemoryReleaseReferencePort,
  createInMemoryReleaseRfcPort,
  createInMemoryReleaseStore,
  createInMemoryReleaseSystemPort,
  createInMemoryReleaseTaskPort,
  createReleaseManagement,
  createSequentialReleaseIdGenerator,
  deriveTaskReleaseEligibility,
  isReleaseManagementError,
  type CreateReleaseInput,
  type ReleaseActor,
  type ReleaseManagement,
  type ReleaseManagementErrorCode,
  type ReleaseProjectReference,
  type ReleaseRfcReference,
  type ReleaseSystemReference,
  type ReleaseTaskReference,
  type ReleaseView,
  type ReleaseWriteResult,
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
const SYS3 = "system-3";
const DB1 = "db-1";
const EMP1 = "emp-manager";
const EMP2 = "emp-other";
const PROJECT1 = "project-1";

const SYSTEMS: readonly ReleaseSystemReference[] = Object.freeze([
  Object.freeze({ systemId: SYS1, clientId: CP1, releasePolicy: true }),
  Object.freeze({ systemId: SYS2, clientId: CP1, releasePolicy: false }),
  Object.freeze({ systemId: SYS3, clientId: CP2, releasePolicy: true }),
]);

const TASKS: readonly ReleaseTaskReference[] = Object.freeze([
  Object.freeze({
    taskId: "task-dev-placement",
    clientId: CP1,
    systemId: SYS1,
    projectId: null,
    type: "Разработка",
    status: "ПостановкаЗадачи",
  }),
  Object.freeze({
    taskId: "task-dev-draft",
    clientId: CP1,
    systemId: SYS1,
    projectId: null,
    type: "Разработка",
    status: "Черновик",
  }),
  Object.freeze({
    taskId: "task-dev-work",
    clientId: CP1,
    systemId: SYS1,
    projectId: null,
    type: "Разработка",
    status: "ВРаботе",
  }),
  Object.freeze({
    taskId: "task-dev-cancelled",
    clientId: CP1,
    systemId: SYS1,
    projectId: null,
    type: "Разработка",
    status: "Аннулирована",
  }),
  Object.freeze({
    taskId: "task-bug-work",
    clientId: CP1,
    systemId: SYS1,
    projectId: null,
    type: "Баг",
    status: "ВРаботе",
  }),
  Object.freeze({
    taskId: "task-dev-nopolicy",
    clientId: CP1,
    systemId: SYS2,
    projectId: null,
    type: "Разработка",
    status: "ВРаботе",
  }),
  Object.freeze({
    taskId: "task-dev-project",
    clientId: CP1,
    systemId: null,
    projectId: PROJECT1,
    type: "Разработка",
    status: "ВРаботе",
  }),
  Object.freeze({
    taskId: "task-other-client",
    clientId: CP2,
    systemId: SYS3,
    projectId: null,
    type: "Разработка",
    status: "ВРаботе",
  }),
]);

const RFCS: readonly ReleaseRfcReference[] = Object.freeze([
  Object.freeze({
    rfcId: "rfc-1",
    clientId: CP1,
    systemId: SYS1,
    projectId: PROJECT1,
  }),
  Object.freeze({
    rfcId: "rfc-nopolicy",
    clientId: CP1,
    systemId: SYS2,
    projectId: null,
  }),
  Object.freeze({
    rfcId: "rfc-other",
    clientId: CP2,
    systemId: SYS3,
    projectId: null,
  }),
]);

const PROJECTS: readonly ReleaseProjectReference[] = Object.freeze([
  Object.freeze({ projectId: PROJECT1, clientId: CP1, systemId: SYS1 }),
]);

const REFERENCES = createInMemoryReleaseReferencePort({
  clients: [CP1, CP2],
  employees: [EMP1, EMP2],
  databases: [DB1],
});

const ADMIN: ReleaseActor = Object.freeze({
  id: "user-admin",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["administrator"]),
  permissions: RELEASE_PERMISSIONS,
});

const CLIENT: ReleaseActor = Object.freeze({
  id: "client-user",
  kind: "client",
  employerId: CP1,
  roles: Object.freeze(["client_viewer"]),
  permissions: Object.freeze(["task:read", "project:read"]),
});

const CLIENT2: ReleaseActor = Object.freeze({
  id: "client-user-2",
  kind: "client",
  employerId: CP2,
  roles: Object.freeze(["client_viewer"]),
  permissions: Object.freeze(["task:read", "project:read"]),
});

interface Harness {
  readonly store: ReturnType<typeof createInMemoryReleaseStore>;
  readonly management: ReleaseManagement;
  readonly logs: string[];
  readonly nextCode: () => string;
}

function setup(options: { readonly logs?: string[]; readonly clock?: Clock } = {}): Harness {
  const logs = options.logs ?? [];
  const store = createInMemoryReleaseStore();
  let codeCounter = 0;
  const management = createReleaseManagement({
    transactions: store,
    clock: options.clock ?? Object.freeze({ now: () => new Date(NOW) }),
    logger: Object.freeze({
      info: (message: string) => {
        logs.push(message);
      },
    }),
    idGenerator: createSequentialReleaseIdGenerator("rel"),
    systems: createInMemoryReleaseSystemPort(SYSTEMS),
    tasks: createInMemoryReleaseTaskPort(TASKS),
    rfcs: createInMemoryReleaseRfcPort(RFCS),
    projects: createInMemoryReleaseProjectPort(PROJECTS),
    references: REFERENCES,
  });
  return {
    store,
    management,
    logs,
    nextCode: (): string => {
      codeCounter += 1;
      return `R${String(codeCounter).padStart(4, "0")}`;
    },
  };
}

async function createRelease(
  harness: Harness,
  overrides: Partial<CreateReleaseInput> = {},
): Promise<ReleaseWriteResult> {
  return harness.management.releases.create(ADMIN, {
    name: "Release",
    description: "Release description",
    clientId: CP1,
    systemId: SYS1,
    releaseManagerEmployeeId: EMP1,
    sourceCode: harness.nextCode(),
    ...overrides,
  });
}

function versionOf(view: ReleaseView): bigint {
  if (view.version === undefined) {
    throw new Error("Internal release view must expose a version.");
  }
  return BigInt(view.version);
}

async function expectError(
  promise: Promise<unknown>,
  code: ReleaseManagementErrorCode,
): Promise<ReleaseManagementError> {
  try {
    await promise;
  } catch (error) {
    if (isReleaseManagementError(error)) {
      expect(error.code).toBe(code);
      return error;
    }
    throw error;
  }
  throw new Error(`Expected ${code}.`);
}

// ---------------------------------------------------------------------------
// Canonical status parity
// ---------------------------------------------------------------------------

describe("M-025 canonical release statuses", () => {
  test("exactly five statuses match the M-014 СтатусыРелизов catalogue", () => {
    const catalogue = createEnumCatalog();
    const definition = catalogue.get("СтатусыРелизов");
    expect(definition.values).toHaveLength(5);
    expect(RELEASE_STATUSES).toHaveLength(5);
    expect(RELEASE_STATUS_NAMES).toEqual([
      RELEASE_STATUS_PLANNED,
      RELEASE_STATUS_ANALYTICS,
      RELEASE_STATUS_IN_WORK,
      RELEASE_STATUS_INTEGRATION_TESTING,
      RELEASE_STATUS_PRODUCTION,
    ]);
    for (const [index, expected] of definition.values.entries()) {
      const actual = RELEASE_STATUSES[index];
      expect(actual).toBeDefined();
      expect(actual?.name === expected.name).toBe(true);
      expect(actual?.label).toBe(expected.label);
      expect(actual?.sourceUuid).toBe(expected.sourceUuid);
      expect(actual?.ordinal).toBe(index);
    }
    expect(TASK_PLACEMENT_STATUSES).toEqual([
      "Черновик",
      "ПостановкаЗадачи",
      "Аннулирована",
    ]);
  });

  test("unknown or invented statuses are rejected as invalid input", async () => {
    const harness = setup();
    const error = await expectError(
      createRelease(harness, { status: "Выпущен" }),
      "RELEASEMANAGEMENT_INVALID_INPUT",
    );
    expect(error.field).toBe("status");
    expect(harness.store.snapshot().releases).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Aggregate lifecycle
// ---------------------------------------------------------------------------

describe("M-025 release aggregate", () => {
  test("create defaults to Планируется and appends the first immutable snapshot", async () => {
    const harness = setup();
    const result = await createRelease(harness);
    expect(result.release.status).toBe(RELEASE_STATUS_PLANNED);
    expect(result.release.posted).toBe(false);
    expect(result.release.statusDates).toEqual({
      planned: FIXED_TS,
      analytics: null,
      inWork: null,
      integrationTesting: null,
      production: null,
    });
    expect(result.release.version).toBe("1");
    expect(result.release.sourceCode).toBe("R0001");
    expect(result.history?.operation).toBe("create");
    expect(result.history?.revision).toBe(1n);
    expect(result.history?.before).toBeNull();
    expect(result.history?.after.version).toBe("1");
    expect(harness.store.snapshot().releases).toHaveLength(1);
  });

  test("production status is the posted lifecycle state and requires the actual date", async () => {
    const harness = setup();
    const production = await createRelease(harness, {
      status: RELEASE_STATUS_PRODUCTION,
      actualDate: NOW,
    });
    expect(production.release.posted).toBe(true);
    expect(production.release.statusDates.production).toBe(FIXED_TS);
    expect(production.release.actualDate).toBe(FIXED_TS);

    const missing = await expectError(
      createRelease(harness, { status: RELEASE_STATUS_PRODUCTION }),
      "RELEASEMANAGEMENT_INVALID_INPUT",
    );
    expect(missing.field).toBe("actualDate");
    expect(harness.store.snapshot().releases).toHaveLength(1);
  });

  test("status transitions stamp the entered stage, clear later stages and force posting", async () => {
    const harness = setup();
    const created = await createRelease(harness, { actualDate: NOW });
    const inWork = await harness.management.releases.changeStatus(ADMIN, {
      releaseId: created.release.id,
      expectedVersion: versionOf(created.release),
      status: RELEASE_STATUS_IN_WORK,
    });
    expect(inWork.release.status).toBe(RELEASE_STATUS_IN_WORK);
    expect(inWork.release.statusDates).toEqual({
      planned: FIXED_TS,
      analytics: null,
      inWork: FIXED_TS,
      integrationTesting: null,
      production: null,
    });
    expect(inWork.posted).toBe(false);

    const production = await harness.management.releases.changeStatus(ADMIN, {
      releaseId: created.release.id,
      expectedVersion: versionOf(inWork.release),
      status: RELEASE_STATUS_PRODUCTION,
    });
    expect(production.release.posted).toBe(true);
    expect(production.release.statusDates.production).toBe(FIXED_TS);
    expect(production.history?.operation).toBe("status");
    expect(production.history?.revision).toBe(3n);

    const backToPlanned = await harness.management.releases.changeStatus(ADMIN, {
      releaseId: created.release.id,
      expectedVersion: versionOf(production.release),
      status: RELEASE_STATUS_PLANNED,
    });
    expect(backToPlanned.release.statusDates.production).toBeNull();
    expect(backToPlanned.release.statusDates.planned).toBe(FIXED_TS);
    // The dump object module never forces unposting; the posted flag is preserved.
    expect(backToPlanned.release.posted).toBe(true);
  });

  test("production status cannot silently lose its actual date", async () => {
    const harness = setup();
    const created = await createRelease(harness, {
      status: RELEASE_STATUS_PRODUCTION,
      actualDate: NOW,
    });
    const error = await expectError(
      harness.management.releases.update(ADMIN, {
        releaseId: created.release.id,
        expectedVersion: versionOf(created.release),
        actualDate: null,
      }),
      "RELEASEMANAGEMENT_INVALID_INPUT",
    );
    expect(error.field).toBe("actualDate");
  });

  test("every write appends one revision and optimistic versions are enforced", async () => {
    const harness = setup();
    const created = await createRelease(harness);
    const stale = await expectError(
      harness.management.releases.update(ADMIN, {
        releaseId: created.release.id,
        expectedVersion: 99n,
        name: "Stale",
      }),
      "RELEASEMANAGEMENT_VERSION_CONFLICT",
    );
    expect(stale.field).toBe("expectedVersion");

    const updated = await harness.management.releases.update(ADMIN, {
      releaseId: created.release.id,
      expectedVersion: 1n,
      name: "Renamed release",
    });
    expect(updated.release.name).toBe("Renamed release");
    expect(updated.release.version).toBe("2");
    await harness.management.releases.changeStatus(ADMIN, {
      releaseId: created.release.id,
      expectedVersion: 2n,
      status: RELEASE_STATUS_ANALYTICS,
    });
    await harness.management.releases.softDelete(ADMIN, {
      releaseId: created.release.id,
      expectedVersion: 3n,
    });

    const history = await harness.management.history.listReleaseHistory(
      ADMIN,
      created.release.id,
    );
    expect(history).toHaveLength(4);
    expect(history.map((entry) => entry.operation)).toEqual([
      "create",
      "update",
      "status",
      "delete",
    ]);
    expect(history.map((entry) => entry.revision)).toEqual([1n, 2n, 3n, 4n]);
    expect(history[0]?.before).toBeNull();
    expect(history[3]?.after.deletedAt).toBe(FIXED_TS);
  });

  test("soft deletion is idempotent and hides the release from active lists", async () => {
    const harness = setup();
    const created = await createRelease(harness);
    const deleted = await harness.management.releases.softDelete(ADMIN, {
      releaseId: created.release.id,
      expectedVersion: 1n,
    });
    expect(deleted.release.isDeleted).toBe(true);
    const repeat = await harness.management.releases.softDelete(ADMIN, {
      releaseId: created.release.id,
      expectedVersion: 1n,
    });
    expect(repeat.history).toBeNull();
    const blocked = await expectError(
      harness.management.releases.update(ADMIN, {
        releaseId: created.release.id,
        expectedVersion: 2n,
        name: "Edited after delete",
      }),
      "RELEASEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(blocked.cause).toBe("release-deleted");
    expect(
      await harness.management.releases.list(ADMIN, {}),
    ).toHaveLength(0);
    expect(
      await harness.management.releases.list(ADMIN, { includeDeleted: true }),
    ).toHaveLength(1);
  });

  test("release client must own the selected system and references must resolve", async () => {
    const harness = setup();
    const ownership = await expectError(
      createRelease(harness, { clientId: CP2 }),
      "RELEASEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(ownership.cause).toBe("ownership");
    const unknownSystem = await expectError(
      createRelease(harness, { systemId: "system-missing" }),
      "RELEASEMANAGEMENT_UNKNOWN_REFERENCE",
    );
    expect(unknownSystem.field).toBe("systemId");
    const unknownManager = await expectError(
      createRelease(harness, { releaseManagerEmployeeId: "emp-missing" }),
      "RELEASEMANAGEMENT_UNKNOWN_REFERENCE",
    );
    expect(unknownManager.field).toBe("releaseManagerEmployeeId");
    const unknownDatabase = await expectError(
      createRelease(harness, { databaseId: "db-missing" }),
      "RELEASEMANAGEMENT_UNKNOWN_REFERENCE",
    );
    expect(unknownDatabase.field).toBe("databaseId");
  });
});

// ---------------------------------------------------------------------------
// Release policy and eligibility
// ---------------------------------------------------------------------------

describe("M-025 release policy", () => {
  test("release policy is read from the owning system flag", async () => {
    const harness = setup();
    expect(
      await harness.management.policy.hasReleasePolicy(ADMIN, SYS1),
    ).toBe(true);
    expect(
      await harness.management.policy.hasReleasePolicy(ADMIN, SYS2),
    ).toBe(false);
    expect(
      await harness.management.policy.hasReleasePolicy(ADMIN, "system-missing"),
    ).toBe(false);
  });

  test("development task eligibility follows placement, policy and assignment", async () => {
    const harness = setup();

    const placement = await harness.management.policy.evaluateTask(ADMIN, {
      taskId: "task-dev-placement",
    });
    expect(placement.eligible).toBe(true);
    expect(placement.requiresRelease).toBe(false);
    expect(placement.code).toBe("PLACEMENT_EXEMPT");

    const draft = await harness.management.policy.evaluateTask(ADMIN, {
      taskId: "task-dev-draft",
    });
    expect(draft.eligible).toBe(true);
    expect(draft.code).toBe("PLACEMENT_EXEMPT");

    const cancelled = await harness.management.policy.evaluateTask(ADMIN, {
      taskId: "task-dev-cancelled",
    });
    expect(cancelled.eligible).toBe(true);

    const leavingPlacement = await harness.management.policy.evaluateTask(ADMIN, {
      taskId: "task-dev-placement",
      taskStatus: "ВРаботе",
    });
    expect(leavingPlacement.eligible).toBe(false);
    expect(leavingPlacement.code).toBe("RELEASE_REQUIRED");

    const required = await harness.management.policy.evaluateTask(ADMIN, {
      taskId: "task-dev-work",
    });
    expect(required.eligible).toBe(false);
    expect(required.requiresRelease).toBe(true);
    expect(required.code).toBe("RELEASE_REQUIRED");

    const bug = await harness.management.policy.evaluateTask(ADMIN, {
      taskId: "task-bug-work",
    });
    expect(bug.eligible).toBe(true);
    expect(bug.code).toBe("RELEASE_NOT_REQUIRED");

    const noPolicy = await harness.management.policy.evaluateTask(ADMIN, {
      taskId: "task-dev-nopolicy",
    });
    expect(noPolicy.eligible).toBe(true);
    expect(noPolicy.code).toBe("RELEASE_NOT_REQUIRED");

    const projectResolved = await harness.management.policy.evaluateTask(ADMIN, {
      taskId: "task-dev-project",
    });
    expect(projectResolved.eligible).toBe(false);
    expect(projectResolved.releasePolicy).toBe(true);

    const release = await createRelease(harness);
    await harness.management.assignments.assignTask(ADMIN, {
      taskId: "task-dev-work",
      releaseId: release.release.id,
    });
    const assigned = await harness.management.policy.evaluateTask(ADMIN, {
      taskId: "task-dev-work",
    });
    expect(assigned.eligible).toBe(true);
    expect(assigned.code).toBe("RELEASE_ASSIGNED");

    const leavingWithRelease = await harness.management.policy.evaluateTask(
      ADMIN,
      {
        taskId: "task-dev-placement",
        taskStatus: "ВРаботе",
        releaseId: release.release.id,
      },
    );
    expect(leavingWithRelease.eligible).toBe(true);
    expect(leavingWithRelease.code).toBe("RELEASE_ASSIGNED");
  });

  test("a development task on a release-policy system cannot be unassigned outside placement", async () => {
    const harness = setup();
    const release = await createRelease(harness);
    await harness.management.assignments.assignTask(ADMIN, {
      taskId: "task-dev-work",
      releaseId: release.release.id,
    });
    const error = await expectError(
      harness.management.assignments.unassignTask(ADMIN, {
        taskId: "task-dev-work",
      }),
      "RELEASEMANAGEMENT_RELEASE_REQUIRED",
    );
    expect(error.field).toBe("releaseId");
    expect(error.eligibility?.code).toBe("RELEASE_REQUIRED");
    const current = await harness.management.assignments.getTaskAssignment(
      ADMIN,
      "task-dev-work",
    );
    expect(current?.releaseId).toBe(release.release.id);
  });

  test("placement and non-governed tasks may be unassigned", async () => {
    const harness = setup();
    const release = await createRelease(harness);
    for (const taskId of ["task-dev-placement", "task-bug-work"]) {
      await harness.management.assignments.assignTask(ADMIN, {
        taskId,
        releaseId: release.release.id,
      });
      const result = await harness.management.assignments.unassignTask(ADMIN, {
        taskId,
      });
      expect(result.assignment).toBeNull();
      expect(
        await harness.management.assignments.getTaskAssignment(ADMIN, taskId),
      ).toBeNull();
    }
  });

  test("pure eligibility derivation mirrors the placement rule", () => {
    expect(
      deriveTaskReleaseEligibility({
        taskType: "Разработка",
        taskStatus: "ВРаботе",
        releasePolicy: true,
        releaseId: null,
      }),
    ).toMatchObject({ eligible: false, code: "RELEASE_REQUIRED" });
    expect(
      deriveTaskReleaseEligibility({
        taskType: "Разработка",
        taskStatus: "ВРаботе",
        releasePolicy: true,
        releaseId: "rel-1",
      }),
    ).toMatchObject({ eligible: true, code: "RELEASE_ASSIGNED" });
    expect(
      deriveTaskReleaseEligibility({
        taskType: "Разработка",
        taskStatus: "ПостановкаЗадачи",
        releasePolicy: true,
        releaseId: null,
      }),
    ).toMatchObject({ eligible: true, code: "PLACEMENT_EXEMPT" });
  });
});

// ---------------------------------------------------------------------------
// Assignment and periodic history
// ---------------------------------------------------------------------------

describe("M-025 release assignments", () => {
  test("moving a task between releases preserves prior periodic history", async () => {
    const harness = setup();
    const first = await createRelease(harness, { name: "Release A" });
    const second = await createRelease(harness, { name: "Release B" });

    const initial = await harness.management.assignments.assignTask(ADMIN, {
      taskId: "task-dev-work",
      releaseId: first.release.id,
    });
    expect(initial.history?.releaseId).toBe(first.release.id);
    expect(initial.history?.version).toBe(1n);

    const repeated = await harness.management.assignments.assignTask(ADMIN, {
      taskId: "task-dev-work",
      releaseId: first.release.id,
    });
    expect(repeated.history).toBeNull();
    expect(
      await harness.management.history.listAssignmentHistory(
        ADMIN,
        "task",
        "task-dev-work",
      ),
    ).toHaveLength(1);

    const moved = await harness.management.assignments.assignTask(ADMIN, {
      taskId: "task-dev-work",
      releaseId: second.release.id,
    });
    expect(moved.assignment?.releaseId).toBe(second.release.id);
    expect(moved.assignment?.version).toBe("2");
    expect(moved.history?.version).toBe(2n);

    const history = await harness.management.history.listAssignmentHistory(
      ADMIN,
      "task",
      "task-dev-work",
    );
    expect(history).toHaveLength(2);
    expect(history[0]?.releaseId).toBe(first.release.id);
    expect(history[1]?.releaseId).toBe(second.release.id);
    expect(history[1]?.period).toBe(FIXED_TS);
    const snapshot = harness.store.snapshot();
    expect(snapshot.assignmentHistory).toHaveLength(2);
    expect(snapshot.assignments).toHaveLength(1);
    expect(
      await harness.management.assignments.getTaskAssignment(
        ADMIN,
        "task-dev-work",
      ),
    ).toMatchObject({ releaseId: second.release.id, version: "2" });
  });

  test("RFC assignments share the current mapping and periodic history model", async () => {
    const harness = setup();
    const first = await createRelease(harness, { name: "RFC release A" });
    const second = await createRelease(harness, { name: "RFC release B" });
    await harness.management.assignments.assignRfc(ADMIN, {
      rfcId: "rfc-1",
      releaseId: first.release.id,
    });
    const moved = await harness.management.assignments.assignRfc(ADMIN, {
      rfcId: "rfc-1",
      releaseId: second.release.id,
    });
    expect(moved.assignment?.version).toBe("2");
    const rows = await harness.management.history.listAssignmentHistory(
      ADMIN,
      "rfc",
      "rfc-1",
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.releaseId)).toEqual([
      first.release.id,
      second.release.id,
    ]);
    expect(
      await harness.management.assignments.getRfcAssignment(ADMIN, "rfc-1"),
    ).toMatchObject({ releaseId: second.release.id });
  });

  test("production, posted and deleted releases are excluded from choices and new assignments", async () => {
    const harness = setup();
    const active = await createRelease(harness, { name: "Active" });
    const production = await createRelease(harness, {
      name: "Production",
      status: RELEASE_STATUS_PRODUCTION,
      actualDate: NOW,
    });
    const deleted = await createRelease(harness, { name: "Deleted" });
    await harness.management.releases.softDelete(ADMIN, {
      releaseId: deleted.release.id,
      expectedVersion: 1n,
    });
    const posted = await createRelease(harness, {
      name: "Posted then planned",
      actualDate: NOW,
    });
    const toProduction = await harness.management.releases.changeStatus(ADMIN, {
      releaseId: posted.release.id,
      expectedVersion: 1n,
      status: RELEASE_STATUS_PRODUCTION,
    });
    await harness.management.releases.changeStatus(ADMIN, {
      releaseId: posted.release.id,
      expectedVersion: versionOf(toProduction.release),
      status: RELEASE_STATUS_PLANNED,
    });

    const choices = await harness.management.assignments.listChoices(ADMIN, {
      systemId: SYS1,
    });
    expect(choices.map((release) => release.id)).toEqual([active.release.id]);

    for (const releaseId of [
      production.release.id,
      deleted.release.id,
      posted.release.id,
    ]) {
      const error = await expectError(
        harness.management.assignments.assignTask(ADMIN, {
          taskId: "task-dev-work",
          releaseId,
        }),
        "RELEASEMANAGEMENT_RELEASE_NOT_ASSIGNABLE",
      );
      expect(error.field).toBe("releaseId");
    }
    expect(
      await harness.management.assignments.getTaskAssignment(
        ADMIN,
        "task-dev-work",
      ),
    ).toBeNull();
  });

  test("assignment requires the same client and system as the basis", async () => {
    const harness = setup();
    const otherSystem = await createRelease(harness, { systemId: SYS2 });
    const otherClientSystem = await createRelease(harness, {
      clientId: CP2,
      systemId: SYS3,
    });
    const systemMismatch = await expectError(
      harness.management.assignments.assignTask(ADMIN, {
        taskId: "task-dev-work",
        releaseId: otherSystem.release.id,
      }),
      "RELEASEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(systemMismatch.cause).toBe("system");
    const clientMismatch = await expectError(
      harness.management.assignments.assignTask(ADMIN, {
        taskId: "task-dev-work",
        releaseId: otherClientSystem.release.id,
      }),
      "RELEASEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(clientMismatch.cause).toBe("client");
  });

  test("systems without release policy never hold a release assignment", async () => {
    const harness = setup();
    const release = await createRelease(harness, { systemId: SYS2 });
    const taskError = await expectError(
      harness.management.assignments.assignTask(ADMIN, {
        taskId: "task-dev-nopolicy",
        releaseId: release.release.id,
      }),
      "RELEASEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(taskError.cause).toBe("release-policy");
    const rfcError = await expectError(
      harness.management.assignments.assignRfc(ADMIN, {
        rfcId: "rfc-nopolicy",
        releaseId: release.release.id,
      }),
      "RELEASEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(rfcError.cause).toBe("release-policy");
    expect(harness.store.snapshot().assignments).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Authorization, client isolation and redaction
// ---------------------------------------------------------------------------

describe("M-025 authorization and projection", () => {
  test("canonical permissions are enforced and ad-hoc permissions fail closed", async () => {
    const harness = setup();
    const adHoc: ReleaseActor = Object.freeze({
      ...ADMIN,
      permissions: Object.freeze(["release:manage"]),
    });
    const direct = await expectError(
      harness.management.releases.create(adHoc, {
        name: "Ad-hoc",
        clientId: CP1,
        systemId: SYS1,
        releaseManagerEmployeeId: EMP1,
      }),
      "RELEASEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(direct.field).toBe("actor.permissions");

    const created = await createRelease(harness);
    const clientWriter: ReleaseActor = Object.freeze({
      ...CLIENT,
      permissions: Object.freeze(["project:update"]),
      roles: Object.freeze([]),
    });
    const clientWrite = await expectError(
      harness.management.releases.update(clientWriter, {
        releaseId: created.release.id,
        expectedVersion: 1n,
        name: "Client write",
      }),
      "RELEASEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(clientWrite.field).toBe("actor.kind");
    expect(harness.store.snapshot().releases).toHaveLength(1);
  });

  test("clients see only their own counterparty releases with redacted internal fields", async () => {
    const harness = setup();
    const own = await createRelease(harness, {
      name: "Own release",
      databaseId: DB1,
    });
    const foreign = await createRelease(harness, {
      name: "Foreign release",
      clientId: CP2,
      systemId: SYS3,
    });

    const viewed = await harness.management.releases.get(
      CLIENT,
      own.release.id,
    );
    expect(viewed.name).toBe("Own release");
    expect(viewed.releaseManagerEmployeeId).toBeUndefined();
    expect(viewed.databaseId).toBeUndefined();
    expect(viewed.sourceCode).toBeUndefined();
    expect(viewed.sourceUuid).toBeUndefined();
    expect(viewed.version).toBeUndefined();
    expect(viewed.redactedFields).toContain("releaseManagerEmployeeId");
    expect(viewed.redactedFields).toContain("sourceCode");

    const list = await harness.management.releases.list(CLIENT, {});
    expect(list.map((release) => release.id)).toEqual([own.release.id]);
    expect(await harness.management.releases.list(CLIENT2, {})).toHaveLength(1);

    const crossClient = await expectError(
      harness.management.releases.get(CLIENT, foreign.release.id),
      "RELEASEMANAGEMENT_NOT_FOUND",
    );
    expect(crossClient.field).toBe("id");

    const internalList = await harness.management.releases.list(ADMIN, {});
    expect(internalList).toHaveLength(2);
    expect(internalList[0]?.redactedFields).toEqual([]);
  });

  test("client actors cannot use internal assignment choices", async () => {
    const harness = setup();
    await expectError(
      harness.management.assignments.listChoices(CLIENT, { systemId: SYS1 }),
      "RELEASEMANAGEMENT_POLICY_VIOLATION",
    );
  });
});

// ---------------------------------------------------------------------------
// Idempotent upsert and source keys
// ---------------------------------------------------------------------------

describe("M-025 idempotent upsert", () => {
  test("the same source payload does not bump the version or append history", async () => {
    const harness = setup();
    const payload: CreateReleaseInput = {
      name: "Upsert release",
      description: "Stable payload",
      clientId: CP1,
      systemId: SYS1,
      releaseManagerEmployeeId: EMP1,
      sourceCode: "UPS-001",
    };
    const first = await harness.management.releases.upsert(ADMIN, payload);
    expect(first.created).toBe(true);
    expect(first.changed).toBe(true);
    expect(first.release.version).toBe("1");

    const second = await harness.management.releases.upsert(ADMIN, payload);
    expect(second.created).toBe(false);
    expect(second.changed).toBe(false);
    expect(second.history).toBeNull();
    expect(second.release.version).toBe("1");
    expect(harness.store.snapshot().releaseHistory).toHaveLength(1);

    const changed = await harness.management.releases.upsert(ADMIN, {
      ...payload,
      name: "Upsert release renamed",
    });
    expect(changed.changed).toBe(true);
    expect(changed.release.version).toBe("2");
    expect(changed.history?.operation).toBe("upsert");
  });

  test("mixed source keys that identify different releases are rejected", async () => {
    const harness = setup();
    await harness.management.releases.create(ADMIN, {
      name: "First",
      clientId: CP1,
      systemId: SYS1,
      releaseManagerEmployeeId: EMP1,
      sourceCode: "KEY-A",
      sourceUuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    });
    await harness.management.releases.create(ADMIN, {
      name: "Second",
      clientId: CP1,
      systemId: SYS1,
      releaseManagerEmployeeId: EMP1,
      sourceCode: "KEY-B",
      sourceUuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });
    await expectError(
      harness.management.releases.upsert(ADMIN, {
        name: "Conflict",
        clientId: CP1,
        systemId: SYS1,
        releaseManagerEmployeeId: EMP1,
        sourceCode: "KEY-A",
        sourceUuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      }),
      "RELEASEMANAGEMENT_DUPLICATE_SOURCE",
    );
    await expectError(
      harness.management.releases.upsert(ADMIN, {
        name: "No key",
        clientId: CP1,
        systemId: SYS1,
        releaseManagerEmployeeId: EMP1,
      }),
      "RELEASEMANAGEMENT_INVALID_INPUT",
    );
  });

  test("duplicate source codes are rejected on create", async () => {
    const harness = setup();
    await createRelease(harness, { sourceCode: "DUP-1" });
    await expectError(
      createRelease(harness, { sourceCode: "DUP-1" }),
      "RELEASEMANAGEMENT_DUPLICATE_SOURCE",
    );
  });
});

// ---------------------------------------------------------------------------
// Markers and log hygiene
// ---------------------------------------------------------------------------

describe("M-025 required markers and log hygiene", () => {
  test("emits the required release-policy and assignment-history markers without payloads", async () => {
    const logs: string[] = [];
    const harness = setup({ logs });
    const secretCode = "SRC-SEC";
    const release = await createRelease(harness, {
      name: "Secret Release Name",
      description: "Secret description payload",
      sourceCode: secretCode,
    });
    await harness.management.policy.evaluateTask(ADMIN, {
      taskId: "task-dev-work",
    });
    await harness.management.assignments.assignTask(ADMIN, {
      taskId: "task-dev-work",
      releaseId: release.release.id,
    });

    expect(
      logs.some((line) =>
        line.startsWith(
          "[ReleaseManagement][ReleasePolicyService][BLOCK_REQUIRE_RELEASE]",
        ),
      ),
    ).toBe(true);
    expect(
      logs.some((line) =>
        line.startsWith(
          "[ReleaseManagement][ReleaseHistoryService][BLOCK_APPEND_HISTORY]",
        ),
      ),
    ).toBe(true);
    expect(
      logs.some((line) =>
        line.startsWith(
          "[ReleaseManagement][ReleaseHistoryService][BLOCK_APPEND_SNAPSHOT]",
        ),
      ),
    ).toBe(true);
    expect(RELEASE_LOG_MARKERS.requireRelease).toBe(
      "[ReleaseManagement][ReleasePolicyService][BLOCK_REQUIRE_RELEASE]",
    );
    expect(RELEASE_LOG_MARKERS.appendHistory).toBe(
      "[ReleaseManagement][ReleaseHistoryService][BLOCK_APPEND_HISTORY]",
    );

    for (const forbidden of [
      "Secret Release Name",
      "Secret description payload",
      secretCode,
      "task-dev-work",
      "user-admin",
      EMP1,
      CP1,
    ]) {
      expect(logs.some((line) => line.includes(forbidden))).toBe(false);
    }
  });

  test("typed failures do not leak actor, task or release identifiers into logs", async () => {
    const logs: string[] = [];
    const harness = setup({ logs });
    const release = await createRelease(harness, {
      name: "Hidden release",
      sourceCode: "HIDDEN-1",
    });
    await harness.management.assignments.assignTask(ADMIN, {
      taskId: "task-dev-work",
      releaseId: release.release.id,
    });
    await expectError(
      harness.management.assignments.unassignTask(ADMIN, {
        taskId: "task-dev-work",
      }),
      "RELEASEMANAGEMENT_RELEASE_REQUIRED",
    );
    const combined = logs.join("\n");
    expect(combined).not.toContain("Hidden release");
    expect(combined).not.toContain("HIDDEN-1");
    expect(combined).not.toContain("task-dev-work");
    expect(combined).not.toContain(EMP1);
  });
});

// ---------------------------------------------------------------------------
// Dump-specific details
// ---------------------------------------------------------------------------

describe("M-025 dump-derived details", () => {
  test("status transition dates are stamped per stage and earlier dates are retained", async () => {
    const harness = setup();
    const created = await createRelease(harness);
    const analytics = await harness.management.releases.changeStatus(ADMIN, {
      releaseId: created.release.id,
      expectedVersion: 1n,
      status: RELEASE_STATUS_ANALYTICS,
    });
    expect(analytics.release.statusDates).toEqual({
      planned: FIXED_TS,
      analytics: FIXED_TS,
      inWork: null,
      integrationTesting: null,
      production: null,
    });
  });

  test("the release description is retained and may be cleared", async () => {
    const harness = setup();
    const created = await createRelease(harness, {
      description: "Line one\nLine two",
    });
    expect(created.release.description).toBe("Line one\nLine two");
    const cleared = await harness.management.releases.update(ADMIN, {
      releaseId: created.release.id,
      expectedVersion: 1n,
      description: null,
    });
    expect(cleared.release.description).toBe("");
  });

  test("client projections keep status and dates while hiding internal fields", async () => {
    const harness = setup();
    const created = await createRelease(harness, { databaseId: DB1 });
    const view = await harness.management.releases.get(CLIENT, created.release.id);
    expect(view.status).toBe(RELEASE_STATUS_PLANNED);
    expect(view.statusDates.planned).toBe(FIXED_TS);
    expect(view.createdAt).toBe(FIXED_TS);
    expect(view.redactedFields).toEqual([
      "clientId",
      "releaseManagerEmployeeId",
      "databaseId",
      "sourceCode",
      "sourceUuid",
      "version",
      "updatedAt",
      "deletedAt",
      "isDeleted",
    ]);
  });

  test("assignment of an unknown basis or target is an explicit unknown reference", async () => {
    const harness = setup();
    const release = await createRelease(harness);
    const unknownTask = await expectError(
      harness.management.assignments.assignTask(ADMIN, {
        taskId: "task-missing",
        releaseId: release.release.id,
      }),
      "RELEASEMANAGEMENT_UNKNOWN_REFERENCE",
    );
    expect(unknownTask.field).toBe("taskId");
    const unknownRelease = await expectError(
      harness.management.assignments.assignTask(ADMIN, {
        taskId: "task-dev-work",
        releaseId: "rel-missing",
      }),
      "RELEASEMANAGEMENT_UNKNOWN_REFERENCE",
    );
    expect(unknownRelease.field).toBe("releaseId");
  });

  test("a missing transaction manager is rejected at composition time", () => {
    expect(() =>
      createReleaseManagement({
        transactions: undefined as unknown as never,
      }),
    ).toThrow(ReleaseManagementError);
  });
});
